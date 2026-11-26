/**
 * Polite HTTP for the job boards: a clear User-Agent, a timeout, retries on
 * rate limits (two, waiting longer each time) and server errors (one), honouring
 * Retry-After, and a small gap between calls to the same host (a longer one
 * shared by all Workday boards).
 */

import https from "node:https";
import { BlockedHostError, guardHost } from "../net/allowlist.js";

const UA = "JobMachine/0.1 (self-hosted personal job search; one request at a time)";
const lastCall = new Map<string, number>();
const GAP_MS = 350;

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(t);
      reject(new Error("aborted"));
    });
  });

export class HttpError extends Error {
  constructor(
    readonly status: number,
    url: string,
    body: string,
  ) {
    super(`HTTP ${status} from ${new URL(url).host}${body ? `: ${body.slice(0, 160)}` : ""}`);
    this.name = "HttpError";
  }
}

/**
 * Which queue a request waits in, and how long apart. Every company's Workday
 * board sits on Workday's shared servers, which since Nov 2026 answer 429 to an
 * address that calls them several times a second, so they share one slower queue.
 */
export function paceKey(host: string): { key: string; gapMs: number } {
  if (/(^|\.)myworkday(jobs|site)\.com$/i.test(host)) return { key: "workday", gapMs: WORKDAY_GAP_MS };
  return { key: host, gapMs: GAP_MS };
}
const WORKDAY_GAP_MS = 1500;

async function pace(url: string, signal?: AbortSignal) {
  const { key, gapMs } = paceKey(new URL(url).host);
  // Claim the slot before sleeping, so parallel callers line up instead of all waking at once.
  const at = Math.max(Date.now(), (lastCall.get(key) ?? 0) + gapMs);
  lastCall.set(key, at);
  if (at > Date.now()) await sleep(at - Date.now(), signal);
}

/** How long to wait before retry number `attempt` (0-based) after a 429 or a server error. */
export function retryDelayMs(status: number, attempt: number, retryAfter: string | null): number | null {
  const tries = status === 429 ? RATE_LIMIT_WAITS_MS : [5000];
  if (attempt >= tries.length) return null;
  const after = Number(retryAfter);
  return Number.isFinite(after) && after > 0 ? Math.min(after, 60) * 1000 : tries[attempt]!;
}
const RATE_LIMIT_WAITS_MS = [10_000, 30_000];

type RequestOpts = { method?: "GET" | "POST"; body?: unknown; signal?: AbortSignal; timeoutMs?: number; headers?: Record<string, string> };

export async function getJson<T>(url: string, opts: RequestOpts = {}): Promise<T> {
  return parseJson<T>(url, await request(url, opts, "application/json"));
}

function parseJson<T>(url: string, text: string): T {
  try {
    return JSON.parse(text) as T;
  } catch {
    // Workday answers with a maintenance web page some nights; that is not data.
    throw new Error(`${new URL(url).host} sent a web page instead of job data (usually scheduled maintenance; it retries next scan)`);
  }
}

/** JSON plus the cookies the reply set, for a board that hands out an anonymous token first (Dayforce). */
export async function getJsonWithCookies<T>(url: string, opts: RequestOpts = {}): Promise<{ data: T; cookies: string }> {
  let cookies = "";
  const text = await request(url, opts, "application/json", (res) => {
    cookies = res.headers.getSetCookie().map((c) => c.split(";")[0]!).join("; ");
  });
  return { data: parseJson<T>(url, text), cookies };
}

/** A board that only has web pages (PageUp): the HTML, for the parser to read. */
export async function getText(url: string, opts: RequestOpts = {}): Promise<string> {
  return request(url, opts, "text/html");
}

interface Reply {
  status: number;
  ok: boolean;
  retryAfter: string | null;
  text: () => Promise<string>;
  res?: Response; // fetch only, for callers that read its cookies
}

async function viaFetch(url: string, method: string, headers: Record<string, string>, body: string | undefined, signal: AbortSignal): Promise<Reply> {
  const res = await fetch(url, { method, headers, body, signal });
  return { status: res.status, ok: res.ok, retryAfter: res.headers.get("retry-after"), text: () => res.text(), res };
}

/**
 * The same request through node:https. Since Nov 2026 the Cloudflare in front
 * of every Workday board answers Node's fetch with a 429 on every call, while a
 * plain HTTPS request with the same headers gets the data. fetch carries the
 * allowlist check (net/allowlist.ts), so this path makes it itself.
 */
function viaHttps(url: string, method: string, headers: Record<string, string>, body: string | undefined, signal: AbortSignal): Promise<Reply> {
  guardHost(url);
  return new Promise((resolve, reject) => {
    const req = https.request(url, { method, headers: body !== undefined ? { ...headers, "content-length": String(Buffer.byteLength(body)) } : headers, signal }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("error", reject);
      res.on("end", () => {
        const status = res.statusCode ?? 0;
        const text = Buffer.concat(chunks).toString("utf8");
        const after = res.headers["retry-after"];
        resolve({ status, ok: status >= 200 && status < 300, retryAfter: typeof after === "string" ? after : null, text: async () => text });
      });
    });
    req.on("error", reject);
    req.end(body);
  });
}

async function request(url: string, opts: RequestOpts, accept: string, seen?: (res: Response) => void): Promise<string> {
  const send = paceKey(new URL(url).host).key === "workday" ? viaHttps : viaFetch;
  for (let attempt = 0; ; attempt++) {
    await pace(url, opts.signal);
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), opts.timeoutMs ?? 25_000);
    opts.signal?.addEventListener("abort", () => ctl.abort());
    let res: Reply;
    try {
      const headers = {
        "user-agent": UA,
        accept,
        ...(opts.body !== undefined ? { "content-type": "application/json" } : {}),
        ...opts.headers,
      };
      res = await send(url, opts.method ?? "GET", headers, opts.body !== undefined ? JSON.stringify(opts.body) : undefined, ctl.signal);
    } catch (err) {
      clearTimeout(timer);
      if (err instanceof BlockedHostError) throw err;
      if (attempt === 0 && !opts.signal?.aborted) {
        await sleep(2000, opts.signal);
        continue;
      }
      throw err;
    }
    clearTimeout(timer);
    if (res.ok) {
      if (res.res) seen?.(res.res);
      return res.text();
    }
    const body = await res.text().catch(() => "");
    const wait = res.status === 429 || res.status >= 500 ? retryDelayMs(res.status, attempt, res.retryAfter) : null;
    if (wait !== null) {
      await sleep(wait, opts.signal);
      continue;
    }
    throw new HttpError(res.status, url, body.replace(/\s+/g, " "));
  }
}

/** Run tasks with at most `n` in flight. */
export async function pool<T, R>(items: T[], n: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let i = 0;
  const workers = Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++;
      out[idx] = await fn(items[idx]!);
    }
  });
  await Promise.all(workers);
  return out;
}

export function toMs(v: string | number | null | undefined): number | null {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v === "number") return v < 1e12 ? v * 1000 : v; // seconds or ms
  const t = Date.parse(v);
  return Number.isFinite(t) ? t : null;
}
