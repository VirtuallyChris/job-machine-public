/**
 * Web Push to the installed app: the phone alerts for new jobs, and the
 * autopilot's "applied / needs you" summaries.
 *
 * The page asks the phone for permission and a subscription and hands it to
 * this server. To notify, the server encrypts a small message for that
 * subscription (RFC 8291, aes128gcm) and posts it to the push service behind
 * it (Apple's, Google's, Mozilla's), signed with this app's VAPID key
 * (RFC 8292). Done with node:crypto alone, so no new dependency. An iPhone
 * only offers this to an app added to the Home Screen and served over HTTPS.
 *
 * The VAPID key pair is made on first use and kept in settings.json.
 */

import { createCipheriv, createECDH, createHmac, createPrivateKey, generateKeyPairSync, randomBytes, sign, type JsonWebKey } from "node:crypto";
import type { Db } from "./db.js";
import { getLogger } from "./log.js";
import type { SettingsStore } from "./settings.js";

const log = getLogger("push");

/** Push services a subscription may point at; anything else is refused. */
export const PUSH_HOSTS = ["web.push.apple.com", "fcm.googleapis.com", "updates.push.services.mozilla.com", ".notify.windows.com"];

export function pushHostOk(endpoint: string): boolean {
  try {
    const u = new URL(endpoint);
    if (u.protocol !== "https:") return false;
    const h = u.hostname.toLowerCase();
    return PUSH_HOSTS.some((r) => (r.startsWith(".") ? h.endsWith(r) : h === r));
  } catch {
    return false;
  }
}

const b64u = (b: Buffer) => b.toString("base64url");
const unb64u = (s: string) => Buffer.from(s, "base64url");

