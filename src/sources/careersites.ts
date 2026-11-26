/**
 * Career sites that aren't one of the big public ATS feeds, added for the
 * Orlando companies (2026-10-18). Each is read the way its own careers page
 * reads it, with no key and no login:
 *
 *   Eightfold    Lockheed Martin      JSON search, then each position's JSON
 *   Oracle       Hilton Grand Vac.    Oracle Recruiting Cloud's public REST API
 *   ADP          Falcon's Beyond      Workforce Now career center JSON
 *   Hirebridge   Puttshack            one JSON call with every job and its text
 *   Dayforce     Brightline           JSON search (wants an anonymous CSRF token)
 *   UKG          Orlando Magic        UKG Pro job board JSON, then the job page
 *   Radancy      L3Harris             search results HTML, then the job page's JSON-LD
 *   Avature      Electronic Arts      search results HTML, then the job page
 *   Paradox      Darden (RSC)         the career site's preloaded page state
 *
 * and for Central Florida startups:
 *
 *   Paylocity    Beep, IZEA, Stax...  the board page's pageData, then the job page's JSON-LD
 *   Breezy       Statusphere          /json, then the job page's JSON-LD
 *   Jibe         Rivian               /api/jobs, every job with its text (iCIMS's front end)
 *   Workable     Worth AI             the widget API with details (one call)
 *   Rippling     Kore.ai              board JSON, then each job's JSON
 *   BambooHR     Vaya Space           /careers/list, then each job's JSON
 *   Jobvite      TAIT                 the jobs page, then the job page's JSON-LD
 *   JazzHR       Iron Galaxy          the apply page's list, then the job page
 *   Paycor       Fortress Info. Sec.  the career home page, then the job page
 *   ApplicantPro Revology Cars        the job list JSON, then the job page's JSON-LD
 *
 * Big boards (Eightfold, Oracle, Radancy, Avature) are searched by the
 * workday_search_terms, like Workday; the small ones are read in full.
 */

import type { Company } from "../search/config.js";
import { htmlToText } from "../search/text.js";
import { getJson, getJsonWithCookies, getText, toMs } from "./http.js";
import type { RawJob, Source, SourceContext } from "./types.js";

const MAX_PAGES = 10;

/** "$72,500.00 - $134,600.00" -> [72500, 134600]; anything else -> nulls. */
export function payRange(text: string | undefined): { salaryMin: number | null; salaryMax: number | null } {
  const nums = (text ?? "").match(/\$\s?[\d,]+(?:\.\d+)?/g)?.map((n) => Number(n.replace(/[$,\s]/g, ""))) ?? [];
  const yearly = nums.filter((n) => n >= 20_000);
  return yearly.length ? { salaryMin: yearly[0]!, salaryMax: yearly[yearly.length - 1]! } : { salaryMin: null, salaryMax: null };
}

const clean = (s: string) => htmlToText(s).replace(/\s+/g, " ").trim();

function searched(c: Company, source: string, list: Source["list"], detail?: Source["detail"]): Source {
  return { key: `${source}:${c.slug ?? c.site ?? c.host}`, label: c.name, source, complete: false, company: c, list, ...(detail ? { detail } : {}) };
}

function full(c: Company, source: string, list: Source["list"], detail?: Source["detail"]): Source {
  return { key: `${source}:${c.slug ?? c.site ?? c.host}`, label: c.name, source, complete: true, company: c, list, ...(detail ? { detail } : {}) };
}

/** Run each search term through `page` until a page comes back short; keep each job once. */
async function byTerm(ctx: SourceContext, page: (term: string, n: number) => Promise<{ jobs: RawJob[]; more: boolean }>): Promise<RawJob[]> {
  const seen = new Map<string, RawJob>();
  for (const term of ctx.cfg.searches.workday_search_terms) {
    for (let n = 0; n < MAX_PAGES; n++) {
      const { jobs, more } = await page(term, n);
      for (const j of jobs) seen.set(j.sourceId, j);
      if (!more || !jobs.length) break;
    }
  }
  return [...seen.values()];
}

// ---------------------------------------------------------------- Eightfold
interface EfPosition {
  id: number;
  name: string;
  locations?: string[];
  standardizedLocations?: string[];
  postedTs?: number;
  workLocationOption?: string;
  positionUrl?: string;
  publicUrl?: string;
  jobDescription?: string;
  efcustomTextCustpayrange?: string[];
}

export function parseEightfoldList(data: { data?: { positions?: EfPosition[] } }, c: Company): RawJob[] {
  return (data.data?.positions ?? []).map((p) => ({
    source: "eightfold",
    sourceId: String(p.id),
    company: c.name,
    title: p.name.trim(),
    // "Virtual Three, FL" is Lockheed's name for a remote seat; "virtual" reads as remote.
    locations: p.locations ?? [],
    remote: /^remote/i.test(p.workLocationOption ?? ""),
    url: `https://${c.host}${p.positionUrl ?? `/careers/job/${p.id}`}`,
    postedAt: toMs(p.postedTs),
    ...payRange(p.efcustomTextCustpayrange?.[0]),
    needsDetail: true,
  }));
}

export function parseEightfoldDetail(d: { data?: EfPosition }): Partial<RawJob> {
  const p = d.data ?? ({} as EfPosition);
  return {
    description: htmlToText(p.jobDescription),
    ...(p.locations?.length ? { locations: p.locations } : {}),
    ...(p.publicUrl ? { url: p.publicUrl } : {}),
  };
}

function eightfold(c: Company): Source {
  // host: lockheedmartin.eightfold.ai, slug: the company's domain (lockheedmartin.com).
  const api = `https://${c.host}/api/pcsx`;
  const domain = encodeURIComponent(c.slug!);
  return searched(
    c,
    "eightfold",
    (ctx) =>
      byTerm(ctx, async (term, n) => {
        const page = await getJson<{ data?: { positions?: EfPosition[]; count?: number } }>(`${api}/search?domain=${domain}&query=${encodeURIComponent(term)}&start=${n * 10}`, { signal: ctx.signal });
        const jobs = parseEightfoldList(page, c);
        return { jobs, more: (n + 1) * 10 < (page.data?.count ?? 0) };
      }),
    async (job, ctx) => parseEightfoldDetail(await getJson(`${api}/position_details?position_id=${encodeURIComponent(job.sourceId)}&domain=${domain}&hl=en`, { signal: ctx.signal })),
  );
}

