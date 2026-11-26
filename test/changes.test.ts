import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { getJob, openDb, upsertJob, type Db } from "../src/db.js";
import { Scanner } from "../src/scan.js";
import { SettingsStore } from "../src/settings.js";
import { startWeb } from "../src/web/server.js";

const ID = "greenhouse:acme:1";
let app: FastifyInstance;
let base = "";
let db: Db;
let dataDir = "";

const job = (over = {}) => ({
  id: ID, source: "greenhouse", source_id: "1", company: "Acme", title: "Head of Social", location: "Irvine, CA", region: "oc",
  url: "https://example.com/1", posted_at: null, salary_min: null, salary_max: null, salary_text: null, description: "text", score: 70,
  breakdown: [["Role", 30]] as [string, number][], dedupe_key: "acme", ...over,
});
const token = async () => ((await (await fetch(`${base}/api/changes`)).json()) as { token: string }).token;
const post = (body: object) =>
  fetch(`${base}/api/jobs/${encodeURIComponent(ID)}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

beforeAll(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "jm-changes-"));
  db = openDb(":memory:");
  upsertJob(db, job());
  const settings = new SettingsStore(dataDir);
  app = await startWeb({ db, settings, scanner: new Scanner(db, settings), dataDir, srcDir: dataDir, nextScanAt: () => null, startedAt: Date.now() }, 0, "127.0.0.1");
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await app?.close();
});

describe("live updates", () => {
  it("stays the same while nothing changes, even when a scan sees the job again", async () => {
    const before = await token();
    expect(await token()).toBe(before);
    upsertJob(db, job(), Date.now() + 60_000);
    expect(await token()).toBe(before);
  });

  it("changes when a job moves, or its notes change", async () => {
    const before = await token();
    await post({ status: "tailor" });
    const moved = await token();
    expect(moved).not.toBe(before);
    await post({ notes: "call Sam" });
    expect(await token()).not.toBe(moved);
  });

  it("changes when documents land, and moves the job to Docs ready", async () => {
    await post({ status: "tailor" });
    const before = await token();
    const dir = join(dataDir, "applications", "2026-11-acme-head-of-social");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "meta.json"), JSON.stringify({ jobId: ID, company: "Acme", title: "Head of Social" }));
    writeFileSync(join(dir, "Jane_Doe_Resume.pdf"), "%PDF-1.4");
    expect(await token()).not.toBe(before);
    expect(getJob(db, ID)?.status).toBe("ready");
  });
});

describe("status dates", () => {
  it("takes the real date of a move, when it happened before today", async () => {
    const at = Date.UTC(2026, 9, 30, 17);
    expect((await post({ status: "interview", status_at: at })).status).toBe(200);
    expect(getJob(db, ID)?.status_at).toBe(at);
  });

  it("refuses a date in the future, or one without a status", async () => {
    expect((await post({ status: "interview", status_at: Date.now() + 7 * 86_400_000 })).status).toBe(400);
    expect((await post({ status_at: Date.UTC(2026, 9, 30) })).status).toBe(400);
  });
});
