/**
 * Outbound allowlist, enforced inside the process.
 *
 * The app only talks to job boards and the Web Push services: the company ATS APIs on the
 * watchlist (Greenhouse, Lever, Ashby, SmartRecruiters, Workday), The Muse,
 * Remotive, Himalayas, and Adzuna (only with your key). At startup the global
 * fetch is wrapped so any other host is refused before a connection is made.
 *
 * A guard against the app's own mistakes and its dependencies' surprises,
 * not a firewall: code that opened a raw socket would get around it.
 */

import { getLogger } from "../log.js";

const log = getLogger("net");

/** Exact hosts, and suffixes (".myworkdayjobs.com") that cover a family. */
export const DEFAULT_ALLOW = [
  "boards-api.greenhouse.io",
  "api.lever.co",
  "api.ashbyhq.com",
  "api.smartrecruiters.com",
  ".myworkdayjobs.com",
  ".myworkdaysite.com",
  "careers.pageuppeople.com",
  // Career sites (src/sources/careersites.ts): Lockheed Martin, Hilton Grand Vacations, Falcon's Beyond,
  // Puttshack, Brightline, Orlando Magic, L3Harris, Electronic Arts, Darden.
  ".eightfold.ai",
  "efuq.fa.us6.oraclecloud.com",
  "workforcenow.adp.com",
  "hbapi.hirebridge.com",
  "jobs.dayforcehcm.com",
  "recruiting.ultipro.com",
  "careers.l3harris.com",
  "www.disneycareers.com",
  "jobs.ea.com",
  "dardenrscjobs.recruiting.com",
  // Central Florida startups on smaller ATSs (same file).
  "recruiting.paylocity.com",
  ".breezy.hr",
  "careers.rivian.com",
  ".pinpointhq.com",
  "apply.workable.com",
  "ats.rippling.com",
  ".bamboohr.com",
  "jobs.jobvite.com",
  ".applytojob.com",
  "recruitingbypaycor.com",
  ".applicantpro.com",
  "www.themuse.com",
  "remotive.com",
  "himalayas.app",
  "api.adzuna.com",
  // Web Push (src/push.ts): the push services behind the phone's subscription.
  "web.push.apple.com",
  "fcm.googleapis.com",
  "updates.push.services.mozilla.com",
  ".notify.windows.com",
];

let rules: string[] = [];
let installed = false;

export function hostAllowed(url: string | URL, list: string[] = rules): boolean {
  let host: string;
  try {
    host = (typeof url === "string" ? new URL(url) : url).hostname.toLowerCase();
  } catch {
    return false;
  }
  return list.some((r) => (r.startsWith(".") ? host.endsWith(r) && host.length > r.length : host === r));
}

export class BlockedHostError extends Error {
  constructor(host: string) {
    super(`outbound connection to ${host} refused: not in the allowlist`);
    this.name = "BlockedHostError";
  }
}

export function installAllowlist(extra: string[] = []): void {
  rules = [...new Set([...DEFAULT_ALLOW, ...extra.map((h) => h.toLowerCase())])];
  if (installed) return;
  installed = true;
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" || input instanceof URL ? input : input.url;
    if (!hostAllowed(url)) {
      const host = (() => {
        try {
          return new URL(url).hostname;
        } catch {
          return String(url);
        }
      })();
      log.warn(`blocked fetch to ${host}`);
      throw new BlockedHostError(host);
    }
    return original(input, init);
  }) as typeof fetch;
}

/** The same check for code that doesn't go through fetch (node:https, in sources/http.ts). */
export function guardHost(url: string): void {
  if (!installed || hostAllowed(url)) return;
  const host = new URL(url).hostname;
  log.warn(`blocked request to ${host}`);
  throw new BlockedHostError(host);
}

export function allowedHosts(): string[] {
  return [...rules].sort();
}
