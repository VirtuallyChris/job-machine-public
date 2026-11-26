/**
 * One scan: read every board and search service, keep the listings that pass
 * the hard filters (title, place, pay floor), score them, and store them.
 *
 * Per board, in this order (cheapest first, so most listings never cost a
 * second request):
 *   1. list the board's jobs;
 *   2. drop titles that cannot be a fit (title_exclude, no role term);
 *   3. fetch the full text only for the rest, if the board's list lacks it;
 *   4. place the job (one of your regions, or remote US) or drop it;
 *   5. score it; keep it if it clears min_score.
 * A board that fails is logged and skipped; the rest of the scan goes on.
 */

import { createHash } from "node:crypto";
import type { SettingsStore } from "./settings.js";
import { archiveClosedQueued, closeJobs, closeMissing, closeStale, companyKey, finishRun, getJob, hiddenCompanies, openForRecheck, ratedJobs, setScore, allForRescore, startRun, upsertJob, type Db, type JobRow } from "./db.js";
import { liveness, RECHECK_SOURCES } from "./recheck.js";
import { getLogger } from "./log.js";
import { sendAlerts } from "./alerts.js";
import { loadCompanies, loadSearchConfig, type Company, type SearchConfig } from "./search/config.js";
import { buildLearned, type Learned } from "./search/learn.js";
import { officeRequired, place, remoteUsOk } from "./search/location.js";
import { parsePay } from "./search/salary.js";
import { scoreJob, titleExclusion } from "./search/score.js";
import { dedupeKey } from "./search/text.js";
import { boardSource } from "./sources/boards.js";
import { SEARCHED_CAREER_SITES } from "./sources/careersites.js";
import { pool } from "./sources/http.js";
import { adzunaSource, himalayasSource, museSource, remotiveSource } from "./sources/search.js";
import type { RawJob, Source } from "./sources/types.js";

const log = getLogger("scan");
const MAX_DETAILS_PER_BOARD = 80;
const STALE_MS = 21 * 86_400_000;
const HIMALAYAS_STALE_MS = 10 * 86_400_000;
const MAX_RECHECKS = 300;

export interface ScanProgress {
  running: boolean;
  trigger: string | null;
  startedAt: number | null;
  done: number;
  total: number;
  current: string | null;
  warnings: string[];
  last: { finishedAt: number; fetched: number; matched: number; newJobs: number; closed: number; errors: number } | null;
}

export function buildSources(settings: SettingsStore): { sources: Source[]; warnings: string[] } {
  const warnings: string[] = [];
  const { companies, warning } = loadCompanies();
  if (warning) warnings.push(warning);
  const sources: Source[] = [];
  for (const c of companies) {
    const s = boardSource(c);
    if (s) sources.push(s);
    else warnings.push(`${c.name}: missing its ${c.ats} identifier in companies.json`);
  }
  sources.push(museSource(), remotiveSource(), himalayasSource());
  const st = settings.get();
  if (st.adzunaAppId && st.adzunaAppKey) sources.push(adzunaSource(st.adzunaAppId, st.adzunaAppKey));
  return { sources, warnings };
}

/** "Los Angeles, CA (On-site)" at a company whose LA is El Segundo -> "El Segundo, CA (Los Angeles, CA (On-site))". */
export function withLaMeans(job: RawJob, c: Company | undefined): RawJob {
  if (!c?.laMeans) return job;
  const la = /^\s*(los angeles|la)\b/i;
  return { ...job, locations: job.locations.map((l) => (la.test(l) ? `${c.laMeans} (${l.trim()})` : l)) };
}

interface Evaluated {
  keep: boolean;
  reason?: string;
}

export class Scanner {
  readonly progress: ScanProgress = { running: false, trigger: null, startedAt: null, done: 0, total: 0, current: null, warnings: [], last: null };
  private abort: AbortController | null = null;

  constructor(
    private readonly db: Db,
    private readonly settings: SettingsStore,
    /** Called after a scan, e.g. to re-link application folders. */
    private readonly after?: () => void,
  ) {}

  /** When the last scan of any kind finished (or started, if it's running). */
  lastScanAt: number | null = null;

  stop(): void {
    this.abort?.abort();
  }

  learned(cfg: SearchConfig): Learned {
    return buildLearned(ratedJobs(this.db), cfg.learning);
  }

  /** Score stored jobs again with the current config and your ratings. No network. */
  rescoreAll(): { rescored: number; warning: string | null } {
    const { config: cfg, warning } = loadSearchConfig();
    const learned = this.learned(cfg);
    const prefs = this.settings.prefs();
    let n = 0;
    for (const j of allForRescore(this.db)) {
      if (j.source === "manual") continue;
      const r = this.scoreRow(j, cfg, learned, prefs.salaryFloor);
      setScore(this.db, j.id, r.score, r.breakdown);
      n++;
    }
    return { rescored: n, warning };
  }

