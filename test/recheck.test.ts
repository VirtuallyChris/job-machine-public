import { describe, expect, it } from "vitest";
import { workdayDetailUrl } from "../src/recheck.js";
import type { Company } from "../src/search/config.js";

const boards = [
  { name: "Razer", region: "oc", ats: "workday", host: "razer.wd3.myworkdayjobs.com", tenant: "razer", site: "Careers" },
  { name: "Mazda", region: "oc", ats: "workday", host: "wd5.myworkdaysite.com", tenant: "mazdausa", site: "Mazda" },
  { name: "Descript", region: "remote-first", ats: "greenhouse", slug: "descript" },
] as Company[];

describe("checking a listing is still open", () => {
  it("turns a Workday job link into its job API call", () => {
    expect(workdayDetailUrl("https://razer.wd3.myworkdayjobs.com/Careers/job/Irvine-CA/Global-Head-of-Sales_JR2026007898", boards)).toBe(
      "https://razer.wd3.myworkdayjobs.com/wday/cxs/razer/Careers/job/Irvine-CA/Global-Head-of-Sales_JR2026007898",
    );
    expect(workdayDetailUrl("https://razer.wd3.myworkdayjobs.com/en-US/Careers/job/Irvine-CA/X_JR1", boards)).toBe(
      "https://razer.wd3.myworkdayjobs.com/wday/cxs/razer/Careers/job/Irvine-CA/X_JR1",
    );
    expect(workdayDetailUrl("https://wd5.myworkdaysite.com/recruiting/mazdausa/Mazda/job/Irvine-CA/Brand-Manager_R1", boards)).toBe(
      "https://wd5.myworkdaysite.com/wday/cxs/mazdausa/Mazda/job/Irvine-CA/Brand-Manager_R1",
    );
  });
  it("gives up on links it can't map, rather than guessing", () => {
    expect(workdayDetailUrl("https://unknown.wd1.myworkdayjobs.com/Site/job/X", boards)).toBeNull();
    expect(workdayDetailUrl("not a url", boards)).toBeNull();
  });
});
