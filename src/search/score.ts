/**
 * The score: 0-100, built from plain parts so every job can show exactly why
 * it got its number. All weights come from config/search.json; the
 * "learned" part comes from your thumbs up/down (learn.ts).
 *
 * Hard filters drop a job before it is stored: a title on the exclude list,
 * no role term in the title, or listed pay that tops out below your floor.
 * Location is checked before scoring (location.ts).
 */

import type { SearchConfig, TermGroup } from "./config.js";
import type { Learned } from "./learn.js";
import { learnedPoints } from "./learn.js";
import { firstTerm, hasTerm } from "./text.js";

export interface ScoreInput {
  title: string;
  company: string;
  description: string;
  region: string; // region key or "remote"
  salaryMin: number | null;
  salaryMax: number | null;
  postedAt: number | null;
}

export interface ScoreResult {
  excluded: string | null;
  score: number;
  breakdown: [string, number][];
}

const DAY = 86_400_000;

function matchGroup(text: string, g: TermGroup): string | null {
  if (g.min_hits && g.min_hits > 1) {
    const hits = g.terms.filter((term) => hasTerm(text, term));
    return hits.length >= g.min_hits ? hits.slice(0, 3).join(", ") : null;
  }
  const hit = firstTerm(text, g.terms);
  if (!hit) return null;
  if (g.unless?.some((u) => hasTerm(text, u))) return null;
  return hit;
}

/** Title-only checks, cheap, run before fetching a listing's full text. */
export function titleExclusion(title: string, cfg: SearchConfig): string | null {
  const t = title.toLowerCase();
  // Phrases that contain an excluded word but are a fit ("creator program manager" has "program manager").
  const allowed = (cfg.title_exclude_allow ?? []).reduce((s, p) => s.split(p.toLowerCase()).join(" "), t);
  const banned = firstTerm(allowed, cfg.title_exclude);
  if (banned) return `title has "${banned}"`;
  if (!cfg.roles.some((g) => matchGroup(t, g))) return "no marketing/social/brand/content term in the title";
  return null;
}

export function scoreJob(job: ScoreInput, cfg: SearchConfig, opts: { salaryFloor: number; learned?: Learned; now?: number }): ScoreResult {
  const title = job.title.toLowerCase();
  const excluded = titleExclusion(job.title, cfg);
  if (excluded) return { excluded, score: 0, breakdown: [] };

  const unpaid = firstTerm((job.description ?? "").toLowerCase(), cfg.description_exclude ?? []);
  if (unpaid) return { excluded: `posting says "${unpaid}"`, score: 0, breakdown: [] };

  if (opts.salaryFloor > 0 && job.salaryMax !== null && job.salaryMax < opts.salaryFloor) {
    return { excluded: `pay tops out at $${Math.round(job.salaryMax / 1000)}K`, score: 0, breakdown: [] };
  }

  const parts: [string, number][] = [];
  const best = (groups: TermGroup[]) => {
    let top: { g: TermGroup; hit: string } | null = null;
    for (const g of groups) {
      const hit = matchGroup(title, g);
      if (hit && (!top || g.points > top.g.points)) top = { g, hit };
    }
    return top;
  };

  const role = best(cfg.roles)!;
  parts.push([`Role: ${role.g.label}`, role.g.points]);

  const level = best(cfg.seniority);
  parts.push(level ? [`Level: ${level.g.label}`, level.g.points] : ["Level: not stated in title", 0]);

  for (const g of cfg.title_penalties) {
    const hit = matchGroup(title, g);
    if (hit) parts.push([`${g.label} ("${hit}")`, g.points]);
  }

  if (job.region === "remote") parts.push(["Remote (US)", cfg.location_points.remote]);
  else parts.push([`Local: ${cfg.regions[job.region]?.label ?? job.region}`, cfg.regions[job.region]?.points ?? cfg.location_points.local]);

  const text = `${job.title}\n${job.company}\n${job.description}`.toLowerCase();
  let kw = 0;
  for (const g of cfg.keywords) {
    if (kw >= cfg.keyword_cap) break;
    const hit = matchGroup(text, g);
    if (!hit) continue;
    const pts = Math.min(g.points, cfg.keyword_cap - kw);
    kw += pts;
    parts.push([`${g.label} ("${hit}")`, pts]);
  }
  for (const g of cfg.negative_keywords) {
    const hit = matchGroup(text, g);
    if (hit) parts.push([`${g.label} ("${hit}")`, g.points]);
  }
  // Company names run words together ("AdventHealth"), so these match anywhere in the name.
  const company = job.company.toLowerCase();
  for (const g of cfg.company_penalties ?? []) {
    const hit = g.terms.find((term) => company.includes(term.toLowerCase()));
    if (hit) parts.push([`${g.label} ("${hit}" in the company name)`, g.points]);
  }

  // Dream companies: the industries you want most, by company name, so a
  // robotics or space company outranks a listing that merely mentions "AI".
  // A "stack" group (startups) adds on top of the industry boost instead of competing with it.
  let boost: { g: TermGroup; hit: string } | null = null;
  for (const g of cfg.company_boosts ?? []) {
    if (g.unless?.some((u) => hasTerm(company, u))) continue;
    const hit = firstTerm(company, g.terms);
    if (!hit) continue;
    if (g.stack) parts.push([`${g.label} (${job.company})`, g.points]);
    else if (!boost || g.points > boost.g.points) boost = { g, hit };
  }
  if (boost) parts.push([`${boost.g.label} (${job.company})`, boost.g.points]);

  if (job.salaryMax !== null && job.salaryMax >= cfg.salary.bonus_above) {
    parts.push([`Pay up to $${Math.round(job.salaryMax / 1000)}K`, cfg.salary.bonus]);
  }

  if (job.postedAt) {
    const age = ((opts.now ?? Date.now()) - job.postedAt) / DAY;
    if (age <= 3) parts.push(["Posted in the last 3 days", cfg.freshness.within_3_days]);
    else if (age <= 14) parts.push(["Posted in the last 2 weeks", cfg.freshness.within_14_days]);
    else if (age > 45) parts.push(["Posted over 45 days ago", cfg.freshness.older_than_45_days]);
  }

  if (opts.learned) parts.push(...learnedPoints(job, opts.learned));

  const total = parts.reduce((s, [, p]) => s + p, 0);
  return { excluded: null, score: Math.max(0, Math.min(100, Math.round(total))), breakdown: parts };
}
