"""Build one application's documents from its tailor.json.

    python tools/tailor/build.py job-data/applications/<folder>

Reads <folder>/tailor.json and writes, into the same folder (<P> is the
filePrefix from the profile's person.json, e.g. Jane_Doe):
    <P>_Resume.pdf          one page, Geist, orange letterhead
    <P>_Resume.docx         plain Word backup (Calibri) for forms that want Word
    <P>_Cover_Letter.pdf    same letterhead
    <P>_Cover_Letter.txt    for pasting into a text box
    <P>_Resume.html,
    <P>_Cover_Letter.html   web-page copies for the app's review viewer
    meta.json               ties the folder to its listing in the app

The profile folder (person.json, accomplishments bank, portfolio) is found
from PROFILE_DIR, else "profileDir" in .job-machine.local.json at the repo
root, else profile/ at the repo root.

PDFs are printed by Chrome (headless). The Word file needs `npm install` once
in tools/tailor (see CLAUDE.md). Run with -I is fine; nothing is imported
from the folder being built.
"""

import base64
import datetime
import html
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
CHROME_CANDIDATES = [
    r"C:\Program Files\Google\Chrome\Application\chrome.exe",
    r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
]

def _profile_dir():
    root = HERE.parent.parent
    if os.environ.get("PROFILE_DIR"):
        return Path(os.environ["PROFILE_DIR"])
    local = root / ".job-machine.local.json"
    if local.is_file():
        d = json.loads(local.read_text(encoding="utf8")).get("profileDir")
        if d:
            return Path(d)
    return root / "profile"


PROFILE_DIR = _profile_dir()
PORTFOLIO_DATA = PROFILE_DIR / "portfolio"
_PERSON_FILE = PROFILE_DIR / "person.json"
if not _PERSON_FILE.is_file():
    sys.exit(f"No person.json in {PROFILE_DIR}. Copy profile.example/ to profile/ (or set PROFILE_DIR) and fill it in.")
PERSON = json.loads(_PERSON_FILE.read_text(encoding="utf8"))
NAME = PERSON["name"]
PHONE = PERSON.get("phone", "")
EMAIL = PERSON.get("email", "")
LINKEDIN = PERSON.get("linkedin", "").removeprefix("https://").removeprefix("www.").rstrip("/")
PREFIX = PERSON.get("filePrefix") or re.sub(r"[^A-Za-z0-9]+", "_", NAME).strip("_")

FONTS = {n: base64.b64encode((HERE / "fonts" / f"Geist-{n}.ttf").read_bytes()).decode() for n in ["Regular", "Medium", "SemiBold"]}
FONT_CSS = "".join(
    f'@font-face {{ font-family:"GeistLocal"; font-weight:{w}; src:url(data:font/ttf;base64,{FONTS[n]}); }}\n'
    for w, n in [(400, "Regular"), (500, "Medium"), (600, "SemiBold")]
)

BASE_CSS = """
@page { size: Letter; margin: 0; }
:root { --ink:#1b1b20; --muted:#62626e; --line:#e5e3dd; --band:#d4501f; --accent:#c2461a; --tint:#fdf0e9; }
* { box-sizing:border-box; margin:0; padding:0; }
html { -webkit-print-color-adjust:exact; print-color-adjust:exact; }
body { font-family:"GeistLocal", sans-serif; color:var(--ink); width:8.5in; height:11in; background:#fff; }
.band { background:var(--band); color:#fff; display:flex; justify-content:space-between; align-items:flex-end; }
h1 { font-size:24pt; font-weight:600; letter-spacing:0.06em; line-height:1; text-transform:uppercase; }
/* No opacity, position or transforms on text: each one makes Chrome paint that
   text as a separate layer at the end of the PDF, and resume parsers then read
   it out of order (the contact block after Education, bullets after the Toolkit). */
.tag { margin-top:9px; font-size:9pt; font-weight:500; color:#fcf1ed; letter-spacing:0.01em; }
.contact { text-align:right; font-size:8.2pt; line-height:1.65; color:#fcf1ed; }
.contact a { color:#fcf1ed; text-decoration:none; font-weight:400; }
"""

