import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { openDb, upsertJob } from "../src/db.js";
import { Scanner } from "../src/scan.js";
import { SettingsStore } from "../src/settings.js";
import { startWeb } from "../src/web/server.js";

// A Workday id: the "/" in it once made every Workday job "not found" in the app.
const WORKDAY_ID = "workday:seaworldentertainment/SEA:seaworldentertainment:Creative-Director_JR135297";

let app: FastifyInstance;
let base = "";

beforeAll(async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "jm-web-"));
  // The person the kit's file names come from (profile/person.json).
  const profile = mkdtempSync(join(tmpdir(), "jm-profile-"));
  writeFileSync(join(profile, "person.json"), JSON.stringify({ name: "Jane Doe" }));
  process.env.PROFILE_DIR = profile;
  const db = openDb(":memory:");
  upsertJob(db, {
    id: WORKDAY_ID, source: "workday", source_id: "x", company: "United Parks", title: "Creative Director", location: "Orlando, FL", region: "orlando",
    url: "https://example.com/job", posted_at: null, salary_min: null, salary_max: null, salary_text: null, description: "text", score: 60,
    breakdown: [["Role: Creative", 16]], dedupe_key: "k",
  });
  // One unsent and one submitted application, each with its review page.
  for (const [folder, jobId] of [["2026-10-acme-head-of-brand", WORKDAY_ID], ["2026-10-sent-one", "manual:sent"]] as const) {
    const dir = join(dataDir, "applications", folder);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "meta.json"), JSON.stringify({ jobId, company: "Acme", title: "Head of Brand", status: folder.includes("sent") ? "applied" : "ready" }));
    writeFileSync(join(dir, "Jane_Doe_Resume.html"), "<!doctype html><p>Grew YouTube to 500K+ subscribers.</p>");
    writeFileSync(join(dir, "Jane_Doe_Resume.pdf"), "%PDF-1.4");
    writeFileSync(join(dir, "Jane_Doe_Cover_Letter.txt"), "Dear Acme team,");
  }
  const settings = new SettingsStore(dataDir);
  app = await startWeb({ db, settings, scanner: new Scanner(db, settings), dataDir, srcDir: process.cwd(), nextScanAt: () => null, startedAt: Date.now() }, 0, "127.0.0.1");
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  delete process.env.PROFILE_DIR;
  await app?.close();
});

describe("job routes", () => {
  it("open and update a job whose id contains a slash", async () => {
    const url = `${base}/api/jobs/${encodeURIComponent(WORKDAY_ID)}`;
    const got = await fetch(url);
    expect(got.status).toBe(200);
    expect(((await got.json()) as { title: string }).title).toBe("Creative Director");
    const queued = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ status: "tailor", rating: 1 }) });
    expect(queued.status).toBe(200);
    expect(((await queued.json()) as { status: string }).status).toBe("tailor");
  });

  it("still 404s for a job that doesn't exist", async () => {
    expect((await fetch(`${base}/api/jobs/${encodeURIComponent("greenhouse:nope:1")}`)).status).toBe(404);
  });

  it("adds a job found on an unread board, placed and scored like a scanned one", async () => {
    const post = (body: unknown) => fetch(`${base}/api/jobs/found`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const social = {
      company: "Rivian",
      title: "Sr. Manager, Social & Content",
      url: "https://careers.rivian.com/careers-home/jobs/37178",
      locations: ["San Mateo, California"],
      description: "Lead Rivian's organic social program across YouTube, Instagram and Reddit. Social media strategy, content, creators and community for a consumer EV brand. The salary range for this role is $159,200 to $199,000.",
    };
    const added = (await (await post(social)).json()) as { id: string; keep: boolean; job: { region: string; score: number; status: string; salary_min: number | null } };
    expect(added.keep).toBe(true);
    expect(added.id).toMatch(/^found:[0-9a-f]{12}$/);
    expect([added.job.region, added.job.status, added.job.salary_min]).toEqual(["sfbay", "new", 159_200]);
    expect(added.job.score).toBeGreaterThan(0);
    // The same link again refreshes the same job.
    expect(((await (await post(social)).json()) as { id: string }).id).toBe(added.id);
    const away = (await (await post({ ...social, url: "https://careers.rivian.com/careers-home/jobs/1", locations: ["Normal, Illinois"] })).json()) as { keep: boolean; reason: string; job: null };
    expect([away.keep, away.job]).toEqual([false, null]);
    expect(away.reason).toMatch(/not in your areas/);
    expect((await post({ ...social, url: "http://example.com" })).status).toBe(400);
  });

  it("keeps sign-in required for requests through the proxy", async () => {
    const r = await fetch(`${base}/api/jobs`, { headers: { "x-forwarded-for": "8.8.8.8" } });
    expect(r.status).toBe(401);
  });
});

