/**
 * Search services, for companies that are not on the watchlist:
 *  - The Muse (no key): searched by category, level and location.
 *  - Remotive (no key): its ~20 newest remote jobs (it ignores search
 *    parameters). Its terms ask for a link back to the listing (every card
 *    links to it) and no more than a few calls a day (we make one).
 *  - Himalayas (no key): remote jobs from its search endpoint, filtered to
 *    the US and manager-and-up, newest first.
 *  - Adzuna (free key, entered in Settings): the widest local coverage.
 * Search results are a slice, not a full board, so their jobs close by age.
 */

import { htmlToText } from "../search/text.js";
import { parsePay } from "../search/salary.js";
import { getJson, toMs } from "./http.js";
import type { RawJob, Source } from "./types.js";

// ---------------------------------------------------------------- The Muse
interface MuseJob {
  id: number;
  name: string;
  contents?: string;
  publication_date?: string;
  locations?: { name?: string }[];
  company?: { name?: string };
  refs?: { landing_page?: string };
}

export function parseMuse(data: { results?: MuseJob[] }): RawJob[] {
  return (data.results ?? [])
    .filter((j) => j.refs?.landing_page && j.company?.name)
    .map((j) => {
      const locs = (j.locations ?? []).map((l) => l.name ?? "").filter(Boolean);
      const description = htmlToText(j.contents);
      const pay = parsePay(description);
      return {
        source: "themuse",
        sourceId: String(j.id),
        company: j.company!.name!.trim(),
        title: j.name.trim(),
        locations: locs.map((l) => (/flexible|remote/i.test(l) ? `Remote (${l})` : l)),
        remote: locs.some((l) => /flexible|remote/i.test(l)),
        url: j.refs!.landing_page!,
        postedAt: toMs(j.publication_date),
        description,
        salaryMin: pay.min,
        salaryMax: pay.max,
        salaryText: pay.text,
      };
    });
}

export function museSource(): Source {
  return {
    key: "themuse",
    label: "The Muse",
    source: "themuse",
    complete: false,
    list: async (ctx) => {
      const s = ctx.cfg.searches.themuse;
      const out = new Map<string, RawJob>();
      const params = new URLSearchParams();
      for (const c of s.categories) params.append("category", c);
      for (const l of s.levels) params.append("level", l);
      for (const l of s.locations) params.append("location", l);
      for (let page = 0; page < s.pages; page++) {
        params.set("page", String(page));
        const data = await getJson<{ results?: MuseJob[]; page_count?: number }>(`https://www.themuse.com/api/public/jobs?${params}`, { signal: ctx.signal });
        for (const j of parseMuse(data)) out.set(j.sourceId, j);
        if (page + 1 >= (data.page_count ?? 0)) break;
      }
      return [...out.values()];
    },
  };
}

// ---------------------------------------------------------------- Remotive
interface RemotiveJob {
  id: number;
  url: string;
  title: string;
  company_name: string;
  publication_date?: string;
  candidate_required_location?: string;
  salary?: string;
  description?: string;
}

export function parseRemotive(data: { jobs?: RemotiveJob[] }): RawJob[] {
  return (data.jobs ?? []).map((j) => {
    const pay = parsePay(j.salary);
    const where = j.candidate_required_location?.trim() || "Anywhere";
    return {
      source: "remotive",
      sourceId: String(j.id),
      company: j.company_name.trim(),
      title: j.title.trim(),
      locations: [`Remote (${where})`],
      remote: true,
      url: j.url,
      postedAt: toMs(j.publication_date),
      description: htmlToText(j.description),
      salaryMin: pay.min,
      salaryMax: pay.max,
      salaryText: j.salary?.trim() || null,
    };
  });
}

export function remotiveSource(): Source {
  return {
    key: "remotive",
    label: "Remotive",
    source: "remotive",
    complete: false,
    list: async (ctx) => parseRemotive(await getJson("https://remotive.com/api/remote-jobs", { signal: ctx.signal })),
  };
}

// ---------------------------------------------------------------- Himalayas
interface HimalayasJob {
  title: string;
  companyName?: string;
  guid?: string;
  applicationLink?: string;
  pubDate?: number | string;
  minSalary?: number | null;
  maxSalary?: number | null;
  currency?: string;
  locationRestrictions?: (string | { name?: string })[];
  description?: string;
  excerpt?: string;
}

