/**
 * The app: a Fastify server for the JSON API, the application documents, and
 * the page in /static.
 *
 * Who may use it:
 *  - the TCP peer must be on the LAN (the NAS's own Caddy, or a device at home);
 *  - requests that came through a reverse proxy need a signed-in session
 *    (the app password; the cookie lasts 30 days);
 *  - state-changing requests must come from the page's own origin.
 * At home, on the LAN, everything works without signing in.
 */

import Fastify, { type FastifyInstance } from "fastify";
import fastifyStatic from "@fastify/static";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readAppFile, readViewFile, scanApplications, type AppFolder } from "../applications.js";
import { applyPdfs, buildApplyPrompt } from "../apply.js";
import { addNote, counts, deleteNote, getJob, HIDE_COMPANY_REASON, insertManualJob, jobsFingerprint, listJobs, listNotes, NOTE_DOCS, NOTE_STATUSES, passCompany, ratedJobs, recentRuns, STATUSES, updateJob, updateNote, type Db, type JobPatch, type Status } from "../db.js";
import { getLogger, readRecent } from "../log.js";
import type { Scanner } from "../scan.js";
import { loadSearchConfig } from "../search/config.js";
import { payLabel } from "../search/salary.js";
import { hashPassword, mask, type SettingsStore } from "../settings.js";
import { profileDir, readPerson } from "../profile.js";
import { addSubscription, pushAll, pushHostOk, removeSubscription, subscriptions, vapidFor } from "../push.js";
import { isLanAddress, sameOrigin } from "./guard.js";
import { clearSessionCookie, isProxied, makeSession, passwordTag, publicPath, readCookie, SESSION_COOKIE, sessionCookie, verifySession } from "./session.js";

/** The one account's name. Fixed: it exists so password managers save the pair. */
export const LOGIN_USERNAME = "root";

const log = getLogger("web");
const NO_STORE = { "cache-control": "no-store" };
export const REASONS = ["Wrong role", "Too junior", "Too senior", "Wrong industry", "Location", "Pay", "Company", "Already applied"];

export interface WebDeps {
  db: Db;
  settings: SettingsStore;
  scanner: Scanner;
  dataDir: string;
  srcDir: string;
  nextScanAt: () => number | null;
  startedAt: number;
}

function str(v: unknown, max = 500): string | undefined {
  return typeof v === "string" ? v.slice(0, max) : undefined;
}

