/**
 * Application folders: job-data/applications/<folder>/, one per job you
 * apply to, holding its tailored resume and cover letter (made on the PC by
 * tools/tailor, see CLAUDE.md) and a meta.json that ties it to the listing:
 *
 *   { "jobId": "greenhouse:acme:4437783009",               // optional
 *     "company": "Acme", "title": "Brand Manager",
 *     "url": "https://...", "location": "Austin, TX", "region": "austin",
 *     "status": "ready" }                                   // optional
 *
 * With a jobId the folder attaches to that listing; without one (a job you
 * found yourself) the app adds the listing by hand. A listing waiting for its
 * documents becomes "ready" when a resume lands in the folder. Only a resume
 * newer than the job's last move counts, so moving a job back from Docs ready
 * sticks until its documents are rebuilt.
 */

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { getJob, insertManualJob, updateJob, STATUSES, type Db, type Status } from "./db.js";
import { getLogger } from "./log.js";

/** The file's clock and the app's can differ a little. */
const CLOCK_SLACK_MS = 2000;

const log = getLogger("apps");
const SHOWN = /\.(pdf|docx|txt|md)$/i;

export interface AppFolder {
  folder: string;
  jobId: string;
  files: { name: string; size: number; modified: number }[];
  /** Web-page copies of the documents, for the review viewer (made by tools/tailor/build.py). */
  views: { resume?: string; letter?: string };
  /** Changes whenever the documents are rebuilt; the viewer reloads when it does. */
  version: number;
}

interface Meta {
  jobId?: string;
  company?: string;
  title?: string;
  url?: string;
  location?: string;
  region?: string;
  status?: string;
  description?: string;
}

export function appsDir(dataDir: string): string {
  return join(dataDir, "applications");
}

/** Folder names are safe path segments; anything else is ignored. */
export function safeName(name: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/.test(name) && !name.includes("..");
}

export function scanApplications(db: Db, dataDir: string): Map<string, AppFolder> {
  const root = appsDir(dataDir);
  const out = new Map<string, AppFolder>();
  if (!existsSync(root)) return out;
  for (const folder of readdirSync(root).sort()) {
    if (!safeName(folder)) continue;
    const dir = join(root, folder);
    try {
      if (!statSync(dir).isDirectory()) continue;
      const metaPath = join(dir, "meta.json");
      if (!existsSync(metaPath)) continue;
      const meta = JSON.parse(readFileSync(metaPath, "utf8")) as Meta;
      const files = readdirSync(dir)
        .filter((f) => SHOWN.test(f) && safeName(f))
        .map((name) => {
          const st = statSync(join(dir, name));
          return { name, size: st.size, modified: st.mtimeMs };
        });
      let jobId = meta.jobId && getJob(db, meta.jobId) ? meta.jobId : null;
      if (!jobId) {
        if (!meta.company || !meta.title) continue;
        jobId = meta.jobId ?? `manual:${folder}`;
        const status = STATUSES.includes(meta.status as Status) ? (meta.status as Status) : "ready";
        insertManualJob(db, {
          id: jobId,
          company: meta.company,
          title: meta.title,
          location: meta.location ?? "",
          region: meta.region ?? "",
          url: meta.url ?? "",
          description: meta.description,
          status,
        });
      }
      const job = getJob(db, jobId);
      if (job && (job.status === "tailor" || job.status === "new")) {
        const newest = Math.max(0, ...files.filter((f) => /resume/i.test(f.name)).map((f) => f.modified));
        if (newest && newest >= (job.status_at ?? 0) - CLOCK_SLACK_MS) updateJob(db, jobId, { status: "ready" });
      }
      const all = readdirSync(dir);
      const html = all.filter((f) => /\.html$/i.test(f) && safeName(f));
      const views = {
        resume: html.find((f) => /resume/i.test(f)),
        letter: html.find((f) => /cover/i.test(f)),
      };
      const version = Math.max(0, ...[...files.map((f) => f.modified), ...html.map((f) => statSync(join(dir, f)).mtimeMs)]);
      out.set(jobId, { folder, jobId, files, views, version: Math.round(version) });
    } catch (err) {
      log.warn(`applications/${folder}: ${(err as Error).message}`);
    }
  }
  return out;
}

const TYPES: Record<string, string> = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  txt: "text/plain; charset=utf-8",
  md: "text/markdown; charset=utf-8",
};

/** A document from an application folder, or null if the path is not one. */
export function readAppFile(dataDir: string, folder: string, name: string): { body: Buffer; type: string } | null {
  if (!safeName(folder) || !safeName(name) || !SHOWN.test(name)) return null;
  const path = join(appsDir(dataDir), folder, name);
  if (!existsSync(path)) return null;
  const ext = name.split(".").pop()!.toLowerCase();
  return { body: readFileSync(path), type: TYPES[ext] ?? "application/octet-stream" };
}

/** A document's web-page copy, for the review viewer. */
export function readViewFile(dataDir: string, folder: string, name: string): Buffer | null {
  if (!safeName(folder) || !safeName(name) || !/\.html$/i.test(name)) return null;
  const path = join(appsDir(dataDir), folder, name);
  return existsSync(path) ? readFileSync(path) : null;
}

