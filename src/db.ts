/**
 * SQLite store (node:sqlite, built into Node -- no native add-on to compile).
 *
 * jobs  one row per listing that passed the hard filters (role, location,
 *       pay floor), with its score and why, and everything you did with it:
 *       status, thumbs up/down, reasons, notes. Rows are never deleted by a
 *       scan; a listing that disappears from its board gets closed_at.
 * runs  one row per scan: what was fetched, matched and new, and errors.
 * meta  small key/value state.
 */

import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { dedupeKey } from "./search/text.js";

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;

CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS jobs (
  id           TEXT PRIMARY KEY,          -- source:sourceId, or manual:slug
  source       TEXT NOT NULL,             -- greenhouse, lever, workday, themuse, manual, ...
  source_id    TEXT NOT NULL,
  company      TEXT NOT NULL,
  title        TEXT NOT NULL,
  location     TEXT NOT NULL,             -- as shown on the listing
  region       TEXT NOT NULL,             -- a region key from config, or remote
  url          TEXT NOT NULL,
  posted_at    INTEGER,                   -- unix ms, when the board says
  first_seen   INTEGER NOT NULL,
  last_seen    INTEGER NOT NULL,
  closed_at    INTEGER,                   -- gone from its board
  salary_min   INTEGER,
  salary_max   INTEGER,
  salary_text  TEXT,
  description  TEXT NOT NULL DEFAULT '',
  score        INTEGER NOT NULL,
  breakdown    TEXT NOT NULL DEFAULT '[]', -- [[label, points], ...]
  dedupe_key   TEXT NOT NULL,             -- company|title|region, to merge boards
  status       TEXT NOT NULL DEFAULT 'new',
  status_at    INTEGER,
  rating       INTEGER,                   -- 1 make docs, -1 not for me
  reasons      TEXT NOT NULL DEFAULT '[]',
  notes        TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS jobs_status ON jobs(status, score);
CREATE INDEX IF NOT EXISTS jobs_dedupe ON jobs(dedupe_key);
CREATE INDEX IF NOT EXISTS jobs_seen ON jobs(last_seen);

CREATE TABLE IF NOT EXISTS runs (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  started_at  INTEGER NOT NULL,
  finished_at INTEGER,
  trigger     TEXT NOT NULL,              -- daily, manual
  fetched     INTEGER NOT NULL DEFAULT 0, -- listings looked at
  matched     INTEGER NOT NULL DEFAULT 0, -- passed the hard filters
  new_jobs    INTEGER NOT NULL DEFAULT 0,
  closed      INTEGER NOT NULL DEFAULT 0,
  errors      TEXT NOT NULL DEFAULT '[]'  -- [{source, company, error}]
);

-- Change requests the person leaves on a document in the review viewer, for Claude.
CREATE TABLE IF NOT EXISTS notes (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  folder      TEXT NOT NULL,              -- applications/<folder>
  doc         TEXT NOT NULL,              -- resume, letter
  quote       TEXT NOT NULL,              -- the selected text
  prefix      TEXT NOT NULL DEFAULT '',   -- text just before it, to find the right spot
  comment     TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'open', -- open, done, declined
  reply       TEXT NOT NULL DEFAULT '',   -- what Claude changed, or why not
  created_at  INTEGER NOT NULL,
  resolved_at INTEGER
);
CREATE INDEX IF NOT EXISTS notes_folder ON notes(folder, status);

-- Devices that turned on alerts in the installed app (Web Push, src/push.ts).
CREATE TABLE IF NOT EXISTS push_subscriptions (
  endpoint    TEXT PRIMARY KEY,
  p256dh      TEXT NOT NULL,
  auth        TEXT NOT NULL,
  user_agent  TEXT NOT NULL DEFAULT '',
  created_at  INTEGER NOT NULL
);
`;

export const STATUSES = ["new", "tailor", "ready", "applied", "interview", "offer", "rejected", "passed", "archived"] as const;
export type Status = (typeof STATUSES)[number];

export interface JobRow {
  id: string;
  source: string;
  source_id: string;
  company: string;
  title: string;
  location: string;
  region: string;
  url: string;
  posted_at: number | null;
  first_seen: number;
  last_seen: number;
  closed_at: number | null;
  salary_min: number | null;
  salary_max: number | null;
  salary_text: string | null;
  description: string;
  score: number;
  breakdown: string;
  dedupe_key: string;
  status: Status;
  status_at: number | null;
  rating: number | null;
  reasons: string;
  notes: string;
}

/** What a scan hands to upsertJob. */
export interface JobInput {
  id: string;
  source: string;
  source_id: string;
  company: string;
  title: string;
  location: string;
  region: string;
  url: string;
  posted_at: number | null;
  salary_min: number | null;
  salary_max: number | null;
  salary_text: string | null;
  description: string;
  score: number;
  breakdown: [string, number][];
  dedupe_key: string;
}

export type Db = DatabaseSync;

export function openDb(path: string): Db {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(SCHEMA);
  // There's no Saved stage any more: anything you wanted goes on to get its docs.
  db.exec("UPDATE jobs SET status = 'tailor' WHERE status = 'saved'");
  return db;
}

export function getMeta(db: Db, key: string): string | null {
  const row = db.prepare("SELECT value FROM meta WHERE key = ?").get(key) as { value: string } | undefined;
  return row?.value ?? null;
}

export function setMeta(db: Db, key: string, value: string): void {
  db.prepare("INSERT INTO meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
}

/**
 * Insert a new listing or refresh one we already have. Returns "new",
 * "updated" or "duplicate" (the same job already came in from another board).
 * Your status, rating, reasons and notes are never touched here.
 */
export function upsertJob(db: Db, j: JobInput, now = Date.now()): "new" | "updated" | "duplicate" {
  const existing = db.prepare("SELECT id FROM jobs WHERE id = ?").get(j.id) as { id: string } | undefined;
  if (existing) {
    db.prepare(
      `UPDATE jobs SET company=?, title=?, location=?, region=?, url=?, posted_at=COALESCE(?, posted_at), last_seen=?, closed_at=NULL,
         salary_min=?, salary_max=?, salary_text=?, description=CASE WHEN ? <> '' THEN ? ELSE description END, score=?, breakdown=?, dedupe_key=?
       WHERE id=?`,
    ).run(
      j.company, j.title, j.location, j.region, j.url, j.posted_at, now,
      j.salary_min, j.salary_max, j.salary_text, j.description, j.description, j.score, JSON.stringify(j.breakdown), j.dedupe_key, j.id,
    );
    return "updated";
  }
  const twin = db.prepare("SELECT id, status FROM jobs WHERE dedupe_key = ? AND closed_at IS NULL").get(j.dedupe_key) as { id: string; status: string } | undefined;
  // A job added by hand from a board the scan couldn't read, now that the board is read:
  // the scanned listing takes its place, so it closes when the posting does. Only while it's
  // still untouched in New; one you've acted on keeps its id (application folders point at it).
  if (twin && twin.id.startsWith("found:") && j.source !== "found" && twin.status === "new") {
    db.prepare("UPDATE jobs SET id = ?, source = ?, source_id = ? WHERE id = ?").run(j.id, j.source, j.source_id, twin.id);
    return upsertJob(db, j, now) === "updated" ? "updated" : "new";
  }
  if (twin) {
    db.prepare("UPDATE jobs SET last_seen = ? WHERE id = ?").run(now, twin.id);
    return "duplicate";
  }
  db.prepare(
    `INSERT INTO jobs(id, source, source_id, company, title, location, region, url, posted_at, first_seen, last_seen,
       salary_min, salary_max, salary_text, description, score, breakdown, dedupe_key)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    j.id, j.source, j.source_id, j.company, j.title, j.location, j.region, j.url, j.posted_at, now, now,
    j.salary_min, j.salary_max, j.salary_text, j.description, j.score, JSON.stringify(j.breakdown), j.dedupe_key,
  );
  return "new";
}

