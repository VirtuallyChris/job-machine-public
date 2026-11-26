import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { SearchConfig } from "../src/search/config.js";
import { buildLearned, titleTokens } from "../src/search/learn.js";
import { officeRequired, place, regionOf, remoteUsOk } from "../src/search/location.js";
import { parsePay, payLabel } from "../src/search/salary.js";
import { scoreJob, titleExclusion } from "../src/search/score.js";
import { dedupeKey, hasTerm, htmlToText } from "../src/search/text.js";

// The starter config (config/search.json). Tests of your own tuning can sit beside it.
const configPath = process.env.SRC_DIR ? join(process.env.SRC_DIR, "config", "search.json") : new URL("../config/search.json", import.meta.url);
const cfg = JSON.parse(readFileSync(configPath, "utf8")) as SearchConfig;
const base = { company: "Example", description: "", region: "sfbay", salaryMin: null, salaryMax: null, postedAt: null };

describe("text", () => {
  it("turns escaped Greenhouse HTML into readable lines", () => {
    const html = "&lt;p&gt;We build &amp;amp; ship.&lt;/p&gt;&lt;ul&gt;&lt;li&gt;Own social&lt;/li&gt;&lt;li&gt;Lead video&lt;/li&gt;&lt;/ul&gt;";
    expect(htmlToText(html)).toBe("We build & ship.\n\n• Own social\n• Lead video");
  });
  it("matches whole words only", () => {
    expect(hasTerm("we make evs and ev chargers", "ev")).toBe(true);
    expect(hasTerm("every event", "ev")).toBe(false);
    expect(hasTerm("Head of Social Media", "social media")).toBe(true);
  });
  it("dedupes across boards", () => {
    expect(dedupeKey("Acme Robotics, Inc.", "Head of Brand", "sfbay")).toBe(dedupeKey("acme robotics", "Head of Brand!", "sfbay"));
  });
});

describe("location", () => {
  it("places cities in your regions with their state", () => {
    expect(regionOf("Oakland, CA", cfg)).toBe("sfbay");
    expect(regionOf("Palo Alto, California, United States", cfg)).toBe("sfbay");
    expect(regionOf("Brooklyn, NY", cfg)).toBe("nyc");
    expect(regionOf("New York, New York", cfg)).toBe("nyc");
    expect(regionOf("Bay Area", cfg)).toBe("sfbay"); // an alias
  });
  it("does not confuse same-named cities in other states", () => {
    expect(regionOf("Oakland, MI", cfg)).toBeNull();
    expect(regionOf("Fremont, NE", cfg)).toBeNull();
    expect(regionOf("Fremont", cfg)).toBeNull(); // listed as ambiguous: needs its state
    expect(regionOf("Fremont, CA", cfg)).toBe("sfbay");
    expect(regionOf("Sunnyvale", cfg)).toBe("sfbay"); // distinctive enough alone
  });
  it("keeps US remote jobs and drops ones for other countries", () => {
    expect(remoteUsOk("Remote - US", cfg)).toBe(true);
    expect(remoteUsOk("Remote (Anywhere)", cfg)).toBe(true);
    expect(remoteUsOk("Remote - UK", cfg)).toBe(false);
    expect(remoteUsOk("Remote (Canada)", cfg)).toBe(false);
  });
  it("prefers a local office over remote", () => {
    expect(place(["Remote - US", "San Francisco, CA"], true, cfg, true)?.region).toBe("sfbay");
    expect(place(["Remote - US"], true, cfg, true)?.region).toBe("remote");
    expect(place(["Remote - US"], true, cfg, false)).toBeNull();
    expect(place(["Austin, TX"], false, cfg, true)).toBeNull();
  });
  it("spots postings that ask for office days", () => {
    expect(officeRequired("You're expected to work from the office at least 3 days per week.")).toBe(true);
    expect(officeRequired("This role is hybrid, based in Austin.")).toBe(true);
    expect(officeRequired("Fully remote team. We meet in person twice a year.")).toBe(false);
  });
});

