import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readAppFile, safeName, scanApplications } from "../src/applications.js";
import { archiveClosedQueued, closeMissing, closeStale, companyKey, counts, getJob, hiddenCompanies, listJobs, openDb, passCompany, updateJob, upsertJob, type JobInput } from "../src/db.js";
import { hostAllowed, DEFAULT_ALLOW } from "../src/net/allowlist.js";
import { localDate, nextDailyAt } from "../src/schedule.js";
import { withLaMeans } from "../src/scan.js";

const job = (over: Partial<JobInput> = {}): JobInput => ({
  id: "greenhouse:acme:1",
  source: "greenhouse",
  source_id: "1",
  company: "Acme",
  title: "Head of Social",
  location: "Irvine, CA",
  region: "oc",
  url: "https://example.com/1",
  posted_at: null,
  salary_min: null,
  salary_max: null,
  salary_text: null,
  description: "text",
  score: 70,
  breakdown: [["Role: Social media", 30]],
  dedupe_key: "acme|head of social|oc",
  ...over,
});

describe("database", () => {
  it("inserts, refreshes without touching your status, and merges duplicates", () => {
    const db = openDb(":memory:");
    expect(upsertJob(db, job())).toBe("new");
    updateJob(db, "greenhouse:acme:1", { status: "tailor", rating: 1, notes: "call Sam" });
    expect(upsertJob(db, job({ score: 75 }))).toBe("updated");
    const j = getJob(db, "greenhouse:acme:1")!;
    expect([j.status, j.rating, j.notes, j.score]).toEqual(["tailor", 1, "call Sam", 75]);
    expect(upsertJob(db, job({ id: "themuse:99", source: "themuse", source_id: "99" }))).toBe("duplicate");
    expect(listJobs(db, { status: "all" })).toHaveLength(1);
  });
  it("lets a scanned listing take over a job added by hand, unless you've acted on it", () => {
    const db = openDb(":memory:");
    const found = (id: string, title: string) => job({ id, source: "found", source_id: id.slice(6), title, dedupe_key: `acme|${title.toLowerCase()}|oc` });
    upsertJob(db, found("found:aaa", "Head of Social"));
    upsertJob(db, found("found:bbb", "Head of Brand"));
    updateJob(db, "found:bbb", { status: "tailor", rating: 1 });
    expect(upsertJob(db, job({ dedupe_key: "acme|head of social|oc", score: 77 }))).toBe("updated");
    expect(getJob(db, "found:aaa")).toBeNull();
    expect([getJob(db, "greenhouse:acme:1")!.source, getJob(db, "greenhouse:acme:1")!.score]).toEqual(["greenhouse", 77]);
    expect(upsertJob(db, job({ id: "greenhouse:acme:2", source_id: "2", title: "Head of Brand", dedupe_key: "acme|head of brand|oc" }))).toBe("duplicate");
    expect(getJob(db, "found:bbb")!.status).toBe("tailor");
  });
  it("closes listings that left a full board, and stale search results", () => {
    const db = openDb(":memory:");
    upsertJob(db, job());
    upsertJob(db, job({ id: "greenhouse:acme:2", source_id: "2", dedupe_key: "x" }));
    expect(closeMissing(db, "greenhouse", "Acme", new Set(["greenhouse:acme:1"]))).toBe(1);
    expect(getJob(db, "greenhouse:acme:2")!.closed_at).not.toBeNull();
    upsertJob(db, job({ id: "themuse:5", source: "themuse", source_id: "5", dedupe_key: "y" }), Date.now() - 30 * 86_400_000);
    expect(closeStale(db, ["themuse"], 21 * 86_400_000)).toBe(1);
  });
  it("doesn't age out the jobs of a board that failed to load", () => {
    const db = openDb(":memory:");
    const old = Date.now() - 30 * 86_400_000;
    upsertJob(db, job({ id: "workday:disney/disneycareer:1", source: "workday", source_id: "1", dedupe_key: "a" }), old);
    upsertJob(db, job({ id: "workday:disney/disneycareerx:2", source: "workday", source_id: "2", dedupe_key: "b" }), old);
    upsertJob(db, job({ id: "workday:razer/careers:3", source: "workday", source_id: "3", dedupe_key: "c" }), old);
    expect(closeStale(db, ["workday"], 21 * 86_400_000, Date.now(), ["workday:disney/disneycareer"])).toBe(2);
    expect(getJob(db, "workday:disney/disneycareer:1")!.closed_at).toBeNull();
    expect(getJob(db, "workday:disney/disneycareerx:2")!.closed_at).not.toBeNull(); // a different board with a longer name
    expect(getJob(db, "workday:razer/careers:3")!.closed_at).not.toBeNull();
  });
  it("lists by status, area, score and text", () => {
    const db = openDb(":memory:");
    upsertJob(db, job());
    upsertJob(db, job({ id: "x:2", source_id: "2", region: "orlando", title: "Brand Manager", score: 40, dedupe_key: "z" }));
    expect(listJobs(db, { region: "orlando" }).map((j) => j.title)).toEqual(["Brand Manager"]);
    expect(listJobs(db, { minScore: 50 })).toHaveLength(1);
    expect(listJobs(db, { q: "brand" })).toHaveLength(1);
    updateJob(db, "x:2", { status: "passed" });
    expect(listJobs(db, {})).toHaveLength(1); // "active" hides passed
    updateJob(db, "greenhouse:acme:1", { status: "applied" });
    expect(listJobs(db, {})).toHaveLength(0); // ...and applied (that's the Pipeline's)
    expect(listJobs(db, { status: "all" })).toHaveLength(2);
    expect(counts(db)).toMatchObject({ applied: 1, passed: 1 });
  });
});