RESUME_CSS = """
body { font-size:9.3pt; line-height:1.55; }
.band { padding:0.42in 0.6in 0.36in; }
main { padding:0.24in 0.6in 0; }
.stats { display:flex; gap:9px; }
.stat { flex:1; background:var(--tint); border-radius:10px; padding:9px 12px 8px; }
.stat .n { font-size:15pt; font-weight:600; letter-spacing:-0.02em; color:var(--accent); line-height:1.1; }
.stat .l { font-size:7.4pt; color:var(--muted); line-height:1.35; margin-top:3px; }
h2 { font-size:7.8pt; font-weight:600; letter-spacing:0.07em; text-transform:uppercase; color:var(--accent); margin:18px 0 8px; display:flex; align-items:center; gap:10px; }
h2::after { content:""; flex:1; height:1px; background:var(--line); }
.summary { color:#2c2c33; }
.job { margin-top:14px; }
.job:first-of-type { margin-top:2px; }
.jh { display:flex; justify-content:space-between; align-items:baseline; }
.co { font-weight:600; font-size:10.3pt; }
.co span { font-weight:400; font-size:8.7pt; color:var(--muted); }
.dates { font-variant-numeric:tabular-nums; font-size:8.2pt; color:var(--muted); }
.title { font-size:8.7pt; margin:1px 0 4px; }
.title .past { color:var(--muted); }
.title .arrow { color:var(--accent); padding:0 5px; }
.title .now { color:var(--accent); font-weight:600; }
ul { list-style:none; }
li { padding-left:14px; margin-top:3.5px; }
li::before { content:""; display:inline-block; width:4.5px; height:4.5px; border-radius:50%; background:var(--accent); margin:0 7.5px 0 -12px; vertical-align:0.18em; }
.tkrow { display:flex; gap:10px; margin-top:2px; }
.tkrow .k { width:112px; flex:none; font-weight:600; white-space:nowrap; }
.sep { color:var(--accent); padding:0 2px; }
.edu b { font-weight:600; }
.muted { color:var(--muted); }
"""

LETTER_CSS = """
body { font-size:10pt; line-height:1.6; }
.band { padding:0.42in 0.75in 0.36in; }
main { padding:0.42in 0.75in 0; }
.meta { color:var(--muted); font-size:9pt; margin-bottom:18px; }
p { margin-bottom:11px; }
a { color:var(--accent); text-decoration:none; font-weight:500; white-space:nowrap; }
.sign { margin-top:18px; }
.sign b { display:block; font-weight:600; font-size:11pt; margin-top:2px; }
"""

# The portfolio: the same letterhead and stat cards, then video cards with real
# thumbnails (profile/portfolio/thumbs) that link to each video. Two pages.
PORTFOLIO_CSS = """
@page { size: Letter; margin: 0.45in 0 0.5in; }
@page :first { margin-top: 0; }
body { font-size:9.3pt; line-height:1.5; height:auto; }
.band { padding:0.42in 0.6in 0.36in; }
main { padding:0.24in 0.6in 0; }
.stats { display:flex; gap:9px; }
.stat { flex:1; background:var(--tint); border-radius:10px; padding:9px 12px 8px; }
.stat .n { font-size:15pt; font-weight:600; letter-spacing:-0.02em; color:var(--accent); line-height:1.1; }
.stat .l { font-size:7.4pt; color:var(--muted); line-height:1.35; margin-top:3px; }
section { margin-top:24px; break-inside:avoid; }
.kicker { font-size:7.8pt; font-weight:600; letter-spacing:0.07em; text-transform:uppercase; color:var(--accent); }
.pt { font-size:15pt; font-weight:600; letter-spacing:-0.01em; margin:2px 0 8px; }
.chips { display:flex; flex-wrap:wrap; gap:6px; margin-bottom:12px; }
.chip { background:var(--tint); color:var(--accent); border-radius:999px; padding:3px 10px; font-size:8pt; font-weight:500; }
.grid { display:grid; grid-template-columns:repeat(3, 1fr); gap:14px 12px; }
.grid.two { grid-template-columns:repeat(2, 1fr); }
a.vid { color:var(--ink); text-decoration:none; display:block; }
.thumb { aspect-ratio:16/9; border-radius:8px; overflow:hidden; background:var(--line); }
.thumb img { width:100%; height:100%; object-fit:cover; display:block; }
.vt { font-weight:600; font-size:8.6pt; line-height:1.3; margin-top:6px; }
.vm { font-size:7.8pt; color:var(--muted); margin-top:1px; }
.feature { display:grid; grid-template-columns:1.4fr 1fr; gap:18px; align-items:center; margin-bottom:16px; }
.feature .vt { font-size:13pt; margin-top:0; }
.feature .big { font-size:22pt; font-weight:600; letter-spacing:-0.02em; color:var(--accent); line-height:1.1; margin-top:6px; }
.feature .vm { font-size:8.4pt; margin-top:4px; }
"""


