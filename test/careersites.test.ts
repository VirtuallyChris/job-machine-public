import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { Company } from "../src/search/config.js";
import {
  parseAdpDetail,
  parseAdpList,
  parseAvatureDetail,
  parseAvatureList,
  parseApplicantProList,
  parseBambooDetail,
  parseBambooList,
  parseBreezy,
  parseJazzDetail,
  parseJazzList,
  parseJibe,
  parseJobviteList,
  parsePaycorDetail,
  parsePaycorList,
  parsePaylocityDetail,
  parsePaylocityList,
  parseRipplingDetail,
  parseRipplingList,
  parseWorkable,
  parseDayforce,
  parseEightfoldDetail,
  parseEightfoldList,
  parseHirebridge,
  parseJobPostingLd,
  parseOracleDetail,
  parseOracleList,
  parseParadoxPage,
  parseRadancyDetail,
  parseRadancyList,
  parseUkgDetail,
  parseUkgList,
  payRange,
} from "../src/sources/careersites.js";

const raw = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
const fx = (name: string) => JSON.parse(raw(`${name}.json`));
const co = (c: Partial<Company>) => ({ region: "orlando", ...c }) as Company;

const wellFormed = (jobs: { title: string; url: string; sourceId: string; company: string }[]) => {
  expect(jobs.length).toBeGreaterThan(0);
  for (const j of jobs) {
    expect(j.title.length).toBeGreaterThan(0);
    expect(j.url).toMatch(/^https:\/\//);
    expect(j.sourceId.length).toBeGreaterThan(0);
    expect(j.company.length).toBeGreaterThan(0);
  }
};

describe("career sites (real responses)", () => {
  it("Eightfold (Lockheed Martin): places, pay range, remote seats, then the position's text", () => {
    const lm = co({ name: "Lockheed Martin", ats: "eightfold", host: "lockheedmartin.eightfold.ai", slug: "lockheedmartin.com" });
    const jobs = parseEightfoldList(fx("eightfold-search"), lm);
    wellFormed(jobs);
    const visual = jobs.find((j) => j.sourceId === "996477209869")!;
    expect(visual.title).toBe("Visual Media Sr - E3");
    expect(visual.locations).toEqual(["Orlando, FL"]);
    expect([visual.salaryMin, visual.salaryMax]).toEqual([72_500, 134_600]);
    expect(visual.url).toBe("https://lockheedmartin.eightfold.ai/careers/job/996477209869");
    expect(visual.remote).toBe(false);
    expect(jobs.find((j) => j.sourceId === "996477235364")!.remote).toBe(true); // remote_local
    expect(jobs.every((j) => j.needsDetail && typeof j.postedAt === "number")).toBe(true);
    const d = parseEightfoldDetail(fx("eightfold-job"));
    expect(d.description!.length).toBeGreaterThan(200);
    expect(d.description).not.toMatch(/<div|<p>/);
  });

  it("Oracle Recruiting Cloud (Hilton Grand Vacations): requisitions, workplace type, full text", () => {
    const hgv = co({ name: "Hilton Grand Vacations", ats: "oracle", host: "efuq.fa.us6.oraclecloud.com", site: "CX_1", slug: "HiltonGrandVacations" });
    const jobs = parseOracleList(fx("oracle-list"), hgv);
    wellFormed(jobs);
    const ds = jobs.find((j) => j.sourceId === "26158")!;
    expect(ds.title).toBe("Sr Manager Marketing Data Science & Strategy");
    expect(ds.locations).toEqual(["Orlando, FL, United States"]);
    expect(ds.url).toBe("https://efuq.fa.us6.oraclecloud.com/hcmUI/CandidateExperience/en/sites/HiltonGrandVacations/job/26158");
    expect(ds.remote).toBe(false);
    expect(jobs.find((j) => j.sourceId === "26302")!.remote).toBe(true);
    const d = parseOracleDetail(fx("oracle-job"));
    expect(d.description).toMatch(/Data Science/);
    expect(d.description).not.toMatch(/<p>|&nbsp;/);
    expect(d.postedAt).toBe(Date.parse("2026-10-16T16:46:25+00:00"));
  });

  it("ADP Workforce Now (Falcon's Beyond): city and state, a link that opens the job, then its text", () => {
    const falcons = co({ name: "Falcon's Beyond", ats: "adp", slug: "667ecfcf-fde8-44a9-a4de-f6b98bc1a127" });
    const jobs = parseAdpList(fx("adp-list"), falcons);
    wellFormed(jobs);
    const cd = jobs.find((j) => j.sourceId === "9201866609463_1")!;
    expect(cd.title).toBe("Senior Creative Director");
    expect(cd.locations).toEqual(["Orlando, FL"]);
    expect(cd.url).toMatch(/recruitment\.html\?cid=667ecfcf-fde8-44a9-a4de-f6b98bc1a127&.*&jobId=582026$/);
    const d = parseAdpDetail(fx("adp-job"));
    expect(d.description).toMatch(/Creative Director/);
    expect(d.description).not.toMatch(/<div|style=/);
  });

  it("Hirebridge (Puttshack): the double-encoded list carries place and text", () => {
    const jobs = parseHirebridge(fx("hirebridge"), "Puttshack");
    wellFormed(jobs);
    const mgr = jobs.find((j) => j.sourceId === "924873")!;
    expect(mgr.title).toBe("Hospitality Manager");
    expect(mgr.locations).toEqual(["Dania Beach, FL"]);
    expect(mgr.description!.length).toBeGreaterThan(100);
    expect(mgr.needsDetail).toBeUndefined();
  });

  it("Dayforce (Brightline): places from the posting's locations, text included", () => {
    const brightline = co({ name: "Brightline", ats: "dayforce", slug: "brightline", site: "BLFCAREERSSITE" });
    const jobs = parseDayforce(fx("dayforce"), brightline);
    wellFormed(jobs);
    const ta = jobs.find((j) => j.sourceId === "2048")!;
    expect(ta.title).toBe("Train Attendant - Orlando");
    expect(ta.locations).toEqual(["Orlando, FL"]);
    expect(ta.url).toBe("https://jobs.dayforcehcm.com/en-US/brightline/BLFCAREERSSITE/jobs/2048");
    expect(ta.description).not.toMatch(/&nbsp;|&rsquo;/);
  });

  it("UKG Pro job board: list with places, full text from the job page's script", () => {
    const heat = co({ name: "Miami Heat", ats: "ukg", slug: "MIA1004MHLP", site: "b34868a3-6ce1-4a28-b8fb-afb1cd5be9d3" });
    const jobs = parseUkgList(fx("ukg-list"), heat);
    wellFormed(jobs);
    const sm = jobs.find((j) => j.title === "Sr Manager, Premium Sales")!;
    expect(sm.locations).toEqual(["Miami, FL"]);
    expect(sm.url).toBe("https://recruiting.ultipro.com/MIA1004MHLP/JobBoard/b34868a3-6ce1-4a28-b8fb-afb1cd5be9d3/OpportunityDetail?opportunityId=9b60f84b-6ded-4986-900e-0963ae187f7c");
    const d = parseUkgDetail(raw("ukg-job.html"));
    expect(d.description).toMatch(/Premium Sales/);
    expect(d.description).not.toMatch(/<p>|\\u003c/);
  });

  it("Radancy (L3Harris): result rows, 'Multiple Locations' left for the job page's JSON-LD", () => {
    const l3 = co({ name: "L3Harris", ats: "radancy", host: "careers.l3harris.com" });
    const jobs = parseRadancyList(fx("radancy-list").results, l3);
    wellFormed(jobs);
    const lead = jobs.find((j) => j.sourceId === "99693729760")!;
    expect(lead.title).toBe("Lead, Product Management");
    expect(lead.locations).toEqual([]);
    expect(lead.url).toBe("https://careers.l3harris.com/en/job/palm-bay/lead-product-management/4832/99693729760");
    expect(jobs.find((j) => j.sourceId === "99504280848")!.locations).toEqual(["Melbourne, FL"]);
    const d = parseJobPostingLd(raw("radancy-job.html"));
    expect(d.locations).toContain("Palm Bay, FL");
    expect(d.postedAt).toBe(Date.parse("2026-08-25"));
    expect(d.description!.length).toBeGreaterThan(200);
  });

  it("Radancy without JSON-LD (Disney): the ats-description block and the posted date", () => {
    const d = parseRadancyDetail(raw("radancy-disney-job.html"));
    expect(d.description).toContain("Media & Growth Marketing");
    expect(d.description).not.toContain("Footer text");
    expect(d.postedAt).toBe(Date.parse("Nov 11, 2026"));
    expect(parseRadancyDetail(raw("radancy-job.html")).locations).toContain("Palm Bay, FL"); // JSON-LD still wins
  });

  it("Avature (Electronic Arts): result rows with places, the job page's panels as text", () => {
    const ea = co({ name: "Electronic Arts (Orlando)", ats: "avature", host: "jobs.ea.com", site: "en_US/careers" });
    const jobs = parseAvatureList(raw("avature-list.html"), ea);
    wellFormed(jobs);
    const ui = jobs.find((j) => j.sourceId === "216375")!;
    expect(ui.title).toBe("Software Engineer UI");
    expect(ui.locations).toEqual(["Orlando, United States of America"]);
    expect(ui.url).toBe("https://jobs.ea.com/en_US/careers/JobDetail/Software-Engineer-UI/216375");
    expect(new Set(jobs.map((j) => j.sourceId)).size).toBe(jobs.length);
    const d = parseAvatureDetail(raw("avature-job.html"));
    expect(d.locations).toEqual(["Redwood City, California, United States of America"]);
    expect(d.description).toMatch(/Electronic Arts creates next-level entertainment/);
    expect(d.description).not.toMatch(/LinkedInID|Post To/);
  });

  it("Paradox career site (Darden RSC): jobs from the preloaded state, facts as the text", () => {
    const { jobs, total } = parseParadoxPage(raw("paradox-list.html"), "Darden Restaurants");
    wellFormed(jobs);
    expect(total).toBe(18);
    const crm = jobs.find((j) => j.title === "Analyst, CRM")!;
    expect(crm.locations).toEqual(["Orlando, FL"]);
    expect(crm.url).toMatch(/^https:\/\/darden\.paradox\.ai\/co\/DardenRestaurantSupportCenter\/Job\?job_id=PDX_DRSC_/);
    expect(crm.description).toMatch(/Area: Communications & Public Affairs/);
  });

  it("Paylocity (Beep): jobs from the page's pageData, city from the address over the employer's label", () => {
    const jobs = parsePaylocityList(raw("paylocity-list.html"), "Beep");
    wellFormed(jobs);
    const shuttle = jobs.find((j) => j.sourceId === "4586493")!;
    expect(shuttle.locations).toEqual(["Atlanta, GA"]); // LocationName is "ABI"
    expect(shuttle.url).toBe("https://recruiting.paylocity.com/recruiting/Jobs/Details/4586493");
    expect(jobs.find((j) => j.sourceId === "4545992")!.locations).toEqual(["Miami, Florida"]);
    const d = parsePaylocityDetail(raw("paylocity-job.html"));
    expect(d.description!.length).toBeGreaterThan(200);
    expect(d.postedAt).toBe(Date.parse("2026-10-14T18:13:36-05:00"));
    // Some job pages have no JSON-LD: the description block is read instead.
    const plain = parsePaylocityDetail(raw("paylocity-job-nold.html"));
    expect(plain.description).toMatch(/^Description\n[\s\S]*Corporate Affairs/);
    expect(plain.description).not.toMatch(/Powered by Paylocity|View All Jobs/);
  });

  it("Breezy (Statusphere): list with place and remote flag, JSON-LD pay written in thousands", () => {
    const jobs = parseBreezy(fx("breezy"), "Statusphere");
    wellFormed(jobs);
    const brand = jobs.find((j) => j.sourceId === "066b362c20f1")!;
    expect(brand.title).toBe("Sr Brand Partnership Manager");
    expect(brand.locations).toEqual(["Orlando, FL"]);
    expect(brand.remote).toBe(true);
    const d = parseJobPostingLd(raw("breezy-job.html"));
    expect([d.salaryMin, d.salaryMax]).toEqual([228_000, 280_000]);
    expect(d.remote).toBe(true);
  });

  it("Workable (Worth AI): one job per shortcode with every city, text included", () => {
    const jobs = parseWorkable(fx("workable"), "Worth AI");
    wellFormed(jobs);
    expect(jobs.map((j) => j.sourceId)).toEqual(["C2BB84BB88", "2ADC06640E", "AE0B7DB2DE"]);
    const dir = jobs[0]!;
    expect(dir.locations).toEqual(["Orlando, Florida", "Atlanta, Georgia"]);
    expect(dir.remote).toBe(true);
    expect(dir.description!.length).toBeGreaterThan(200);
    expect(jobs[2]!.remote).toBe(false);
  });

  it("Rippling (Kore.ai): one job per id across locations, then the job's text", () => {
    const jobs = parseRipplingList(fx("rippling"), "Kore.ai");
    wellFormed(jobs);
    const psm = jobs.find((j) => j.sourceId === "1433f462-1b2e-47a2-ad66-5f474b168705")!;
    expect(psm.locations).toEqual(["San Mateo, CA", "Seattle, WA"]);
    expect(psm.remote).toBe(true);
    expect(jobs).toHaveLength(2);
    const d = parseRipplingDetail(fx("rippling-job"));
    expect(d.description).toMatch(/Kore\.ai/);
    expect(d.description).not.toMatch(/<p|style=/);
  });

  it("BambooHR (Vaya Space): list, then the opening's text and pay", () => {
    const vaya = co({ name: "Vaya Space", ats: "bamboohr", slug: "vayaspace" });
    const jobs = parseBambooList(fx("bamboohr"), vaya);
    wellFormed(jobs);
    expect(jobs[0]!.locations).toEqual(["Cocoa, Florida"]);
    expect(jobs[0]!.url).toBe("https://vayaspace.bamboohr.com/careers/170");
    const d = parseBambooDetail(fx("bamboohr-job"));
    expect([d.salaryMin, d.salaryMax]).toEqual([115_000, 120_000]);
    expect(d.postedAt).toBe(Date.parse("2026-09-11"));
    expect(d.description).toMatch(/Propellant/);
  });

  it("Jobvite (TAIT): rows with places, then the job page's JSON-LD", () => {
    const tait = co({ name: "TAIT", ats: "jobvite", slug: "tait-internal" });
    const jobs = parseJobviteList(raw("jobvite.html"), tait);
    wellFormed(jobs);
    expect(jobs.map((j) => j.locations[0])).toEqual(["Orlando, Florida", "Orlando, Florida", "Lititz, Pennsylvania"]);
    expect(jobs[2]!.url).toBe("https://jobs.jobvite.com/tait-internal/job/ofgWAfwL");
    const d = parseJobPostingLd(raw("jobvite-job.html"));
    expect(d.postedAt).toBe(Date.parse("2026-10-09"));
    expect(d.description!.length).toBeGreaterThan(200);
  });

  it("JazzHR (Iron Galaxy): the apply page's list, then the description block", () => {
    const jobs = parseJazzList(raw("jazzhr.html"), "Iron Galaxy Studios");
    wellFormed(jobs);
    expect(jobs[0]).toMatchObject({ sourceId: "Oh2shhgZ1s", title: "Graphics Engineer", locations: ["Nashville, TN"] });
    const d = parseJazzDetail(raw("jazzhr-job.html"));
    expect(d.description).toMatch(/^Iron Galaxy Nashville/);
    expect(d.description).not.toMatch(/resumator|Apply/);
  });

  it("Paycor (Fortress): rows with places, then the description and yearly pay", () => {
    const jobs = parsePaycorList(raw("paycor.html"), "Fortress Information Security");
    wellFormed(jobs);
    expect(jobs[0]!.locations).toEqual(["Orlando HQ - Remote, FL"]);
    expect(jobs[0]!.url).toMatch(/^https:\/\/recruitingbypaycor\.com\/career\/JobIntroduction\.action\?clientId=8a7883c677ac64aa0177dac431a71b29&id=8a7885ac9f8b9423019fcd691b5c5cc1/);
    const d = parsePaycorDetail(raw("paycor-job.html"));
    expect([d.salaryMin, d.salaryMax]).toEqual([166_380, 191_977]);
    expect(d.description).toMatch(/Technical Account Manager/);
    expect(d.description).not.toMatch(/Pay Range/);
  });

  it("ApplicantPro (Revology): list JSON with place, hourly pay left out", () => {
    const rev = co({ name: "Revology Cars", ats: "applicantpro", slug: "revologycars", site: "17017" });
    const jobs = parseApplicantProList(fx("applicantpro"), rev);
    wellFormed(jobs);
    expect(jobs[0]).toMatchObject({ sourceId: "4239558", locations: ["Orlando, FL"], salaryMin: null, url: "https://revologycars.applicantpro.com/jobs/4239558" });
    const d = parseJobPostingLd(raw("applicantpro-job.html"));
    expect(d.salaryMin).toBeUndefined(); // per hour
    expect(d.locations).toEqual(["Orlando, FL"]);
  });

  it("Jibe (Rivian): every job with its full text, a link to its page, several places split", () => {
    const rivian = co({ name: "Rivian", region: "oc", ats: "jibe", host: "careers.rivian.com", site: "careers-home" });
    const [social, multi, lead] = parseJibe(fx("jibe-rivian"), rivian);
    expect(social!.title).toBe("Sr. Manager, Social & Content");
    expect(social!.url).toBe("https://careers.rivian.com/careers-home/jobs/37178");
    expect(social!.locations).toEqual(["El Segundo, California"]);
    expect(social!.postedAt).toBe(Date.parse("2026-11-19T17:29:00Z"));
    expect(social!.description).toMatch(/organic social[\s\S]*Qualifications/);
    expect(social!.description).not.toMatch(/<p>|&amp;/);
    expect(multi!.locations).toEqual(["Plymouth, Michigan", "Social Circle, Georgia"]);
    expect(lead!.remote).toBe(false);
  });

  it("pay ranges: yearly dollars only", () => {
    expect(payRange("$72,500.00 - $134,600.00")).toEqual({ salaryMin: 72_500, salaryMax: 134_600 });
    expect(payRange("$30 - $40 per hour")).toEqual({ salaryMin: null, salaryMax: null });
    expect(payRange(undefined)).toEqual({ salaryMin: null, salaryMax: null });
  });
});