describe("sorting the job list", () => {
  const db = openDb(":memory:");
  const add = (id: string, over: Partial<JobInput>) => upsertJob(db, job({ id, source_id: id, dedupe_key: id, ...over }));
  add("a", { company: "beta", location: "Orlando, FL", score: 90, posted_at: 1000, salary_min: 100_000, salary_max: 120_000 });
  add("b", { company: "Alpha", location: "irvine, CA", score: 70, posted_at: 3000, salary_min: 200_000, salary_max: 250_000 });
  add("c", { company: "Gamma", location: "", score: 80, posted_at: 2000 });
  const order = (sort?: string) => listJobs(db, { status: "all", sort }).map((j) => j.id);

  it("orders by fit, posting date, pay, location and company", () => {
    expect(order()).toEqual(["a", "c", "b"]);
    expect(order("score")).toEqual(["a", "c", "b"]);
    expect(order("posted")).toEqual(["b", "c", "a"]);
    expect(order("pay")).toEqual(["b", "a", "c"]); // no pay listed goes last
    expect(order("location")).toEqual(["b", "a", "c"]); // no location goes last; case doesn't matter
    expect(order("company")).toEqual(["b", "a", "c"]);
  });

  it("falls back to fit for an unknown sort, so nothing from the URL reaches the SQL", () => {
    expect(order("score; DROP TABLE jobs")).toEqual(["a", "c", "b"]);
  });
});