// ---------------------------------------------------------------- Oracle Recruiting Cloud
interface OrcReq {
  Id: string;
  Title: string;
  PostedDate?: string;
  PrimaryLocation?: string;
  WorkplaceType?: string;
  ShortDescriptionStr?: string;
  secondaryLocations?: { Name?: string }[];
}
interface OrcDetail {
  ExternalPostedStartDate?: string;
  ExternalDescriptionStr?: string;
  ExternalResponsibilitiesStr?: string;
  ExternalQualificationsStr?: string;
  CorporateDescriptionStr?: string;
  OrganizationDescriptionStr?: string;
}

/** The job's public page; `slug` is the site's name in its careers URL, `site` its number. */
export function oracleJobUrl(c: Company, id: string): string {
  return `https://${c.host}/hcmUI/CandidateExperience/en/sites/${c.slug ?? c.site}/job/${encodeURIComponent(id)}`;
}

export function parseOracleList(data: { items?: { requisitionList?: OrcReq[]; TotalJobsCount?: number }[] }, c: Company): RawJob[] {
  return (data.items?.[0]?.requisitionList ?? []).map((r) => ({
    source: "oracle",
    sourceId: r.Id,
    company: c.name,
    title: r.Title.trim(),
    locations: [r.PrimaryLocation ?? "", ...(r.secondaryLocations ?? []).map((l) => l.Name ?? "")].filter(Boolean),
    remote: r.WorkplaceType === "Remote",
    url: oracleJobUrl(c, r.Id),
    postedAt: toMs(r.PostedDate),
    needsDetail: true,
  }));
}

export function parseOracleDetail(data: { items?: OrcDetail[] }): Partial<RawJob> {
  const d = data.items?.[0] ?? {};
  const parts = [d.ExternalDescriptionStr, d.ExternalResponsibilitiesStr, d.ExternalQualificationsStr, d.OrganizationDescriptionStr, d.CorporateDescriptionStr];
  return {
    description: parts.map((p) => htmlToText(p)).filter(Boolean).join("\n\n"),
    ...(d.ExternalPostedStartDate ? { postedAt: toMs(d.ExternalPostedStartDate) } : {}),
  };
}

function oracle(c: Company): Source {
  const api = `https://${c.host}/hcmRestApi/resources/latest`;
  const LIMIT = 25;
  return searched(
    c,
    "oracle",
    (ctx) =>
      byTerm(ctx, async (term, n) => {
        const finder = `findReqs;siteNumber=${c.site},keyword=${encodeURIComponent(`"${term}"`)},limit=${LIMIT},offset=${n * LIMIT},sortBy=POSTING_DATES_DESC`;
        const page = await getJson<{ items?: { requisitionList?: OrcReq[]; TotalJobsCount?: number }[] }>(
          `${api}/recruitingCEJobRequisitions?onlyData=true&expand=requisitionList.secondaryLocations&finder=${finder}`,
          { signal: ctx.signal },
        );
        return { jobs: parseOracleList(page, c), more: (n + 1) * LIMIT < (page.items?.[0]?.TotalJobsCount ?? 0) };
      }),
    async (job, ctx) =>
      parseOracleDetail(await getJson(`${api}/recruitingCEJobRequisitionDetails?expand=all&onlyData=true&finder=ById;Id=${encodeURIComponent(`"${job.sourceId}"`)},siteNumber=${c.site}`, { signal: ctx.signal })),
  );
}

// ---------------------------------------------------------------- ADP Workforce Now
interface AdpReq {
  itemID: string;
  requisitionTitle: string;
  postDate?: string;
  requisitionDescription?: string;
  requisitionLocations?: { address?: { cityName?: string; countrySubdivisionLevel1?: { codeValue?: string } }; nameCode?: { shortName?: string } }[];
  customFieldGroup?: { stringFields?: { stringValue?: string; nameCode?: { codeValue?: string } }[] };
}

const ADP = "https://workforcenow.adp.com/mascsr/default";

export function parseAdpList(data: { jobRequisitions?: AdpReq[] }, c: Company): RawJob[] {
  return (data.jobRequisitions ?? []).map((r) => {
    const locs = (r.requisitionLocations ?? []).map((l) => {
      const a = l.address;
      return a?.cityName ? [a.cityName, a.countrySubdivisionLevel1?.codeValue].filter(Boolean).join(", ") : (l.nameCode?.shortName ?? "").trim();
    });
    // The career center opens a job by its "ExternalJobID", not the itemID.
    const extId = r.customFieldGroup?.stringFields?.find((f) => f.nameCode?.codeValue === "ExternalJobID")?.stringValue;
    return {
      source: "adp",
      sourceId: r.itemID,
      company: c.name,
      title: r.requisitionTitle.trim(),
      locations: locs.filter(Boolean),
      url: `${ADP}/mdf/recruitment/recruitment.html?cid=${encodeURIComponent(c.slug!)}&ccId=19000101_000001&type=JS&lang=en_US${extId ? `&jobId=${encodeURIComponent(extId)}` : ""}`,
      postedAt: toMs(r.postDate),
      needsDetail: true,
    };
  });
}

export function parseAdpDetail(r: AdpReq): Partial<RawJob> {
  return { description: htmlToText(r.requisitionDescription) };
}

function adp(c: Company): Source {
  const api = `${ADP}/careercenter/public/events/staffing/v1/job-requisitions`;
  const q = `cid=${encodeURIComponent(c.slug!)}&lang=en_US&locale=en_US`;
  return full(
    c,
    "adp",
    async (ctx) => {
      // ADP sends at most 20 a page whatever $top asks (and sometimes 19), so page by the total.
      const out = new Map<string, RawJob>();
      for (let skip = 0; skip < 1000; skip += 20) {
        const page = await getJson<{ jobRequisitions?: AdpReq[]; meta?: { totalNumber?: number } }>(`${api}?${q}&$top=20&$skip=${skip}`, { signal: ctx.signal });
        for (const j of parseAdpList(page, c)) out.set(j.sourceId, j);
        if (!page.jobRequisitions?.length || skip + 20 >= (page.meta?.totalNumber ?? 0)) break;
      }
      return [...out.values()];
    },
    async (job, ctx) => parseAdpDetail(await getJson(`${api}/${encodeURIComponent(job.sourceId)}?${q}`, { signal: ctx.signal })),
  );
}

