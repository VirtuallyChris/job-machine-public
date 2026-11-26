/**
 * Company job boards, read through each ATS's public JSON feed (no key, no
 * login): Greenhouse, Lever, Ashby, Pinpoint, SmartRecruiters and Workday. Which
 * company uses which, and its identifier, is in config/companies.json.
 *
 * Lever, Ashby and Pinpoint return every open job with its text in one call.
 * Greenhouse, SmartRecruiters and Workday return a list first; the full text
 * (and, for Workday, the real locations) is fetched only for listings whose
 * title and place pass -- SpaceX and Anduril list 2,500+ jobs each.
 */

import type { Company } from "../search/config.js";
import { htmlToText } from "../search/text.js";
import { careerSiteSource } from "./careersites.js";
import { getJson, getText, toMs } from "./http.js";
import type { RawJob, Source, SourceContext } from "./types.js";

// ---------------------------------------------------------------- Greenhouse
interface GhJob {
  id: number;
  title: string;
  updated_at?: string;
  first_published?: string;
  absolute_url: string;
  location?: { name?: string };
  offices?: { name?: string; location?: string | null }[];
  content?: string;
  pay_input_ranges?: { min_cents?: number; max_cents?: number; currency_type?: string }[];
}

export function parseGreenhouse(data: { jobs?: GhJob[] }, company: string): RawJob[] {
  return (data.jobs ?? []).map((j) => parseGreenhouseJob(j, company));
}

export function parseGreenhouseJob(j: GhJob, company: string): RawJob {
  const pay = j.pay_input_ranges?.find((p) => (p.currency_type ?? "USD") === "USD" && p.max_cents);
  const locs = [j.location?.name ?? "", ...(j.offices ?? []).map((o) => o.location || o.name || "")].filter(Boolean);
  return {
    source: "greenhouse",
    sourceId: String(j.id),
    company,
    title: j.title.trim(),
    locations: [...new Set(locs)],
    url: j.absolute_url,
    postedAt: toMs(j.first_published ?? j.updated_at),
    description: htmlToText(j.content),
    salaryMin: pay?.min_cents ? Math.round(pay.min_cents / 100) : null,
    salaryMax: pay?.max_cents ? Math.round(pay.max_cents / 100) : null,
    needsDetail: j.content === undefined,
  };
}

function greenhouse(c: Company): Source {
  const base = `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(c.slug!)}/jobs`;
  return {
    key: `greenhouse:${c.slug}`,
    label: c.name,
    source: "greenhouse",
    complete: true,
    company: c,
    // The list without ?content=true is small; the text and pay come per job.
    // Anduril's list is 2.7 MB and from the NAS sometimes takes longer than the usual 25 s.
    list: async (ctx) => parseGreenhouse(await getJson(base, { signal: ctx.signal, timeoutMs: 90_000 }), c.name),
    detail: async (job, ctx) => {
      const full = parseGreenhouseJob(await getJson<GhJob>(`${base}/${encodeURIComponent(job.sourceId)}?pay_transparency=true`, { signal: ctx.signal }), c.name);
      return { description: full.description, salaryMin: full.salaryMin, salaryMax: full.salaryMax, locations: full.locations.length ? full.locations : job.locations };
    },
  };
}

// ---------------------------------------------------------------- Lever
interface LeverJob {
  id: string;
  text: string;
  hostedUrl: string;
  createdAt?: number;
  workplaceType?: string;
  categories?: { location?: string; allLocations?: string[]; commitment?: string; team?: string };
  descriptionPlain?: string;
  additionalPlain?: string;
  lists?: { text?: string; content?: string }[];
  salaryRange?: { min?: number; max?: number; currency?: string; interval?: string };
}

