/**
 * The search and scoring configuration: config/search.json in the project
 * folder (mounted read-only at /src), re-read at every scan so tuning needs
 * no rebuild. If an edit breaks the file, the scan says so and keeps using
 * the last good copy it read.
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export interface TermGroup {
  label: string;
  terms: string[];
  points: number;
  unless?: string[];
  /** Count only when at least this many different terms appear (benefits text mentions "healthcare" once; a health company says it everywhere). */
  min_hits?: number;
  /** company_boosts only: add these points on top of the best other boost (the startup bonus). */
  stack?: boolean;
}

export interface Region {
  label: string;
  /** Shorter name for the area buttons ("South Bay"); the label is used when absent. */
  button?: string;
  state: string[];
  cities: string[];
  aliases: string[];
  /** Cities whose name is shared by many states: they count only with this region's state. */
  ambiguous?: string[];
  /** Location points for this region; defaults to location_points.local. */
  points?: number;
}

export interface SearchConfig {
  regions: Record<string, Region>;
  remote: { us_ok: string[]; not_us: string[] };
  location_points: { local: number; remote: number };
  roles: TermGroup[];
  seniority: TermGroup[];
  title_penalties: TermGroup[];
  title_exclude: string[];
  /** Phrases that contain an excluded word but are a fit: "creator program manager" gets past "program manager". */
  title_exclude_allow?: string[];
  /** Phrases in the posting that rule it out entirely ("unpaid", "volunteer position"). */
  description_exclude?: string[];
  keywords: TermGroup[];
  keyword_cap: number;
  negative_keywords: TermGroup[];
  /** Matched against the company name only ("AdventHealth", "Edwards Lifesciences"). */
  company_penalties?: TermGroup[];
  /** Dream companies, matched against the company name as whole words; only the best group counts. */
  company_boosts?: TermGroup[];
  salary: { bonus_above: number; bonus: number };
  freshness: { within_3_days: number; within_14_days: number; older_than_45_days: number };
  learning: { company_step: number; company_cap: number; token_step: number; token_cap: number };
  min_score: number;
  /** Listings older than this are skipped (search services return old posts). */
  max_age_days: number;
  /** Phone alerts for strong new jobs (src/alerts.ts). */
  alerts?: { min_score?: number; max_age_hours?: number; max_per_scan?: number };
  /** Between daily scans, re-read the watchlist boards every N minutes, between these local hours. */
  quick_scan?: { every_minutes?: number; from_hour?: number; to_hour?: number };
  searches: {
    workday_search_terms: string[];
    themuse: { categories: string[]; levels: string[]; locations: string[]; pages: number };
    himalayas: { queries: string[]; seniority: string; pages: number };
    adzuna: { what: string[]; where: [string, number][]; max_days_old: number };
  };
}

export interface Company {
  name: string;
  region: string;
  ats: "greenhouse" | "lever" | "ashby" | "pinpoint" | "smartrecruiters" | "workday" | "pageup" | "eightfold" | "oracle" | "adp" | "hirebridge" | "dayforce" | "ukg" | "radancy" | "avature" | "paradox" | "paylocity" | "breezy" | "jibe" | "workable" | "rippling" | "bamboohr" | "jobvite" | "jazzhr" | "paycor" | "applicantpro" | "unsupported";
  slug?: string;
  /** PageUp lists a bare city ("Orlando"); this state is added so it can be placed. */
  defaultState?: string;
  /** Where this company's bare "Los Angeles" / "LA" listings really are ("El Segundo, CA"), so South Bay startups that post a city-wide label still place. */
  laMeans?: string;
  host?: string;
  tenant?: string;
  site?: string;
  /** Workday: narrow a parent company's board to one brand. */
  appliedFacets?: Record<string, string[]>;
  careersUrl?: string;
  verified?: boolean;
  enabled?: boolean;
  notes?: string;
}

let lastGood: SearchConfig | null = null;

export function configDir(): string {
  return join(process.env.SRC_DIR?.trim() || process.cwd(), "config");
}

function mustHave(c: SearchConfig): void {
  for (const k of ["regions", "roles", "seniority", "title_penalties", "title_exclude", "keywords", "searches"] as const) {
    if (!c[k]) throw new Error(`search.json is missing "${k}"`);
  }
}

/** Read config/search.json. Throws only if there has never been a good copy. */
export function loadSearchConfig(dir = configDir()): { config: SearchConfig; warning: string | null } {
  const path = join(dir, "search.json");
  try {
    const c = JSON.parse(readFileSync(path, "utf8")) as SearchConfig;
    mustHave(c);
    lastGood = c;
    return { config: c, warning: null };
  } catch (err) {
    const warning = `config/search.json could not be used (${(err as Error).message})`;
    if (lastGood) return { config: lastGood, warning: `${warning}; using the last good copy` };
    throw new Error(warning);
  }
}

export function loadCompanies(dir = configDir()): { companies: Company[]; warning: string | null } {
  const path = join(dir, "companies.json");
  if (!existsSync(path)) return { companies: [], warning: "config/companies.json not found; only the search sources will run" };
  try {
    const list = JSON.parse(readFileSync(path, "utf8")) as Company[];
    if (!Array.isArray(list)) throw new Error("expected a list");
    return { companies: list.filter((c) => c && c.name && c.ats !== "unsupported" && c.enabled !== false), warning: null };
  } catch (err) {
    return { companies: [], warning: `config/companies.json could not be used (${(err as Error).message})` };
  }
}