describe("pay", () => {
  it("reads ranges in the common formats", () => {
    expect(parsePay("The salary range for this role is $197,500 per year - $250,000 per year.")).toMatchObject({ min: 197_500, max: 250_000 });
    expect(parsePay("Compensation: $90,000 to $120,000, plus equity")).toMatchObject({ min: 90_000, max: 120_000 });
    expect(parsePay("$150K–$180K base")).toMatchObject({ min: 150_000, max: 180_000 });
    expect(parsePay("$150 - 180K")).toMatchObject({ min: 150_000, max: 180_000 });
    expect(parsePay("Pay: $45.00 - $60.00 per hour")).toMatchObject({ min: 93_600, max: 124_800 });
  });
  it("ignores numbers that are not salaries", () => {
    expect(parsePay("We raised $100M from 20,000 investors").min).toBeNull();
    expect(parsePay("A $5 lunch stipend").min).toBeNull();
    expect(parsePay(null).min).toBeNull();
  });
  it("does not read benefits as a range", () => {
    expect(parsePay("Base of $150,000 and 401k matching")).toMatchObject({ min: 150_000, max: 150_000 });
    expect(parsePay("between $120,000 and $140,000")).toMatchObject({ min: 120_000, max: 140_000 });
  });
  it("labels pay for the cards", () => {
    expect(payLabel(150_000, 180_000)).toBe("$150K–$180K");
    expect(payLabel(null, null)).toBeNull();
  });
});

describe("score", () => {
  it("drops titles that cannot fit", () => {
    expect(titleExclusion("Senior Software Engineer", cfg)).toMatch(/engineer/);
    expect(titleExclusion("Store Manager", cfg)).toMatch(/store manager/);
    expect(titleExclusion("Head of Logistics", cfg)).toMatch(/no marketing/);
    expect(titleExclusion("Social Worker", cfg)).toMatch(/social worker/);
    expect(titleExclusion("Head of Social Media", cfg)).toBeNull();
  });
  it("lets allowed phrases past an excluded word", () => {
    expect(titleExclusion("Creator Program Manager", cfg)).toBeNull();
    expect(titleExclusion("Program Manager, Value & Digital Marketing", cfg)).toMatch(/program manager/);
  });
  it("ranks senior roles above junior ones, but not associate directors", () => {
    const head = scoreJob({ ...base, title: "Head of Social Media" }, cfg, { salaryFloor: 0 });
    const coord = scoreJob({ ...base, title: "Social Media Coordinator" }, cfg, { salaryFloor: 0 });
    expect(head.score).toBeGreaterThan(coord.score + 40);
    const ad = scoreJob({ ...base, title: "Associate Director, Brand Marketing" }, cfg, { salaryFloor: 0 });
    expect(ad.breakdown.some(([l]) => l.startsWith("Junior title"))).toBe(false);
  });
  it("rewards keywords and caps the keyword points", () => {
    const desc = "Seed-stage startup, Series A, venture-backed, early-stage. AI and machine learning. YouTube, TikTok, creators, video. Community, launches.";
    const r = scoreJob({ ...base, title: "Director of Marketing", description: desc }, cfg, { salaryFloor: 0 });
    const kw = r.breakdown.filter(([l]) => !/^(Role|Level|Local|Remote|Posted)/.test(l)).reduce((s, [, p]) => s + p, 0);
    expect(kw).toBeGreaterThan(0);
    expect(kw).toBeLessThanOrEqual(cfg.keyword_cap);
  });
  it("applies the pay floor only to listed pay", () => {
    expect(scoreJob({ ...base, title: "Brand Manager", salaryMin: 90_000, salaryMax: 120_000 }, cfg, { salaryFloor: 130_000 }).excluded).toMatch(/\$120K/);
    expect(scoreJob({ ...base, title: "Brand Manager" }, cfg, { salaryFloor: 130_000 }).excluded).toBeNull();
  });
  it("explains itself and stays within 0-100", () => {
    const r = scoreJob({ ...base, title: "VP of Marketing", region: "remote", postedAt: Date.now() }, cfg, { salaryFloor: 0 });
    expect(r.score).toBeGreaterThanOrEqual(0);
    expect(r.score).toBeLessThanOrEqual(100);
    expect(r.breakdown.map(([l]) => l)).toEqual(expect.arrayContaining(["Role: Marketing leadership", "Level: VP", "Remote (US)", "Posted in the last 3 days"]));
  });
  it("ranks a local job above the same job remote", () => {
    const job = { ...base, title: "Director of Marketing" };
    expect(scoreJob({ ...job, region: "nyc" }, cfg, { salaryFloor: 0 }).score).toBeGreaterThan(scoreJob({ ...job, region: "remote" }, cfg, { salaryFloor: 0 }).score);
  });
  it("drops volunteer and unpaid postings, but not unpaid leave in the benefits", () => {
    const job = { ...base, title: "Social Media Manager", region: "remote" };
    expect(scoreJob({ ...job, description: "THIS IS AN UNPAID, REMOTE VOLUNTEER POSITION." }, cfg, { salaryFloor: 0 }).excluded).toMatch(/volunteer position/);
    expect(scoreJob({ ...job, description: "Benefits include unpaid leave and volunteer days." }, cfg, { salaryFloor: 0 }).excluded).toBeNull();
  });
});