// ---------------------------------------------------------------- Hirebridge
interface HbJob {
  joblistid: string;
  jobtitle: string;
  description?: string;
  url?: string;
  createdate?: string;
  location?: { city?: string; state?: string; country?: string; isremote?: boolean };
}

/** Hirebridge sends the job array as a JSON string inside JSON. */
export function parseHirebridge(data: string | HbJob[], company: string): RawJob[] {
  const jobs = (typeof data === "string" ? JSON.parse(data) : data) as HbJob[];
  return (Array.isArray(jobs) ? jobs : []).map((j) => {
    const l = j.location ?? {};
    return {
      source: "hirebridge",
      sourceId: j.joblistid,
      company,
      title: j.jobtitle.trim(),
      locations: [[l.city, l.state].filter(Boolean).join(", ")].filter(Boolean),
      remote: l.isremote === true,
      url: j.url ?? "",
      postedAt: toMs(j.createdate),
      description: htmlToText(j.description),
    };
  });
}

function hirebridge(c: Company): Source {
  return full(c, "hirebridge", async (ctx) =>
    parseHirebridge(await getJson(`https://hbapi.hirebridge.com/careercenter/v2/GetJobListings?cid=${encodeURIComponent(c.slug!)}&language=en`, { signal: ctx.signal }), c.name),
  );
}

// ---------------------------------------------------------------- Dayforce
interface DfPosting {
  jobPostingId: number;
  jobTitle: string;
  jobDescription?: string;
  postingStartTimestampUTC?: string;
  hasVirtualLocation?: boolean;
  postingLocations?: { cityName?: string; stateCode?: string; formattedAddress?: string }[];
}

const DAYFORCE = "https://jobs.dayforcehcm.com";
const DF_PAGE = 25;

export function parseDayforce(data: { jobPostings?: DfPosting[] }, c: Company): RawJob[] {
  return (data.jobPostings ?? []).map((p) => ({
    source: "dayforce",
    sourceId: String(p.jobPostingId),
    company: c.name,
    title: p.jobTitle.trim(),
    locations: (p.postingLocations ?? []).map((l) => (l.cityName ? [l.cityName, l.stateCode].filter(Boolean).join(", ") : (l.formattedAddress ?? ""))).filter(Boolean),
    remote: p.hasVirtualLocation === true,
    url: `${DAYFORCE}/en-US/${c.slug}/${c.site}/jobs/${p.jobPostingId}`,
    postedAt: toMs(p.postingStartTimestampUTC),
    description: htmlToText(p.jobDescription),
  }));
}

function dayforce(c: Company): Source {
  return full(c, "dayforce", async (ctx) => {
    // The search wants the token from its own anonymous session (no sign-in), sent back with that session's cookie.
    const { data: tok, cookies } = await getJsonWithCookies<{ csrfToken?: string }>(`${DAYFORCE}/api/auth/csrf`, { signal: ctx.signal });
    const out: RawJob[] = [];
    for (let n = 0; n < MAX_PAGES; n++) {
      const page = await getJson<{ jobPostings?: DfPosting[] }>(`${DAYFORCE}/api/geo/${encodeURIComponent(c.slug!)}/jobposting/search`, {
        method: "POST",
        body: { clientNamespace: c.slug, jobBoardCode: c.site, cultureCode: "en-US", distance: 25, paginationStart: n * DF_PAGE, searchText: "" },
        headers: { "x-csrf-token": tok.csrfToken ?? "", cookie: cookies },
        signal: ctx.signal,
      });
      out.push(...parseDayforce(page, c));
      if ((page.jobPostings?.length ?? 0) < DF_PAGE) break;
    }
    return out;
  });
}

// ---------------------------------------------------------------- UKG Pro (UltiPro) job boards
interface UkgOpportunity {
  Id: string;
  Title: string;
  PostedDate?: string;
  BriefDescription?: string;
  Locations?: { Address?: { City?: string; State?: { Code?: string } } }[];
}

/** slug: the tenant (ORL1001MAGIC), site: the board's id; host defaults to recruiting.ultipro.com. */
export function ukgBoard(c: Company): string {
  return `https://${c.host ?? "recruiting.ultipro.com"}/${c.slug}/JobBoard/${c.site}`;
}

export function parseUkgList(data: { opportunities?: UkgOpportunity[] }, c: Company): RawJob[] {
  return (data.opportunities ?? []).map((o) => ({
    source: "ukg",
    sourceId: o.Id,
    company: c.name,
    title: o.Title.trim(),
    locations: (o.Locations ?? []).map((l) => [l.Address?.City, l.Address?.State?.Code].filter(Boolean).join(", ")).filter(Boolean),
    url: `${ukgBoard(c)}/OpportunityDetail?opportunityId=${encodeURIComponent(o.Id)}`,
    postedAt: toMs(o.PostedDate),
    description: o.BriefDescription ?? "",
    needsDetail: true,
  }));
}

/** The job page builds itself from a JSON object in a script; its "Description" is the full text. */
export function parseUkgDetail(html: string): Partial<RawJob> {
  const m = html.match(/"Description":("(?:[^"\\]|\\.)*")/);
  if (!m) return {};
  try {
    return { description: htmlToText(JSON.parse(m[1]!) as string) };
  } catch {
    return {};
  }
}

