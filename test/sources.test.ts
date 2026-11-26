import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { Company } from "../src/search/config.js";
import { paceKey, retryDelayMs } from "../src/sources/http.js";
import {
  parseAshby,
  parseGreenhouse,
  parseLever,
  parsePageUpDetail,
  parsePageUpList,
  parsePinpoint,
  parseSmartRecruitersDetail,
  parseSmartRecruitersList,
  parseWorkdayDetail,
  parseWorkdayList,
  workdayPostedOn,
  workdayPublicUrl,
} from "../src/sources/boards.js";
import { parseAdzuna, parseHimalayas, parseMuse, parseRemotive } from "../src/sources/search.js";

const fx = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), "utf8"));

const wellFormed = (jobs: { title: string; url: string; sourceId: string; company: string }[]) => {
  expect(jobs.length).toBeGreaterThan(0);
  for (const j of jobs) {
    expect(j.title.length).toBeGreaterThan(0);
    expect(j.url).toMatch(/^https:\/\//);
    expect(j.sourceId.length).toBeGreaterThan(0);
    expect(j.company.length).toBeGreaterThan(0);
  }
};

describe("company boards (real responses)", () => {
  it("PageUp (Universal): job rows from the search page, Orlando placed in Florida, full text from the job page", () => {
    const html = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
    const universal = { name: "Universal Orlando Resort", region: "orlando", ats: "pageup", slug: "851", defaultState: "FL" } as Company;
    const jobs = parsePageUpList(html("pageup-list.html"), universal);
    wellFormed(jobs);
    const director = jobs.find((j) => j.sourceId === "667974")!;
    expect(director.title).toBe("Director, Journey Automation & Marketing Data Operations");
    expect(director.locations).toEqual(["Orlando, FL"]);
    expect(director.url).toBe("https://careers.pageuppeople.com/851/cw/en-us/job/667974/director-journey-automation-marketing-data-operations");
    const d = parsePageUpDetail(html("pageup-job.html"));
    expect(d.description).toMatch(/MAJOR RESPONSIBILITIES/);
    expect(d.description).not.toMatch(/<p>|Advertised/);
    expect(d.postedAt).toBe(Date.parse("2026-09-29T16:35:00Z"));
  });

  it("Greenhouse: title, place, pay in dollars, readable text", () => {
    const jobs = parseGreenhouse(fx("greenhouse"), "Harbinger Motors");
    wellFormed(jobs);
    const dealer = jobs.find((j) => /Dealer Marketing Manager/.test(j.title))!;
    expect(dealer.locations.join(" ")).toMatch(/Garden Grove/);
    expect([dealer.salaryMin, dealer.salaryMax]).toEqual([100_000, 140_000]);
    expect(dealer.description).not.toMatch(/&lt;|<p>/);
    expect(dealer.needsDetail).toBe(false); // the fixture was fetched with content
  });

  it("Lever: workplace type and salary range", () => {
    const jobs = parseLever(fx("lever"), "Shield AI");
    wellFormed(jobs);
    expect(jobs.some((j) => j.salaryMax !== null)).toBe(true);
    expect(jobs.every((j) => typeof j.postedAt === "number")).toBe(true);
  });

  it("Ashby: compensation from summaryComponents", () => {
    const jobs = parseAshby(fx("ashby"), "Northwood");
    wellFormed(jobs);
    const producer = jobs.find((j) => /Creative Producer/.test(j.title))!;
    expect([producer.salaryMin, producer.salaryMax]).toEqual([128_000, 160_000]);
  });
  it("Ashby: a hybrid role flagged isRemote is not remote", () => {
    const base = { id: "1", title: "Head of Marketing", jobUrl: "https://x", location: "San Francisco, CA" };
    const [hybrid, remote, legacy] = parseAshby({ jobs: [{ ...base, isRemote: true, workplaceType: "Hybrid" }, { ...base, id: "2", workplaceType: "Remote" }, { ...base, id: "3", isRemote: true }] }, "Aurora");
    expect([hybrid!.remote, remote!.remote, legacy!.remote]).toEqual([false, true, true]);
  });
  it("Ashby: an office name instead of a city reads the posting's address", () => {
    const address = { postalAddress: { addressLocality: "Los Angeles", addressRegion: "California" } };
    const base = { id: "1", title: "Vice President, Marketing", jobUrl: "https://x", address };
    const [hq, city, same, none] = parseAshby(
      { jobs: [{ ...base, location: "Outpost HQ" }, { ...base, id: "2", location: "Playa Vista, CA" }, { ...base, id: "3", location: "Los Angeles" }, { ...base, id: "4", location: "Outpost HQ", address: undefined }] },
      "Outpost Space",
    );
    expect(hq!.locations).toEqual(["Los Angeles, California (Outpost HQ)"]);
    expect(city!.locations).toEqual(["Playa Vista, CA"]);
    expect(same!.locations).toEqual(["Los Angeles, California"]);
    expect(none!.locations).toEqual(["Outpost HQ"]);
  });

  it("Pinpoint: place, remote flag, yearly pay only, every section of the text", () => {
    const [comms, hourly, remote, hybrid] = parsePinpoint(fx("pinpoint"), "Impulse Space");
    wellFormed([comms!, hourly!, remote!, hybrid!]);
    expect(comms!.title).toBe("Internal Communications Specialist");
    expect(comms!.locations).toEqual(["Redondo Beach, California"]);
    expect([comms!.salaryMin, comms!.salaryMax, comms!.remote]).toEqual([120_000, 160_000, false]);
    expect(comms!.description).toMatch(/Responsibilities[\s\S]*Minimum Qualifications/);
    expect(comms!.description).not.toMatch(/<li>|<!--block-->|&amp;/);
    expect([hourly!.salaryMin, hourly!.salaryMax, hourly!.salaryText]).toEqual([null, null, "$45.00 - $60.00 / hour"]);
    expect([remote!.remote, hybrid!.remote]).toEqual([true, false]);
    expect(hybrid!.locations).toEqual(["Hawthorne, CA"]);
  });

  it("SmartRecruiters: list, then detail with pay", () => {
    const list = parseSmartRecruitersList(fx("smartrecruiters"), "Vuori", "VuoriInc");
    wellFormed(list);
    expect(list.every((j) => j.needsDetail)).toBe(true);
    const d = parseSmartRecruitersDetail(fx("smartrecruiters-job"));
    expect([d.salaryMin, d.salaryMax]).toEqual([197_500, 250_000]);
    expect(d.description!.length).toBeGreaterThan(200);
    expect(d.url).toMatch(/jobs\.smartrecruiters\.com\/VuoriInc\//);
  });

  it("Workday: list with paths and dates, detail with real places", () => {
    const c: Company = { name: "United Parks & Resorts", region: "orlando", ats: "workday", host: "seaworldentertainment.wd1.myworkdayjobs.com", tenant: "seaworldentertainment", site: "SEA" };
    const list = parseWorkdayList(fx("workday-list"), c);
    wellFormed(list);
    expect(list[0]!.ref).toMatch(/^\/job\//);
    expect(list[0]!.url).toBe(`https://seaworldentertainment.wd1.myworkdayjobs.com/SEA${list[0]!.ref}`);
    const d = parseWorkdayDetail(fx("workday-job"));
    expect(d.description).toMatch(/social media/i);
    expect(d.locations!.length).toBeGreaterThan(0);
  });

  it("Workday: myworkdaysite.com boards and 'Posted N Days Ago'", () => {
    const mazda: Company = { name: "Mazda", region: "oc", ats: "workday", host: "wd5.myworkdaysite.com", tenant: "mazdausa", site: "Mazda" };
    expect(workdayPublicUrl(mazda, "/job/Irvine/X_1")).toBe("https://wd5.myworkdaysite.com/recruiting/mazdausa/Mazda/job/Irvine/X_1");
    const now = Date.UTC(2026, 9, 9);
    expect(workdayPostedOn("Posted Today", now)).toBe(now);
    expect(workdayPostedOn("Posted 30+ Days Ago", now)).toBe(now - 30 * 86_400_000);
    expect(workdayPostedOn(undefined, now)).toBeNull();
  });
});

describe("search services (real responses)", () => {
  it("The Muse", () => {
    const jobs = parseMuse(fx("themuse"));
    wellFormed(jobs);
    expect(jobs.every((j) => j.locations.length > 0)).toBe(true);
  });
  it("Remotive: always remote", () => {
    const jobs = parseRemotive(fx("remotive"));
    wellFormed(jobs);
    expect(jobs.every((j) => j.remote && /^Remote \(/.test(j.locations[0]!))).toBe(true);
  });
  it("Himalayas: always remote, US-dollar pay only", () => {
    const jobs = parseHimalayas(fx("himalayas"));
    wellFormed(jobs);
    expect(jobs.every((j) => j.remote)).toBe(true);
  });
  it("Adzuna: ignores its own predicted salaries", () => {
    const jobs = parseAdzuna({
      results: [
        { id: "1", title: "<strong>Marketing</strong> Director", redirect_url: "https://www.adzuna.com/x", location: { display_name: "Irvine, Orange County", area: ["US", "California", "Orange County", "Irvine"] }, company: { display_name: "Acme" }, salary_min: 150000, salary_max: 180000, salary_is_predicted: "1" },
        { id: "2", title: "Head of Social", redirect_url: "https://www.adzuna.com/y", location: { display_name: "Orlando", area: ["US", "Florida", "Orange County", "Orlando"] }, salary_min: 140000, salary_max: 160000, salary_is_predicted: "0" },
      ],
    });
    expect(jobs[0]!.title).toBe("Marketing Director");
    expect(jobs[0]!.locations[0]).toBe("Irvine, Orange County, California");
    expect([jobs[0]!.salaryMax, jobs[0]!.salaryEstimated]).toEqual([null, true]);
    expect(jobs[1]!.salaryMax).toBe(160_000);
    expect(jobs[1]!.company).toBe("Unknown company");
  });
});

describe("polite HTTP", () => {
  it("puts every Workday board in one slower queue", () => {
    expect(paceKey("disney.wd5.myworkdayjobs.com")).toEqual({ key: "workday", gapMs: 1500 });
    expect(paceKey("wd5.myworkdaysite.com").key).toBe("workday");
    expect(paceKey("boards-api.greenhouse.io")).toEqual({ key: "boards-api.greenhouse.io", gapMs: 350 });
    expect(paceKey("notmyworkdayjobs.com").key).toBe("notmyworkdayjobs.com");
  });
  it("waits longer on each rate limit, and retries a server error once", () => {
    expect([0, 1, 2].map((a) => retryDelayMs(429, a, null))).toEqual([10_000, 30_000, null]);
    expect(retryDelayMs(429, 0, "3")).toBe(3000);
    expect(retryDelayMs(429, 0, "600")).toBe(60_000);
    expect([0, 1].map((a) => retryDelayMs(503, a, null))).toEqual([5000, null]);
  });
});