  /**
   * A job found outside the scan, on a board the app can't read (Claude looks in a
   * browser): placed, paid and scored like a scanned one, so it lands in the list
   * with a real score or is turned away for the same reasons. Its id comes from its
   * link, so adding it again refreshes it.
   */
  addFound(job: Omit<RawJob, "source" | "sourceId">): { id: string; keep: boolean; reason?: string } {
    const { config: cfg } = loadSearchConfig();
    const sourceId = createHash("sha1").update(job.url).digest("hex").slice(0, 12);
    const id = `found:${sourceId}`;
    if (hiddenCompanies(this.db).has(companyKey(job.company))) return { id, keep: false, reason: "you hid this company" };
    const excluded = titleExclusion(job.title, cfg);
    if (excluded) return { id, keep: false, reason: excluded };
    const raw: RawJob = { ...job, source: "found", sourceId };
    const ev = this.store(id, { source: "found" } as Source, raw, cfg, this.learned(cfg), this.settings.prefs(), { matched: 0, newJobs: 0 });
    return { id, ...ev };
  }

  private scoreRow(j: JobRow, cfg: SearchConfig, learned: Learned, salaryFloor: number) {
    const r = scoreJob(
      { title: j.title, company: j.company, description: j.description, region: j.region, salaryMin: j.salary_min, salaryMax: j.salary_max, postedAt: j.posted_at },
      cfg,
      { salaryFloor, learned },
    );
    return r.excluded ? { score: 0, breakdown: [[`Filtered out now: ${r.excluded}`, 0]] as [string, number][] } : r;
  }

  /**
   * "quick" reads only the watchlist's own boards (no search sites, no one-by-one
   * rechecks), every hour between daily scans, so a new posting is found
   * within the hour.
   */
  async run(trigger: "daily" | "manual" | "first" | "quick"): Promise<ScanProgress["last"]> {
    if (this.progress.running) throw new Error("a scan is already running");
    const quick = trigger === "quick";
    const { config: cfg, warning } = loadSearchConfig();
    const built = buildSources(this.settings);
    const sources = quick ? built.sources.filter((s) => s.company) : built.sources;
    const warnings = built.warnings;
    const prefs = this.settings.prefs();
    const learned = this.learned(cfg);
    const hidden = hiddenCompanies(this.db); // companies you 👎'd with "Company"
    this.abort = new AbortController();
    const signal = this.abort.signal;
    Object.assign(this.progress, { running: true, trigger, startedAt: Date.now(), done: 0, total: sources.length, current: null, warnings: [warning, ...warnings].filter(Boolean) });

    const runId = startRun(this.db, trigger);
    const totals = { fetched: 0, matched: 0, newJobs: 0, newIds: [] as string[], closed: 0, errors: [] as { source: string; company: string; error: string }[] };
    log.info(`scan (${trigger}) started: ${sources.length} sources`);
    const seenAll = new Set<string>();
    const failedBoards: string[] = []; // boards that didn't load: their unseen jobs aren't closed by age

    await pool(sources, 3, async (src) => {
      if (signal.aborted) return;
      this.progress.current = src.label;
      try {
        const raws = await src.list({ cfg, signal });
        totals.fetched += raws.length;
        const seen = new Set<string>();
        let details = 0;
        for (const listed of raws) {
          if (signal.aborted) break;
          // "Los Angeles" at a company that says where it really is: before the place check, or the job never gets in.
          const raw = withLaMeans(listed, src.company);
          const id = `${src.key}:${raw.sourceId}`;
          seen.add(id);
          seenAll.add(id);
          if (hidden.has(companyKey(raw.company))) continue;
          if (titleExclusion(raw.title, cfg)) continue;
          // Age only matters on search sites, which keep stale posts; a company's own board lists what's open now.
          if (!src.company && raw.postedAt && Date.now() - raw.postedAt > cfg.max_age_days * 86_400_000) continue;
          // Known place that is not one of yours: skip before paying for the full text.
          if (raw.locations.length && !raw.remote && !place(raw.locations, false, cfg, prefs.includeRemote)) {
            // Stored under older rules, e.g. a hybrid role once read as remote. A job you've acted on stays: its posting is still up.
            if (getJob(this.db, id)?.status === "new") closeJobs(this.db, [id]);
            continue;
          }
          let job = raw;
          if (raw.needsDetail && src.detail) {
            const known = getJob(this.db, id);
            if (known?.description) job = { ...raw, description: known.description, locations: raw.locations.length ? raw.locations : [known.location] };
            else if (details < MAX_DETAILS_PER_BOARD) {
              details++;
              try {
                job = { ...raw, ...(await src.detail(raw, { cfg, signal })) };
              } catch (err) {
                totals.errors.push({ source: src.source, company: src.label, error: `detail for "${raw.title}": ${(err as Error).message}` });
                continue;
              }
            } else continue;
          }
          job = withLaMeans(job, src.company); // the full text can bring its own "Los Angeles"
          const ev = this.store(id, src, job, cfg, learned, prefs, totals);
          if (!ev.keep && ev.reason) log.debug(`${src.label}: skipped "${job.title}" (${ev.reason})`);
        }
        if (src.complete && src.company && !signal.aborted) totals.closed += closeMissing(this.db, src.source, src.company.name, seen);
      } catch (err) {
        const msg = (err as Error).message;
        if (src.company) failedBoards.push(src.key); // a search site that stays blocked still ages its posts out
        totals.errors.push({ source: src.source, company: src.label, error: msg });
        log.warn(`${src.label} (${src.source}) failed: ${msg}`);
      } finally {
        this.progress.done++;
      }
    });

    // Listings today's search didn't turn up: ask their own board, one by one, whether they're still open.
    if (!signal.aborted && !quick) {
      const { companies } = loadCompanies();
      const unseen = openForRecheck(this.db, RECHECK_SOURCES).filter((r) => !seenAll.has(r.id)).slice(0, MAX_RECHECKS);
      this.progress.current = `checking ${unseen.length} listings are still open`;
      const gone: string[] = [];
      await pool(unseen, 3, async (row) => {
        if (!signal.aborted && (await liveness(row, companies, signal)) === "closed") gone.push(row.id);
      });
      closeJobs(this.db, gone);
      totals.closed += gone.length;
      if (gone.length) log.info(`closed ${gone.length} filled or removed listings after checking ${unseen.length}`);
    }
    totals.closed += closeStale(this.db, ["workday", "pageup", ...SEARCHED_CAREER_SITES, "themuse", "remotive", "adzuna"], STALE_MS, Date.now(), failedBoards);
    // Himalayas can't be checked job by job (Cloudflare), and its posts expire quickly, so it closes sooner.
    totals.closed += closeStale(this.db, ["himalayas"], HIMALAYAS_STALE_MS, Date.now(), failedBoards);
    const archived = archiveClosedQueued(this.db, this.progress.startedAt ?? Date.now());
    if (archived) log.info(`archived ${archived} jobs waiting on docs or an application: their postings closed`);
    finishRun(this.db, runId, totals);
    const last = { finishedAt: Date.now(), fetched: totals.fetched, matched: totals.matched, newJobs: totals.newJobs, closed: totals.closed, errors: totals.errors.length };
    Object.assign(this.progress, { running: false, current: null, last });
    this.abort = null;
    this.lastScanAt = last.finishedAt;
    log.info(`scan (${trigger}) done: ${totals.fetched} listings read, ${totals.matched} matched, ${totals.newJobs} new, ${totals.closed} closed, ${totals.errors.length} errors`);
    await sendAlerts(this.db, this.settings, totals.newIds, cfg).catch((err) =>
      log.warn(`alerts failed: ${(err as Error).message}`),
    );
    try {
      this.after?.();
    } catch (err) {
      log.warn(`after-scan step failed: ${(err as Error).message}`);
    }
    return last;
  }