/**
 * After a board was read in full, any of its open listings we did not see
 * this time have closed. Only for boards that list everything (company ATS
 * feeds), never for search APIs that return a slice.
 */
export function closeMissing(db: Db, source: string, company: string, seenIds: Set<string>, now = Date.now()): number {
  const open = db.prepare("SELECT id FROM jobs WHERE source = ? AND company = ? AND closed_at IS NULL").all(source, company) as { id: string }[];
  let n = 0;
  for (const { id } of open) {
    if (!seenIds.has(id)) {
      db.prepare("UPDATE jobs SET closed_at = ? WHERE id = ?").run(now, id);
      n++;
    }
  }
  return n;
}

/** "ServiceNow, Inc." and "servicenow" are the same company. */
export function companyKey(name: string): string {
  return name
    .toLowerCase()
    .replace(/\(.*?\)/g, " ")
    .replace(/\b(inc|llc|ltd|corp|corporation|co|company|plc|gmbh)\b\.?/g, " ")
    .replace(/[^a-z0-9]+/g, "");
}

/** The 👎 reason that hides a company: every listing from it, now and in later scans. */
export const HIDE_COMPANY_REASON = "Company";

/** Companies you hid by giving one of their jobs 👎 with the "Company" reason. */
export function hiddenCompanies(db: Db): Set<string> {
  const rows = db.prepare("SELECT company, reasons FROM jobs WHERE rating = -1").all() as { company: string; reasons: string }[];
  return new Set(rows.filter((r) => (JSON.parse(r.reasons || "[]") as string[]).includes(HIDE_COMPANY_REASON)).map((r) => companyKey(r.company)));
}