function ukg(c: Company): Source {
  const board = ukgBoard(c);
  return full(
    c,
    "ukg",
    async (ctx) => {
      const out: RawJob[] = [];
      for (let skip = 0; skip < 500; skip += 50) {
        const page = await getJson<{ opportunities?: UkgOpportunity[]; totalCount?: number }>(`${board}/JobBoardView/LoadSearchResults`, {
          method: "POST",
          body: { opportunitySearch: { Top: 50, Skip: skip, QueryString: "", OrderBy: [{ Value: "postedDateDesc", PropertyName: "PostedDate", Ascending: false }], Filters: [] } },
          signal: ctx.signal,
        });
        out.push(...parseUkgList(page, c));
        if (!page.opportunities?.length || skip + 50 >= (page.totalCount ?? 0)) break;
      }
      return out;
    },
    async (job, ctx) => parseUkgDetail(await getText(job.url, { signal: ctx.signal })),
  );
}

// ---------------------------------------------------------------- JSON-LD JobPosting (job pages on Radancy and others)
interface LdPosting {
  "@type"?: string | string[];
  description?: string;
  datePosted?: string;
  jobLocationType?: string;
  jobLocation?: LdPlace | LdPlace[];
  baseSalary?: { currency?: string; value?: { minValue?: number | string; maxValue?: number | string; value?: number | string; unitText?: string } };
}
interface LdPlace {
  address?: { addressLocality?: string; addressRegion?: string; addressCountry?: string | { name?: string } };
}

/** The schema.org JobPosting a job page carries for search engines: text, date, places. */
export function parseJobPostingLd(html: string): Partial<RawJob> {
  for (const m of html.matchAll(/<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    let data: unknown;
    try {
      data = JSON.parse(m[1]!.trim());
    } catch {
      continue;
    }
    const all = (Array.isArray(data) ? data : [data]) as LdPosting[];
    const p = all.find((d) => d && [d["@type"]].flat().includes("JobPosting"));
    if (!p) continue;
    const places = [p.jobLocation ?? []].flat();
    const locs = places.map((l) => [l.address?.addressLocality, l.address?.addressRegion].filter(Boolean).join(", ")).filter(Boolean);
    const pay = p.baseSalary?.value;
    const yearly = pay && (p.baseSalary?.currency ?? "USD") === "USD" && /year/i.test(pay.unitText ?? "");
    // Statusphere's Breezy posting says "$228 – $280 / year": thousands, written short.
    const k = (n: number) => (n > 0 && n < 1000 ? n * 1000 : n);
    const min = yearly ? k(Number(pay.minValue ?? pay.value)) : NaN;
    const max = yearly ? k(Number(pay.maxValue ?? pay.value)) : NaN;
    return {
      description: htmlToText(p.description),
      postedAt: toMs(p.datePosted),
      ...(min > 0 && max > 0 ? { salaryMin: min, salaryMax: max } : {}),
      ...(locs.length ? { locations: [...new Set(locs)] } : {}),
      ...(p.jobLocationType === "TELECOMMUTE" ? { remote: true } : {}),
    };
  }
  return {};
}

// ---------------------------------------------------------------- Radancy (TalentBrew)
export function parseRadancyList(html: string, c: Company): RawJob[] {
  const out: RawJob[] = [];
  const row = /<a href="(\/[^"]*\/job\/[^"]*)" data-job-id="(\d+)"[^>]*>([\s\S]*?)<\/a>/g;
  for (const m of html.matchAll(row)) {
    const inner = m[3]!;
    const title = clean(inner.match(/<h2[^>]*>([\s\S]*?)<\/h2>/)?.[1] ?? "");
    const loc = clean(inner.match(/class="[^"]*job-location[^"]*"[^>]*>([\s\S]*?)<\/span>/)?.[1] ?? "");
    if (!title) continue;
    out.push({
      source: "radancy",
      sourceId: m[2]!,
      company: c.name,
      title,
      // "Multiple Locations" is not a place; the job page has the real ones.
      locations: loc && !/^multiple locations$/i.test(loc) ? [loc] : [],
      url: `https://${c.host}${m[1]}`,
      needsDetail: true,
    });
  }
  return out;
}

/**
 * A Radancy job page. L3Harris's carry JSON-LD; Disney's (since its jobs left
 * Workday in Nov 2026) don't, so read their "ats-description" block and the
 * "Date posted" line instead.
 */
export function parseRadancyDetail(html: string): Partial<RawJob> {
  const ld = parseJobPostingLd(html);
  if (ld.description) return ld;
  const at = html.search(/<div[^>]*class="ats-description"/);
  if (at < 0) return ld;
  const end = html.indexOf("</section>", at);
  const posted = html.match(/class="job-date job-info">[\s\S]*?<\/b>\s*([^<]+)</)?.[1]?.replace(/\./g, "").trim();
  const when = posted ? Date.parse(posted) : NaN;
  return {
    ...ld,
    description: htmlToText(html.slice(at, end > at ? end : at + 20_000)),
    ...(Number.isFinite(when) ? { postedAt: when } : {}),
  };
}

function radancy(c: Company): Source {
  const lang = c.site ?? "en";
  return searched(
    c,
    "radancy",
    (ctx) =>
      byTerm(ctx, async (term, n) => {
        const q = `ActiveFacetID=0&CurrentPage=${n + 1}&RecordsPerPage=50&Keywords=${encodeURIComponent(term)}&SearchResultsModuleName=Search+Results&SearchType=5`;
        const page = await getJson<{ results?: string }>(`https://${c.host}/${lang}/search-jobs/results?${q}`, { signal: ctx.signal });
        const html = page.results ?? "";
        const pages = Number(html.match(/data-total-pages="(\d+)"/)?.[1] ?? 1);
        return { jobs: parseRadancyList(html, c), more: n + 1 < pages };
      }),
    async (job, ctx) => parseRadancyDetail(await getText(job.url, { signal: ctx.signal })),
  );
}

// ---------------------------------------------------------------- Avature
const AVATURE_PAGE = 20;

export function parseAvatureList(html: string, c: Company): RawJob[] {
  const out: RawJob[] = [];
  const row = /<a class="link link_result" href="([^"]*\/JobDetail\/[^"]*\/(\d+))"[^>]*>([\s\S]*?)<\/a>[\s\S]*?<span class="list-item-location">([\s\S]*?)<\/span>/g;
  for (const m of html.matchAll(row)) {
    const loc = clean(m[4]!);
    out.push({
      source: "avature",
      sourceId: m[2]!,
      company: c.name,
      title: clean(m[3]!),
      locations: loc ? [loc] : [],
      url: m[1]!.startsWith("http") ? m[1]! : `https://${c.host}${m[1]}`,
      needsDetail: true,
    });
  }
  return out;
}

/** The job page's details panels, up to the hidden bookkeeping fields ("Post To", "LinkedInID"). */
export function parseAvatureDetail(html: string): Partial<RawJob> {
  const start = html.indexOf('<article class="article article--details');
  if (start < 0) return {};
  const hidden = html.indexOf("visibility--hidden", start);
  const body = html.slice(start, hidden < 0 ? undefined : html.lastIndexOf("<div", hidden));
  const locs = body.match(/Locations<\/strong>\s*:([\s\S]*?)<\/div>/)?.[1];
  return {
    description: htmlToText(body),
    ...(locs ? { locations: htmlToText(locs).split("\n").map((l) => l.trim()).filter(Boolean) } : {}),
  };
}

function avature(c: Company): Source {
  // site: the portal path, e.g. "en_US/careers".
  const base = `https://${c.host}/${c.site ?? "en_US/careers"}`;
  return searched(
    c,
    "avature",
    (ctx) =>
      byTerm(ctx, async (term, n) => {
        const jobs = parseAvatureList(await getText(`${base}/SearchJobs/${encodeURIComponent(term)}?jobOffset=${n * AVATURE_PAGE}`, { signal: ctx.signal }), c);
        return { jobs, more: jobs.length >= AVATURE_PAGE };
      }),
    async (job, ctx) => parseAvatureDetail(await getText(job.url, { signal: ctx.signal })),
  );
}

// ---------------------------------------------------------------- Paradox career sites
interface PdxJob {
  uniqueID: string;
  title: string;
  isRemote?: boolean;
  applyURL?: string;
  originalURL?: string;
  locations?: { cityStateAbbr?: string; city?: string; stateAbbr?: string; isRemote?: boolean }[];
  customFields?: { cfKey?: string; value?: string }[];
}

/** The JSON object that starts at `start`: braces counted outside strings. */
export function jsonObjectAt(text: string, start: number): string {
  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (ch === "\\") i++;
      else if (ch === '"') inString = false;
    } else if (ch === '"') inString = true;
    else if (ch === "{") depth++;
    else if (ch === "}" && --depth === 0) return text.slice(start, i + 1);
  }
  return text.slice(start);
}