describe("review viewer and notes", () => {
  it("serves the document page with scripts blocked", async () => {
    const r = await fetch(`${base}/view/2026-10-acme-head-of-brand/Jane_Doe_Resume.html`);
    expect(r.status).toBe(200);
    expect(r.headers.get("content-security-policy")).toMatch(/default-src 'none'/);
    expect(r.headers.get("content-security-policy")).not.toMatch(/script-src/);
    expect(await r.text()).toMatch(/500K\+/);
    expect((await fetch(`${base}/view/..%2F..%2Fsettings.json/x.html`)).status).toBe(404);
    expect((await fetch(`${base}/view/2026-10-acme-head-of-brand/meta.json`)).status).toBe(404);
  });

  it("stores a note, lists it for Claude, and records Claude's reply", async () => {
    const post = (path: string, body: unknown) => fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const made = await post("/api/notes", { folder: "2026-10-acme-head-of-brand", doc: "resume", quote: "500K+ subscribers", prefix: "Grew YouTube to ", comment: "Say in one year" });
    expect(made.status).toBe(200);
    const note = (await made.json()) as { id: number; status: string };
    expect(note.status).toBe("open");
    const open = (await (await fetch(`${base}/api/notes?status=open`)).json()) as { notes: { id: number; quote: string }[] };
    expect(open.notes.map((n) => n.quote)).toEqual(["500K+ subscribers"]);
    const done = (await (await post(`/api/notes/${note.id}`, { status: "done", reply: "Added 'in one year'." })).json()) as { status: string; reply: string; resolved_at: number };
    expect([done.status, done.reply]).toEqual(["done", "Added 'in one year'."]);
    expect(done.resolved_at).toBeGreaterThan(0);
    const review = (await (await fetch(`${base}/api/review/2026-10-acme-head-of-brand`)).json()) as { locked: boolean; docs: { kind: string; view: string | null }[]; notes: unknown[] };
    expect(review.locked).toBe(false);
    expect(review.docs.find((d) => d.kind === "resume")?.view).toBe("Jane_Doe_Resume.html");
    // The portfolio is on the review page too, as a PDF with no notes.
    expect(review.docs.map((d) => d.kind)).toEqual(["resume", "letter", "portfolio"]);
    expect(review.docs.find((d) => d.kind === "portfolio")?.view).toBeNull();
    expect(review.notes).toHaveLength(1);
  });

  it("rejects notes without text or for unknown applications", async () => {
    const post = (body: unknown) => fetch(`${base}/api/notes`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    expect((await post({ folder: "2026-10-acme-head-of-brand", doc: "resume", quote: "", comment: "x" })).status).toBe(400);
    expect((await post({ folder: "nope", doc: "resume", quote: "a", comment: "b" })).status).toBe(404);
    expect((await post({ folder: "2026-10-acme-head-of-brand", doc: "memo", quote: "a", comment: "b" })).status).toBe(400);
  });

  it("locks submitted applications", async () => {
    const review = (await (await fetch(`${base}/api/review/2026-10-sent-one`)).json()) as { locked: boolean };
    expect(review.locked).toBe(true);
  });
});

describe("apply kit route", () => {
  it("returns per-company PDF downloads and a prompt with the cover letter", async () => {
    const kit = (await (await fetch(`${base}/api/apply/${encodeURIComponent(WORKDAY_ID)}`)).json()) as { pdfs: { download: string; url: string }[]; prompt: string };
    expect(kit.pdfs.map((p) => p.download)).toEqual(["Jane_Doe_Resume_UnitedParks.pdf"]);
    expect(kit.prompt).toContain("Dear Acme team,");
    expect(kit.prompt).toMatch(/stop BEFORE submitting/);
    const dl = await fetch(`${base}${kit.pdfs[0]!.url}`);
    expect(dl.status).toBe(200);
    expect(dl.headers.get("content-disposition")).toBe('attachment; filename="Jane_Doe_Resume_UnitedParks.pdf"');
  });
});

