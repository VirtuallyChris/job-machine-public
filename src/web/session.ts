/**
 * Sign-in for access through the reverse proxy (a Caddy site in front of 8790).
 *
 * Requests that arrive through Caddy carry X-Forwarded-For; those are
 * "remote" and need a session. Direct LAN requests do not (unchanged).
 *
 * The session cookie is `<expiry>.<hmac>`: an HMAC-SHA256, keyed with a
 * random secret kept in settings.json, over the expiry and a fingerprint of
 * the current password. Changing the password therefore signs every device
 * out. Nothing about the password itself is in the cookie.
 */

import { createHash, createHmac, timingSafeEqual } from "node:crypto";

export const SESSION_COOKIE = "jm_session";
export const SESSION_DAYS = 30;

export function passwordTag(secretMaterial: string): string {
  return createHash("sha256").update(secretMaterial).digest("hex").slice(0, 16);
}

function sign(secret: string, expiry: number, tag: string): string {
  return createHmac("sha256", secret).update(`${expiry}.${tag}`).digest("hex");
}

export function makeSession(secret: string, tag: string, now = Date.now()): string {
  const expiry = Math.floor(now / 1000) + SESSION_DAYS * 86_400;
  return `${expiry}.${sign(secret, expiry, tag)}`;
}

export function verifySession(value: string | undefined, secret: string, tag: string, now = Date.now()): boolean {
  if (!value) return false;
  const [expStr, mac] = value.split(".");
  const expiry = Number(expStr);
  if (!Number.isInteger(expiry) || !mac || expiry < Math.floor(now / 1000)) return false;
  const want = Buffer.from(sign(secret, expiry, tag), "hex");
  const got = Buffer.from(mac, "hex");
  return got.length === want.length && timingSafeEqual(got, want);
}

export function readCookie(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return decodeURIComponent(v.join("="));
  }
  return undefined;
}

export function sessionCookie(value: string, secure: boolean): string {
  return [
    `${SESSION_COOKIE}=${encodeURIComponent(value)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Strict",
    `Max-Age=${SESSION_DAYS * 86_400}`,
    secure ? "Secure" : "",
  ]
    .filter(Boolean)
    .join("; ");
}

export function clearSessionCookie(secure: boolean): string {
  return [`${SESSION_COOKIE}=`, "Path=/", "HttpOnly", "SameSite=Strict", "Max-Age=0", secure ? "Secure" : ""].filter(Boolean).join("; ");
}

/** Arrived through a reverse proxy (Caddy announces itself). */
export function isProxied(headers: Record<string, unknown>): boolean {
  return !!(headers["x-forwarded-for"] || headers["forwarded"] || headers["via"]);
}

/** What a remote visitor may reach without signing in. */
export function publicPath(method: string, url: string): boolean {
  const path = url.split("?")[0] ?? "";
  if (method === "POST") return path === "/api/login";
  return (
    ["/login", "/login.html", "/login.js", "/app.css", "/theme.js", "/manifest.webmanifest", "/sw.js", "/apple-touch-icon.png", "/apple-touch-icon-precomposed.png"].includes(path) ||
    path.startsWith("/icons/") ||
    path.startsWith("/fonts/")
  );
}