/** Pass every open listing from a company that you haven't acted on; docs and applications are left alone. */
export function passCompany(db: Db, company: string, now = Date.now()): number {
  const key = companyKey(company);
  const rows = db.prepare("SELECT id, company FROM jobs WHERE closed_at IS NULL AND status = 'new'").all() as { id: string; company: string }[];
  const q = db.prepare("UPDATE jobs SET status = 'passed', status_at = ? WHERE id = ?");
  let n = 0;
  for (const r of rows) {
    if (companyKey(r.company) === key) {
      q.run(now, r.id);
      n++;
    }
  }
  return n;
}

/** Open listings you haven't applied to yet, from boards whose listings need a one-by-one check. */
export function openForRecheck(db: Db, sources: string[]): { id: string; source: string; source_id: string; url: string }[] {
  if (!sources.length) return [];
  const marks = sources.map(() => "?").join(",");
  return db
    .prepare(`SELECT id, source, source_id, url FROM jobs WHERE closed_at IS NULL AND status IN ('new','tailor','ready') AND source IN (${marks})`)
    .all(...sources) as { id: string; source: string; source_id: string; url: string }[];
}

/** Close specific listings, e.g. ones that no longer fit after a placement fix. */
export function closeJobs(db: Db, ids: string[], now = Date.now()): void {
  const q = db.prepare("UPDATE jobs SET closed_at = ? WHERE id = ? AND closed_at IS NULL");
  for (const id of ids) q.run(now, id);
}

/**
 * Postings that closed since `since` while waiting on docs or an application:
 * there's nothing left to send to, so they leave the pipeline for Closed. The
 * folder stays, and a job you reopen isn't archived again by a later scan.
 */
export function archiveClosedQueued(db: Db, since: number, now = Date.now()): number {
  return Number(db.prepare("UPDATE jobs SET status = 'archived', status_at = ? WHERE status IN ('tailor','ready') AND closed_at >= ?").run(now, since).changes);
}

/** Search-API listings not seen for this long are treated as closed. */
/**
 * Close listings of these sources not seen for a while. `skipBoards` are the
 * boards (job id prefixes such as "workday:disney/disneycareer") that failed to
 * load this scan: not seeing their jobs says nothing about whether they closed.
 */
export function closeStale(db: Db, sources: string[], olderThanMs: number, now = Date.now(), skipBoards: string[] = []): number {
  if (!sources.length) return 0;
  const skip = skipBoards.map(() => " AND substr(id, 1, length(?)) != ?").join("");
  const q = `UPDATE jobs SET closed_at = ? WHERE closed_at IS NULL AND source IN (${sources.map(() => "?").join(",")}) AND last_seen < ?${skip}`;
  return Number(db.prepare(q).run(now, ...sources, now - olderThanMs, ...skipBoards.flatMap((b) => [`${b}:`, `${b}:`])).changes);
}

export interface JobFilter {
  status?: string; // a status, "active" (everything not passed/archived/rejected) or "all"
  region?: string;
  minScore?: number;
  q?: string;
  includeClosed?: boolean;
  limit?: number;
  sort?: string; // a key of JOB_SORTS
}

/** Ways to order a job list. Jobs missing the value go last; ties go to the better fit. */
const JOB_SORTS: Record<string, string> = {
  score: "score DESC, first_seen DESC",
  posted: "COALESCE(posted_at, first_seen) DESC, score DESC",
  pay: "COALESCE(salary_max, salary_min) IS NULL, COALESCE(salary_max, salary_min) DESC, score DESC",
  location: "location = '', location COLLATE NOCASE, score DESC",
  company: "company COLLATE NOCASE, score DESC",
};