export function parseHimalayas(data: { jobs?: HimalayasJob[] }): RawJob[] {
  return (data.jobs ?? [])
    .filter((j) => j.title && (j.applicationLink || j.guid))
    .map((j) => {
      const restr = (j.locationRestrictions ?? []).map((r) => (typeof r === "string" ? r : (r.name ?? ""))).filter(Boolean);
      const usd = (j.currency ?? "USD").toUpperCase() === "USD";
      return {
        source: "himalayas",
        sourceId: j.guid ?? j.applicationLink!,
        company: (j.companyName ?? "").trim() || "Unknown company",
        title: j.title.trim(),
        locations: [`Remote (${restr.length ? restr.join(", ") : "Anywhere"})`],
        remote: true,
        url: j.applicationLink ?? j.guid!,
        postedAt: toMs(j.pubDate),
        description: htmlToText(j.description) || j.excerpt || "",
        salaryMin: usd ? (j.minSalary ?? null) : null,
        salaryMax: usd ? (j.maxSalary ?? null) : null,
      };
    });
}

export function himalayasSource(): Source {
  return {
    key: "himalayas",
    label: "Himalayas",
    source: "himalayas",
    complete: false,
    list: async (ctx) => {
      const s = ctx.cfg.searches.himalayas;
      const out = new Map<string, RawJob>();
      for (const q of s.queries) {
        for (let page = 1; page <= s.pages; page++) {
          const params = new URLSearchParams({ q, country: "US", seniority: s.seniority, sort: "recent", page: String(page) });
          const data = await getJson<{ jobs?: HimalayasJob[] }>(`https://himalayas.app/jobs/api/search?${params}`, { signal: ctx.signal });
          for (const j of parseHimalayas(data)) out.set(j.sourceId, j);
          if (!data.jobs?.length) break;
        }
      }
      return [...out.values()];
    },
  };
}

// ---------------------------------------------------------------- Adzuna
interface AdzunaJob {
  id: string;
  title: string;
  description?: string;
  created?: string;
  redirect_url: string;
  location?: { display_name?: string; area?: string[] };
  company?: { display_name?: string };
  salary_min?: number;
  salary_max?: number;
  salary_is_predicted?: string | number;
}

export function parseAdzuna(data: { results?: AdzunaJob[] }): RawJob[] {
  return (data.results ?? []).map((j) => {
    const area = j.location?.area ?? [];
    // area is [country, state, county, city]; "Irvine, Orange County, California"
    const loc = [j.location?.display_name, area.length >= 2 ? area[1] : ""].filter(Boolean).join(", ");
    const predicted = String(j.salary_is_predicted ?? "0") === "1";
    return {
      source: "adzuna",
      sourceId: String(j.id),
      company: j.company?.display_name?.trim() || "Unknown company",
      title: htmlToText(j.title),
      locations: [loc],
      url: j.redirect_url,
      postedAt: toMs(j.created),
      description: htmlToText(j.description),
      salaryMin: !predicted && j.salary_min ? Math.round(j.salary_min) : null,
      salaryMax: !predicted && j.salary_max ? Math.round(j.salary_max) : null,
      salaryEstimated: predicted,
    };
  });
}

export function adzunaSource(appId: string, appKey: string): Source {
  return {
    key: "adzuna",
    label: "Adzuna",
    source: "adzuna",
    complete: false,
    list: async (ctx) => {
      const s = ctx.cfg.searches.adzuna;
      const out = new Map<string, RawJob>();
      for (const [where, km] of s.where) {
        for (const what of s.what) {
          const q = new URLSearchParams({
            app_id: appId,
            app_key: appKey,
            what,
            where,
            distance: String(km),
            max_days_old: String(s.max_days_old),
            results_per_page: "50",
            "content-type": "application/json",
          });
          const data = await getJson<{ results?: AdzunaJob[] }>(`https://api.adzuna.com/v1/api/jobs/us/search/1?${q}`, { signal: ctx.signal });
          for (const j of parseAdzuna(data)) out.set(j.sourceId, j);
        }
      }
      return [...out.values()];
    },
  };
}