describe("your likes and dislikes (the mechanics your config uses)", () => {
  const tuned: SearchConfig = {
    ...cfg,
    company_penalties: [{ label: "Sports company", terms: ["topgolf", "golf"], points: -60 }],
    company_boosts: [{ label: "Dream: space", terms: ["vast", "rocket lab"], unless: ["vast data"], points: 20 }],
    negative_keywords: [{ label: "Golf talk", terms: ["golf", "golfers", "golf course"], points: -40, min_hits: 3 }],
    title_penalties: [...cfg.title_penalties, { label: "Sports role", terms: ["golf", "sports"], points: -50 }],
  };
  const job = { ...base, title: "Director of Marketing" };
  it("sinks companies by name", () => {
    const plain = scoreJob({ ...job, company: "Tiny Co" }, tuned, { salaryFloor: 0 });
    const sunk = scoreJob({ ...job, company: "Topgolf" }, tuned, { salaryFloor: 0 });
    expect(sunk.breakdown.some(([l]) => /Sports company/.test(l))).toBe(true);
    expect(plain.score - sunk.score).toBeGreaterThanOrEqual(40);
  });
  it("boosts dream companies by whole words, and honors exceptions", () => {
    expect(scoreJob({ ...job, company: "Vast" }, tuned, { salaryFloor: 0 }).breakdown.some(([l]) => /Dream: space/.test(l))).toBe(true);
    expect(scoreJob({ ...job, company: "VAST Data" }, tuned, { salaryFloor: 0 }).breakdown.some(([l]) => /Dream/.test(l))).toBe(false);
    expect(scoreJob({ ...job, company: "Vastly" }, tuned, { salaryFloor: 0 }).breakdown.some(([l]) => /Dream/.test(l))).toBe(false);
  });
  it("counts posting text only past min_hits, so one mention costs nothing", () => {
    const once = scoreJob({ ...job, company: "Tiny Co", description: "Team outings include golf." }, tuned, { salaryFloor: 0 });
    const lots = scoreJob({ ...job, company: "Tiny Co", description: "Golf for everyone: golfers, a golf course feel." }, tuned, { salaryFloor: 0 });
    expect(once.breakdown.some(([l]) => /Golf talk/.test(l))).toBe(false);
    expect(lots.breakdown.some(([l]) => /Golf talk/.test(l))).toBe(true);
  });
  it("penalizes titles, without touching words that only contain the term (esports)", () => {
    expect(scoreJob({ ...job, title: "Marketing Director, Sports" }, tuned, { salaryFloor: 0 }).breakdown.some(([l]) => /Sports role/.test(l))).toBe(true);
    expect(scoreJob({ ...job, title: "Marketing Director, eSports" }, tuned, { salaryFloor: 0 }).breakdown.some(([l]) => /Sports role/.test(l))).toBe(false);
  });
});

describe("learning", () => {
  it("nudges companies and title words you rated, within the caps", () => {
    const learned = buildLearned(
      [
        { company: "Acme Robotics", title: "Head of Social Media", rating: 1 },
        { company: "Acme Robotics", title: "Director, Content", rating: 1 },
        { company: "Insurer Co", title: "Marketing Manager, Insurance", rating: -1 },
      ],
      cfg.learning,
    );
    const liked = scoreJob({ ...base, company: "Acme Robotics", title: "Head of Social" }, cfg, { salaryFloor: 0, learned });
    const plain = scoreJob({ ...base, company: "Acme Robotics", title: "Head of Social" }, cfg, { salaryFloor: 0 });
    expect(liked.score).toBeGreaterThan(plain.score);
    expect(liked.breakdown.find(([l]) => l.startsWith("You liked jobs at"))?.[1]).toBe(cfg.learning.company_cap);
    const passed = scoreJob({ ...base, company: "Insurer Co", title: "Marketing Manager" }, cfg, { salaryFloor: 0, learned });
    expect(passed.breakdown.find(([l]) => l.startsWith("You passed on"))?.[1]).toBeLessThan(0);
  });
  it("splits titles into meaningful words", () => {
    expect(titleTokens("Sr. Director of Social & Content")).toEqual(["director", "social", "content"]);
  });
});