const LIST_COLUMNS =
  "id, source, company, title, location, region, url, posted_at, first_seen, last_seen, closed_at, salary_min, salary_max, salary_text, score, breakdown, status, status_at, rating, reasons, notes";

export function listJobs(db: Db, f: JobFilter = {}): Omit<JobRow, "description" | "dedupe_key" | "source_id">[] {
  const where: string[] = [];
  const args: (string | number)[] = [];
  const status = f.status ?? "active";
  // "active" is the Jobs page: anything you haven't decided on or applied to yet.
  // Applied and later live in the Pipeline.
  if (status === "active") where.push("status NOT IN ('passed','archived','rejected','applied','interview','offer')");
  // "pipeline" is everything you've acted on, whatever its score, so a low-scoring
  // job you're interviewing for is never crowded out by hundreds of new listings.
  else if (status === "pipeline") where.push("status NOT IN ('new','passed')");
  else if (status !== "all") {
    where.push("status = ?");
    args.push(status);
  }
  if (f.region) {
    where.push("region = ?");
    args.push(f.region);
  }
  if (f.minScore) {
    where.push("score >= ?");
    args.push(f.minScore);
  }
  if (f.q) {
    where.push("(title LIKE ? OR company LIKE ? OR location LIKE ?)");
    const like = `%${f.q}%`;
    args.push(like, like, like);
  }
  if (!f.includeClosed) where.push("(closed_at IS NULL OR status <> 'new')");
  const sql = `SELECT ${LIST_COLUMNS} FROM jobs ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY ${JOB_SORTS[f.sort ?? ""] ?? JOB_SORTS.score} LIMIT ?`;
  args.push(Math.min(f.limit ?? (status === "pipeline" ? 2000 : 500), 2000));
  return db.prepare(sql).all(...args) as unknown as Omit<JobRow, "description" | "dedupe_key" | "source_id">[];
}

export function getJob(db: Db, id: string): JobRow | null {
  return (db.prepare("SELECT * FROM jobs WHERE id = ?").get(id) as unknown as JobRow | undefined) ?? null;
}

export interface JobPatch {
  status?: Status;
  /** When the move really happened, if not now (a status brought up to date from email). */
  status_at?: number;
  rating?: number | null;
  reasons?: string[];
  notes?: string;
}

export function updateJob(db: Db, id: string, p: JobPatch, now = Date.now()): boolean {
  const sets: string[] = [];
  const args: (string | number | null)[] = [];
  if (p.status !== undefined) {
    sets.push("status = ?", "status_at = ?");
    args.push(p.status, p.status_at ?? now);
  }
  if (p.rating !== undefined) {
    sets.push("rating = ?");
    args.push(p.rating);
  }
  if (p.reasons !== undefined) {
    sets.push("reasons = ?");
    args.push(JSON.stringify(p.reasons));
  }
  if (p.notes !== undefined) {
    sets.push("notes = ?");
    args.push(p.notes);
  }
  if (!sets.length) return false;
  args.push(id);
  return Number(db.prepare(`UPDATE jobs SET ${sets.join(", ")} WHERE id = ?`).run(...args).changes) > 0;
}

/** Rescore a stored job (after tuning or new feedback). */
export function setScore(db: Db, id: string, score: number, breakdown: [string, number][]): void {
  db.prepare("UPDATE jobs SET score = ?, breakdown = ? WHERE id = ?").run(score, JSON.stringify(breakdown), id);
}

export function allForRescore(db: Db): JobRow[] {
  return db.prepare("SELECT * FROM jobs WHERE closed_at IS NULL OR status NOT IN ('new','passed','archived')").all() as unknown as JobRow[];
}

/** Your thumbs up/down, for learning and for Claude's tuning export. */
/** What the page shows about every job, for telling whether anything changed. Leaves out last_seen, which every scan touches. */
export function jobsFingerprint(db: Db): string {
  const rows = db.prepare("SELECT id, status, status_at, rating, reasons, closed_at, score, notes FROM jobs ORDER BY id").all();
  return JSON.stringify(rows);
}

export function ratedJobs(db: Db): Pick<JobRow, "id" | "company" | "title" | "region" | "rating" | "reasons" | "score" | "status">[] {
  return db.prepare("SELECT id, company, title, region, rating, reasons, score, status FROM jobs WHERE rating IS NOT NULL").all() as unknown as Pick<
    JobRow,
    "id" | "company" | "title" | "region" | "rating" | "reasons" | "score" | "status"
  >[];
}

