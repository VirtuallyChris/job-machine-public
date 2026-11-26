/**
 * After a scan: ask each listing's own board whether it is still open.
 *
 * Boards the scan reads in full (Greenhouse, Lever, Ashby, SmartRecruiters)
 * already close what disappeared. Workday and PageUp are only searched by
 * keyword, and The Muse only by its newest pages, so a listing missing from
 * today's results may simply not have come up. For those, each unseen listing
 * is looked up by itself: Workday's job API, the PageUp job page, The Muse's
 * job API. A 404, or a page without the job, closes it. Anything else
 * (timeouts, maintenance) leaves it open for the next scan.
 *
 * Himalayas, Remotive and Adzuna have no per-job lookup (Himalayas blocks
 * direct requests), so they keep closing by age (closeStale).
 */

import type { Company } from "./search/config.js";
import { getJson, getText, HttpError } from "./sources/http.js";

export const RECHECK_SOURCES = ["workday", "pageup", "themuse"];

export type Liveness = "open" | "closed" | "unknown";

export interface RecheckRow {
  id: string;
  source: string;
  source_id: string;
  url: string;
}

/** A Workday job's public URL -> its job API URL, using the board in companies.json. */
export function workdayDetailUrl(url: string, companies: Company[]): string | null {
  let path: string;
  try {
    path = new URL(url).pathname;
  } catch {
    return null;
  }
  for (const c of companies) {
    if (c.ats !== "workday" || !c.host || !c.tenant || !c.site || !url.includes(c.host)) continue;
    const at = path.indexOf(`/${c.site}/job/`);
    if (at >= 0) return `https://${c.host}/wday/cxs/${c.tenant}/${c.site}${path.slice(at + c.site.length + 1)}`;
  }
  return null;
}

export async function liveness(row: RecheckRow, companies: Company[], signal?: AbortSignal): Promise<Liveness> {
  try {
    switch (row.source) {
      case "workday": {
        const api = workdayDetailUrl(row.url, companies);
        if (!api) return "unknown";
        const d = await getJson<{ jobPostingInfo?: unknown }>(api, { signal });
        return d.jobPostingInfo ? "open" : "closed";
      }
      case "pageup": {
        const html = await getText(row.url, { signal });
        return html.includes('id="job-details"') ? "open" : "closed";
      }
      case "themuse":
        await getJson(`https://www.themuse.com/api/public/jobs/${encodeURIComponent(row.source_id)}`, { signal });
        return "open";
      default:
        return "unknown";
    }
  } catch (err) {
    if (err instanceof HttpError && (err.status === 404 || err.status === 410)) return "closed";
    return "unknown";
  }
}
