// Plain Word backup of a resume, from the same tailor.json as the PDF.
//   node tools/tailor/docx.mjs <tailor.json> <out.docx> <person.json>
// (build.py passes the profile's person.json: name and contact details.)
// Calibri (recruiters' PCs rarely have Geist), one column, real Word bullets,
// so forms that only take .docx parse it cleanly.

import { readFileSync, writeFileSync } from "node:fs";
import { AlignmentType, BorderStyle, Document, ExternalHyperlink, LevelFormat, Packer, Paragraph, Tab, TabStopType, TextRun } from "docx";

const [, , specPath, outPath, personPath] = process.argv;
if (!specPath || !outPath || !personPath) {
  console.error("usage: node docx.mjs <tailor.json> <out.docx> <person.json>");
  process.exit(1);
}
const r = JSON.parse(readFileSync(specPath, "utf8")).resume;
const person = JSON.parse(readFileSync(personPath, "utf8"));
const linkedin = (person.linkedin || "").replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/+$/, "");
const contact = [r.location, person.phone, person.email].filter(Boolean).join("  |  ");

const ACCENT = "C2461A";
const RIGHT_TAB = 12240 - 2 * 792;

const heading = (t) =>
  new Paragraph({
    spacing: { before: 140, after: 60 },
    border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: ACCENT, space: 1 } },
    children: [new TextRun({ text: t.toUpperCase(), bold: true, color: ACCENT, size: 21, characterSpacing: 20 })],
  });
const para = (children, spacing = { after: 40 }) => new Paragraph({ spacing, children });
const bullet = (t) => new Paragraph({ numbering: { reference: "bullets", level: 0 }, spacing: { after: 30 }, children: [new TextRun(t)] });

const kids = [
  new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: person.name.toUpperCase(), bold: true, size: 40, color: ACCENT, characterSpacing: 40 })] }),
  new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 40 }, children: [new TextRun({ text: r.headline, bold: true, size: 21 })] }),
  new Paragraph({
    alignment: AlignmentType.CENTER,
    spacing: { after: 60 },
    children: [
      new TextRun(linkedin ? `${contact}  |  ` : contact),
      ...(linkedin ? [new ExternalHyperlink({ link: `https://${linkedin}/`, children: [new TextRun({ text: linkedin, style: "Hyperlink" })] })] : []),
    ],
  }),
  heading("Summary"),
  para([new TextRun(r.summary)]),
  heading("Experience"),
];
for (const j of r.jobs) {
  kids.push(
    new Paragraph({
      spacing: { before: 100 },
      tabStops: [{ type: TabStopType.RIGHT, position: RIGHT_TAB }],
      children: [
        new TextRun({ text: j.company, bold: true, size: 22 }),
        ...(j.about ? [new TextRun({ text: `  ·  ${j.about}`, color: "62626E", size: 18 })] : []),
        new TextRun({ children: [new Tab()] }),
        new TextRun({ text: j.dates, bold: true }),
      ],
    }),
    para([new TextRun({ text: j.title, italics: true, color: ACCENT })]),
  );
  for (const b of j.bullets) kids.push(bullet(b));
}
kids.push(heading("Toolkit"));
for (const [k, v] of r.toolkit) kids.push(para([new TextRun({ text: `${k}: `, bold: true }), new TextRun(v)], { after: 20 }));
kids.push(heading("Education"));
kids.push(para([new TextRun({ text: r.education.school, bold: true }), new TextRun(`  |  ${r.education.degree}`)], { after: 20 }));
kids.push(para([new TextRun({ text: r.education.detail, color: "62626E" })]));

const doc = new Document({
  creator: person.name,
  title: `${person.name} Resume`,
  styles: { default: { document: { run: { font: "Calibri", size: 20 } } } },
  numbering: {
    config: [
      {
        reference: "bullets",
        levels: [{ level: 0, format: LevelFormat.BULLET, text: "•", alignment: AlignmentType.LEFT, style: { paragraph: { indent: { left: 300, hanging: 220 } } } }],
      },
    ],
  },
  sections: [{ properties: { page: { size: { width: 12240, height: 15840 }, margin: { top: 648, bottom: 648, left: 792, right: 792 } } }, children: kids }],
});
writeFileSync(outPath, await Packer.toBuffer(doc));