export function counts(db: Db): Record<string, number> {
  const rows = db.prepare("SELECT status, COUNT(*) AS n FROM jobs WHERE closed_at IS NULL OR status <> 'new' GROUP BY status").all() as {
    status: string;
    n: number;
  }[];
  return Object.fromEntries(rows.map((r) => [r.status, Number(r.n)]));
}

export function insertManualJob(
  db: Db,
  j: { id: string; company: string; title: string; location: string; region: string; url: string; description?: string; status?: Status },
  now = Date.now(),
): void {
  db.prepare(
    `INSERT INTO jobs(id, source, source_id, company, title, location, region, url, first_seen, last_seen, description, score, breakdown, dedupe_key, status, status_at)
     VALUES(?, 'manual', ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, '[["Added by hand", 0]]', ?, ?, ?)
     ON CONFLICT(id) DO NOTHING`,
  ).run(
    j.id, j.id, j.company, j.title, j.location, j.region, j.url, now, now, j.description ?? "",
    dedupeKey(j.company, j.title, j.region), j.status ?? "ready", now,
  );
}

export function startRun(db: Db, trigger: string, now = Date.now()): number {
  return Number(db.prepare("INSERT INTO runs(started_at, trigger) VALUES(?, ?)").run(now, trigger).lastInsertRowid);
}

export function finishRun(
  db: Db,
  id: number,
  r: { fetched: number; matched: number; newJobs: number; closed: number; errors: { source: string; company: string; error: string }[] },
  now = Date.now(),
): void {
  db.prepare("UPDATE runs SET finished_at=?, fetched=?, matched=?, new_jobs=?, closed=?, errors=? WHERE id=?").run(
    now, r.fetched, r.matched, r.newJobs, r.closed, JSON.stringify(r.errors.slice(0, 200)), id,
  );
}

export function recentRuns(db: Db, limit = 20) {
  return db.prepare("SELECT * FROM runs ORDER BY id DESC LIMIT ?").all(limit);
}

// ---------------------------------------------------------------- review notes
export const NOTE_DOCS = ["resume", "letter"] as const;
export const NOTE_STATUSES = ["open", "done", "declined"] as const;

export interface NoteRow {
  id: number;
  folder: string;
  doc: string;
  quote: string;
  prefix: string;
  comment: string;
  status: string;
  reply: string;
  created_at: number;
  resolved_at: number | null;
}

export function listNotes(db: Db, f: { folder?: string; status?: string } = {}): NoteRow[] {
  const where: string[] = [];
  const args: string[] = [];
  if (f.folder) {
    where.push("folder = ?");
    args.push(f.folder);
  }
  if (f.status) {
    where.push("status = ?");
    args.push(f.status);
  }
  const sql = `SELECT * FROM notes ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY folder, doc, id`;
  return db.prepare(sql).all(...args) as unknown as NoteRow[];
}

export function addNote(db: Db, n: { folder: string; doc: string; quote: string; prefix: string; comment: string }, now = Date.now()): NoteRow {
  const id = Number(
    db.prepare("INSERT INTO notes(folder, doc, quote, prefix, comment, created_at) VALUES(?,?,?,?,?,?)").run(n.folder, n.doc, n.quote, n.prefix, n.comment, now).lastInsertRowid,
  );
  return db.prepare("SELECT * FROM notes WHERE id = ?").get(id) as unknown as NoteRow;
}

export function updateNote(db: Db, id: number, p: { status?: string; reply?: string; comment?: string }, now = Date.now()): NoteRow | null {
  const sets: string[] = [];
  const args: (string | number | null)[] = [];
  if (p.status !== undefined) {
    sets.push("status = ?", "resolved_at = ?");
    args.push(p.status, p.status === "open" ? null : now);
  }
  if (p.reply !== undefined) {
    sets.push("reply = ?");
    args.push(p.reply);
  }
  if (p.comment !== undefined) {
    sets.push("comment = ?");
    args.push(p.comment);
  }
  if (sets.length) db.prepare(`UPDATE notes SET ${sets.join(", ")} WHERE id = ?`).run(...args, id);
  return (db.prepare("SELECT * FROM notes WHERE id = ?").get(id) as unknown as NoteRow | undefined) ?? null;
}

export function deleteNote(db: Db, id: number): boolean {
  return Number(db.prepare("DELETE FROM notes WHERE id = ?").run(id).changes) > 0;
}