export async function startWeb(deps: WebDeps, port: number, host: string): Promise<FastifyInstance> {
  const { db, settings, scanner, dataDir, srcDir } = deps;
  const app = Fastify({ logger: false, trustProxy: false, bodyLimit: 64 * 1024 });

  const secretTag = () => passwordTag(settings.get().passwordHash ?? "");
  const sessionOk = (cookie: string | undefined) => settings.hasPassword() && verifySession(readCookie(cookie, SESSION_COOKIE), settings.sessionSecret(), secretTag());
  const viaHttps = (h: Record<string, unknown>) => String(h["x-forwarded-proto"] ?? "").includes("https");
  const clientKey = (req: { headers: Record<string, unknown>; socket: { remoteAddress?: string } }) => {
    const xff = String(req.headers["x-forwarded-for"] ?? "").split(",").map((s) => s.trim()).filter(Boolean);
    return xff.length ? xff[xff.length - 1]! : (req.socket.remoteAddress ?? "");
  };

  app.addHook("onRequest", async (req, reply) => {
    if (!isLanAddress(req.socket.remoteAddress ?? "")) {
      log.warn(`refused ${req.method} ${req.url} from ${req.socket.remoteAddress}`);
      return reply.code(403).send({ error: "LAN only" });
    }
    if (isProxied(req.headers) && !publicPath(req.method, req.url) && !sessionOk(req.headers.cookie)) {
      if (req.method === "GET" && !req.url.startsWith("/api/") && !req.url.startsWith("/files/")) return reply.redirect("/login");
      return reply.code(401).send({ error: "sign in first", login: true });
    }
    if (req.method !== "GET" && req.method !== "HEAD" && !sameOrigin(req.headers.origin, req.headers.host)) {
      return reply.code(403).send({ error: "cross-origin request refused" });
    }
  });
  app.addHook("onSend", async (req, reply) => {
    reply.header("x-content-type-options", "nosniff");
    reply.header("referrer-policy", "no-referrer");
    reply.header(
      "content-security-policy",
      req.url.startsWith("/view/")
        ? // A document page (made by tools/tailor): its own inline styles and embedded
          // fonts, no scripts at all, and only ever shown inside this app.
          "default-src 'none'; style-src 'unsafe-inline'; font-src data:; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'"
        : "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-src 'self'; frame-ancestors 'self'",
    );
  });

  const here = dirname(fileURLToPath(import.meta.url));
  await app.register(fastifyStatic, {
    root: join(here, "..", "..", "static"),
    prefix: "/",
    index: ["index.html"],
    cacheControl: false,
    setHeaders: (res) => res.header("cache-control", "no-cache"),
  });

  app.get("/login", async (_req, reply) => reply.sendFile("login.html"));
  app.get("/healthz", async () => ({ ok: true }));

  // ---------------------------------------------------------------- sign-in
  const tries = new Map<string, { n: number; until: number }>();
  app.post("/api/login", async (req, reply) => {
    const key = clientKey(req);
    const t = tries.get(key);
    if (t && t.until > Date.now()) return reply.code(429).send({ error: "Too many tries. Wait 5 minutes." });
    const body = (req.body ?? {}) as Record<string, unknown>;
    const username = (str(body.username, 100) ?? "").trim().toLowerCase();
    const password = str(body.password, 200) ?? "";
    if (!settings.hasPassword()) return reply.code(400).send({ error: "No password is set yet. Set one at home first (Settings)." });
    // Checked both ways before answering, so a reply never says which was wrong.
    const passwordOk = settings.checkPassword(password);
    if (username !== LOGIN_USERNAME || !passwordOk) {
      const n = (t?.n ?? 0) + 1;
      tries.set(key, { n: n >= 5 ? 0 : n, until: n >= 5 ? Date.now() + 5 * 60_000 : 0 });
      return reply.code(401).send({ error: "Wrong username or password" });
    }
    tries.delete(key);
    reply.header("set-cookie", sessionCookie(makeSession(settings.sessionSecret(), secretTag()), viaHttps(req.headers)));
    return { ok: true };
  });
  app.post("/api/logout", async (req, reply) => {
    reply.header("set-cookie", clearSessionCookie(viaHttps(req.headers)));
    return { ok: true };
  });
  app.post("/api/password", async (req, reply) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    const next = str(b.password, 200) ?? "";
    if (next.length < 10) return reply.code(400).send({ error: "Use at least 10 characters." });
    if (settings.hasPassword() && !settings.checkPassword(str(b.current, 200) ?? "")) return reply.code(401).send({ error: "Current password is wrong" });
    if (!settings.hasPassword() && isProxied(req.headers)) return reply.code(403).send({ error: "Set the first password at home, on the LAN." });
    settings.update({ passwordHash: hashPassword(next) });
    reply.header("set-cookie", sessionCookie(makeSession(settings.sessionSecret(), secretTag()), viaHttps(req.headers)));
    return { ok: true };
  });

  // ---------------------------------------------------------------- documents
  let apps = new Map<string, AppFolder>();
  const refreshApps = () => {
    apps = scanApplications(db, dataDir);
    return apps;
  };
  refreshApps();
  const docsFor = (id: string) => {
    const a = apps.get(id);
    return a ? { folder: a.folder, files: a.files } : null;
  };

  app.get<{ Params: { folder: string; name: string } }>("/files/:folder/:name", async (req, reply) => {
    const f = readAppFile(dataDir, req.params.folder, req.params.name);
    if (!f) return reply.code(404).send({ error: "not found" });
    reply.header("content-type", f.type).header("cache-control", "no-cache");
    // ?download=Name.pdf saves it under a per-company name (see apply.ts).
    const as = String((req.query as Record<string, string>).download ?? "").replace(/[^A-Za-z0-9._-]/g, "");
    reply.header("content-disposition", as ? `attachment; filename="${as}"` : `inline; filename="${req.params.name}"`);
    return reply.send(f.body);
  });

  /** The apply kit for one job: its PDFs and the prompt for Claude in Chrome. */
  app.get("/api/apply/*", async (req, reply) => {
    reply.headers(NO_STORE);
    refreshApps();
    const id = jobIdParam(req.params);
    const j = getJob(db, id);
    if (!j) return reply.code(404).send({ error: "not found" });
    const a = apps.get(id);
    if (!a) return { pdfs: [], prompt: null };
    const pdfs = applyPdfs(j.company, a.files.map((f) => f.name), readPerson(profileDir(srcDir)).filePrefix).map((p) => ({
      ...p,
      url: `/files/${encodeURIComponent(a.folder)}/${encodeURIComponent(p.file)}?download=${encodeURIComponent(p.download)}`,
    }));
    const answersPath = join(profileDir(srcDir), "application-answers.md");
    const bankPath = join(profileDir(srcDir), "accomplishments.md");
    const letterTxt = a.files.find((f) => /cover/i.test(f.name) && /\.txt$/i.test(f.name));
    const letter = letterTxt ? readAppFile(dataDir, a.folder, letterTxt.name) : null;
    const prompt = buildApplyPrompt({
      company: j.company,
      title: j.title,
      url: j.url,
      pdfs,
      folderPath: ["N:", "job-machine", "job-data", "applications", a.folder].join("\\"),
      answersMarkdown: existsSync(answersPath) ? readFileSync(answersPath, "utf8") : "",
      backgroundMarkdown: existsSync(bankPath) ? readFileSync(bankPath, "utf8") : "",
      coverLetterText: letter ? letter.body.toString("utf8") : null,
    });
    return { pdfs, prompt };
  });

  // ---------------------------------------------------------------- review viewer
  app.get<{ Params: { folder: string; name: string } }>("/view/:folder/:name", async (req, reply) => {
    const body = readViewFile(dataDir, req.params.folder, req.params.name);
    if (!body) return reply.code(404).send({ error: "not found" });
    reply.header("content-type", "text/html; charset=utf-8").header("cache-control", "no-cache");
    return reply.send(body);
  });

  /** Everything the review viewer shows for one application; polled to pick up rebuilds. */
  app.get<{ Params: { folder: string } }>("/api/review/:folder", async (req, reply) => {
    reply.headers(NO_STORE);
    refreshApps();
    const a = [...apps.values()].find((x) => x.folder === req.params.folder);
    if (!a) return reply.code(404).send({ error: "not found" });
    const j = getJob(db, a.jobId);
    const pdf = (kind: RegExp) => a.files.find((f) => kind.test(f.name) && /\.pdf$/i.test(f.name))?.name ?? null;
    return {
      folder: a.folder,
      jobId: a.jobId,
      job: j ? { company: j.company, title: j.title, status: j.status } : null,
      // Sent applications are the record of what went out: shown as PDFs, no notes.
      locked: !!j && ["applied", "interview", "offer", "rejected"].includes(j.status),
      version: a.version,
      docs: [
        { kind: "resume", label: "Resume", view: a.views.resume ?? null, pdf: pdf(/resume/i) },
        { kind: "letter", label: "Cover letter", view: a.views.letter ?? null, pdf: pdf(/cover/i) },
        // Shown as its PDF: the portfolio is built from portfolio.json, not edited per job.
        { kind: "portfolio", label: "Portfolio", view: null, pdf: pdf(/portfolio/i) },
      ],
      notes: listNotes(db, { folder: a.folder }),
    };
  });

  /** Open change requests across every application (what Claude works through). */
  app.get("/api/notes", async (req, reply) => {
    reply.headers(NO_STORE);
    const q = req.query as Record<string, string>;
    return { notes: listNotes(db, { folder: q.folder || undefined, status: q.status || undefined }) };
  });

  app.post("/api/notes", async (req, reply) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    const folder = str(b.folder, 200) ?? "";
    const doc = str(b.doc, 20) ?? "";
    const quote = (str(b.quote, 2000) ?? "").trim();
    const comment = (str(b.comment, 4000) ?? "").trim();
    if (!NOTE_DOCS.includes(doc as (typeof NOTE_DOCS)[number])) return reply.code(400).send({ error: "doc is resume or letter" });
    if (!quote || !comment) return reply.code(400).send({ error: "select some text and write a note" });
    refreshApps();
    if (![...apps.values()].some((x) => x.folder === folder)) return reply.code(404).send({ error: "no such application" });
    return addNote(db, { folder, doc, quote, prefix: (str(b.prefix, 200) ?? "").slice(-120), comment });
  });

  app.post<{ Params: { id: string } }>("/api/notes/:id", async (req, reply) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    const status = str(b.status, 20);
    if (status !== undefined && !NOTE_STATUSES.includes(status as (typeof NOTE_STATUSES)[number])) return reply.code(400).send({ error: "status is open, done or declined" });
    const n = updateNote(db, Number(req.params.id), { status, reply: str(b.reply, 2000), comment: str(b.comment, 4000) });
    return n ?? reply.code(404).send({ error: "not found" });
  });

  app.delete<{ Params: { id: string } }>("/api/notes/:id", async (req, reply) => {
    return deleteNote(db, Number(req.params.id)) ? { ok: true } : reply.code(404).send({ error: "not found" });
  });

  // ---------------------------------------------------------------- state
  const updateStatus = () => {
    // The image from GitHub Actions carries its commit; Watchtower swaps in
    // each new one, so a running image is always the latest that passed CI.
    const version = process.env.APP_VERSION?.trim();
    if (version) return { version, lastResult: "ok", lastUpdated: process.env.APP_BUILT_AT?.trim() || null };
    try {
      return JSON.parse(readFileSync(join(dataDir, "update-status.json"), "utf8")) as Record<string, unknown>;
    } catch {
      return null;
    }
  };

  const lastRunFromDb = () => {
    const r = recentRuns(db, 5).find((x) => (x as { finished_at: number | null }).finished_at) as
      | { finished_at: number; fetched: number; matched: number; new_jobs: number; closed: number; errors: string }
      | undefined;
    return r ? { finishedAt: r.finished_at, fetched: r.fetched, matched: r.matched, newJobs: r.new_jobs, closed: r.closed, errors: JSON.parse(r.errors).length } : null;
  };

  app.get("/api/state", async (_req, reply) => {
    reply.headers(NO_STORE);
    let regions: Record<string, string> = {};
    let regionButtons: Record<string, string> = {};
    let configWarning: string | null = null;
    try {
      const { config, warning } = loadSearchConfig();
      regions = Object.fromEntries(Object.entries(config.regions).map(([k, r]) => [k, r.label]));
      regionButtons = Object.fromEntries(Object.entries(config.regions).map(([k, r]) => [k, r.button || r.label]));
      configWarning = warning;
    } catch (err) {
      configWarning = (err as Error).message;
    }
    const st = settings.get();
    return {
      counts: counts(db),
      scan: scanner.progress.last || scanner.progress.running ? scanner.progress : { ...scanner.progress, last: lastRunFromDb() },
      nextScanAt: deps.nextScanAt(),
      prefs: settings.prefs(),
      passwordSet: settings.hasPassword(),
      adzuna: { appId: st.adzunaAppId ?? null, appKey: mask(st.adzunaAppKey) },
      regions: { ...regions, remote: "Remote (US)" },
      regionButtons,
      statuses: STATUSES,
      reasons: REASONS,
      configWarning,
      update: updateStatus(),
      startedAt: deps.startedAt,
    };
  });

  // ---------------------------------------------------------------- jobs
  const shape = <T extends { salary_min: number | null; salary_max: number | null; breakdown: string; reasons: string; id: string }>(j: T) => ({
    ...j,
    pay: payLabel(j.salary_min, j.salary_max),
    breakdown: JSON.parse(j.breakdown) as [string, number][],
    reasons: JSON.parse(j.reasons) as string[],
    documents: docsFor(j.id),
  });

  /** Changes when anything the page shows changes; the page asks every few seconds. */
  app.get("/api/changes", async (_req, reply) => {
    reply.headers(NO_STORE);
    refreshApps(); // also moves a job to "ready" as soon as its documents land
    const docs = [...apps.values()].map((a) => [a.folder, a.jobId, a.version]);
    const bank = join(profileDir(srcDir), "accomplishments.md");
    const token = createHash("sha256")
      .update(jobsFingerprint(db))
      .update(JSON.stringify(docs))
      .update(existsSync(bank) ? String(statSync(bank).mtimeMs) : "")
      .digest("hex")
      .slice(0, 16);
    return { token };
  });

  app.get("/api/jobs", async (req, reply) => {
    reply.headers(NO_STORE);
    refreshApps(); // new folders from tools/tailor show up (and move jobs to "ready") right away
    const q = req.query as Record<string, string>;
    const rows = listJobs(db, {
      status: q.status || "active",
      region: q.region || undefined,
      minScore: q.minScore ? Number(q.minScore) : undefined,
      q: q.q?.slice(0, 100) || undefined,
      includeClosed: q.closed === "1",
      sort: q.sort || undefined,
    });
    return { jobs: rows.map(shape) };
  });

  // Job ids can contain "/" (Workday: "workday:tenant/site:..."), which a :id
  // route never matches even when encoded, so the rest of the path is the id.
  const jobIdParam = (params: unknown) => {
    const raw = (params as Record<string, string>)["*"] ?? "";
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  };

  app.get("/api/jobs/*", async (req, reply) => {
    reply.headers(NO_STORE);
    refreshApps();
    const j = getJob(db, jobIdParam(req.params));
    if (!j) return reply.code(404).send({ error: "not found" });
    return shape(j);
  });

  let rescoreTimer: NodeJS.Timeout | null = null;
  const rescoreSoon = () => {
    if (rescoreTimer) clearTimeout(rescoreTimer);
    rescoreTimer = setTimeout(() => {
      rescoreTimer = null;
      try {
        scanner.rescoreAll();
      } catch (err) {
        log.warn(`rescore failed: ${(err as Error).message}`);
      }
    }, 3000);
  };

  app.post("/api/jobs/*", async (req, reply) => {
    const id = jobIdParam(req.params);
    const b = (req.body ?? {}) as Record<string, unknown>;
    const patch: JobPatch = {};
    if (b.status !== undefined) {
      if (!STATUSES.includes(b.status as Status)) return reply.code(400).send({ error: "unknown status" });
      patch.status = b.status as Status;
    }
    if (b.status_at !== undefined) {
      // Backdating a move: a number of ms, alongside a status, not in the future.
      const at = b.status_at;
      if (patch.status === undefined || typeof at !== "number" || !Number.isFinite(at) || at < Date.UTC(2020, 0, 1) || at > Date.now() + 86_400_000)
        return reply.code(400).send({ error: "status_at is a past time in ms, sent with a status" });
      patch.status_at = Math.round(at);
    }
    if (b.rating !== undefined) {
      if (![1, -1, null].includes(b.rating as number | null)) return reply.code(400).send({ error: "rating is 1, -1 or null" });
      patch.rating = b.rating as number | null;
    }
    if (b.reasons !== undefined) {
      if (!Array.isArray(b.reasons)) return reply.code(400).send({ error: "reasons is a list" });
      patch.reasons = (b.reasons as unknown[]).map((r) => String(r).slice(0, 60)).slice(0, 10);
    }
    if (b.notes !== undefined) patch.notes = str(b.notes, 4000) ?? "";
    if (!updateJob(db, id, patch)) return reply.code(404).send({ error: "not found" });
    const job = getJob(db, id)!;
    // 👎 with "Company": hide the whole company, not just this listing.
    if (job.rating === -1 && (JSON.parse(job.reasons || "[]") as string[]).includes(HIDE_COMPANY_REASON)) {
      const n = passCompany(db, job.company);
      if (n) log.info(`hid ${job.company}: passed ${n} open listings`);
    }
    if (patch.rating !== undefined || patch.reasons !== undefined) rescoreSoon();
    return shape(getJob(db, id)!);
  });

  /**
   * A listing Claude found on a board the scan can't read: placed and scored like a
   * scanned job, so it shows up in New (or is turned away, with the reason).
   */
  app.post("/api/jobs/found", async (req, reply) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    const company = str(b.company, 120)?.trim();
    const title = str(b.title, 160)?.trim();
    const url = str(b.url, 1000)?.trim() ?? "";
    if (!company || !title) return reply.code(400).send({ error: "company and title are needed" });
    if (!/^https:\/\//i.test(url)) return reply.code(400).send({ error: "the link must start with https://" });
    const list = Array.isArray(b.locations) ? b.locations : [b.location];
    const locations = list.map((l) => str(l, 120)?.trim()).filter((l): l is string => !!l).slice(0, 10);
    const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.round(v) : null);
    const posted = num(b.postedAt);
    const r = scanner.addFound({
      company,
      title,
      url,
      locations,
      remote: b.remote === true,
      description: str(b.description, 30_000) ?? "",
      salaryMin: num(b.salaryMin),
      salaryMax: num(b.salaryMax),
      salaryText: str(b.salaryText, 120) ?? null,
      postedAt: posted && posted <= Date.now() + 86_400_000 ? posted : null,
    });
    const job = r.keep ? getJob(db, r.id) : null;
    return { ...r, job: job ? shape(job) : null };
  });

  /** A job you found yourself (LinkedIn, a friend): tracked like the rest. */
  app.post("/api/jobs", async (req, reply) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    const company = str(b.company, 120)?.trim();
    const title = str(b.title, 160)?.trim();
    const url = str(b.url, 1000)?.trim() ?? "";
    if (!company || !title) return reply.code(400).send({ error: "company and title are needed" });
    if (url && !/^https?:\/\//i.test(url)) return reply.code(400).send({ error: "the link must start with http(s)://" });
    const id = `manual:${Date.now().toString(36)}`;
    insertManualJob(db, {
      id,
      company,
      title,
      url,
      location: str(b.location, 120)?.trim() ?? "",
      region: str(b.region, 20) ?? "",
      description: str(b.description, 30_000) ?? "",
      status: "tailor",
    });
    return shape(getJob(db, id)!);
  });

  // ---------------------------------------------------------------- scans
  app.post("/api/scan", async (_req, reply) => {
    if (scanner.progress.running) return reply.code(409).send({ error: "A scan is already running." });
    void scanner.run("manual").catch((err) => log.error(`scan failed: ${(err as Error).message}`));
    return { ok: true };
  });
  app.post("/api/rescore", async () => scanner.rescoreAll());
  app.get("/api/runs", async (_req, reply) => {
    reply.headers(NO_STORE);
    return { runs: recentRuns(db, 30) };
  });

  // ---------------------------------------------------------------- applications
  app.get("/api/applications", async (_req, reply) => {
    reply.headers(NO_STORE);
    refreshApps();
    return {
      applications: [...apps.values()].map((a) => {
        const j = getJob(db, a.jobId);
        return { ...a, job: j ? { id: j.id, company: j.company, title: j.title, status: j.status, location: j.location, url: j.url } : null };
      }),
    };
  });

  // ---------------------------------------------------------------- tuning
  /** Everything Claude needs to tune the search: your ratings and reasons. */
  app.get("/api/export", async (_req, reply) => {
    reply.headers(NO_STORE);
    const rated = ratedJobs(db).map((r) => ({ ...r, reasons: JSON.parse(r.reasons) as string[] }));
    const { config } = loadSearchConfig();
    const learned = scanner.learned(config);
    return {
      exportedAt: new Date().toISOString(),
      rated,
      learned: {
        company: Object.fromEntries(learned.company),
        tokens: Object.fromEntries([...learned.tokens].sort((a, b) => Math.abs(b[1]) - Math.abs(a[1])).slice(0, 60)),
      },
      counts: counts(db),
    };
  });

  app.get("/api/profile", async (_req, reply) => {
    const path = join(profileDir(srcDir), "accomplishments.md");
    reply.headers(NO_STORE);
    return { markdown: existsSync(path) ? readFileSync(path, "utf8") : "" };
  });

  // ---------------------------------------------------------------- push (src/push.ts)
  app.get("/api/push/key", async (_req, reply) => {
    reply.headers(NO_STORE);
    return { key: vapidFor(settings).publicKey, devices: subscriptions(db).length };
  });

  app.post("/api/push/subscribe", async (req, reply) => {
    const b = (req.body ?? {}) as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } };
    const endpoint = str(b.endpoint, 1000);
    const p256dh = str(b.keys?.p256dh, 200);
    const auth = str(b.keys?.auth, 100);
    if (!endpoint || !p256dh || !auth || !pushHostOk(endpoint)) return reply.code(400).send({ error: "that isn't a push subscription this app can use" });
    if (Buffer.from(p256dh, "base64url").length !== 65 || Buffer.from(auth, "base64url").length !== 16) return reply.code(400).send({ error: "bad subscription keys" });
    addSubscription(db, { endpoint, keys: { p256dh, auth } }, String(req.headers["user-agent"] ?? ""));
    // The address the phone uses (only https works for push on a phone) becomes the sender's contact.
    const host = String(req.headers["x-forwarded-host"] ?? req.headers.host ?? "").split(",")[0]!.trim();
    if (viaHttps(req.headers) && /^[a-z0-9.-]+(:\d+)?$/i.test(host) && settings.get().pushSubject !== `https://${host}`) settings.update({ pushSubject: `https://${host}` });
    return { ok: true, devices: subscriptions(db).length };
  });

  app.post("/api/push/unsubscribe", async (req) => {
    const endpoint = str(((req.body ?? {}) as { endpoint?: unknown }).endpoint, 1000);
    if (endpoint) removeSubscription(db, endpoint);
    return { ok: true, devices: subscriptions(db).length };
  });

  app.post("/api/push/test", async () => {
    const sent = await pushAll(db, settings, { title: "Job Machine", body: "Alerts are on. New jobs you'd like will show up here.", url: "/#jobs", tag: "test" });
    return { ok: true, sent };
  });

  // For Claude's autopilot on the PC: one summary notification. Home network only, never through the proxy.
  app.post("/api/push/send", async (req, reply) => {
    if (isProxied(req.headers)) return reply.code(403).send({ error: "home network only" });
    const b = (req.body ?? {}) as Record<string, unknown>;
    const title = str(b.title, 100)?.trim();
    const body = str(b.body, 500)?.trim();
    const url = str(b.url, 300)?.trim();
    if (!title || !body) return reply.code(400).send({ error: "title and body are required" });
    if (url && !url.startsWith("/")) return reply.code(400).send({ error: "url must be a path in this app, like /#job=<id>" });
    const sent = await pushAll(db, settings, { title, body, url: url || "/#pipeline", tag: str(b.tag, 100) ?? undefined });
    return { ok: true, sent };
  });

  // ---------------------------------------------------------------- settings
  app.post("/api/settings", async (req, reply) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    const patch: Parameters<SettingsStore["update"]>[0] = {};
    if (b.scanHour !== undefined) {
      const h = Number(b.scanHour);
      if (!Number.isInteger(h) || h < 0 || h > 23) return reply.code(400).send({ error: "scan hour is 0-23" });
      patch.scanHour = h;
    }
    if (b.scanEnabled !== undefined) patch.scanEnabled = !!b.scanEnabled;
    if (b.includeRemote !== undefined) patch.includeRemote = !!b.includeRemote;
    if (b.salaryFloor !== undefined) {
      const f = Number(b.salaryFloor);
      if (!Number.isFinite(f) || f < 0 || f > 1_000_000) return reply.code(400).send({ error: "salary floor looks wrong" });
      patch.salaryFloor = Math.round(f);
    }
    if (b.adzunaAppId !== undefined) patch.adzunaAppId = str(b.adzunaAppId, 100)?.trim() ?? "";
    if (b.adzunaAppKey !== undefined && b.adzunaAppKey !== "") patch.adzunaAppKey = str(b.adzunaAppKey, 100)?.trim() ?? "";
    if (b.adzunaClear === true) Object.assign(patch, { adzunaAppId: "", adzunaAppKey: "" });
    settings.update(patch);
    if (patch.salaryFloor !== undefined) rescoreSoon();
    return { ok: true, prefs: settings.prefs() };
  });

  app.get("/api/log", async (_req, reply) => {
    reply.headers(NO_STORE);
    return { lines: readRecent(300) };
  });

  await app.listen({ port, host });
  log.info(`listening on http://${host}:${port}`);
  return app;
}