export function parseLever(data: LeverJob[], company: string): RawJob[] {
  return (Array.isArray(data) ? data : []).map((j) => {
    const sr = j.salaryRange;
    const yearly = sr && (sr.currency ?? "USD") === "USD" && /year|annual/i.test(sr.interval ?? "per-year-salary");
    const lists = (j.lists ?? []).map((l) => `${l.text ?? ""}\n${htmlToText(l.content)}`).join("\n\n");
    const locs = [j.categories?.location ?? "", ...(j.categories?.allLocations ?? [])].filter(Boolean);
    return {
      source: "lever",
      sourceId: j.id,
      company,
      title: j.text.trim(),
      locations: [...new Set(locs)],
      remote: j.workplaceType === "remote",
      url: j.hostedUrl,
      postedAt: toMs(j.createdAt),
      description: [j.descriptionPlain ?? "", lists, j.additionalPlain ?? ""].join("\n\n").trim(),
      salaryMin: yearly ? (sr!.min ?? null) : null,
      salaryMax: yearly ? (sr!.max ?? null) : null,
    };
  });
}

function lever(c: Company): Source {
  return {
    key: `lever:${c.slug}`,
    label: c.name,
    source: "lever",
    complete: true,
    company: c,
    list: async (ctx) => parseLever(await getJson(`https://api.lever.co/v0/postings/${encodeURIComponent(c.slug!)}?mode=json`, { signal: ctx.signal }), c.name),
  };
}

// ---------------------------------------------------------------- Ashby
interface AshbyJob {
  id: string;
  title: string;
  location?: string;
  secondaryLocations?: { location?: string }[];
  isRemote?: boolean;
  workplaceType?: string;
  publishedAt?: string;
  jobUrl: string;
  descriptionPlain?: string;
  descriptionHtml?: string;
  isListed?: boolean;
  address?: { postalAddress?: { addressLocality?: string; addressRegion?: string } };
  compensation?: {
    compensationTierSummary?: string;
    summaryComponents?: { compensationType?: string; interval?: string; minValue?: number | null; maxValue?: number | null; currencyCode?: string }[];
  };
}

/**
 * The main location, as a place. Some boards name an office instead of a city
 * (Outpost: "Outpost HQ"); then the posting's street address says where it is.
 */
function ashbyPlace(j: AshbyJob): string {
  const label = (j.location ?? "").trim();
  const a = j.address?.postalAddress;
  if (label.includes(",") || !a?.addressLocality) return label;
  const city = [a.addressLocality, a.addressRegion].filter(Boolean).join(", ");
  return label && label.toLowerCase() !== a.addressLocality.toLowerCase() ? `${city} (${label})` : city;
}

export function parseAshby(data: { jobs?: AshbyJob[] }, company: string): RawJob[] {
  return (data.jobs ?? [])
    .filter((j) => j.isListed !== false)
    .map((j) => {
      const sal = j.compensation?.summaryComponents?.find((s) => s.compensationType === "Salary" && (s.currencyCode ?? "USD") === "USD" && /year/i.test(s.interval ?? "1 YEAR"));
      return {
        source: "ashby",
        sourceId: j.id,
        company,
        title: j.title.trim(),
        locations: [ashbyPlace(j), ...(j.secondaryLocations ?? []).map((s) => s.location ?? "")].filter(Boolean),
        // Ashby sets isRemote on hybrid roles too (Aurora: isRemote true, workplaceType "Hybrid"); the workplace type wins.
        remote: j.workplaceType ? j.workplaceType === "Remote" : j.isRemote === true,
        url: j.jobUrl,
        postedAt: toMs(j.publishedAt),
        description: j.descriptionPlain?.trim() || htmlToText(j.descriptionHtml),
        salaryMin: sal?.minValue ?? null,
        salaryMax: sal?.maxValue ?? null,
        salaryText: j.compensation?.compensationTierSummary ?? null,
      };
    });
}

function ashby(c: Company): Source {
  return {
    key: `ashby:${c.slug}`,
    label: c.name,
    source: "ashby",
    complete: true,
    company: c,
    list: async (ctx) =>
      parseAshby(await getJson(`https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(c.slug!)}?includeCompensation=true`, { signal: ctx.signal }), c.name),
  };
}

// ---------------------------------------------------------------- Pinpoint
interface PinpointJob {
  id: string;
  title: string;
  url: string;
  description?: string;
  key_responsibilities?: string;
  key_responsibilities_header?: string;
  skills_knowledge_expertise?: string;
  skills_knowledge_expertise_header?: string;
  benefits?: string;
  benefits_header?: string;
  compensation?: string | null;
  compensation_minimum?: number | null;
  compensation_maximum?: number | null;
  compensation_currency?: string | null;
  compensation_frequency?: string | null;
  compensation_visible?: boolean;
  workplace_type?: string;
  location?: { city?: string; name?: string; province?: string } | null;
}

