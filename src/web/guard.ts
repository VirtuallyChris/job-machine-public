/**
 * Who may reach the dashboard.
 *
 * LAN only: loopback, the RFC 1918 private ranges, IPv6 unique-local and
 * link-local, plus any CIDRs in DASHBOARD_ALLOW_CIDRS. The address checked
 * is the TCP peer, never an X-Forwarded-For header. A request that arrives
 * through Caddy (from the NAS itself) is "proxied" and needs a signed-in
 * session -- see session.ts.
 */

import { timingSafeEqual } from "node:crypto";

function ipv4ToInt(ip: string): number | null {
  const m = ip.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  if (parts.some((p) => p > 255)) return null;
  return ((parts[0]! << 24) >>> 0) + (parts[1]! << 16) + (parts[2]! << 8) + parts[3]!;
}

function inCidr4(ip: string, cidr: string): boolean {
  const [base, bitsStr] = cidr.split("/");
  const bits = Number(bitsStr ?? "32");
  const a = ipv4ToInt(ip);
  const b = ipv4ToInt(base ?? "");
  if (a === null || b === null || !(bits >= 0 && bits <= 32)) return false;
  const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
  return (a & mask) === (b & mask);
}

const PRIVATE_V4 = ["127.0.0.0/8", "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16"];

export function isLanAddress(raw: string, extraCidrs: string[] = []): boolean {
  let ip = (raw || "").trim().toLowerCase();
  if (!ip) return false;
  if (ip.startsWith("::ffff:")) ip = ip.slice(7);
  if (ip.includes(".")) return [...PRIVATE_V4, ...extraCidrs].some((c) => inCidr4(ip, c));
  if (ip === "::1") return true;
  if (/^f[cd][0-9a-f]{2}:/.test(ip)) return true; // fc00::/7 unique local
  if (/^fe[89ab][0-9a-f]:/.test(ip)) return true; // fe80::/10 link local
  return false;
}

export function tokenMatches(given: string | undefined, expected: string | undefined): boolean {
  if (!expected || !given) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** A state-changing request must come from this page: Origin host = Host. */
export function sameOrigin(origin: string | undefined, host: string | undefined): boolean {
  if (!origin) return true; // same-origin fetches from older browsers, curl on the LAN
  try {
    return new URL(origin).host === (host ?? "");
  } catch {
    return false;
  }
}
