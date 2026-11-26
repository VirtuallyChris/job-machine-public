/**
 * Phone alerts for strong new jobs, so they can be 👍'd within the hour.
 *
 * After a scan, each job that is new to the database, scores at least
 * alerts.min_score and was posted recently is pushed to every device that
 * turned on alerts in the installed app (src/push.ts). Tapping one opens
 * that job in the app.
 */

import { getJob, type Db, type JobRow } from "./db.js";
import { getLogger } from "./log.js";
import { pushAll, type PushMessage } from "./push.js";
import type { SearchConfig } from "./search/config.js";
import type { SettingsStore } from "./settings.js";

const log = getLogger("alerts");

export const ALERT_DEFAULTS = { min_score: 85, max_age_hours: 48, max_per_scan: 5 } as const;

/** The new jobs worth a ping, best first. */
export function jobsToAlert(rows: JobRow[], cfg: Pick<SearchConfig, "alerts">, now = Date.now()): JobRow[] {
  const a = { ...ALERT_DEFAULTS, ...cfg.alerts };
  return rows
    .filter((j) => j.status === "new" && j.score >= a.min_score)
    .filter((j) => !j.posted_at || now - j.posted_at <= a.max_age_hours * 3_600_000)
    .sort((x, y) => y.score - x.score)
    .slice(0, a.max_per_scan);
}

export function alertMessage(j: JobRow): PushMessage {
  return {
    title: `New job: ${j.company}`,
    body: `${j.title} · ${j.location} · score ${j.score}`,
    url: `/#job=${encodeURIComponent(j.id)}`,
    tag: `job:${j.id}`,
  };
}

export async function sendAlerts(db: Db, settings: SettingsStore, ids: string[], cfg: SearchConfig): Promise<number> {
  if (!ids.length) return 0;
  const rows = ids.map((id) => getJob(db, id)).filter((j): j is JobRow => !!j);
  let sent = 0;
  for (const j of jobsToAlert(rows, cfg)) if ((await pushAll(db, settings, alertMessage(j))) > 0) sent++;
  if (sent) log.info(`sent ${sent} new-job alert${sent === 1 ? "" : "s"}`);
  return sent;
}