LINK_RE = re.compile(r"\[([^\]]+)\]\((https?://[^)\s]+)\)")


def esc(s):
    return html.escape(str(s))


def with_links(s):
    """Escape text, turning [label](https://...) into a link."""
    out, last = [], 0
    for m in LINK_RE.finditer(s):
        out.append(esc(s[last:m.start()]))
        out.append(f'<a href="{esc(m.group(2))}">{esc(m.group(1))}</a>')
        last = m.end()
    out.append(esc(s[last:]))
    return "".join(out)


def contact_lines(location):
    lines = [esc(location)] if location else []
    if PHONE:
        lines.append(esc(PHONE))
    if EMAIL:
        lines.append(f'<a href="mailto:{esc(EMAIL)}">{esc(EMAIL)}</a>')
    if LINKEDIN:
        lines.append(f'<a href="https://{esc(LINKEDIN)}/">{esc(LINKEDIN)}</a>')
    return "<br>".join(lines)


def band(headline, location):
    return (
        f'<div class="band"><div><h1>{esc(NAME)}</h1><div class="tag">{esc(headline)}</div></div>'
        f'<div class="contact">{contact_lines(location)}</div></div>'
    )


def title_html(s):
    now, _, past = s.partition(" · ")
    out = f'<span class="now">{esc(now)}</span>'
    if past:
        out += '<span class="past"> · ' + '<span class="arrow">→</span>'.join(esc(x) for x in past.split(" → ")) + "</span>"
    return out


def job_html(j):
    company = esc(j["company"])
    if j.get("about"):
        company += f' <span>· {esc(j["about"])}</span>'
    bullets = "".join(f"<li>{esc(b)}</li>" for b in j["bullets"])
    return (
        f'<div class="job"><div class="jh"><div class="co">{company}</div><div class="dates">{esc(j["dates"])}</div></div>'
        f'<div class="title">{title_html(j["title"])}</div><ul>{bullets}</ul></div>'
    )


def resume_html(r):
    stats = "".join(f'<div class="stat"><div class="n">{esc(n)}</div><div class="l">{esc(l)}</div></div>' for n, l in r["stats"])
    toolkit = "".join(
        f'<div class="tkrow"><div class="k">{esc(k)}</div><div>{" <span class=sep>·</span> ".join(esc(x.strip()) for x in v.split(","))}</div></div>'
        for k, v in r["toolkit"]
    )
    e = r["education"]
    return f"""<!doctype html><html lang="en"><head><meta charset="utf-8"><title>{esc(NAME)} Resume</title>
<style>{FONT_CSS}{BASE_CSS}{RESUME_CSS}</style></head><body>
{band(r["headline"], r["location"])}
<main>
<div class="stats">{stats}</div>
<h2>Summary</h2><p class="summary">{esc(r["summary"])}</p>
<h2>Experience</h2>{"".join(job_html(j) for j in r["jobs"])}
<h2>Toolkit</h2><div class="tk">{toolkit}</div>
<h2>Education</h2><div class="edu"><b>{esc(e["school"])}</b> · {esc(e["degree"])}<br><span class="muted">{esc(e["detail"])}</span></div>
</main></body></html>"""


