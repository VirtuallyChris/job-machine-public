/**
 * One log: stdout (for `docker logs`) and a size-rotated file in the data
 * folder (job-data/app.log, shown under Settings -> Diagnostics).
 *
 * Every line is redacted before it is written anywhere: values registered at
 * startup (API keys entered in Settings) are replaced wherever they appear,
 * and patterns catch key-shaped query values (apikey=, app_key=, token=).
 */

import { appendFileSync, existsSync, mkdirSync, renameSync, statSync, readFileSync } from "node:fs";
import { dirname } from "node:path";

type Level = "debug" | "info" | "warn" | "error";
const ORDER: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };

const secrets = new Set<string>();
let filePath: string | null = null;
let minLevel: Level = "info";
const MAX_BYTES = 5 * 1024 * 1024;

const PATTERNS: [RegExp, string][] = [
  [/([?&](?:apikey|api_key|app_key|app_id|key|token)=)[^&\s"']+/gi, "$1[redacted]"],
  [/(Bearer\s+)[A-Za-z0-9._-]{8,}/g, "$1[redacted]"],
];

/** Register a value that must never appear in a log line. */
export function registerSecret(value: string | undefined | null): void {
  if (!value || value.length < 6) return;
  secrets.add(value);
  // A URL's path and query often carry the key on their own.
  try {
    const u = new URL(value);
    const tail = (u.pathname + u.search).replace(/^\/+/, "");
    if (tail.length >= 8) secrets.add(tail);
    for (const part of u.pathname.split("/")) if (part.length >= 16) secrets.add(part);
  } catch {
    /* not a URL */
  }
  if (/^(0x)?[0-9a-fA-F]{64}$/.test(value)) {
    secrets.add(value.replace(/^0x/, ""));
  }
}

export function redact(text: string): string {
  let out = text;
  for (const s of [...secrets].sort((a, b) => b.length - a.length)) {
    if (out.includes(s)) out = out.split(s).join("[redacted]");
  }
  for (const [re, rep] of PATTERNS) out = out.replace(re, rep);
  return out;
}

export function setupLogging(path: string, level: Level = "info"): void {
  filePath = path;
  minLevel = level;
  mkdirSync(dirname(path), { recursive: true });
}

function stringify(arg: unknown): string {
  if (arg instanceof Error) return arg.stack ?? `${arg.name}: ${arg.message}`;
  if (typeof arg === "string") return arg;
  try {
    return JSON.stringify(arg, (_k, v) => (typeof v === "bigint" ? v.toString() : v));
  } catch {
    return String(arg);
  }
}

function write(level: Level, scope: string, args: unknown[]): void {
  if (ORDER[level] < ORDER[minLevel]) return;
  const line = redact(`${new Date().toISOString()}  ${level.toUpperCase().padEnd(5)}  ${scope}  ${args.map(stringify).join(" ")}`);
  (level === "error" || level === "warn" ? process.stderr : process.stdout).write(line + "\n");
  if (!filePath) return;
  try {
    if (existsSync(filePath) && statSync(filePath).size > MAX_BYTES) renameSync(filePath, filePath + ".1");
    appendFileSync(filePath, line + "\n", { mode: 0o600 });
  } catch {
    /* a full disk must not stop the app */
  }
}

export interface Logger {
  debug(...a: unknown[]): void;
  info(...a: unknown[]): void;
  warn(...a: unknown[]): void;
  error(...a: unknown[]): void;
}

export function getLogger(scope: string): Logger {
  return {
    debug: (...a) => write("debug", scope, a),
    info: (...a) => write("info", scope, a),
    warn: (...a) => write("warn", scope, a),
    error: (...a) => write("error", scope, a),
  };
}

/** The last `limit` lines of the log file, for the diagnostics panel. */
export function readRecent(limit = 200): string[] {
  if (!filePath || !existsSync(filePath)) return [];
  try {
    const lines = readFileSync(filePath, "utf8").split("\n").filter(Boolean);
    return lines.slice(-limit).map(redact);
  } catch {
    return [];
  }
}