export function parsePinpoint(data: { data?: PinpointJob[] }, company: string): RawJob[] {
  return (data.data ?? []).map((j) => {
    const yearly = j.compensation_visible !== false && (j.compensation_currency ?? "USD") === "USD" && j.compensation_frequency === "year";
    const l = j.location ?? {};
    const place = l.city ? [l.city.trim(), l.province?.trim()].filter(Boolean).join(", ") : (l.name ?? "").trim();
    const section = (header: string | undefined, html: string | undefined) => (html ? `${header ?? ""}\n${htmlToText(html)}`.trim() : "");
    return {
      source: "pinpoint",
      sourceId: j.id,
      company,
      title: j.title.trim(),
      locations: place ? [place] : [],
      remote: j.workplace_type === "remote",
      url: j.url,
      postedAt: null, // the feed has no posting date
      description: [
        htmlToText(j.description),
        section(j.key_responsibilities_header, j.key_responsibilities),
        section(j.skills_knowledge_expertise_header, j.skills_knowledge_expertise),
        section(j.benefits_header, j.benefits),
      ]
        .filter(Boolean)
        .join("\n\n"),
      salaryMin: yearly ? (j.compensation_minimum ?? null) : null,
      salaryMax: yearly ? (j.compensation_maximum ?? null) : null,
      salaryText: j.compensation_visible !== false ? (j.compensation ?? null) : null,
    };
  });
}

function pinpoint(c: Company): Source {
  return {
    key: `pinpoint:${c.slug}`,
    label: c.name,
    source: "pinpoint",
    complete: true,
    company: c,
    list: async (ctx) => parsePinpoint(await getJson(`https://${encodeURIComponent(c.slug!)}.pinpointhq.com/postings.json`, { signal: ctx.signal }), c.name),
  };
}

// ---------------------------------------------------------------- SmartRecruiters
interface SrPosting {
  id: string;
  name: string;
  releasedDate?: string;
  location?: { city?: string; region?: string; country?: string; remote?: boolean; fullLocation?: string };
}
interface SrDetail {
  postingUrl?: string;
  compensation?: { min?: number; max?: number; currency?: string; period?: string };
  jobAd?: { sections?: Record<string, { title?: string; text?: string } | undefined> };
}

export function parseSmartRecruitersList(data: { content?: SrPosting[] }, company: string, companyId: string): RawJob[] {
  return (data.content ?? []).map((p) => {
    const l = p.location ?? {};
    const loc = l.fullLocation || [l.city, l.region, l.country?.toUpperCase()].filter(Boolean).join(", ");
    return {
      source: "smartrecruiters",
      sourceId: p.id,
      company,
      title: p.name.trim(),
      locations: [l.remote ? `Remote${loc ? ` (${loc})` : ""}` : loc].filter(Boolean),
      remote: !!l.remote,
      url: `https://jobs.smartrecruiters.com/${encodeURIComponent(companyId)}/${encodeURIComponent(p.id)}`,
      postedAt: toMs(p.releasedDate),
      needsDetail: true,
    };
  });
}

export function parseSmartRecruitersDetail(d: SrDetail): Partial<RawJob> {
  const sections = d.jobAd?.sections ?? {};
  const text = ["companyDescription", "jobDescription", "qualifications", "additionalInformation"]
    .map((k) => sections[k])
    .filter(Boolean)
    .map((s) => `${s!.title ?? ""}\n${htmlToText(s!.text)}`)
    .join("\n\n");
  const pay = d.compensation;
  const yearly = pay && (pay.currency ?? "USD") === "USD" && /year|annual/i.test(pay.period ?? "");
  return {
    description: text.trim(),
    ...(d.postingUrl ? { url: d.postingUrl } : {}),
    ...(yearly ? { salaryMin: pay!.min ?? null, salaryMax: pay!.max ?? null } : {}),
  };
}