/**
 * The career site sends its first page of jobs inside the HTML as
 * window.__PRELOAD_STATE__. The job pages themselves are a chat widget with
 * no text to read, so the description is the job's own fields.
 */
export function parseParadoxPage(html: string, company: string): { jobs: RawJob[]; total: number } {
  const at = html.indexOf("window.__PRELOAD_STATE__");
  if (at < 0) return { jobs: [], total: 0 };
  let state: { jobSearch?: { totalJob?: number; jobs?: PdxJob[] } };
  try {
    // Other statements (window.__BUILD__ = ...) follow in the same script.
    state = JSON.parse(jsonObjectAt(html, html.indexOf("{", at)));
  } catch {
    return { jobs: [], total: 0 };
  }
  const js = state.jobSearch ?? {};
  const jobs = (js.jobs ?? []).map((j) => {
    const field = (k: string) => j.customFields?.find((f) => f.cfKey === k)?.value;
    const facts = [
      ["Area", field("cf_functional_area")],
      ["Brand", field("cf_brand")],
      ["Exempt status", field("cf_exempt_status")],
    ]
      .filter(([, v]) => v)
      .map(([k, v]) => `${k}: ${v}`);
    return {
      source: "paradox",
      sourceId: j.uniqueID,
      company,
      title: j.title.trim(),
      locations: (j.locations ?? []).map((l) => l.cityStateAbbr || [l.city, l.stateAbbr].filter(Boolean).join(", ")).filter(Boolean),
      remote: j.isRemote === true,
      url: j.originalURL || j.applyURL || "",
      description: facts.join("\n"),
    };
  });
  return { jobs, total: js.totalJob ?? jobs.length };
}

function paradox(c: Company): Source {
  return full(c, "paradox", async (ctx) => {
    const out = new Map<string, RawJob>();
    for (let n = 1; n <= MAX_PAGES; n++) {
      const { jobs, total } = parseParadoxPage(await getText(`https://${c.host}/${n === 1 ? "" : `page/${n}`}`, { signal: ctx.signal }), c.name);
      for (const j of jobs) out.set(j.sourceId, j);
      if (!jobs.length || out.size >= total) break;
    }
    return [...out.values()];
  });
}

// ---------------------------------------------------------------- Paylocity
interface PlJob {
  JobId: number;
  JobTitle: string;
  LocationName?: string;
  PublishedDate?: string;
  Description?: string;
  IsRemote?: boolean;
  JobLocation?: { City?: string; State?: string } | null;
}

const PAYLOCITY = "https://recruiting.paylocity.com/recruiting";

/** The board page carries its jobs as `window.pageData = {...}`; job pages have JSON-LD. */
export function parsePaylocityList(html: string, company: string): RawJob[] {
  const at = html.indexOf("pageData = ");
  if (at < 0) return [];
  let data: { Jobs?: PlJob[] };
  try {
    data = JSON.parse(jsonObjectAt(html, html.indexOf("{", at)));
  } catch {
    return [];
  }
  return (data.Jobs ?? []).map((j) => {
    const l = j.JobLocation;
    // LocationName is the employer's label ("ABI"); the address has the city when it's set.
    const place = l?.City ? [l.City, l.State].filter(Boolean).join(", ") : (j.LocationName ?? "");
    return {
      source: "paylocity",
      sourceId: String(j.JobId),
      company,
      title: j.JobTitle.trim(),
      locations: place ? [place] : [],
      remote: j.IsRemote === true,
      url: `${PAYLOCITY}/Jobs/Details/${j.JobId}`,
      postedAt: toMs(j.PublishedDate),
      description: j.Description ?? "",
      needsDetail: true,
    };
  });
}

