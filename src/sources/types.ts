import type { Company, SearchConfig } from "../search/config.js";

/** One listing as a board gives it, before placement and scoring. */
export interface RawJob {
  source: string; // greenhouse, lever, ashby, smartrecruiters, workday, themuse, remotive, himalayas, adzuna
  sourceId: string;
  company: string;
  title: string;
  locations: string[];
  remote?: boolean;
  url: string;
  postedAt?: number | null; // unix ms
  description?: string; // plain text
  salaryMin?: number | null;
  salaryMax?: number | null;
  salaryText?: string | null;
  /** Pay from the board's own model (Adzuna), not to be trusted for the floor. */
  salaryEstimated?: boolean;
  /** List call had no description/locations; call detail() if the title passes. */
  needsDetail?: boolean;
  /** What detail() needs to find this listing (Workday's externalPath). */
  ref?: string;
}

export interface SourceContext {
  cfg: SearchConfig;
  /** Stop early (container shutting down). */
  signal?: AbortSignal;
}

export interface Source {
  /** Unique per board: "greenhouse:anduril", "themuse". */
  key: string;
  /** What the scan log shows: the company, or the search service. */
  label: string;
  source: string;
  /** Lists every open job, so jobs missing from a full read have closed. */
  complete: boolean;
  company?: Company;
  list(ctx: SourceContext): Promise<RawJob[]>;
  detail?(job: RawJob, ctx: SourceContext): Promise<Partial<RawJob>>;
}
