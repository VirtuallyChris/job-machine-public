/**
 * The "apply with Claude in Chrome" kit for one job: download links for its
 * PDFs (named per company, so downloads for different jobs never collide) and
 * a ready-to-paste prompt with everything Claude in Chrome needs to fill the
 * application -- taken from profile/application-answers.md -- and the rules
 * it must follow: the person signs in and creates accounts themselves, CAPTCHAs
 * are theirs, anything not covered is asked, and nothing is submitted without them.
 */

export interface ApplyPdf {
  kind: "resume" | "letter" | "portfolio";
  file: string; // name in the application folder
  download: string; // name it downloads as
}

/** "Unusual Machines, Inc." -> "UnusualMachines" (for file names). */
export function companySlug(company: string): string {
  const s = company
    .replace(/\b(inc|llc|corp|corporation|co|ltd)\b\.?/gi, "")
    .replace(/\(.*?\)/g, "")
    .replace(/[^A-Za-z0-9]+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean)
    .map((w) => w[0]!.toUpperCase() + w.slice(1))
    .join("");
  return s || "Company";
}

/** The kit's downloads, named "<prefix>_Resume_<Company>.pdf" (prefix from profile/person.json). */
export function applyPdfs(company: string, files: string[], prefix: string): ApplyPdf[] {
  const slug = companySlug(company);
  const out: ApplyPdf[] = [];
  const resume = files.find((f) => /resume/i.test(f) && /\.pdf$/i.test(f));
  const letter = files.find((f) => /cover/i.test(f) && /\.pdf$/i.test(f));
  if (resume) out.push({ kind: "resume", file: resume, download: `${prefix}_Resume_${slug}.pdf` });
  if (letter) out.push({ kind: "letter", file: letter, download: `${prefix}_Cover_Letter_${slug}.pdf` });
  const portfolio = files.find((f) => /portfolio/i.test(f) && /\.pdf$/i.test(f));
  if (portfolio) out.push({ kind: "portfolio", file: portfolio, download: `${prefix}_Portfolio_${slug}.pdf` });
  return out;
}

/** The answers file as plain lines: "**Email:** x" -> "Email: x", headings kept as section titles. */
export function answersAsText(markdown: string): string {
  const keep: string[] = [];
  let section = "";
  for (const raw of markdown.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith("# ")) continue; // the file's own title
    if (line.startsWith("## ")) {
      section = line.slice(3).trim();
      keep.push("", `${section}:`);
      continue;
    }
    if (!section || !line.startsWith("-")) continue; // intro prose is for Claude in this project, not the browser
    keep.push(line.replace(/\*\*/g, ""));
  }
  return keep.join("\n").trim();
}

const PDF_LABEL: Record<ApplyPdf["kind"], string> = { resume: "Resume", letter: "Cover letter", portfolio: "Portfolio" };

export function buildApplyPrompt(o: {
  company: string;
  title: string;
  url: string;
  pdfs: ApplyPdf[];
  folderPath: string; // where the PDFs also live, e.g. N:\job-machine\job-data\applications\<folder>
  answersMarkdown: string;
  /** profile/accomplishments.md: everything true about the person, for answering questions the answers file doesn't cover. */
  backgroundMarkdown?: string;
  coverLetterText: string | null;
}): string {
  const files = o.pdfs.length
    ? o.pdfs.map((p) => `- ${PDF_LABEL[p.kind]}: ${p.download}`).join("\n")
    : "- (no documents yet)";
  const parts = [
    `Please help me apply to this job using my Chrome browser.`,
    ``,
    `Job: ${o.title} at ${o.company}`,
    `Apply here: ${o.url || "(no link saved; ask me for it)"}`,
    ``,
    `Attach these files. I downloaded them to my Downloads folder (they're also at ${o.folderPath}):`,
    files,
    `Upload the portfolio only if the form asks for a portfolio, work samples, or an additional file.`,
    `If you can't attach files yourself, stop at that step and tell me which file goes where, and I'll attach it.`,
    ``,
    `Use only the information below to fill out the application.`,
    ``,
    answersAsText(o.answersMarkdown),
  ];
  if (o.backgroundMarkdown?.trim()) {
    parts.push(``, `My background (written about me in the third person, with notes on how to describe things; it's the only source for facts about me):`, `"""`, o.backgroundMarkdown.trim(), `"""`);
  }
  if (o.coverLetterText?.trim()) {
    parts.push(``, `Cover letter (paste this if the form has a text box for it instead of an upload):`, `"""`, o.coverLetterText.trim(), `"""`);
  }
  parts.push(
    ``,
    `Rules:`,
    `- If the site needs me to sign in or create an account, stop and let me do it myself, then continue from where we left off. Never enter or make up a password.`,
    `- Don't solve CAPTCHAs or "I'm not a robot" checks; ask me to do them.`,
    `- For open questions (why this company, tell us about yourself, a project you're proud of, short essays), write a brief answer in my voice from "My background". Use only facts it contains; never invent experience, employers, titles, numbers, dates, tools or credentials.`,
    `- Only stop to ask me if you absolutely can't answer without me (a required reference's name and contact details, for example). For anything else that isn't covered, answer the way I would, using my answers and my background. A question about my experience with something not in my background gets an honest "no" or "none", never an invented "yes".`,
    `- Leave any legal signature or "I certify" attestation for me, and keep filling in the rest of the form.`,
    `- If the site pre-fills fields from my resume, check them against the information above and fix anything wrong.`,
    `- When everything is filled in, stop BEFORE submitting. Show me a short summary of what you entered, point out any answer you had to infer, and wait for me to say "submit".`,
  );
  return parts.join("\n");
}