def letter_html(l, location):
    today = datetime.date.today().strftime("%B %d, %Y").replace(" 0", " ")
    body = "".join(f"<p>{with_links(p)}</p>" for p in l["paras"])
    return f"""<!doctype html><html lang="en"><head><meta charset="utf-8"><title>{esc(NAME)} Cover Letter</title>
<style>{FONT_CSS}{BASE_CSS}{LETTER_CSS}</style></head><body>
{band("Cover Letter · " + l["role"], location)}
<main><div class="meta">{today}</div>
<p>{esc(l["greeting"])}</p>{body}
<div class="sign">Best,<b>{esc(NAME)}</b></div></main></body></html>"""


def thumb(video_id):
    path = PORTFOLIO_DATA / "thumbs" / f"{video_id}.jpg"
    if not path.exists():
        return ""
    return f'<img alt="" src="data:image/jpeg;base64,{base64.b64encode(path.read_bytes()).decode()}">'


def video_card(v):
    meta = " · ".join(x for x in [v.get("channel"), v.get("views")] if x)
    return (f'<a class="vid" href="https://youtu.be/{esc(v["id"])}"><div class="thumb">{thumb(v["id"])}</div>'
            f'<div class="vt">{esc(v["title"])}</div><div class="vm">{esc(meta)}</div></a>')


def portfolio_section(s):
    chips = "".join(f'<span class="chip">{esc(c)}</span>' for c in s.get("chips", []))
    out = f'<section><div class="kicker">{esc(s["kicker"])}</div><div class="pt">{esc(s["title"])}</div><div class="chips">{chips}</div>'
    f = s.get("featured")
    if f:
        out += (f'<div class="feature"><a class="vid" href="https://youtu.be/{esc(f["id"])}"><div class="thumb">{thumb(f["id"])}</div></a>'
                f'<div><div class="kicker">Featured</div><div class="vt">{esc(f["title"])}</div><div class="big">{esc(f["views"])}</div>'
                f'<div class="vm">{esc(f.get("note", ""))} · youtu.be/{esc(f["id"])}</div></div></div>')
    videos = s.get("videos", [])
    if videos:
        out += '<div class="grid">' + "".join(video_card(v) for v in videos) + "</div>"
    return out + "</section>"


def portfolio_html(spec):
    data = json.loads((PORTFOLIO_DATA / "portfolio.json").read_text(encoding="utf8"))
    r, letter = spec["resume"], spec.get("letter") or {}
    order = (spec.get("portfolio") or {}).get("order") or data["default_order"]
    stats = "".join(f'<div class="stat"><div class="n">{esc(n)}</div><div class="l">{esc(l)}</div></div>' for n, l in r["stats"])
    role = letter.get("role") or spec["job"].get("title", "")
    sections = "".join(portfolio_section(data["sections"][k]) for k in order if k in data["sections"])
    return f"""<!doctype html><html lang="en"><head><meta charset="utf-8"><title>{esc(NAME)} Portfolio</title>
<style>{FONT_CSS}{BASE_CSS}{PORTFOLIO_CSS}</style></head><body>
{band("Portfolio · " + role, r["location"])}
<main><div class="stats">{stats}</div>{sections}</main></body></html>"""


def letter_text(l):
    paras = [LINK_RE.sub(lambda m: m.group(2), p) for p in l["paras"]]
    return "\n\n".join([l["greeting"], *paras, f"Best,\n{NAME}"]) + "\n"


def chrome():
    for c in CHROME_CANDIDATES:
        if os.path.exists(c):
            return c
    found = shutil.which("chrome") or shutil.which("chromium") or shutil.which("google-chrome")
    if found:
        return found
    sys.exit("Chrome or Edge is needed to print the PDFs.")