function smartrecruiters(c: Company): Source {
  const id = c.slug!;
  const base = `https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(id)}/postings`;
  return {
    key: `smartrecruiters:${id}`,
    label: c.name,
    source: "smartrecruiters",
    complete: true,
    company: c,
    list: async (ctx) => {
      const out: RawJob[] = [];
      for (let offset = 0; offset < 1000; offset += 100) {
        const page = await getJson<{ content?: SrPosting[]; totalFound?: number }>(`${base}?limit=100&offset=${offset}`, { signal: ctx.signal });
        out.push(...parseSmartRecruitersList(page, c.name, id));
        if (!page.content?.length || offset + 100 >= (page.totalFound ?? 0)) break;
      }
      return out;
    },
    detail: async (job, ctx) => parseSmartRecruitersDetail(await getJson(`${base}/${encodeURIComponent(job.sourceId)}`, { signal: ctx.signal })),
  };
}

// ---------------------------------------------------------------- Workday
interface WdListItem {
  title: string;
  externalPath: string;
  locationsText?: string;
  postedOn?: string;
  bulletFields?: string[];
}
interface WdDetail {
  jobPostingInfo?: {
    id?: string;
    title?: string;
    jobDescription?: string;
    location?: string;
    additionalLocations?: string[];
    postedOn?: string;
    startDate?: string;
    externalUrl?: string;
    jobReqId?: string;
    remoteType?: string;
  };
}

/** "Posted Today", "Posted Yesterday", "Posted 5 Days Ago", "Posted 30+ Days Ago". */
export function workdayPostedOn(text: string | undefined, now = Date.now()): number | null {
  if (!text) return null;
  const t = text.toLowerCase();
  if (t.includes("today")) return now;
  if (t.includes("yesterday")) return now - 86_400_000;
  const m = t.match(/(\d+)\+?\s*days?/);
  return m ? now - Number(m[1]) * 86_400_000 : null;
}

/** myworkdaysite.com boards live under /recruiting/{tenant}/{site}. */
export function workdayPublicUrl(c: Company, externalPath: string): string {
  const prefix = /myworkdaysite\.com$/i.test(c.host ?? "") ? `/recruiting/${c.tenant}/${c.site}` : `/${c.site}`;
  return `https://${c.host}${prefix}${externalPath}`;
}

export function parseWorkdayList(data: { jobPostings?: WdListItem[] }, c: Company, now = Date.now()): RawJob[] {
  return (data.jobPostings ?? [])
    .filter((p) => p.title && p.externalPath)
    .map((p) => ({
      source: "workday",
      sourceId: `${c.tenant}:${p.externalPath.split("/").pop()}`,
      company: c.name,
      title: p.title.trim(),
      // "2 Locations" is not a place; the detail call has the real ones.
      locations: p.locationsText && !/^\d+\s+locations?$/i.test(p.locationsText) ? [p.locationsText] : [],
      url: workdayPublicUrl(c, p.externalPath),
      postedAt: workdayPostedOn(p.postedOn, now),
      needsDetail: true,
      ref: p.externalPath,
    }));
}

export function parseWorkdayDetail(d: WdDetail, now = Date.now()): Partial<RawJob> {
  const i = d.jobPostingInfo ?? {};
  const locs = [i.location ?? "", ...(i.additionalLocations ?? [])].filter(Boolean);
  return {
    ...(locs.length ? { locations: locs } : {}),
    description: htmlToText(i.jobDescription),
    postedAt: toMs(i.startDate) ?? workdayPostedOn(i.postedOn, now),
    ...(i.remoteType && /remote/i.test(i.remoteType) ? { remote: true } : {}),
    ...(i.externalUrl ? { url: i.externalUrl } : {}),
  };
}