/** A job page: its JSON-LD, or (some pages have none) the description block up to the footer. */
export function parsePaylocityDetail(html: string): Partial<RawJob> {
  const d = parseJobPostingLd(html);
  if (d.description) return d;
  const at = html.indexOf('class="job-preview-details"');
  if (at < 0) return d;
  const end = html.indexOf("<footer", at);
  const text = htmlToText(html.slice(html.indexOf(">", at) + 1, end < 0 ? undefined : end))
    .replace(/^Apply\s*/, "")
    .replace(/\s*Apply\s*View All Jobs\s*$/, "");
  return { ...d, description: text };
}

function paylocity(c: Company): Source {
  return full(
    c,
    "paylocity",
    async (ctx) => parsePaylocityList(await getText(`${PAYLOCITY}/jobs/All/${encodeURIComponent(c.slug!)}`, { signal: ctx.signal }), c.name),
    async (job, ctx) => {
      const d = parsePaylocityDetail(await getText(job.url, { signal: ctx.signal }));
      // The list's place is better than the page's street address.
      return { ...d, locations: job.locations.length ? job.locations : (d.locations ?? []) };
    },
  );
}

// ---------------------------------------------------------------- Jibe
interface JibeJob {
  data: {
    slug?: string;
    req_id: string;
    title: string;
    description?: string;
    full_location?: string;
    posted_date?: string;
  };
}

/** Jibe (iCIMS's career-site front end): /api/jobs gives every job with its full text. */
export function parseJibe(page: { jobs?: JibeJob[] }, c: Company): RawJob[] {
  return (page.jobs ?? []).map(({ data: d }) => {
    const locations = (d.full_location ?? "").split(";").map((l) => l.trim()).filter(Boolean);
    return {
      source: "jibe",
      sourceId: d.req_id,
      company: c.name,
      title: d.title.trim(),
      locations,
      remote: locations.some((l) => /\bremote\b/i.test(l)),
      url: `https://${c.host}/${c.site ? `${c.site}/` : ""}jobs/${encodeURIComponent(d.slug ?? d.req_id)}`,
      postedAt: toMs(d.posted_date),
      description: htmlToText(d.description),
    };
  });
}

const JIBE_PAGE = 100;
const JIBE_MAX_PAGES = 25;

function jibe(c: Company): Source {
  // host: careers.rivian.com; site: the path its job pages live under ("careers-home").
  // Its keyword search also matches every posting's boilerplate ("brand", "communications"), so read the whole board.
  return full(c, "jibe", async (ctx) => {
    const out: RawJob[] = [];
    for (let n = 1; n <= JIBE_MAX_PAGES; n++) {
      const page = await getJson<{ jobs?: JibeJob[]; totalCount?: number }>(`https://${c.host}/api/jobs?limit=${JIBE_PAGE}&page=${n}`, { signal: ctx.signal });
      out.push(...parseJibe(page, c));
      if ((page.jobs?.length ?? 0) < JIBE_PAGE || out.length >= (page.totalCount ?? 0)) break;
    }
    return out;
  });
}

// ---------------------------------------------------------------- Breezy
interface BzPosition {
  id: string;
  name: string;
  url: string;
  published_date?: string;
  salary?: string;
  location?: { name?: string; city?: string; state?: { id?: string }; is_remote?: boolean };
  locations?: { name?: string; city?: string; state?: { id?: string }; is_remote?: boolean }[];
}

export function parseBreezy(data: BzPosition[], company: string): RawJob[] {
  return (Array.isArray(data) ? data : []).map((p) => {
    const locs = (p.locations?.length ? p.locations : [p.location ?? {}]).map((l) => (l.city ? [l.city, l.state?.id].filter(Boolean).join(", ") : (l.name ?? ""))).filter(Boolean);
    return {
      source: "breezy",
      sourceId: p.id,
      company,
      title: p.name.trim(),
      locations: [...new Set(locs)],
      remote: p.location?.is_remote === true,
      url: p.url,
      postedAt: toMs(p.published_date),
      salaryText: p.salary ?? null,
      needsDetail: true,
    };
  });
}

function breezy(c: Company): Source {
  return full(
    c,
    "breezy",
    async (ctx) => parseBreezy(await getJson(`https://${encodeURIComponent(c.slug!)}.breezy.hr/json`, { signal: ctx.signal }), c.name),
    async (job, ctx) => {
      const d = parseJobPostingLd(await getText(job.url, { signal: ctx.signal }));
      return { ...d, locations: job.locations.length ? job.locations : (d.locations ?? []) };
    },
  );
}

// ---------------------------------------------------------------- Workable
interface WkJob {
  title: string;
  shortcode: string;
  url: string;
  telecommuting?: boolean;
  published_on?: string;
  description?: string;
  city?: string;
  state?: string;
  country?: string;
}

/** The widget lists a job once per city; one job per shortcode, with every city. */
export function parseWorkable(data: { jobs?: WkJob[] }, company: string): RawJob[] {
  const out = new Map<string, RawJob>();
  for (const j of data.jobs ?? []) {
    const place = [j.city, j.state].filter(Boolean).join(", ") || (j.country ?? "");
    const known = out.get(j.shortcode);
    if (known) {
      if (place && !known.locations.includes(place)) known.locations.push(place);
      continue;
    }
    out.set(j.shortcode, {
      source: "workable",
      sourceId: j.shortcode,
      company,
      title: j.title.trim(),
      locations: place ? [place] : [],
      remote: j.telecommuting === true,
      url: j.url,
      postedAt: toMs(j.published_on),
      description: htmlToText(j.description),
    });
  }
  return [...out.values()];
}

function workable(c: Company): Source {
  return full(c, "workable", async (ctx) => parseWorkable(await getJson(`https://apply.workable.com/api/v1/widget/accounts/${encodeURIComponent(c.slug!)}?details=true`, { signal: ctx.signal }), c.name));
}

// ---------------------------------------------------------------- Rippling
interface RpItem {
  id: string;
  name: string;
  url: string;
  locations?: { name?: string; city?: string; stateCode?: string; workplaceType?: string }[];
}
interface RpDetail {
  createdOn?: string;
  description?: Record<string, string>;
  payRangeDetails?: { rangeStart?: number; rangeEnd?: number; currency?: string; frequency?: string }[];
}

