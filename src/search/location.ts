/**
 * Where a job is: one of your regions (config/search.json "regions"), remote
 * within the US, or neither (dropped).
 *
 * A city counts only with its own state ("Oakland, CA" yes, "Oakland, MI" no).
 * A city with no state at all counts too, unless the region lists it under
 * "ambiguous" (names shared by many states, like "Orange" or "Melbourne").
 */

import type { SearchConfig } from "./config.js";
import { hasTerm } from "./text.js";

const STATE_ABBR = new Set("AL AK AZ AR CA CO CT DE FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY DC".split(" "));
const STATE_NAMES = ["alabama", "alaska", "arizona", "arkansas", "california", "colorado", "connecticut", "delaware", "florida", "georgia", "hawaii", "idaho", "illinois", "indiana", "iowa", "kansas", "kentucky", "louisiana", "maine", "maryland", "massachusetts", "michigan", "minnesota", "mississippi", "missouri", "montana", "nebraska", "nevada", "new hampshire", "new jersey", "new mexico", "new york", "north carolina", "north dakota", "ohio", "oklahoma", "oregon", "pennsylvania", "rhode island", "south carolina", "south dakota", "tennessee", "texas", "utah", "vermont", "virginia", "washington", "west virginia", "wisconsin", "wyoming"];

const REMOTE_RE = /\b(remote|anywhere|work from home|wfh|distributed|virtual|telecommute)\b/i;

/** States mentioned in a location string, as lowercase full names or abbreviations. */
export function statesIn(loc: string): Set<string> {
  const out = new Set<string>();
  for (const m of loc.matchAll(/(?:,|\s-\s|\()\s*([A-Z]{2})\b/g)) if (STATE_ABBR.has(m[1]!)) out.add(m[1]!.toLowerCase());
  const lower = loc.toLowerCase();
  for (const n of STATE_NAMES) if (hasTerm(lower, n)) out.add(n);
  // "Washington" alone is usually the state, but "Washington, DC" is not.
  return out;
}

export function regionOf(loc: string, cfg: SearchConfig): string | null {
  const lower = loc.toLowerCase();
  const states = statesIn(loc);
  for (const [key, r] of Object.entries(cfg.regions)) {
    if (r.aliases.some((a) => hasTerm(lower, a))) return key;
    const city = r.cities.find((c) => hasTerm(lower, c));
    if (!city) continue;
    const inState = r.state.some((s) => states.has(s));
    if (inState) return key;
    if (states.size === 0 && !(r.ambiguous ?? []).includes(city)) return key;
  }
  return null;
}

export function isRemote(loc: string): boolean {
  return REMOTE_RE.test(loc);
}

/** Remote, and open to someone in the US. */
export function remoteUsOk(loc: string, cfg: SearchConfig): boolean {
  const lower = loc.toLowerCase();
  const us = cfg.remote.us_ok.some((t) => hasTerm(lower, t)) || statesIn(loc).size > 0;
  if (us) return true;
  return !cfg.remote.not_us.some((t) => hasTerm(lower, t));
}

export interface Placement {
  region: string; // a region key, or "remote"
  label: string;
}

// "Work from the office at least 3 days per week", "this role is hybrid": the
// posting itself says it isn't remote, whatever the board's flag says.
const OFFICE_RES = [
  /\b(?:\d|two|three|four|five)\s+days?\s+(?:a|per|each)\s+week\b[^.\n]{0,80}\b(?:office|on-?site|in[- ]person)\b/i,
  /\b(?:office|on-?site|in[- ]person)\b[^.\n]{0,80}\b(?:\d|two|three|four|five)\s+days?\s+(?:a|per|each)\s+week\b/i,
  /\bthis (?:is an? |role is |position is )(?:hybrid|on-?site|in-office)\b/i,
  /\b(?:role|position) is not remote\b|\bnot a remote (?:role|position)\b/i,
];

export function officeRequired(description: string | undefined): boolean {
  return !!description && OFFICE_RES.some((re) => re.test(description));
}

/**
 * Best placement across a job's locations: a local region beats remote.
 * `remoteFlag` is the board's own remote marker, when it has one.
 */
export function place(locations: string[], remoteFlag: boolean | undefined, cfg: SearchConfig, includeRemote: boolean): Placement | null {
  const locs = locations.map((l) => l.trim()).filter(Boolean);
  for (const l of locs) {
    const r = regionOf(l, cfg);
    if (r) return { region: r, label: l };
  }
  if (!includeRemote) return null;
  const remoteLocs = locs.filter(isRemote);
  if (remoteLocs.length) {
    const ok = remoteLocs.find((l) => remoteUsOk(l, cfg));
    return ok ? { region: "remote", label: ok } : null;
  }
  if (remoteFlag) {
    const joined = locs.join(" / ");
    if (!joined || remoteUsOk(joined, cfg)) return { region: "remote", label: joined ? `Remote (${joined})` : "Remote" };
  }
  return null;
}
