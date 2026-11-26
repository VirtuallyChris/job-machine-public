import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { openDb } from "../src/db.js";
import { Scanner } from "../src/scan.js";
import { hashPassword, SettingsStore } from "../src/settings.js";
import { startWeb } from "../src/web/server.js";

let app: FastifyInstance;
let base = "";
const PASSWORD = "correct horse battery";
// What Caddy adds: the request counts as coming from outside and needs a session.
const viaCaddy = { "x-forwarded-for": "203.0.113.7", "x-forwarded-proto": "https" };

beforeAll(async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "jm-login-"));
  const db = openDb(":memory:");
  const settings = new SettingsStore(dataDir);
  settings.update({ passwordHash: hashPassword(PASSWORD) });
  app = await startWeb({ db, settings, scanner: new Scanner(db, settings), dataDir, srcDir: process.cwd(), nextScanAt: () => null, startedAt: Date.now() }, 0, "127.0.0.1");
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await app?.close();
});

const login = (body: Record<string, string>, ip = "203.0.113.7") =>
  fetch(`${base}/api/login`, { method: "POST", headers: { ...viaCaddy, "x-forwarded-for": ip, "content-type": "application/json" }, body: JSON.stringify(body) });

describe("sign-in through Caddy", () => {
  it("sends the page to the login screen without a session", async () => {
    const r = await fetch(`${base}/api/state`, { headers: viaCaddy });
    expect(r.status).toBe(401);
  });

  it("needs the username root as well as the password", async () => {
    expect((await login({ username: "jane", password: PASSWORD }, "203.0.113.1")).status).toBe(401);
    expect((await login({ password: PASSWORD }, "203.0.113.2")).status).toBe(401);
    expect((await login({ username: "root", password: "wrong password" }, "203.0.113.3")).status).toBe(401);
    const bad = await login({ username: "jane", password: "wrong password" }, "203.0.113.4");
    expect((await bad.json()).error).toBe("Wrong username or password");
  });

  it("signs in with root and the password, ignoring case and spaces in the username", async () => {
    const r = await login({ username: " Root ", password: PASSWORD });
    expect(r.status).toBe(200);
    const cookie = r.headers.get("set-cookie") ?? "";
    expect(cookie).toMatch(/Secure/);
    const state = await fetch(`${base}/api/state`, { headers: { ...viaCaddy, cookie: cookie.split(";")[0]! } });
    expect(state.status).toBe(200);
  });
});