/** The board lists a job once per location; one job per id, with every place. */
export function parseRipplingList(data: { items?: RpItem[] }, company: string): RawJob[] {
  const out = new Map<string, RawJob>();
  for (const i of data.items ?? []) {
    const places = (i.locations ?? []).map((l) => l.name ?? "").filter(Boolean);
    const remote = (i.locations ?? []).some((l) => /remote/i.test(l.workplaceType ?? ""));
    const known = out.get(i.id);
    if (known) {
      for (const p of places) if (!known.locations.includes(p)) known.locations.push(p);
      known.remote ||= remote;
      continue;
    }
    out.set(i.id, { source: "rippling", sourceId: i.id, company, title: i.name.trim(), locations: places, remote, url: i.url, needsDetail: true });
  }
  return [...out.values()];
}

export function parseRipplingDetail(d: RpDetail): Partial<RawJob> {
  const pay = d.payRangeDetails?.find((p) => (p.currency ?? "USD") === "USD" && /year|annual/i.test(p.frequency ?? ""));
  return {
    description: Object.values(d.description ?? {})
      .map((s) => htmlToText(s))
      .filter(Boolean)
      .join("\n\n"),
    postedAt: toMs(d.createdOn),
    ...(pay?.rangeStart && pay.rangeEnd ? { salaryMin: pay.rangeStart, salaryMax: pay.rangeEnd } : {}),
  };
}

function rippling(c: Company): Source {
  const api = `https://ats.rippling.com/api/v2/board/${encodeURIComponent(c.slug!)}/jobs`;
  return full(
    c,
    "rippling",
    async (ctx) => {
      const out: RawJob[] = [];
      for (let page = 0; page < MAX_PAGES; page++) {
        const data = await getJson<{ items?: RpItem[]; totalPages?: number }>(`${api}?page=${page}`, { signal: ctx.signal });
        out.push(...parseRipplingList(data, c.name).filter((j) => !out.some((o) => o.sourceId === j.sourceId)));
        if (page + 1 >= (data.totalPages ?? 1)) break;
      }
      return out;
    },
    async (job, ctx) => parseRipplingDetail(await getJson(`${api}/${encodeURIComponent(job.sourceId)}`, { signal: ctx.signal })),
  );
}

// ---------------------------------------------------------------- BambooHR
interface BhJob {
  id: string;
  jobOpeningName: string;
  isRemote?: boolean | null;
  location?: { city?: string; state?: string };
}
interface BhDetail {
  description?: string;
  datePosted?: string;
  compensation?: string;
}

export function parseBambooList(data: { result?: BhJob[] }, c: Company): RawJob[] {
  return (data.result ?? []).map((j) => {
    const place = [j.location?.city, j.location?.state].filter(Boolean).join(", ");
    return {
      source: "bamboohr",
      sourceId: j.id,
      company: c.name,
      title: j.jobOpeningName.trim(),
      locations: place ? [place] : [],
      remote: j.isRemote === true,
      url: `https://${c.slug}.bamboohr.com/careers/${encodeURIComponent(j.id)}`,
      needsDetail: true,
    };
  });
}

export function parseBambooDetail(d: { result?: { jobOpening?: BhDetail } }): Partial<RawJob> {
  const j = d.result?.jobOpening ?? {};
  return { description: htmlToText(j.description), postedAt: toMs(j.datePosted), ...payRange(j.compensation) };
}

function bamboohr(c: Company): Source {
  const base = `https://${encodeURIComponent(c.slug!)}.bamboohr.com/careers`;
  return full(
    c,
    "bamboohr",
    async (ctx) => parseBambooList(await getJson(`${base}/list`, { signal: ctx.signal }), c),
    async (job, ctx) => parseBambooDetail(await getJson(`${base}/${encodeURIComponent(job.sourceId)}/detail`, { signal: ctx.signal })),
  );
}

// ---------------------------------------------------------------- Jobvite
export function parseJobviteList(html: string, c: Company): RawJob[] {
  const out: RawJob[] = [];
  const row = /<td class="jv-job-list-name">\s*<a href="([^"]*\/job\/([A-Za-z0-9]+))"[^>]*>([\s\S]*?)<\/a>[\s\S]*?<td class="jv-job-list-location">([\s\S]*?)<\/td>/g;
  for (const m of html.matchAll(row)) {
    const loc = clean(m[4]!);
    out.push({
      source: "jobvite",
      sourceId: m[2]!,
      company: c.name,
      title: clean(m[3]!),
      // "2 Locations" is not a place; the job page has them.
      locations: loc && !/^\d+\s+locations?$/i.test(loc) ? [loc] : [],
      url: `https://jobs.jobvite.com${m[1]}`,
      needsDetail: true,
    });
  }
  return out;
}

function jobvite(c: Company): Source {
  return full(
    c,
    "jobvite",
    async (ctx) => parseJobviteList(await getText(`https://jobs.jobvite.com/${encodeURIComponent(c.slug!)}/jobs`, { signal: ctx.signal }), c),
    async (job, ctx) => {
      const d = parseJobPostingLd(await getText(job.url, { signal: ctx.signal }));
      return { ...d, locations: job.locations.length ? job.locations : (d.locations ?? []) };
    },
  );
}

// ---------------------------------------------------------------- JazzHR
export function parseJazzList(html: string, company: string): RawJob[] {
  const out: RawJob[] = [];
  const row = /<a href="(https:\/\/[^"]+\.applytojob\.com\/apply\/([A-Za-z0-9]+)\/[^"]*)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?<\/i>([^<]*)<\/li>/g;
  for (const m of html.matchAll(row)) {
    const loc = clean(m[4]!);
    out.push({ source: "jazzhr", sourceId: m[2]!, company, title: clean(m[3]!), locations: loc ? [loc] : [], url: m[1]!, needsDetail: true });
  }
  return out;
}

/** The job page's #job-description block, up to the apply buttons. */
export function parseJazzDetail(html: string): Partial<RawJob> {
  const at = html.indexOf('id="job-description"');
  if (at < 0) return {};
  const body = html.slice(html.indexOf(">", at) + 1);
  const end = body.indexOf("resumator-");
  return { description: htmlToText(end < 0 ? body : body.slice(0, body.lastIndexOf("<div", end))) };
}

