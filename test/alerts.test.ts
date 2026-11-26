import { createDecipheriv, createECDH, createHmac, createPublicKey, randomBytes, verify } from "node:crypto";
import { describe, expect, it } from "vitest";
import { alertMessage, jobsToAlert } from "../src/alerts.js";
import { openDb, type JobRow } from "../src/db.js";
import { hostAllowed, installAllowlist } from "../src/net/allowlist.js";
import { addSubscription, encrypt, makeVapid, pushHostOk, removeSubscription, subscriptions, vapidAuth } from "../src/push.js";
import { quickScanDue } from "../src/schedule.js";

const NOW = new Date(2026, 10, 25, 10, 0, 0).getTime();
const row = (over: Partial<JobRow> = {}): JobRow =>
  ({
    id: "greenhouse:spacex:1",
    source: "greenhouse",
    source_id: "1",
    company: "SpaceX",
    title: "Communications Manager",
    location: "Hawthorne, CA",
    region: "southbay",
    url: "https://boards.greenhouse.io/spacex/jobs/1",
    posted_at: NOW - 3_600_000,
    first_seen: NOW,
    last_seen: NOW,
    closed_at: null,
    salary_min: null,
    salary_max: null,
    salary_text: null,
    description: "",
    score: 92,
    breakdown: "[]",
    dedupe_key: "k",
    status: "new",
    status_at: null,
    rating: null,
    reasons: "[]",
    notes: "",
    ...over,
  }) as JobRow;

describe("new-job alerts", () => {
  it("pings only strong, fresh, untouched jobs, best first", () => {
    const picked = jobsToAlert(
      [
        row({ id: "a", score: 88 }),
        row({ id: "weak", score: 70 }),
        row({ id: "old", score: 99, posted_at: NOW - 5 * 86_400_000 }),
        row({ id: "undated", score: 95, posted_at: null }),
        row({ id: "rated", score: 99, status: "passed" }),
      ],
      { alerts: { min_score: 85, max_age_hours: 48 } },
      NOW,
    );
    expect(picked.map((j) => j.id)).toEqual(["undated", "a"]);
  });

  it("caps how many go out after one scan", () => {
    const rows = Array.from({ length: 9 }, (_, i) => row({ id: `j${i}`, score: 90 }));
    expect(jobsToAlert(rows, { alerts: { max_per_scan: 3 } }, NOW)).toHaveLength(3);
  });

  it("opens the job in the app when tapped", () => {
    const m = alertMessage(row({ id: "pageup:851:669522" }));
    expect(m.url).toBe("/#job=pageup%3A851%3A669522");
    expect(m.title).toBe("New job: SpaceX");
    expect(m.body).toContain("score 92");
  });
});

/** What the phone does with a push (RFC 8291), to check the server's side. */
function decrypt(body: Buffer, ua: ReturnType<typeof createECDH>, authSecret: Buffer): string {
  const hmac = (k: Buffer, d: Buffer) => createHmac("sha256", k).update(d).digest();
  const salt = body.subarray(0, 16);
  const idlen = body[20]!;
  const asPublic = body.subarray(21, 21 + idlen);
  const ct = body.subarray(21 + idlen);
  const ecdh = ua.computeSecret(asPublic);
  const ikm = hmac(hmac(authSecret, ecdh), Buffer.concat([Buffer.from("WebPush: info\0"), ua.getPublicKey(), asPublic, Buffer.from([1])]));
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.from("Content-Encoding: aes128gcm\0\x01", "binary")).subarray(0, 16);
  const nonce = hmac(prk, Buffer.from("Content-Encoding: nonce\0\x01", "binary")).subarray(0, 12);
  const d = createDecipheriv("aes-128-gcm", cek, nonce);
  d.setAuthTag(ct.subarray(ct.length - 16));
  const plain = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
  expect(plain[plain.length - 1]).toBe(2); // last-record delimiter
  return plain.subarray(0, plain.length - 1).toString();
}