describe("pipeline list", () => {
  it("keeps every job you've acted on, however low its score or crowded the list", () => {
    const db = openDb(":memory:");
    for (let i = 0; i < 510; i++) upsertJob(db, job({ id: `greenhouse:acme:${i}`, source_id: String(i), dedupe_key: `k${i}`, score: 90 }));
    upsertJob(db, job({ id: "greenhouse:acme:low", source_id: "low", dedupe_key: "low", score: 0 }));
    updateJob(db, "greenhouse:acme:low", { status: "interview" });
    upsertJob(db, job({ id: "greenhouse:acme:no", source_id: "no", dedupe_key: "no", score: 80 }));
    updateJob(db, "greenhouse:acme:no", { status: "passed" });

    expect(listJobs(db, { status: "all" }).map((j) => j.id)).not.toContain("greenhouse:acme:low");
    expect(listJobs(db, { status: "pipeline" }).map((j) => j.id)).toEqual(["greenhouse:acme:low"]);
  });

  it("archives a job waiting to be sent when its posting closes, but leaves one you've sent", () => {
    const db = openDb(":memory:");
    const ids = { tailor: "greenhouse:acme:t", ready: "greenhouse:acme:r", applied: "greenhouse:acme:a", interview: "greenhouse:acme:i" } as const;
    for (const [status, id] of Object.entries(ids) as [keyof typeof ids, string][]) {
      upsertJob(db, job({ id, source_id: id, dedupe_key: id }));
      updateJob(db, id, { status });
    }
    const start = Date.now();
    closeMissing(db, "greenhouse", "Acme", new Set(), start);
    expect(archiveClosedQueued(db, start)).toBe(2);
    expect(getJob(db, ids.tailor)?.status).toBe("archived");
    expect(getJob(db, ids.ready)?.status).toBe("archived");
    expect(getJob(db, ids.applied)?.status).toBe("applied");
    expect(getJob(db, ids.interview)?.status).toBe("interview");

    // Reopened by hand: a later scan leaves it alone.
    updateJob(db, ids.ready, { status: "ready" });
    expect(archiveClosedQueued(db, start + 60_000)).toBe(0);
    expect(getJob(db, ids.ready)?.status).toBe("ready");
  });

  it("keeps an interview whose posting has closed", () => {
    const db = openDb(":memory:");
    upsertJob(db, job());
    updateJob(db, "greenhouse:acme:1", { status: "interview" });
    closeMissing(db, "greenhouse", "Acme", new Set());
    const [j] = listJobs(db, { status: "pipeline" });
    expect(j?.status).toBe("interview");
    expect(j?.closed_at).not.toBeNull();
  });
});

describe("applications", () => {
  it("lets a job move back from Docs ready until its documents are rebuilt", () => {
    const db = openDb(":memory:");
    upsertJob(db, job());
    updateJob(db, "greenhouse:acme:1", { status: "tailor" });
    const data = mkdtempSync(join(tmpdir(), "jm-"));
    const dir = join(data, "applications", "2026-10-acme-head-of-social");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "meta.json"), JSON.stringify({ jobId: "greenhouse:acme:1", company: "Acme", title: "Head of Social" }));
    const resume = join(dir, "resume.pdf");
    writeFileSync(resume, "%PDF-1.4");
    scanApplications(db, data);
    expect(getJob(db, "greenhouse:acme:1")?.status).toBe("ready");

    // Moved back after the docs were made: it stays back, even to New...
    for (const status of ["tailor", "new"] as const) {
      updateJob(db, "greenhouse:acme:1", { status }, Date.now() + 60_000);
      scanApplications(db, data);
      expect(getJob(db, "greenhouse:acme:1")?.status).toBe(status);
    }
    // ...until a newer resume lands.
    const later = new Date(Date.now() + 120_000);
    utimesSync(resume, later, later);
    scanApplications(db, data);
    expect(getJob(db, "greenhouse:acme:1")?.status).toBe("ready");
  });

  it("turns any old Saved job into Make docs", () => {
    const path = join(mkdtempSync(join(tmpdir(), "jm-")), "jobs.db");
    let db = openDb(path);
    upsertJob(db, job());
    db.prepare("UPDATE jobs SET status = 'saved'").run();
    db.close();
    db = openDb(path);
    expect(getJob(db, "greenhouse:acme:1")?.status).toBe("tailor");
    db.close();
  });

  it("links folders to listings, adds hand-found jobs, and marks docs ready", () => {
    const db = openDb(":memory:");
    upsertJob(db, job());
    updateJob(db, "greenhouse:acme:1", { status: "tailor" });
    const data = mkdtempSync(join(tmpdir(), "jm-"));
    const a = join(data, "applications", "2026-10-acme-head-of-social");
    mkdirSync(a, { recursive: true });
    writeFileSync(join(a, "meta.json"), JSON.stringify({ jobId: "greenhouse:acme:1", company: "Acme", title: "Head of Social" }));
    writeFileSync(join(a, "resume.pdf"), "%PDF-1.4");
    const b = join(data, "applications", "blue-origin-social");
    mkdirSync(b, { recursive: true });
    writeFileSync(join(b, "meta.json"), JSON.stringify({ company: "Blue Origin", title: "Social Media Sr. Manager", region: "orlando" }));
    const found = scanApplications(db, data);
    expect(getJob(db, "greenhouse:acme:1")!.status).toBe("ready");
    expect(found.get("greenhouse:acme:1")!.files.map((f) => f.name)).toEqual(["resume.pdf"]);
    expect(getJob(db, "manual:blue-origin-social")!.title).toBe("Social Media Sr. Manager");
    expect(readAppFile(data, "2026-10-acme-head-of-social", "resume.pdf")?.type).toBe("application/pdf");
    expect(readAppFile(data, "..", "settings.json")).toBeNull();
    expect(readAppFile(data, "2026-10-acme-head-of-social", "meta.json")).toBeNull();
  });
  it("refuses unsafe names", () => {
    expect(safeName("../x")).toBe(false);
    expect(safeName("a/b")).toBe(false);
    expect(safeName("resume.pdf")).toBe(true);
  });
});

