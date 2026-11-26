import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readPerson } from "../src/profile.js";
import { answersAsText, applyPdfs, buildApplyPrompt, companySlug } from "../src/apply.js";

const ANSWERS = `# Standard application answers

Intro text for Claude, not for the browser.

## Contact

- **Name:** Jane Doe
- **Email:** jane@example.com

## Eligibility

- **Legally authorized to work in the US:** Yes
- **Will need visa sponsorship now or in the future:** No

## Voluntary self-identification

- **Gender:** Male
`;

describe("apply kit", () => {
  it("names downloads per company so they never collide", () => {
    expect(companySlug("Unusual Machines, Inc.")).toBe("UnusualMachines");
    expect(companySlug("United Parks & Resorts (SeaWorld)")).toBe("UnitedParksResorts");
    expect(applyPdfs("Disney", ["Jane_Doe_Resume.pdf", "Jane_Doe_Cover_Letter.pdf", "Jane_Doe_Portfolio.pdf", "Jane_Doe_Resume.docx", "tailor.json"], "Jane_Doe")).toEqual([
      { kind: "resume", file: "Jane_Doe_Resume.pdf", download: "Jane_Doe_Resume_Disney.pdf" },
      { kind: "letter", file: "Jane_Doe_Cover_Letter.pdf", download: "Jane_Doe_Cover_Letter_Disney.pdf" },
      { kind: "portfolio", file: "Jane_Doe_Portfolio.pdf", download: "Jane_Doe_Portfolio_Disney.pdf" },
    ]);
  });

  it("turns the answers file into plain lines, without the intro", () => {
    const text = answersAsText(ANSWERS);
    expect(text).toContain("Contact:\n- Name: Jane Doe");
    expect(text).toContain("- Will need visa sponsorship now or in the future: No");
    expect(text).toContain("- Gender: Male");
    expect(text).not.toMatch(/Intro text|\*\*/);
  });

  it("builds a prompt with the job, files, answers, letter and the safety rules", () => {
    const prompt = buildApplyPrompt({
      company: "Agility Robotics",
      title: "Head of Editorial",
      url: "https://example.com/apply",
      pdfs: applyPdfs("Agility Robotics", ["Jane_Doe_Resume.pdf"], "Jane_Doe"),
      folderPath: "N:\\job-machine\\job-data\\applications\\x",
      answersMarkdown: ANSWERS,
      backgroundMarkdown: "# Bank\n\n- Grew YouTube to 500K+ subscribers.",
      coverLetterText: "Dear team,\n\nHello.",
    });
    expect(prompt).toContain("Apply here: https://example.com/apply");
    expect(prompt).toContain("Resume: Jane_Doe_Resume_AgilityRobotics.pdf");
    expect(prompt).toContain("- Legally authorized to work in the US: Yes");
    expect(prompt).toContain('"""\nDear team,');
    expect(prompt).toMatch(/sign in or create an account, stop and let me do it myself/);
    expect(prompt).toMatch(/Never enter or make up a password/);
    expect(prompt).toMatch(/stop BEFORE submitting/);
    expect(prompt).toMatch(/Don't solve CAPTCHAs/);
    expect(prompt).toContain("Grew YouTube to 500K+ subscribers.");
    expect(prompt).toMatch(/never invent experience/);
    expect(prompt).toMatch(/Only stop to ask me if you absolutely can't answer without me/);
    expect(prompt).toMatch(/point out any answer you had to infer/);
  });
});

describe("person.json", () => {
  it("names files from the profile, with a neutral stand-in when it's missing", () => {
    const dir = mkdtempSync(join(tmpdir(), "jm-person-"));
    expect(readPerson(dir)).toMatchObject({ name: "Your Name", filePrefix: "Your_Name" });
    writeFileSync(join(dir, "person.json"), JSON.stringify({ name: "Jane Q. Doe", email: "jane@example.com" }));
    expect(readPerson(dir)).toMatchObject({ name: "Jane Q. Doe", email: "jane@example.com", filePrefix: "Jane_Q_Doe" });
    writeFileSync(join(dir, "person.json"), JSON.stringify({ name: "Jane Doe", filePrefix: "JDoe" }));
    expect(readPerson(dir).filePrefix).toBe("JDoe");
    writeFileSync(join(dir, "person.json"), "{ not json");
    expect(readPerson(dir).name).toBe("Your Name");
  });
});
