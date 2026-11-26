/**
 * Entry point: open the database, start the page, and run the daily scan.
 *
 * The full scan runs once a day at your chosen local hour (Settings), and once
 * shortly after the very first start so the list is not empty. Between those, a
 * quick scan re-reads the watchlist's own boards every hour (config
 * quick_scan) and strong new jobs are pushed to the phone (src/alerts.ts, src/push.ts).
 * "Scan now" on the page runs a full one any time. Application folders are re-linked to their
 * listings at startup and after every scan.
 */

import { join } from "node:path";
import { scanApplications } from "./applications.js";
import { getMeta, openDb, setMeta } from "./db.js";
import { getLogger, setupLogging } from "./log.js";
import { installAllowlist } from "./net/allowlist.js";
import { localDate, nextDailyAt, quickScanDue } from "./schedule.js";
import { loadSearchConfig } from "./search/config.js";
import { Scanner } from "./scan.js";
import { SettingsStore } from "./settings.js";
import { startWeb } from "./web/server.js";

async function main(): Promise<void> {
  const dataDir = process.env.DATA_DIR?.trim() || "./job-data";
  const srcDir = process.env.SRC_DIR?.trim() || process.cwd();
  process.env.SRC_DIR = srcDir;
  setupLogging(join(dataDir, "app.log"));
  const log = getLogger("main");
  const settings = new SettingsStore(dataDir);
  installAllowlist();

  const db = openDb(join(dataDir, "jobs.db"));
  const scanner = new Scanner(db, settings, () => scanApplications(db, dataDir));
  scanApplications(db, dataDir);
  const startedAt = Date.now();

  const due = () => {
    const p = settings.prefs();
    return nextDailyAt(p.scanHour, p.scanEnabled, getMeta(db, "last_daily_date"));
  };

  await startWeb(
    { db, settings, scanner, dataDir, srcDir, nextScanAt: due, startedAt },
    Number(process.env.PORT || 8790),
    process.env.HOST || "0.0.0.0",
  );

  const tick = async () => {
    if (scanner.progress.running) return;
    const at = due();
    if (at !== null && Date.now() >= at) {
      setMeta(db, "last_daily_date", localDate());
      await scanner.run("daily").catch((err) => log.error(`daily scan failed: ${(err as Error).message}`));
      return;
    }
    // Between daily scans: the watchlist's own boards every hour, so a new posting is found within the hour.
    let quick;
    try {
      quick = loadSearchConfig().config.quick_scan;
    } catch {
      return;
    }
    if (!quickScanDue(quick, settings.prefs().scanEnabled, scanner.lastScanAt ?? startedAt)) return;
    await scanner.run("quick").catch((err) => log.error(`quick scan failed: ${(err as Error).message}`));
  };
  setInterval(() => void tick(), 60_000);

  if (!getMeta(db, "first_scan_done")) {
    setTimeout(() => {
      setMeta(db, "first_scan_done", "1");
      if (scanner.progress.running) return; // "Scan now" got there first
      setMeta(db, "last_daily_date", localDate()); // counts as today's scan
      void scanner.run("first").catch((err) => log.error(`first scan failed: ${(err as Error).message}`));
    }, 30_000);
  }

  for (const sig of ["SIGTERM", "SIGINT"] as const) {
    process.on(sig, () => {
      log.info(`${sig}: stopping`);
      scanner.stop();
      setTimeout(() => process.exit(0), 500);
    });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