function jazzhr(c: Company): Source {
  return full(
    c,
    "jazzhr",
    async (ctx) => parseJazzList(await getText(`https://${encodeURIComponent(c.slug!)}.applytojob.com/apply`, { signal: ctx.signal }), c.name),
    async (job, ctx) => parseJazzDetail(await getText(job.url, { signal: ctx.signal })),
  );
}

// ---------------------------------------------------------------- Paycor (recruitingbypaycor.com)
const PAYCOR = "https://recruitingbypaycor.com/career";

export function parsePaycorList(html: string, company: string): RawJob[] {
  const out: RawJob[] = [];
  const row = /<a href="([^"]*JobIntroduction\.action\?[^"]*\bid=([0-9a-f]+)[^"]*)"[^>]*>([\s\S]*?)<\/a>\s*<\/div>\s*<div class="gnewtonCareerGroupJobDescriptionClass">([\s\S]*?)<\/div>/g;
  for (const m of html.matchAll(row)) {
    const loc = clean(m[4]!);
    const href = m[1]!.replace(/&amp;/g, "&");
    out.push({
      source: "paycor",
      sourceId: m[2]!,
      company,
      title: clean(m[3]!),
      locations: loc ? [loc] : [],
      url: href.startsWith("http") ? href : `${PAYCOR}/${href}`,
      needsDetail: true,
    });
  }
  return out;
}

export function parsePaycorDetail(html: string): Partial<RawJob> {
  const at = html.indexOf('id="gnewtonJobDescriptionText"');
  if (at < 0) return {};
  const body = html.slice(html.indexOf(">", at) + 1);
  const end = body.indexOf("</td>");
  const pay = html.match(/id="gnewtonJobPayRange"[^>]*>([\s\S]*?)<\/td>/)?.[1];
  const payText = pay ? clean(pay) : "";
  return {
    description: htmlToText(end < 0 ? body : body.slice(0, end)),
    ...(/year|annual/i.test(payText) ? payRange(payText) : {}),
    ...(payText ? { salaryText: payText.replace(/^Pay Range:\s*/i, "") } : {}),
  };
}

function paycor(c: Company): Source {
  return full(
    c,
    "paycor",
    async (ctx) => parsePaycorList(await getText(`${PAYCOR}/CareerHome.action?clientId=${encodeURIComponent(c.slug!)}`, { signal: ctx.signal }), c.name),
    async (job, ctx) => parsePaycorDetail(await getText(job.url, { signal: ctx.signal })),
  );
}

// ---------------------------------------------------------------- ApplicantPro (isolved)
interface ApJob {
  id: number;
  title: string;
  city?: string;
  abbreviation?: string;
  workplaceType?: string;
  startDateRef?: string;
  jobUrl?: string;
  payTypeFrame?: string;
  minSalary?: string;
  maxSalary?: string;
}

export function parseApplicantProList(data: { data?: { jobs?: ApJob[] } }, c: Company): RawJob[] {
  return (data.data?.jobs ?? []).map((j) => {
    const yearly = /year|annual/i.test(j.payTypeFrame ?? "");
    return {
      source: "applicantpro",
      sourceId: String(j.id),
      company: c.name,
      title: j.title.trim(),
      locations: [[j.city, j.abbreviation].filter(Boolean).join(", ")].filter(Boolean),
      remote: /remote/i.test(j.workplaceType ?? ""),
      url: j.jobUrl ?? `https://${c.slug}.applicantpro.com/jobs/${j.id}`,
      postedAt: toMs(j.startDateRef),
      salaryMin: yearly && j.minSalary ? Number(j.minSalary) : null,
      salaryMax: yearly && j.maxSalary ? Number(j.maxSalary) : null,
      needsDetail: true,
    };
  });
}

function applicantpro(c: Company): Source {
  // slug: the subdomain; site: the domain id the job list API wants.
  const params = encodeURIComponent(JSON.stringify({ isInternal: 0, showLocation: 1 }));
  return full(
    c,
    "applicantpro",
    async (ctx) => parseApplicantProList(await getJson(`https://${encodeURIComponent(c.slug!)}.applicantpro.com/core/jobs/${encodeURIComponent(c.site!)}?getParams=${params}`, { signal: ctx.signal }), c),
    async (job, ctx) => {
      const d = parseJobPostingLd(await getText(job.url, { signal: ctx.signal }));
      return { ...d, locations: job.locations.length ? job.locations : (d.locations ?? []) };
    },
  );
}

/** The career-site sources by ats name, or null when the entry lacks what that source needs. */
export function careerSiteSource(c: Company): Source | null {
  switch (c.ats) {
    case "eightfold":
      return c.host && c.slug ? eightfold(c) : null;
    case "oracle":
      return c.host && c.site ? oracle(c) : null;
    case "adp":
      return c.slug ? adp(c) : null;
    case "hirebridge":
      return c.slug ? hirebridge(c) : null;
    case "dayforce":
      return c.slug && c.site ? dayforce(c) : null;
    case "ukg":
      return c.slug && c.site ? ukg(c) : null;
    case "radancy":
      return c.host ? radancy(c) : null;
    case "avature":
      return c.host ? avature(c) : null;
    case "paradox":
      return c.host ? paradox(c) : null;
    case "paylocity":
      return c.slug ? paylocity(c) : null;
    case "breezy":
      return c.slug ? breezy(c) : null;
    case "jibe":
      return c.host ? jibe(c) : null;
    case "workable":
      return c.slug ? workable(c) : null;
    case "rippling":
      return c.slug ? rippling(c) : null;
    case "bamboohr":
      return c.slug ? bamboohr(c) : null;
    case "jobvite":
      return c.slug ? jobvite(c) : null;
    case "jazzhr":
      return c.slug ? jazzhr(c) : null;
    case "paycor":
      return c.slug ? paycor(c) : null;
    case "applicantpro":
      return c.slug && c.site ? applicantpro(c) : null;
    default:
      return null;
  }
}

/** Sources searched by keyword (not read in full): they close listings by age. */
export const SEARCHED_CAREER_SITES = ["eightfold", "oracle", "radancy", "avature"];
