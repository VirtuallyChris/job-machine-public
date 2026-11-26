/**
 * Learning from your thumbs up/down.
 *
 * Two small, capped adjustments, each shown in a job's breakdown:
 *  - company: companies you keep liking rise, ones you keep passing on sink;
 *  - title words: words from titles you liked ("social", "content") add a
 *    little, words from titles you passed on take a little away.
 * Steps and caps are in config/search.json ("learning"). Bigger changes --
 * new roles, keywords, weights -- are made in search.json itself; your
 * ratings and reasons are exported at /api/export for that.
 */

import type { SearchConfig } from "./config.js";

export interface Learned {
  company: Map<string, number>;
  tokens: Map<string, number>;
  cfg: SearchConfig["learning"];
}

export interface Rated {
  company: string;
  title: string;
  rating: number | null;
}

const STOP = new Set(["of", "and", "the", "for", "to", "a", "an", "in", "at", "on", "with", "&", "i", "ii", "iii", "sr", "jr", "us", "usa"]);

export function titleTokens(title: string): string[] {
  const words = title
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !STOP.has(w));
  return [...new Set(words)];
}

const companyKey = (c: string) => c.trim().toLowerCase();

export function buildLearned(rated: Rated[], cfg: SearchConfig["learning"]): Learned {
  const company = new Map<string, number>();
  const tokens = new Map<string, number>();
  for (const r of rated) {
    const v = r.rating === 1 ? 1 : r.rating === -1 ? -1 : 0;
    if (!v) continue;
    company.set(companyKey(r.company), (company.get(companyKey(r.company)) ?? 0) + v);
    for (const t of titleTokens(r.title)) tokens.set(t, (tokens.get(t) ?? 0) + v);
  }
  return { company, tokens, cfg };
}

const clamp = (n: number, cap: number) => Math.max(-cap, Math.min(cap, n));

export function learnedPoints(job: { company: string; title: string }, l: Learned): [string, number][] {
  const out: [string, number][] = [];
  const c = l.company.get(companyKey(job.company)) ?? 0;
  if (c) out.push([c > 0 ? `You liked jobs at ${job.company}` : `You passed on jobs at ${job.company}`, clamp(c * l.cfg.company_step, l.cfg.company_cap)]);
  let t = 0;
  const liked: string[] = [];
  const disliked: string[] = [];
  for (const tok of titleTokens(job.title)) {
    const n = l.tokens.get(tok) ?? 0;
    if (!n) continue;
    t += n * l.cfg.token_step;
    (n > 0 ? liked : disliked).push(tok);
  }
  t = clamp(t, l.cfg.token_cap);
  if (t) {
    const why = [liked.length ? `liked: ${liked.slice(0, 3).join(", ")}` : "", disliked.length ? `passed: ${disliked.slice(0, 3).join(", ")}` : ""]
      .filter(Boolean)
      .join("; ");
    out.push([`Title words you rated (${why})`, t]);
  }
  return out;
}