function workday(c: Company): Source {
  const base = `https://${c.host}/wday/cxs/${c.tenant}/${c.site}`;
  return {
    key: `workday:${c.tenant}/${c.site}`,
    label: c.name,
    source: "workday",
    // Searched by keyword, not read in full: closing is by age instead.
    complete: false,
    company: c,
    list: async (ctx: SourceContext) => {
      const seen = new Map<string, RawJob>();
      for (const term of ctx.cfg.searches.workday_search_terms) {
        for (let offset = 0; offset < 100; offset += 20) {
          const page = await getJson<{ jobPostings?: WdListItem[]; total?: number }>(`${base}/jobs`, {
            method: "POST",
            body: { appliedFacets: c.appliedFacets ?? {}, limit: 20, offset, searchText: term },
            signal: ctx.signal,
          });
          for (const j of parseWorkdayList(page, c)) seen.set(j.sourceId, j);
          if (!page.jobPostings?.length || page.jobPostings.length < 20) break;
        }
      }
      return [...seen.values()];
    },
    detail: async (job, ctx) => parseWorkdayDetail(await getJson(`${base}${job.ref}`, { signal: ctx.signal })),
  };
}

// ---------------------------------------------------------------- PageUp
// Universal (Orlando and Universal Creative) uses PageUp, which has no public
// JSON feed, so the plain search pages are read: a table of title, city and
// summary, then each job's own page for the full text and posted date.
const PAGEUP = "https://careers.pageuppeople.com";
const PAGEUP_PAGE = 50;

const stripTags = (s: string) => htmlToText(s).replace(/\s+/g, " ").trim();

export function parsePageUpList(html: string, c: Company): RawJob[] {
  const out: RawJob[] = [];
  const row = /<a class="job-link" href="([^"]*\/job\/(\d+)\/[^"]*)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?<span class="location">([\s\S]*?)<\/span>/g;
  for (const m of html.matchAll(row)) {
    const city = stripTags(m[4]!);
    // "Orlando" -> "Orlando, FL"; anything already naming a state is left alone.
    const place = city && c.defaultState && !city.includes(",") ? `${city}, ${c.defaultState}` : city;
    out.push({
      source: "pageup",
      sourceId: m[2]!,
      company: c.name,
      title: stripTags(m[3]!),
      locations: place ? [place] : [],
      url: PAGEUP + m[1]!,
      needsDetail: true,
    });
  }
  return out;
}

export function parsePageUpDetail(html: string): Partial<RawJob> {
  const start = html.indexOf('id="job-details"');
  const body = start < 0 ? "" : html.slice(html.indexOf(">", start) + 1);
  const end = body.search(/<b>\s*Advertised|id="job-mail"/);
  const posted = html.match(/class="open-date">\s*<time datetime="([^"]+)"/);
  return {
    description: htmlToText(end < 0 ? body : body.slice(0, end)),
    postedAt: toMs(posted?.[1]),
  };
}

function pageup(c: Company): Source {
  const base = `${PAGEUP}/${c.slug}/cw/en-us`;
  return {
    key: `pageup:${c.slug}`,
    label: c.name,
    source: "pageup",
    // Searched by keyword, not read in full: closing is by age instead.
    complete: false,
    company: c,
    list: async (ctx: SourceContext) => {
      const seen = new Map<string, RawJob>();
      for (const term of ctx.cfg.searches.workday_search_terms) {
        for (let page = 1; page <= 4; page++) {
          const html = await getText(`${base}/search/?search-keyword=${encodeURIComponent(term)}&page=${page}&page-items=${PAGEUP_PAGE}`, { signal: ctx.signal });
          const rows = parsePageUpList(html, c);
          for (const j of rows) seen.set(j.sourceId, j);
          // Each job is linked twice on the page; count jobs, not links.
          if (new Set(rows.map((j) => j.sourceId)).size < PAGEUP_PAGE) break;
        }
      }
      return [...seen.values()];
    },
    detail: async (job, ctx) => parsePageUpDetail(await getText(job.url, { signal: ctx.signal })),
  };
}

export function boardSource(c: Company): Source | null {
  switch (c.ats) {
    case "greenhouse":
      return c.slug ? greenhouse(c) : null;
    case "lever":
      return c.slug ? lever(c) : null;
    case "ashby":
      return c.slug ? ashby(c) : null;
    case "smartrecruiters":
      return c.slug ? smartrecruiters(c) : null;
    case "workday":
      return c.host && c.tenant && c.site ? workday(c) : null;
    case "pageup":
      return c.slug ? pageup(c) : null;
    case "pinpoint":
      return c.slug ? pinpoint(c) : null;
    default:
      return careerSiteSource(c);
  }
}