def print_pdf(html_text, out_pdf, tmp):
    src = Path(tmp) / (out_pdf.stem + ".html")
    src.write_text(html_text, encoding="utf8")
    # The same page, kept next to the PDF: the app's review viewer shows it so
    # the person can select text and leave notes.
    out_pdf.with_suffix(".html").write_text(html_text, encoding="utf8")
    subprocess.run(
        [chrome(), "--headless=new", "--disable-gpu", "--no-pdf-header-footer", "--virtual-time-budget=5000",
         f"--print-to-pdf={out_pdf}", src.resolve().as_uri()],
        check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=120,
    )
    pages = len(re.findall(rb"/Type\s*/Page[^s]", out_pdf.read_bytes()))
    return pages


def keyword_report(spec):
    """The posting's key phrases (tailor.json "keywords", picked when mapping the
    posting) that the resume and letter actually use, so screeners find them."""
    words = spec.get("keywords") or []
    if not words:
        return "keywords: none listed in tailor.json (add the posting's key phrases)"
    r, l = spec["resume"], spec.get("letter") or {}
    parts = [r["headline"], r["summary"], *(f"{n} {t}" for n, t in r["stats"]), *(v for _, v in r["toolkit"])]
    for j in r["jobs"]:
        parts += [j["company"], j.get("about", ""), j["title"], *j["bullets"]]
    resume_text = " ".join(parts).lower()
    letter_text_ = " ".join(l.get("paras", [])).lower()
    found = lambda text, w: re.search(r"(?<!\w)" + re.escape(w.lower()), text) is not None
    both = [w for w in words if found(resume_text, w) and found(letter_text_, w)]
    one = [w for w in words if w not in both and (found(resume_text, w) or found(letter_text_, w))]
    missing = [w for w in words if w not in both and w not in one]
    out = f"keywords: {len(both) + len(one)}/{len(words)} used"
    if one:
        out += f" | only in one document: {', '.join(one)}"
    if missing:
        out += f" | missing: {', '.join(missing)}  <-- add any that are true for you"
    return out


def main():
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    folder = Path(sys.argv[1]).resolve()
    spec = json.loads((folder / "tailor.json").read_text(encoding="utf8"))
    job, resume, letter = spec["job"], spec["resume"], spec.get("letter")

    with tempfile.TemporaryDirectory() as tmp:
        pages = print_pdf(resume_html(resume), folder / f"{PREFIX}_Resume.pdf", tmp)
        print(f"resume: {pages} page(s)" + ("  <-- over one page, trim it" if pages > 1 else ""))
        if letter:
            lp = print_pdf(letter_html(letter, letter.get("location", resume["location"])), folder / f"{PREFIX}_Cover_Letter.pdf", tmp)
            (folder / f"{PREFIX}_Cover_Letter.txt").write_text(letter_text(letter), encoding="utf8")
            print(f"cover letter: {lp} page(s)" + ("  <-- over one page, trim it" if lp > 1 else ""))
        if (PORTFOLIO_DATA / "portfolio.json").exists():
            pp = print_pdf(portfolio_html(spec), folder / f"{PREFIX}_Portfolio.pdf", tmp)
            print(f"portfolio: {pp} page(s)" + ("  <-- over two pages, drop a section" if pp > 2 else ""))
    print(keyword_report(spec))

    docx_script = HERE / "docx.mjs"
    if (HERE / "node_modules" / "docx").exists():
        subprocess.run(["node", str(docx_script), str(folder / "tailor.json"), str(folder / f"{PREFIX}_Resume.docx"), str(_PERSON_FILE)], check=True)
        print("word backup: written")
    else:
        print("word backup: skipped (run `npm install` in tools/tailor once)")

    meta_path = folder / "meta.json"
    meta = json.loads(meta_path.read_text(encoding="utf8")) if meta_path.exists() else {}
    meta.update({k: v for k, v in job.items() if v not in (None, "")})
    meta.setdefault("created", datetime.datetime.now().isoformat(timespec="seconds"))
    meta["built"] = datetime.datetime.now().isoformat(timespec="seconds")
    meta_path.write_text(json.dumps(meta, indent=2) + "\n", encoding="utf8")
    print(f"done: {folder}")


if __name__ == "__main__":
    main()