describe("allowlist", () => {
  it("allows the job boards and nothing else", () => {
    expect(hostAllowed("https://boards-api.greenhouse.io/v1/boards/x/jobs", DEFAULT_ALLOW)).toBe(true);
    expect(hostAllowed("https://blueorigin.wd5.myworkdayjobs.com/wday/cxs/x", DEFAULT_ALLOW)).toBe(true);
    expect(hostAllowed("https://myworkdayjobs.com.evil.example/", DEFAULT_ALLOW)).toBe(false);
    expect(hostAllowed("https://example.com/", DEFAULT_ALLOW)).toBe(false);
  });
});

describe("daily scan timing", () => {
  it("is due at the hour, catches up later in the day, then waits for tomorrow", () => {
    const at = (h: number, m = 0) => new Date(2026, 9, 9, h, m);
    expect(nextDailyAt(7, true, null, at(5))).toBe(at(7).getTime());
    expect(nextDailyAt(7, true, "2026-10-08", at(15))).toBe(at(15).getTime());
    expect(nextDailyAt(7, true, localDate(at(15)), at(15))).toBe(new Date(2026, 9, 10, 7).getTime());
    expect(nextDailyAt(7, false, null, at(5))).toBeNull();
  });
});

describe("hiding a company", () => {
  it("treats name variants as one company and passes only listings you haven't acted on", () => {
    expect(companyKey("ServiceNow, Inc.")).toBe(companyKey("servicenow"));
    expect(companyKey("United Parks & Resorts (SeaWorld)")).toBe(companyKey("United Parks & Resorts"));
    const db = openDb(":memory:");
    upsertJob(db, job({ id: "a", company: "ServiceNow", dedupe_key: "a" }));
    upsertJob(db, job({ id: "b", company: "ServiceNow, Inc.", dedupe_key: "b" }));
    upsertJob(db, job({ id: "c", company: "ServiceNow", dedupe_key: "c" }));
    upsertJob(db, job({ id: "d", company: "Acme", dedupe_key: "d" }));
    updateJob(db, "c", { status: "ready" });
    updateJob(db, "a", { rating: -1, reasons: ["Company"] });
    expect([...hiddenCompanies(db)]).toEqual(["servicenow"]);
    expect(passCompany(db, "ServiceNow")).toBe(2);
    expect(["a", "b", "c", "d"].map((id) => getJob(db, id)!.status)).toEqual(["passed", "passed", "ready", "new"]);
  });
});

describe("a South Bay startup's \"Los Angeles\" listings", () => {
  it("are read as the company's real city, and other places are left alone", () => {
    const raw = { source: "greenhouse", sourceId: "1", company: "Freeform", title: "Head of Marketing", url: "https://x", locations: ["Los Angeles, CA (On-site)", "Austin, TX"] };
    const c = { name: "Freeform", region: "southbay", ats: "greenhouse", laMeans: "Hawthorne, CA" } as const;
    expect(withLaMeans(raw, c).locations).toEqual(["Hawthorne, CA (Los Angeles, CA (On-site))", "Austin, TX"]);
    expect(withLaMeans(raw, undefined).locations).toEqual(raw.locations);
    expect(withLaMeans({ ...raw, locations: ["Lafayette, LA"] }, c).locations).toEqual(["Lafayette, LA"]);
    expect(withLaMeans(withLaMeans(raw, c), c).locations).toEqual(withLaMeans(raw, c).locations); // applied before and after the full text
  });
});