describe("web push", () => {
  it("encrypts a message the phone can read", () => {
    const ua = createECDH("prime256v1");
    ua.generateKeys();
    const auth = randomBytes(16);
    const sub = { endpoint: "https://web.push.apple.com/abc", keys: { p256dh: ua.getPublicKey().toString("base64url"), auth: auth.toString("base64url") } };
    const msg = JSON.stringify({ title: "New job: SpaceX", body: "Comms Manager", url: "/#job=x" });
    const body = encrypt(sub, Buffer.from(msg));
    expect(body.readUInt32BE(16)).toBe(4096);
    expect(decrypt(body, ua, auth)).toBe(msg);
  });

  it("signs a VAPID token the push service can check", () => {
    const v = makeVapid();
    const h = vapidAuth("https://web.push.apple.com/abc/def", v, "https://jobs.example.org", NOW);
    const [, t, k] = h.match(/^vapid t=([^,]+), k=(.+)$/)!;
    expect(k).toBe(v.publicKey);
    const [head, claims, sig] = t!.split(".");
    const c = JSON.parse(Buffer.from(claims!, "base64url").toString());
    expect(c.aud).toBe("https://web.push.apple.com");
    expect(c.sub).toBe("https://jobs.example.org");
    expect(c.exp).toBe(Math.floor(NOW / 1000) + 12 * 3600);
    const raw = Buffer.from(v.publicKey, "base64url");
    const pub = createPublicKey({ key: { kty: "EC", crv: "P-256", x: raw.subarray(1, 33).toString("base64url"), y: raw.subarray(33).toString("base64url") }, format: "jwk" });
    expect(verify("sha256", Buffer.from(`${head}.${claims}`), { key: pub, dsaEncoding: "ieee-p1363" }, Buffer.from(sig!, "base64url"))).toBe(true);
  });

  it("only takes subscriptions on the real push services, and lets the app reach them", () => {
    for (const ok of ["https://web.push.apple.com/QH", "https://fcm.googleapis.com/fcm/send/x", "https://wns2-par02p.notify.windows.com/w/?token=1"]) expect(pushHostOk(ok), ok).toBe(true);
    for (const bad of ["http://web.push.apple.com/x", "https://evil.example.com/x", "https://web.push.apple.com.evil.com/x", "nope"]) expect(pushHostOk(bad), bad).toBe(false);
    installAllowlist();
    expect(hostAllowed("https://web.push.apple.com/QH")).toBe(true);
  });

  it("keeps one row per device", () => {
    const db = openDb(":memory:");
    const sub = { endpoint: "https://web.push.apple.com/1", keys: { p256dh: "p", auth: "a" } };
    addSubscription(db, sub);
    addSubscription(db, { ...sub, keys: { p256dh: "p2", auth: "a2" } });
    expect(subscriptions(db)).toEqual([{ endpoint: sub.endpoint, keys: { p256dh: "p2", auth: "a2" } }]);
    removeSubscription(db, sub.endpoint);
    expect(subscriptions(db)).toEqual([]);
  });
});

describe("quick scan timing", () => {
  const at = (h: number, m = 0) => new Date(2026, 10, 25, h, m, 0);
  it("runs every hour during waking hours", () => {
    expect(quickScanDue(undefined, true, at(9).getTime(), at(9, 59))).toBe(false);
    expect(quickScanDue(undefined, true, at(9).getTime(), at(10))).toBe(true);
    expect(quickScanDue(undefined, true, null, at(9))).toBe(true);
  });
  it("sleeps overnight and when scans are paused", () => {
    expect(quickScanDue(undefined, true, at(1).getTime() - 3_600_000, at(2))).toBe(false);
    expect(quickScanDue(undefined, true, at(21).getTime(), at(23, 30))).toBe(false);
    expect(quickScanDue(undefined, false, null, at(9))).toBe(false);
    expect(quickScanDue({ every_minutes: 0 }, true, null, at(9))).toBe(false);
  });
});