  private store(
    id: string,
    src: Source,
    job: RawJob,
    cfg: SearchConfig,
    learned: Learned,
    prefs: { salaryFloor: number; includeRemote: boolean },
    totals: { matched: number; newJobs: number; newIds?: string[] },
  ): Evaluated {
    let where = place(job.locations, job.remote, cfg, prefs.includeRemote);
    // A "remote" flag on a posting that asks for office days: place it by its offices instead.
    if (where?.region === "remote" && officeRequired(job.description)) where = place(job.locations.filter((l) => !l.toLowerCase().includes("remote")), false, cfg, false);
    if (!where) {
      // It was stored under older rules (e.g. Aurora "remote" but 3 office days a week): close it.
      if (getJob(this.db, id)?.status === "new") closeJobs(this.db, [id]);
      return { keep: false, reason: `not in your areas (${job.locations.join(" / ") || "no location"})` };
    }
    // "Marketing Manager (Remote, DEU)": a remote job's title can name another country.
    if (where.region === "remote" && !remoteUsOk(job.title, cfg)) return { keep: false, reason: "remote, but for another country" };
    let min = job.salaryEstimated ? null : (job.salaryMin ?? null);
    let max = job.salaryEstimated ? null : (job.salaryMax ?? null);
    let text = job.salaryText ?? null;
    if (min === null && max === null) {
      const p = parsePay(job.description);
      min = p.min;
      max = p.max;
      text = text ?? p.text;
    }
    const description = (job.description ?? "").slice(0, 30_000);
    const r = scoreJob({ title: job.title, company: job.company, description, region: where.region, salaryMin: min, salaryMax: max, postedAt: job.postedAt ?? null }, cfg, {
      salaryFloor: prefs.salaryFloor,
      learned,
    });
    if (r.excluded) return { keep: false, reason: r.excluded };
    if (r.score < cfg.min_score) return { keep: false, reason: `score ${r.score}` };
    totals.matched++;
    const res = upsertJob(this.db, {
      id,
      source: src.source,
      source_id: job.sourceId,
      company: job.company,
      title: job.title,
      location: where.label,
      region: where.region,
      url: job.url,
      posted_at: job.postedAt ?? null,
      salary_min: min,
      salary_max: max,
      salary_text: text,
      description,
      score: r.score,
      breakdown: r.breakdown,
      dedupe_key: dedupeKey(job.company, job.title, where.region),
    });
    if (res === "new") {
      totals.newJobs++;
      totals.newIds?.push(id);
    }
    return { keep: true };
  }
}