export interface Subscription {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

export interface PushMessage {
  title: string;
  body: string;
  /** Opened when the notification is tapped, e.g. "/#job=<id>". */
  url?: string;
  /** Same tag replaces the earlier notification instead of stacking. */
  tag?: string;
}

// ---------------------------------------------------------------- keys

export interface Vapid {
  publicKey: string; // base64url, 65-byte uncompressed point: the page's applicationServerKey
  privateJwk: JsonWebKey;
}

export function makeVapid(): Vapid {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const pub = publicKey.export({ format: "jwk" });
  const raw = Buffer.concat([Buffer.from([4]), unb64u(pub.x!), unb64u(pub.y!)]);
  return { publicKey: b64u(raw), privateJwk: privateKey.export({ format: "jwk" }) };
}

export function vapidFor(settings: SettingsStore): Vapid {
  const st = settings.get();
  if (st.vapidPublicKey && st.vapidPrivateJwk) return { publicKey: st.vapidPublicKey, privateJwk: st.vapidPrivateJwk };
  const v = makeVapid();
  settings.update({ vapidPublicKey: v.publicKey, vapidPrivateJwk: v.privateJwk });
  return v;
}

/** The Authorization header for one push service. */
export function vapidAuth(endpoint: string, v: Vapid, subject: string, now = Date.now()): string {
  const aud = new URL(endpoint).origin;
  const header = b64u(Buffer.from(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const claims = b64u(Buffer.from(JSON.stringify({ aud, exp: Math.floor(now / 1000) + 12 * 3600, sub: subject })));
  const key = createPrivateKey({ key: v.privateJwk, format: "jwk" });
  const sig = sign("sha256", Buffer.from(`${header}.${claims}`), { key, dsaEncoding: "ieee-p1363" });
  return `vapid t=${header}.${claims}.${b64u(sig)}, k=${v.publicKey}`;
}

// ---------------------------------------------------------------- encryption (RFC 8291)

const hmac = (key: Buffer, data: Buffer) => createHmac("sha256", key).update(data).digest();

/** Encrypt one message for a subscription: the whole request body, aes128gcm. */
export function encrypt(sub: Subscription, plaintext: Buffer, salt = randomBytes(16), ephemeral?: ReturnType<typeof createECDH>): Buffer {
  if (!ephemeral) {
    ephemeral = createECDH("prime256v1");
    ephemeral.generateKeys();
  }
  const uaPublic = unb64u(sub.keys.p256dh);
  const authSecret = unb64u(sub.keys.auth);
  const asPublic = ephemeral.getPublicKey();
  const ecdhSecret = ephemeral.computeSecret(uaPublic);
  const prkKey = hmac(authSecret, ecdhSecret);
  const keyInfo = Buffer.concat([Buffer.from("WebPush: info\0"), uaPublic, asPublic, Buffer.from([1])]);
  const ikm = hmac(prkKey, keyInfo);
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.from("Content-Encoding: aes128gcm\0\x01", "binary")).subarray(0, 16);
  const nonce = hmac(prk, Buffer.from("Content-Encoding: nonce\0\x01", "binary")).subarray(0, 12);
  const cipher = createCipheriv("aes-128-gcm", cek, nonce);
  const body = Buffer.concat([cipher.update(Buffer.concat([plaintext, Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const rs = Buffer.alloc(4);
  rs.writeUInt32BE(4096);
  return Buffer.concat([salt, rs, Buffer.from([asPublic.length]), asPublic, body]);
}

// ---------------------------------------------------------------- store

export function addSubscription(db: Db, sub: Subscription, userAgent = "", now = Date.now()): void {
  db.prepare(
    `INSERT INTO push_subscriptions(endpoint, p256dh, auth, user_agent, created_at) VALUES(?, ?, ?, ?, ?)
     ON CONFLICT(endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth, user_agent = excluded.user_agent`,
  ).run(sub.endpoint, sub.keys.p256dh, sub.keys.auth, userAgent.slice(0, 300), now);
}

export function removeSubscription(db: Db, endpoint: string): void {
  db.prepare("DELETE FROM push_subscriptions WHERE endpoint = ?").run(endpoint);
}

export function subscriptions(db: Db): Subscription[] {
  const rows = db.prepare("SELECT endpoint, p256dh, auth FROM push_subscriptions").all() as { endpoint: string; p256dh: string; auth: string }[];
  return rows.map((r) => ({ endpoint: r.endpoint, keys: { p256dh: r.p256dh, auth: r.auth } }));
}

// ---------------------------------------------------------------- sending

/**
 * Who the push services can contact about this sender: the app's own address
 * (learned from the first device that subscribes, see /api/push/subscribe),
 * never a personal email.
 */
export function pushSubject(settings: SettingsStore): string {
  return settings.get().pushSubject || "https://localhost";
}

/** Send to every device. Gone subscriptions (404/410) are dropped. Returns how many took it. */
export async function pushAll(db: Db, settings: SettingsStore, msg: PushMessage): Promise<number> {
  const subs = subscriptions(db);
  if (!subs.length) return 0;
  const v = vapidFor(settings);
  const payload = Buffer.from(JSON.stringify(msg));
  let ok = 0;
  for (const sub of subs) {
    if (!pushHostOk(sub.endpoint)) {
      removeSubscription(db, sub.endpoint);
      continue;
    }
    try {
      const res = await fetch(sub.endpoint, {
        method: "POST",
        headers: {
          authorization: vapidAuth(sub.endpoint, v, pushSubject(settings)),
          "content-encoding": "aes128gcm",
          "content-type": "application/octet-stream",
          ttl: String(24 * 3600),
          urgency: "high",
        },
        body: encrypt(sub, payload),
        signal: AbortSignal.timeout(15_000),
      });
      if (res.status === 404 || res.status === 410) {
        removeSubscription(db, sub.endpoint);
        log.info("dropped a device whose push subscription has ended");
      } else if (!res.ok) {
        log.warn(`push to ${new URL(sub.endpoint).hostname} failed: HTTP ${res.status} ${(await res.text().catch(() => "")).slice(0, 200)}`);
      } else ok++;
    } catch (err) {
      log.warn(`push to ${new URL(sub.endpoint).hostname} failed: ${(err as Error).message}`);
    }
  }
  return ok;
}
