// Job Machine page. Plain JS, no libraries. Everything that comes from a job
// board is put on the page as text (textContent), never as HTML.
"use strict";

const $ = (id) => document.getElementById(id);

function el(tag, attrs, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === "class") n.className = v;
    else if (k === "text") n.textContent = v;
    else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids.flat()) if (kid !== null && kid !== undefined && kid !== false) n.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  return n;
}

function toast(message, kind = "") {
  const box = $("toasts");
  const n = el("div", { class: `toast ${kind}`, role: kind === "error" ? "alert" : "status", text: message });
  box.append(n);
  setTimeout(() => {
    n.classList.add("out");
    setTimeout(() => n.remove(), 320);
  }, kind === "error" ? 4200 : 2200);
}

async function api(path, opts = {}) {
  const init = { headers: {}, credentials: "same-origin", ...opts };
  if (opts.body !== undefined) {
    init.method = opts.method || "POST";
    init.headers["content-type"] = "application/json";
    init.body = JSON.stringify(opts.body);
  }
  const r = await fetch(path, init);
  const body = await r.json().catch(() => ({}));
  if (r.status === 401 && body.login) {
    location.href = "/login";
    throw new Error("sign in first");
  }
  if (!r.ok) throw new Error(body.error || `error ${r.status}`);
  return body;
}

const STATUS_LABEL = {
  new: "New", tailor: "Make docs", ready: "Docs ready", applied: "Applied",
  interview: "Interviewing", offer: "Offer", rejected: "Rejected", passed: "Passed", archived: "Archived",
};
// The road a job travels; rail labels are short enough for the smallest phones.
const PATH = [["new", "New"], ["tailor", "Docs"], ["ready", "Ready"], ["applied", "Applied"], ["interview", "Interview"], ["offer", "Offer"]];
// Off the road: where "Reopen" puts a job back.
const REOPEN = { rejected: "applied", archived: "ready" };
// 👍 and 👎 are for deciding on a job. Once it's moving, they're out of the way.
const undecided = (j) => j.status === "new" || j.status === "passed";

function ago(ms) {
  if (!ms) return null;
  const d = Math.floor((Date.now() - ms) / 86_400_000);
  if (d <= 0) return "today";
  if (d === 1) return "yesterday";
  if (d < 30) return `${d}d ago`;
  return `${Math.floor(d / 30)}mo ago`;
}

function scoreClass(s) {
  return s >= 70 ? "score hi" : s >= 50 ? "score mid" : "score";
}

// ---------------------------------------------------------------- app state
let appState = null;
const filters = { status: "new", region: "", q: "", minScore: 50, sort: "score" };
let current = null; // the job open in the sheet

try {
  const saved = JSON.parse(localStorage.getItem("filters") || "{}");
  Object.assign(filters, saved);
  if (filters.status === "saved") filters.status = "new"; // the stage is gone
} catch {
  /* storage unavailable: defaults */
}
const saveFilters = () => {
  try {
    localStorage.setItem("filters", JSON.stringify(filters));
  } catch {
    /* fine */
  }
};

/** The area buttons and the "Add a job" area list come from the regions in config/search.json. */
let regionsShown = false;
function renderRegions() {
  if (regionsShown || !appState || !appState.regions) return;
  regionsShown = true;
  const own = Object.entries(appState.regions).filter(([k]) => k !== "remote");
  const seg = $("f-region");
  const remoteBtn = seg.querySelector('button[data-v="remote"]');
  for (const [k, label] of own) {
    const b = el("button", { type: "button", "data-v": k, text: (appState.regionButtons && appState.regionButtons[k]) || label });
    b.setAttribute("aria-pressed", String(filters.region === k));
    seg.insertBefore(b, remoteBtn);
  }
  const sel = $("a-region");
  for (const [k, label] of own.reverse()) sel.insertBefore(el("option", { value: k, text: label }), sel.firstChild);
  sel.selectedIndex = 0;
}

async function loadState() {
  try {
    appState = await api("/api/state");
  } catch (err) {
    $("scan-text").textContent = err.message;
    return;
  }
  renderRegions();
  const s = appState.scan;
  const pill = $("scan-pill");
  pill.classList.toggle("running", s.running);
  pill.classList.toggle("ok", !s.running && !!s.last);
  if (s.running) $("scan-text").textContent = `Scanning ${s.done}/${s.total}${s.current ? ` · ${s.current}` : ""}`;
  else if (s.last) $("scan-text").textContent = `${s.last.newJobs} new · scanned ${ago(s.last.finishedAt)}`;
  else $("scan-text").textContent = "No scan yet";
  $("btn-scan").disabled = s.running;

  const warnings = [appState.configWarning, ...(s.warnings || [])].filter(Boolean);
  const upd = appState.update;
  if (upd && upd.lastResult === "failed") warnings.unshift("The latest app update failed its checks; the previous version is still running (details in job-data/update.log).");
  $("banner").hidden = !warnings.length;
  $("banner").textContent = warnings.join(" · ");
  return appState;
}

let pollTimer = null;
function schedulePoll() {
  clearTimeout(pollTimer);
  const running = appState && appState.scan.running;
  pollTimer = setTimeout(async () => {
    const wasRunning = running;
    await loadState();
    if (wasRunning && !appState.scan.running) loadJobs();
    schedulePoll();
  }, running ? 3000 : 30000);
}

// ---------------------------------------------------------------- tabs
const TITLES = { jobs: "Jobs", pipeline: "Pipeline", profile: "Profile", settings: "Settings" };
function showTab(tab) {
  if (!TITLES[tab]) tab = "jobs";
  for (const b of document.querySelectorAll(".nav-btn")) b.setAttribute("aria-current", b.dataset.tab === tab ? "page" : "false");
  for (const s of document.querySelectorAll(".tab")) s.hidden = s.id !== `tab-${tab}`;
  $("page-title").textContent = TITLES[tab];
  if (location.hash !== `#${tab}`) history.replaceState(null, "", `#${tab}`);
  if (tab === "jobs") loadJobs();
  if (tab === "pipeline") loadPipeline();
  if (tab === "profile") loadProfile();
  if (tab === "settings") loadSettings();
}
for (const b of document.querySelectorAll(".nav-btn")) b.addEventListener("click", () => showTab(b.dataset.tab));
/** "#job=<id>" (the link in a phone alert): the job list with that job open. */
function route(hash) {
  const m = hash.match(/^job=(.+)$/);
  if (!m) return showTab(hash || "jobs");
  showTab("jobs");
  openJob(decodeURIComponent(m[1]));
}
window.addEventListener("hashchange", () => route(location.hash.slice(1)));

// ---------------------------------------------------------------- jobs list
function setupSeg(id, key) {
  const seg = $(id);
  const sync = () => {
    for (const b of seg.querySelectorAll("button")) b.setAttribute("aria-pressed", String(b.dataset.v === filters[key]));
  };
  seg.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    filters[key] = b.dataset.v;
    sync();
    saveFilters();
    loadJobs();
  });
  sync();
}
setupSeg("f-status", "status");
setupSeg("f-region", "region");
setupSeg("f-sort", "sort");
$("f-score").value = filters.minScore;
$("f-score-out").textContent = filters.minScore;
$("f-score").addEventListener("input", () => {
  filters.minScore = Number($("f-score").value);
  $("f-score-out").textContent = filters.minScore;
});
$("f-score").addEventListener("change", () => {
  saveFilters();
  loadJobs();
});
let qTimer = null;
$("f-q").value = filters.q;
$("f-q").addEventListener("input", () => {
  clearTimeout(qTimer);
  qTimer = setTimeout(() => {
    filters.q = $("f-q").value.trim();
    saveFilters();
    loadJobs();
  }, 250);
});

let jobsLoad = 0; // only the newest request gets to draw
async function loadJobs() {
  const load = ++jobsLoad;
  const p = new URLSearchParams({ status: filters.status, minScore: String(filters.minScore), sort: filters.sort });
  if (filters.region) p.set("region", filters.region);
  if (filters.q) p.set("q", filters.q);
  const list = $("jobs-list");
  const slow = setTimeout(() => {
    if (!list.children.length) list.replaceChildren(...Array.from({ length: 4 }, () => el("li", { class: "skeleton", "aria-hidden": "true" })));
  }, 120);
  let data;
  try {
    data = await api(`/api/jobs?${p}`);
  } catch (err) {
    clearTimeout(slow);
    $("jobs-count").textContent = err.message;
    return;
  } finally {
    clearTimeout(slow);
  }
  if (load !== jobsLoad) return;
  list.classList.toggle("still", liveRender);
  list.replaceChildren(...data.jobs.map(jobCard));
  $("jobs-empty").hidden = data.jobs.length > 0;
  $("jobs-count").textContent = `${data.jobs.length} job${data.jobs.length === 1 ? "" : "s"}`;
}

function regionLabel(r) {
  return (appState && appState.regions[r]) || r || "";
}

function jobCard(j, i) {
  const tags = [];
  if (j.status !== "new") tags.push(el("span", { class: j.status === "passed" ? "tag bad" : "tag accent", text: STATUS_LABEL[j.status] || j.status }));
  if (j.documents && j.documents.files.length) tags.push(el("span", { class: "tag good", text: "Resume ready" }));
  if (j.region) tags.push(el("span", { class: "tag", text: regionLabel(j.region) }));
  if (j.closed_at) tags.push(el("span", { class: "tag", text: "No longer listed" }));
  const meta = [j.location, j.pay, ago(j.posted_at || j.first_seen)].filter(Boolean).join(" · ");
  const like = el("button", { type: "button", title: "Make docs", "aria-label": "Make docs", class: j.rating === 1 ? "on" : null, text: "👍" });
  const dislike = el("button", { type: "button", title: "Not for me", "aria-label": "Not for me", class: j.rating === -1 ? "on" : null, text: "👎" });
  like.addEventListener("click", async (e) => {
    e.stopPropagation();
    like.classList.toggle("on");
    toast(likeMessage(await rate(j, 1)));
    loadJobs();
  });
  dislike.addEventListener("click", async (e) => {
    e.stopPropagation();
    dislike.classList.toggle("on");
    await rate(j, -1);
    if (j.rating !== -1) openJob(j.id, { showReasons: true });
    loadJobs();
  });
  return el(
    "li",
    { class: `job${j.closed_at ? " closed" : ""}${current && current.id === j.id ? " active" : ""}`, style: `--i:${i}`, "data-id": j.id, onclick: () => openJob(j.id) },
    el("span", { class: scoreClass(j.score), text: j.score, title: "Fit score" }),
    el("div", {}, el("h3", { text: j.title }), el("div", { class: "company", text: j.company }), el("div", { class: "meta", text: meta }), tags.length ? el("div", { class: "tags" }, tags) : null),
    undecided(j) ? el("div", { class: "quick" }, like, dislike) : null,
  );
}

// 👍 sends the job on: to Make docs, or straight to Docs ready if it already has them.
function likePatch(j) {
  const hasDocs = j.documents && j.documents.files.some((f) => /resume/i.test(f.name));
  return { rating: 1, status: hasDocs ? "ready" : "tailor", reasons: [] };
}

const likeMessage = (j) => (j.status === "ready" ? "Docs are ready" : "Queued for docs");

async function rate(j, rating) {
  if (rating === 1) return api(`/api/jobs/${encodeURIComponent(j.id)}`, { body: likePatch(j) });
  const patch = { rating: j.rating === rating ? null : rating };
  if (rating === -1 && j.rating !== -1) patch.status = "passed";
  if (rating === -1 && j.rating === -1 && j.status === "passed") patch.status = "new";
  return api(`/api/jobs/${encodeURIComponent(j.id)}`, { body: patch });
}

// ---------------------------------------------------------------- detail sheet
function markActive() {
  for (const li of document.querySelectorAll(".job")) li.classList.toggle("active", !!current && li.dataset.id === current.id);
}

function closeSheet() {
  const sheet = $("sheet");
  const back = $("sheet-backdrop");
  sheet.classList.remove("open");
  back.classList.remove("open");
  document.body.classList.remove("detail-open");
  current = null;
  markActive();
  setTimeout(() => {
    if (!sheet.classList.contains("open")) {
      sheet.hidden = true;
      back.hidden = true;
    }
  }, 360);
}
$("sheet-close").addEventListener("click", closeSheet);

// Swipe down to close, on phones: from the handle at any time, or from anywhere
// in the job once it's scrolled to the top. Fields and sideways-scrolling rows
// keep their own touches. Far enough or fast enough closes; otherwise it springs back.
(function sheetSwipe() {
  const CLOSE_AT = 110; // px
  const FLICK = 0.5; // px per ms
  const sheet = $("sheet");
  const back = $("sheet-backdrop");
  const sideways = window.matchMedia("(min-width: 860px)"); // the sheet is a side panel there
  let drag = null;

  sheet.addEventListener("touchstart", (e) => {
    drag = null;
    if (sideways.matches || e.touches.length !== 1) return;
    const onHandle = e.target.closest(".sheet-head");
    if (!onHandle && (sheet.scrollTop > 0 || e.target.closest("input, textarea, select, .prompt, .seg"))) return;
    const t = e.touches[0];
    drag = { x: t.clientX, y: t.clientY, moved: 0, speed: 0, at: e.timeStamp, active: false };
  }, { passive: true });

  sheet.addEventListener("touchmove", (e) => {
    if (!drag) return;
    const t = e.touches[0];
    const dx = t.clientX - drag.x;
    const dy = t.clientY - drag.y;
    if (!drag.active) {
      if (Math.abs(dx) < 6 && Math.abs(dy) < 6) return;
      if (dy <= 0 || Math.abs(dx) > dy) {
        drag = null; // scrolling up or sideways: not ours
        return;
      }
      drag.active = true;
      sheet.classList.add("dragging");
      back.classList.add("dragging");
    }
    e.preventDefault();
    const moved = Math.max(0, dy);
    drag.speed = (moved - drag.moved) / Math.max(1, e.timeStamp - drag.at);
    drag.moved = moved;
    drag.at = e.timeStamp;
    sheet.style.transform = `translateY(${moved}px)`;
    back.style.opacity = String(Math.max(0, 1 - moved / sheet.offsetHeight));
  }, { passive: false });

  const release = (e, cancelled) => {
    if (!drag || !drag.active) {
      drag = null;
      return;
    }
    const flicked = drag.speed > FLICK && e.timeStamp - drag.at < 100; // a pause before letting go isn't a flick
    const close = !cancelled && (drag.moved > CLOSE_AT || flicked);
    drag = null;
    sheet.classList.remove("dragging");
    back.classList.remove("dragging");
    sheet.style.transform = "";
    back.style.opacity = "";
    if (close) closeSheet();
  };
  sheet.addEventListener("touchend", (e) => release(e, false));
  sheet.addEventListener("touchcancel", (e) => release(e, true));
})();
$("sheet-backdrop").addEventListener("click", closeSheet);
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  if (!$("viewer").hidden) closeViewer();
  else if (!$("sheet").hidden) closeSheet();
});

async function openJob(id, opts = {}) {
  let j;
  try {
    j = await api(`/api/jobs/${encodeURIComponent(id)}`);
  } catch (err) {
    toast(err.message, "error");
    return;
  }
  const switching = !current || current.id !== j.id;
  current = j;
  renderSheet(opts);
  const sheet = $("sheet");
  const back = $("sheet-backdrop");
  sheet.hidden = false;
  back.hidden = false;
  if (switching) sheet.scrollTop = 0;
  requestAnimationFrame(() => {
    sheet.classList.add("open");
    back.classList.add("open");
    document.body.classList.add("detail-open");
  });
  markActive();
}

// The apply kit: one row per document, each opening the review page on it
// (Claude fills in the forms, so nothing here downloads), and a prompt to
// paste into Claude in Chrome. Sent applications drop the prompt.
async function loadApplyKit(j) {
  let kit;
  try {
    kit = await api(`/api/apply/${encodeURIComponent(j.id)}`);
  } catch (err) {
    $("d-docs").replaceChildren(el("p", { class: "hint", text: err.message }));
    return;
  }
  if (!current || current.id !== j.id) return; // another job was opened meanwhile
  const sent = ["applied", "interview", "offer", "rejected"].includes(j.status);
  const pdfs = kit.pdfs.map((p) =>
    el(
      "button",
      { type: "button", class: "pdf", onclick: () => openViewer(j.documents.folder, p.kind) },
      el("span", { class: "pdf-icon", "aria-hidden": "true", text: "PDF" }),
      el(
        "span",
        { class: "pdf-name" },
        el("b", { text: { resume: "Resume", letter: "Cover letter", portfolio: "Portfolio" }[p.kind] || p.kind }),
        el("small", { text: sent ? "View what you sent" : p.kind === "portfolio" ? "View" : "Review & leave notes" }),
      ),
      el("span", { class: "pdf-go", "aria-hidden": "true", text: "›" }),
    ),
  );
  const parts = [...pdfs];
  if (!sent && kit.prompt) {
    parts.push(
      el(
        "div",
        { class: "apply-kit" },
        el("h3", { text: "Apply with Claude in Chrome" }),
        el("ol", {}, el("li", { text: "Save the PDFs from the review page's PDF ↗ button (the portfolio only if the form asks for one)." }), el("li", { text: "Copy the prompt and paste it into Claude in Chrome." }), el("li", { text: "Sign in or create an account yourself if the site asks; Claude stops before Submit for your OK." })),
        el("button", { type: "button", class: "btn primary", onclick: () => copyText(kit.prompt).then(() => toast("Prompt copied. Paste it into Claude in Chrome.")) }, "Copy prompt"),
        el("details", {}, el("summary", { text: "Show prompt" }), el("pre", { class: "prompt", text: kit.prompt })),
      ),
    );
  }
  $("d-docs").replaceChildren(...parts);
}

// Clipboard: the modern API only works on https or localhost; the app is plain
// http on the LAN, so fall back to a hidden textarea.
async function copyText(text) {
  if (navigator.clipboard && window.isSecureContext) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const ta = el("textarea", { style: "position:fixed;top:-1000px;opacity:0", "aria-hidden": "true" });
  ta.value = text;
  document.body.append(ta);
  ta.select();
  const ok = document.execCommand("copy");
  ta.remove();
  if (!ok) throw new Error("copy failed");
}

function renderSheet(opts = {}) {
  const j = current;
  $("d-score").className = scoreClass(j.score) + " big";
  $("d-score").textContent = j.score;
  $("d-title").textContent = j.title;
  $("d-company").textContent = j.company;
  $("d-meta").textContent = [j.location, j.pay, j.posted_at ? `posted ${ago(j.posted_at)}` : `found ${ago(j.first_seen)}`, j.closed_at ? "no longer listed" : null].filter(Boolean).join(" · ");
  const open = $("d-open");
  if (j.url) {
    open.href = j.url;
    open.hidden = false;
  } else open.hidden = true;
  // Job search sites (Himalayas sits behind a Cloudflare check) can fail to open;
  // a search usually finds the same job on the company's own careers page.
  const viaSearchSite = ["himalayas", "themuse", "remotive", "adzuna"].includes(j.source);
  $("d-find-row").hidden = !viaSearchSite;
  if (viaSearchSite) $("d-find").href = `https://www.google.com/search?q=${encodeURIComponent(`"${j.company}" "${j.title}" careers`)}`;
  $("d-like").hidden = !undecided(j);
  $("d-dislike").hidden = !undecided(j);
  $("d-dislike").classList.toggle("on", j.rating === -1);

  const reasons = new Set(j.reasons || []);
  $("d-reasons").hidden = !(j.rating === -1 || opts.showReasons);
  $("d-reason-chips").replaceChildren(
    ...(appState ? appState.reasons : []).map((r) =>
      el("button", {
        type: "button",
        "aria-pressed": String(reasons.has(r)),
        text: r,
        onclick: async () => {
          reasons.has(r) ? reasons.delete(r) : reasons.add(r);
          current = await api(`/api/jobs/${encodeURIComponent(j.id)}`, { body: { reasons: [...reasons] } });
          renderSheet({ showReasons: true });
        },
      }),
    ),
  );

  renderStages(j);

  const docs = $("d-docs");
  if (j.documents && j.documents.files.length) {
    docs.replaceChildren(el("div", { class: "skeleton", style: "height:120px" }));
    loadApplyKit(j);
  } else if (j.status === "tailor") {
    docs.replaceChildren(el("p", { class: "hint", text: "Queued. Ask Claude to “make the docs for my queue” and the tailored resume and cover letter will appear here." }));
  } else {
    docs.replaceChildren(el("p", { class: "hint", text: undecided(j) ? "No resume for this job yet. Tap 👍 Make docs to queue a tailored resume and cover letter." : "No documents for this job." }));
  }

  // Never overwrite a note that's being typed.
  if (document.activeElement !== $("d-notes") && !notesTimer) $("d-notes").value = j.notes || "";
  $("d-breakdown").replaceChildren(
    ...(j.breakdown || []).map(([label, pts]) => el("li", {}, el("span", { text: label }), el("b", { class: pts < 0 ? "neg" : null, text: pts > 0 ? `+${pts}` : String(pts) }))),
  );
  $("d-desc").textContent = j.description || "No description stored for this job.";
}

async function moveJob(status) {
  const j = current;
  const body = { status };
  if (status === "new") Object.assign(body, { rating: null, reasons: [] }); // back to deciding
  else if (undecided(j)) Object.assign(body, { rating: 1, reasons: [] }); // past deciding, so it's a yes
  current = await api(`/api/jobs/${encodeURIComponent(j.id)}`, { body });
  renderSheet();
  refreshVisible();
  toast(`Moved to ${STATUS_LABEL[current.status]}`);
}

function renderStages(j) {
  const at = PATH.findIndex(([s]) => s === j.status);
  const off = $("d-stage-off");
  off.hidden = at >= 0;
  off.textContent = at >= 0 ? "" : STATUS_LABEL[j.status];
  off.className = j.status === "archived" ? "tag" : "tag bad";
  $("d-steps").replaceChildren(
    ...PATH.map(([s, label], i) =>
      el("button", {
        type: "button",
        class: i === at ? "step now" : i < at ? "step done" : "step",
        "aria-current": i === at ? "step" : null,
        "aria-label": `${i === at ? "Now at" : "Move to"} ${STATUS_LABEL[s]}`,
        text: label,
        onclick: () => i !== at && moveJob(s),
      }),
    ),
  );
  const back = at > 0 ? PATH[at - 1][0] : REOPEN[j.status];
  const next = at > 0 && at < PATH.length - 1 ? PATH[at + 1][0] : null; // from New, 👍 is the way forward
  const side = (status, text) => el("button", { type: "button", class: "step-side", text, onclick: () => moveJob(status) });
  $("d-moves").replaceChildren(
    ...[
      back ? el("button", { type: "button", class: "btn", "aria-label": `Back to ${STATUS_LABEL[back]}`, text: at > 0 ? `← ${STATUS_LABEL[back]}` : `Reopen at ${STATUS_LABEL[back]}`, onclick: () => moveJob(back) }) : null,
      next ? el("button", { type: "button", class: "btn step-next", "aria-label": `Forward to ${STATUS_LABEL[next]}`, text: `${STATUS_LABEL[next]} →`, onclick: () => moveJob(next) }) : null,
      at >= 3 ? side("rejected", "Rejected") : null,
      at > 0 ? side("archived", "Archive") : null,
    ].filter(Boolean),
  );
}

$("d-like").addEventListener("click", async () => {
  toast(likeMessage(await rate(current, 1)));
  current = await api(`/api/jobs/${encodeURIComponent(current.id)}`);
  renderSheet();
  refreshVisible();
});
$("d-dislike").addEventListener("click", async () => {
  await rate(current, -1);
  current = await api(`/api/jobs/${encodeURIComponent(current.id)}`);
  renderSheet({ showReasons: current.rating === -1 });
  refreshVisible();
});
let notesTimer = null;
$("d-notes").addEventListener("input", () => {
  clearTimeout(notesTimer);
  const id = current.id;
  const text = $("d-notes").value;
  notesTimer = setTimeout(() => {
    notesTimer = null;
    api(`/api/jobs/${encodeURIComponent(id)}`, { body: { notes: text } }).catch(() => {});
  }, 600);
});

function refreshVisible() {
  if (!$("tab-jobs").hidden) loadJobs();
  if (!$("tab-pipeline").hidden) loadPipeline();
}

// ---------------------------------------------------------------- live updates
// Every few seconds the page asks whether anything changed: a job's stage, new
// documents, the bank. A session filling in an application or Claude building
// documents then shows up without a refresh. It redraws only on a change, and
// only while you're looking, with no entrance animation.
const LIVE_MS = 4000;
let liveRender = false;
let liveToken = null;
let liveBusy = false;

async function liveRefresh() {
  liveRender = true;
  try {
    await Promise.all([
      loadState(),
      !$("tab-jobs").hidden ? loadJobs() : null,
      !$("tab-pipeline").hidden ? loadPipeline() : null,
      !$("tab-profile").hidden ? loadProfile() : null,
    ]);
    if (current) {
      const id = current.id;
      const j = await api(`/api/jobs/${encodeURIComponent(id)}`);
      if (current && current.id === id && JSON.stringify(j) !== JSON.stringify(current)) {
        current = j;
        renderSheet();
      }
    }
  } finally {
    liveRender = false;
  }
}

async function checkForChanges() {
  if (document.hidden || liveBusy) return;
  liveBusy = true;
  try {
    const { token } = await api("/api/changes");
    if (liveToken && token !== liveToken) await liveRefresh();
    liveToken = token;
  } catch {
    // Offline or restarting; the next check tries again.
  } finally {
    liveBusy = false;
  }
}
setInterval(checkForChanges, LIVE_MS);
document.addEventListener("visibilitychange", checkForChanges);
checkForChanges();

// ---------------------------------------------------------------- pipeline
// Listed by what needs you first. "when" labels the date the job reached the stage.
const LANES = [
  { s: "offer", label: "Offers", when: "Offer" },
  { s: "interview", label: "Interviewing", when: "Interview" },
  { s: "ready", label: "Ready to apply", when: "Docs ready", hint: "The docs are done. Tell Claude “apply to my ready jobs” and it fills them in, one Chrome tab each.", sort: "score" },
  { s: "tailor", label: "Making docs", when: "Queued", hint: "Waiting on Claude. Say “make docs” to get them.", sort: "score" },
  { s: "applied", label: "Applied", when: "Applied", hint: "Sent. Waiting to hear back." },
];
// Its own lane, under Applied: a no is news, not something to dig for in Closed.
const REJECTED_LANE = { s: "rejected", label: "Rejected", when: "Rejected", hint: "They passed. Kept as the record of what you sent." };
const CLOSED_LANES = [{ s: "archived", label: "Archived", when: "Archived" }];
// The stages in the order a job moves through them.
const RAIL = [["tailor", "Docs"], ["ready", "Ready"], ["applied", "Applied"], ["interview", "Interview"], ["offer", "Offer"]];
const SUMMARY = [["offer", "offer"], ["interview", "interviewing"], ["applied", "applied"], ["ready", "ready to send"], ["tailor", "making docs"]];

// "Interview today" read like an interview was today, so this lane says how
// many there have been ("Interviews: 3" heads the job's notes) and since when.
function interviewLine(j) {
  const n = Number((/^Interviews:\s*(\d+)/m.exec(j.notes || "") || [])[1] || 0);
  const since = j.status_at ? new Date(j.status_at).toLocaleDateString("en-US", { month: "short", day: "numeric" }) : "";
  return [n ? `${n} interview${n === 1 ? "" : "s"}` : "Interviewing", since && `since ${since}`].filter(Boolean).join(" · ");
}

function pipelineCard(j, lane, i) {
  // A posting that closed matters only while you could still send to it.
  const gone = j.closed_at && ["tailor", "ready"].includes(j.status);
  const li = el(
    "li",
    {},
    el(
      "button",
      { type: "button", class: "pipe-card", onclick: () => openJob(j.id) },
      el("span", { class: "pipe-avatar", "aria-hidden": "true", text: (j.company.trim()[0] || "?").toUpperCase() }),
      el(
        "span",
        { class: "pipe-main" },
        el("b", { text: j.title }),
        el("span", { class: "pipe-co", text: `${j.company}${j.location ? " · " + j.location : ""}` }),
        gone
          ? el("span", { class: "pipe-when pipe-gone", text: "No longer listed" })
          : el("span", { class: "pipe-when", text: lane.s === "interview" ? interviewLine(j) : `${lane.when} ${ago(j.status_at) || ""}`.trim() }),
      ),
      lane.sort === "score" ? el("span", { class: scoreClass(j.score), title: "Fit score", text: j.score }) : null,
    ),
  );
  li.style.setProperty("--i", i);
  return li;
}

function pipelineLane(lane, jobs) {
  const sorted = [...jobs].sort(lane.sort === "score" ? (a, b) => b.score - a.score : (a, b) => (b.status_at || 0) - (a.status_at || 0));
  return el(
    "section",
    { class: `lane stage-${lane.s}`, id: `lane-${lane.s}` },
    el(
      "div",
      { class: "lane-head" },
      el("h3", { text: lane.label }),
      el("span", { class: "lane-count", text: String(jobs.length) }),
      lane.hint ? el("p", { class: "lane-hint", text: lane.hint }) : null,
    ),
    el("ul", {}, sorted.map((j, i) => pipelineCard(j, lane, i))),
  );
}

async function loadPipeline() {
  const data = await api("/api/jobs?status=pipeline&closed=1");
  const by = {};
  for (const j of data.jobs) (by[j.status] ||= []).push(j);
  const n = (s) => (by[s] || []).length;
  const total = LANES.reduce((sum, l) => sum + n(l.s), 0);

  const bar = el("div", { class: `pipe-bar${total ? "" : " none"}`, "aria-hidden": "true" });
  for (const [s] of RAIL) {
    if (!n(s)) continue;
    const part = el("span", { class: `stage-${s}` });
    part.style.flexGrow = n(s);
    bar.append(part);
  }
  const hero = el(
    "div",
    { class: "pipe-hero" },
    el("p", { class: "pipe-label", text: total === 1 ? "Application in play" : "Applications in play" }),
    el("p", { class: "pipe-total", text: String(total) }),
    el("p", { class: "pipe-sub", text: [...SUMMARY, ["rejected", "rejected"]].filter(([s]) => n(s)).map(([s, word]) => `${n(s)} ${word}`).join(" · ") || "Tap 👍 on a job to get started." }),
    bar,
    el(
      "div",
      { class: "pipe-rail" },
      RAIL.map(([s, label]) =>
        el(
          "button",
          { type: "button", class: `stage-${s}`, disabled: !n(s), "aria-label": `${label}: ${n(s)}`, onclick: () => $(`lane-${s}`)?.scrollIntoView({ behavior: "smooth" }) },
          el("b", { text: String(n(s)) }),
          el("span", { text: label }),
        ),
      ),
    ),
  );

  const closed = CLOSED_LANES.filter((l) => n(l.s));
  const closedCount = closed.reduce((sum, l) => sum + n(l.s), 0);
  const board = $("board");
  const closedOpen = !!board.querySelector(".pipe-closed[open]");
  board.classList.toggle("still", liveRender);
  board.replaceChildren(
    hero,
    ...LANES.filter((l) => n(l.s)).map((l) => pipelineLane(l, by[l.s])),
    n("rejected") ? pipelineLane(REJECTED_LANE, by.rejected) : null,
    closedCount ? el("details", { class: "pipe-closed", open: closedOpen }, el("summary", { text: `Closed (${closedCount})` }), closed.map((l) => pipelineLane(l, by[l.s]))) : null,
  );
}

// ---------------------------------------------------------------- profile (tiny, safe markdown)
function inline(text) {
  const out = [];
  const re = /(\*\*[^*]+\*\*|`[^`]+`)/g;
  let last = 0;
  for (const m of text.matchAll(re)) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const t = m[0];
    out.push(t.startsWith("**") ? el("strong", { text: t.slice(2, -2) }) : el("code", { text: t.slice(1, -1) }));
    last = m.index + t.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}
function renderMarkdown(md) {
  const nodes = [];
  let list = null;
  let para = [];
  const flush = () => {
    if (para.length) nodes.push(el("p", {}, inline(para.join(" "))));
    para = [];
  };
  for (const raw of md.split(/\r?\n/)) {
    const line = raw.trimEnd();
    const h = line.match(/^(#{1,3})\s+(.*)$/);
    const li = line.match(/^\s*[-*]\s+(.*)$/);
    if (h) {
      flush();
      list = null;
      nodes.push(el(`h${h[1].length}`, {}, inline(h[2])));
    } else if (li) {
      flush();
      if (!list) {
        list = el("ul");
        nodes.push(list);
      }
      list.append(el("li", {}, inline(li[1])));
    } else if (!line.trim()) {
      flush();
      list = null;
    } else if (!line.startsWith(">") && !line.startsWith("<!--")) {
      list = null;
      para.push(line.trim());
    }
  }
  flush();
  return nodes;
}
async function loadProfile() {
  const { markdown } = await api("/api/profile");
  $("profile").replaceChildren(...(markdown ? renderMarkdown(markdown) : [el("p", { class: "muted", text: "profile/accomplishments.md is empty." })]));
}

// ---------------------------------------------------------------- settings
const hourSel = $("s-scan-hour");
for (let h = 0; h < 24; h++) hourSel.append(el("option", { value: String(h), text: new Date(2000, 0, 1, h).toLocaleTimeString([], { hour: "numeric" }) }));

// ---------------------------------------------------------------- phone alerts (Web Push)
const standalone = () => window.matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
const pushSupported = () => window.isSecureContext && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
const b64ToBytes = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(s.length / 4) * 4, "=")), (c) => c.charCodeAt(0));

async function swReg() {
  if (!("serviceWorker" in navigator)) return null;
  try {
    return await navigator.serviceWorker.register("/sw.js", { scope: "/" });
  } catch {
    return null;
  }
}

async function pushState() {
  if (!pushSupported()) return /iPhone|iPad|iPod/.test(navigator.userAgent) && !standalone() ? "install" : "unsupported";
  if (Notification.permission === "denied") return "blocked";
  const reg = await swReg();
  const sub = reg ? await reg.pushManager.getSubscription() : null;
  return sub && Notification.permission === "granted" ? "on" : "off";
}

async function pushSubscribe() {
  const reg = await swReg();
  if (!reg) throw new Error("This browser can't run the alert service");
  if ((await Notification.requestPermission()) !== "granted") throw new Error("Notifications weren't allowed");
  const { key } = await api("/api/push/key");
  let sub = await reg.pushManager.getSubscription();
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(key) });
  await api("/api/push/subscribe", { body: sub.toJSON() });
}

async function pushUnsubscribe() {
  const reg = await swReg();
  const sub = reg ? await reg.pushManager.getSubscription() : null;
  if (sub) {
    await api("/api/push/unsubscribe", { body: { endpoint: sub.endpoint } }).catch(() => {});
    await sub.unsubscribe().catch(() => {});
  }
}

async function renderPush() {
  const state = await pushState();
  const msg = {
    on: "Alerts are on for this device.",
    off: "Alerts are off for this device.",
    blocked: "Notifications are blocked for Job Machine. Allow them in the iPhone's Settings › Notifications › Job Machine, then reopen the app.",
    install: "On iPhone, alerts work in the installed app: Share › Add to Home Screen, then open Job Machine from the Home Screen and turn them on here.",
    unsupported: "This browser can't show alerts.",
  }[state];
  $("push-status").textContent = msg;
  $("btn-push").hidden = state === "install" || state === "unsupported" || state === "blocked";
  $("btn-push").textContent = state === "on" ? "Turn off alerts" : "Turn on alerts";
  $("btn-push-test").hidden = state !== "on";
}

$("btn-push").addEventListener("click", async () => {
  const btn = $("btn-push");
  btn.disabled = true;
  try {
    if ((await pushState()) === "on") await pushUnsubscribe();
    else {
      await pushSubscribe();
      toast("Alerts are on");
    }
  } catch (err) {
    toast(err.message, "error");
  }
  btn.disabled = false;
  renderPush();
});

$("btn-push-test").addEventListener("click", async () => {
  try {
    const { sent } = await api("/api/push/test", { body: {} });
    toast(sent ? "Test sent" : "No device took it; try turning alerts off and on", sent ? "" : "error");
  } catch (err) {
    toast(err.message, "error");
  }
});

// A tapped notification while the app is open: go to the job it names.
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.addEventListener("message", (e) => {
    if (e.data && e.data.type === "open" && e.data.url) {
      const hash = new URL(e.data.url).hash;
      if (hash) location.hash = hash;
    }
  });
  // Keep this device's subscription fresh on every open (iOS can rotate it).
  pushState().then((s) => (s === "on" ? pushSubscribe().catch(() => {}) : null));
}

async function loadSettings() {
  await loadState();
  renderPush();
  const p = appState.prefs;
  $("s-scan-enabled").checked = p.scanEnabled;
  hourSel.value = String(p.scanHour);
  $("s-floor").value = p.salaryFloor;
  $("s-remote").checked = p.includeRemote;
  $("s-next").textContent = appState.nextScanAt ? `Next scan: ${new Date(appState.nextScanAt).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" })}` : "Daily scan is paused.";
  $("adz-status").textContent = appState.adzuna.appId ? `Connected (app ID ${appState.adzuna.appId}, key ${appState.adzuna.appKey || "not set"}).` : "Not connected.";
  $("adz-id").value = appState.adzuna.appId || "";
  $("pw-status").textContent = appState.passwordSet
    ? "A password is set. Sign in with username root and this password when you open the app from outside your home network."
    : "No password yet. Set one to use the app away from home (through Caddy).";
  $("pw-current-wrap").hidden = !appState.passwordSet;
  const u = appState.update;
  $("app-version").textContent = u ? `Version ${u.version || "?"} · ${u.lastResult === "failed" ? "last update failed its checks" : "up to date"}${u.lastUpdated ? ` · updated ${ago(Date.parse(u.lastUpdated))}` : ""}` : "Running outside the container.";
  const { runs } = await api("/api/runs");
  $("runs").replaceChildren(
    ...runs.map((r) => {
      const errs = JSON.parse(r.errors || "[]");
      const when = new Date(r.started_at).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
      const line = r.finished_at ? `${when} (${r.trigger}): ${r.fetched} listings read, ${r.matched} matched, ${r.new_jobs} new, ${r.closed} closed` : `${when} (${r.trigger}): running or interrupted`;
      return el(
        "li",
        {},
        line,
        errs.length ? el("details", {}, el("summary", { text: `${errs.length} source${errs.length === 1 ? "" : "s"} had problems` }), el("ul", {}, ...errs.map((e) => el("li", { text: `${e.company}: ${e.error}` })))) : null,
      );
    }),
  );
}

async function savePrefs(body, msgId) {
  try {
    await api("/api/settings", { body });
    $(msgId).textContent = "Saved.";
    await loadSettings();
  } catch (err) {
    $(msgId).textContent = err.message;
  }
}
$("btn-save-prefs").addEventListener("click", () =>
  savePrefs({ salaryFloor: Number($("s-floor").value) || 0, includeRemote: $("s-remote").checked, scanEnabled: $("s-scan-enabled").checked, scanHour: Number(hourSel.value) }, "prefs-msg"),
);
$("s-scan-enabled").addEventListener("change", () => savePrefs({ scanEnabled: $("s-scan-enabled").checked }, "prefs-msg"));
hourSel.addEventListener("change", () => savePrefs({ scanHour: Number(hourSel.value) }, "prefs-msg"));
$("btn-adz-save").addEventListener("click", () => savePrefs({ adzunaAppId: $("adz-id").value.trim(), adzunaAppKey: $("adz-key").value.trim() }, "prefs-msg").then(() => ($("adz-key").value = "")));
$("btn-adz-clear").addEventListener("click", () => savePrefs({ adzunaClear: true }, "prefs-msg"));
$("btn-rescore").addEventListener("click", async () => {
  const r = await api("/api/rescore", { body: {} });
  $("s-next").textContent = `Rescored ${r.rescored} jobs.${r.warning ? " " + r.warning : ""}`;
});
$("btn-pw").addEventListener("click", async () => {
  try {
    await api("/api/password", { body: { current: $("pw-current").value, password: $("pw-new").value } });
    $("pw-msg").textContent = "Password saved.";
    $("pw-current").value = $("pw-new").value = "";
    loadSettings();
  } catch (err) {
    $("pw-msg").textContent = err.message;
  }
});
$("btn-log").addEventListener("click", async () => {
  const box = $("log");
  if (!box.hidden) return (box.hidden = true);
  const { lines } = await api("/api/log");
  box.textContent = lines.join("\n") || "(empty)";
  box.hidden = false;
  box.scrollTop = box.scrollHeight;
});
$("add-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  try {
    const j = await api("/api/jobs", {
      body: {
        company: $("a-company").value,
        title: $("a-title").value,
        url: $("a-url").value,
        location: $("a-location").value,
        region: $("a-region").value,
        description: $("a-desc").value,
      },
    });
    $("add-msg").textContent = `Added “${j.title}”. It's queued for docs.`;
    e.target.reset();
  } catch (err) {
    $("add-msg").textContent = err.message;
  }
});

// ---------------------------------------------------------------- review viewer
// The documents' web-page copies load in a same-origin frame (their own CSP
// blocks scripts), so this page can read the selection and draw highlights.
const viewer = { folder: null, data: null, doc: "resume", version: 0, notesKey: "", timer: null, pending: null, boost: 1, fit: null };
const BOOSTS = [1, 1.5, 2, 2.5];
const PAGE_WIDTH = 816; // 8.5in at 96dpi

async function openViewer(folder, doc = "resume") {
  Object.assign(viewer, { folder, doc, version: 0, notesKey: "", pending: null });
  $("viewer").hidden = false;
  document.body.classList.add("viewer-open");
  hideBar();
  await refreshViewer(true);
  clearInterval(viewer.timer);
  viewer.timer = setInterval(() => refreshViewer(false), 4000);
}

function closeViewer() {
  clearInterval(viewer.timer);
  viewer.timer = null;
  $("viewer").hidden = true;
  document.body.classList.remove("viewer-open");
  $("v-frame").removeAttribute("src");
  if (current) openJob(current.id);
}
$("v-close").addEventListener("click", closeViewer);
for (const b of document.querySelectorAll(".zoom button")) {
  b.addEventListener("click", () => {
    const i = BOOSTS.indexOf(viewer.boost) + Number(b.dataset.z);
    viewer.boost = BOOSTS[Math.max(0, Math.min(BOOSTS.length - 1, i))];
    viewer.fit?.();
  });
}

async function refreshViewer(force) {
  let d;
  try {
    d = await api(`/api/review/${encodeURIComponent(viewer.folder)}`);
  } catch {
    return;
  }
  const key = JSON.stringify(d.notes.map((n) => [n.id, n.status, n.reply, n.comment]));
  const docChanged = force || d.version !== viewer.version;
  const notesChanged = key !== viewer.notesKey;
  const wasLoaded = viewer.version !== 0;
  Object.assign(viewer, { data: d, version: d.version, notesKey: key });
  $("v-title").textContent = d.job ? d.job.title : "Review";
  $("v-sub").textContent = d.job ? `${d.job.company}${d.locked ? " · submitted version, read only" : ""}` : "";
  renderDocTabs();
  if (docChanged) {
    loadFrame();
    if (wasLoaded && !force) toast("New version loaded");
  } else if (notesChanged) {
    renderNotes();
    highlight();
  }
}

function currentDoc() {
  return viewer.data.docs.find((x) => x.kind === viewer.doc) || viewer.data.docs[0];
}

function renderDocTabs() {
  const open = (kind) => viewer.data.notes.filter((n) => n.doc === kind && n.status === "open").length;
  $("v-docs").replaceChildren(
    ...viewer.data.docs
      .filter((x) => x.view || x.pdf)
      .map((x) =>
        el("button", {
          type: "button",
          "aria-pressed": String(x.kind === viewer.doc),
          text: (() => {
            const label = x.kind === "letter" && window.innerWidth < 520 ? "Letter" : x.label; // fits a phone header
            return open(x.kind) ? `${label} · ${open(x.kind)}` : label;
          })(),
          onclick: () => {
            if (viewer.doc === x.kind) return;
            viewer.doc = x.kind;
            hideBar();
            renderDocTabs();
            loadFrame();
          },
        }),
      ),
  );
}

function loadFrame() {
  const d = viewer.data;
  const doc = currentDoc();
  const frame = $("v-frame");
  const pdfUrl = doc.pdf ? `/files/${encodeURIComponent(d.folder)}/${encodeURIComponent(doc.pdf)}` : null;
  $("v-pdf").hidden = !pdfUrl;
  if (pdfUrl) $("v-pdf").href = pdfUrl;
  const annotatable = !d.locked && !!doc.view;
  const src = annotatable ? `/view/${encodeURIComponent(d.folder)}/${encodeURIComponent(doc.view)}?v=${d.version}` : pdfUrl;
  $("v-empty").hidden = !!src;
  frame.classList.remove("loaded");
  if (!src) {
    $("v-empty").textContent = "This document hasn't been made yet.";
    frame.removeAttribute("src");
  } else {
    frame.onload = () => {
      onFrameLoad(annotatable);
      frame.classList.add("loaded");
    };
    frame.src = src;
  }
  $("v-hint").textContent = d.locked
    ? "This application was submitted, so this is the exact version you sent. Notes are off to keep it as a record."
    : doc.view
      ? "Select any text in the document to leave a note. When you're done, ask Claude to “check my notes”. This page updates on its own when the new version is ready."
      : "This document was made before the review viewer existed. Ask Claude to rebuild it, then you can leave notes.";
  renderNotes();
}

function onFrameLoad(annotatable) {
  const frame = $("v-frame");
  const doc = frame.contentDocument;
  if (!annotatable || !doc || !doc.body) return;
  // Fit the page to the width, then the +/- buttons enlarge it (handy on a phone).
  const fit = () => {
    const zoom = Math.min(1.15, (frame.clientWidth - (window.innerWidth <= 860 ? 24 : 32)) / PAGE_WIDTH) * viewer.boost;
    doc.documentElement.style.zoom = String(zoom);
    doc.documentElement.style.background = "transparent";
    doc.body.style.margin = "16px auto";
    doc.body.style.borderRadius = "6px";
    doc.body.style.overflow = "hidden"; // clips the rounded corners...
    doc.documentElement.style.overflow = "auto"; // ...without stopping the page from scrolling
    doc.documentElement.style.height = "100%";
    doc.body.style.boxShadow = "0 1px 2px rgba(0,0,0,.06), 0 12px 32px rgba(0,0,0,.12)";
  };
  fit();
  viewer.fit = fit;
  frame.contentWindow.addEventListener("resize", fit);
  doc.addEventListener("selectionchange", () => captureSelection(doc));
  highlight();
}

function captureSelection(doc) {
  const sel = doc.getSelection();
  const text = sel ? sel.toString().replace(/\s+/g, " ").trim() : "";
  if (!text || !sel.rangeCount) return; // a collapsed selection keeps the last one until Cancel
  const range = sel.getRangeAt(0);
  const before = doc.createRange();
  before.setStart(doc.body, 0);
  before.setEnd(range.startContainer, range.startOffset);
  viewer.pending = { doc: viewer.doc, quote: text.slice(0, 2000), prefix: before.toString().replace(/\s+/g, " ").slice(-120) };
  $("v-quote").textContent = `“${text.length > 180 ? text.slice(0, 180) + "…" : text}”`;
  $("v-bar").hidden = false;
}

function hideBar() {
  viewer.pending = null;
  $("v-bar").hidden = true;
  $("v-comment").value = "";
}
$("v-cancel").addEventListener("click", () => {
  hideBar();
  $("v-frame").contentDocument?.getSelection()?.removeAllRanges();
});

$("v-bar").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!viewer.pending) return;
  const comment = $("v-comment").value.trim();
  if (!comment) return;
  try {
    await api("/api/notes", { body: { folder: viewer.folder, doc: viewer.pending.doc, quote: viewer.pending.quote, prefix: viewer.pending.prefix, comment } });
  } catch (err) {
    toast(err.message, "error");
    return;
  }
  $("v-frame").contentDocument?.getSelection()?.removeAllRanges();
  hideBar();
  toast("Note added");
  await refreshViewer(false);
});

const NOTE_STATUS = { open: "Waiting for Claude", done: "Done", declined: "Not changed" };

function renderNotes() {
  const d = viewer.data;
  const notes = d.notes.filter((n) => n.doc === currentDoc().kind);
  $("v-notes").replaceChildren(
    ...notes.map((n, i) =>
      el(
        "li",
        { class: `note ${n.status}`, id: `note-${n.id}`, style: `--i:${i}` },
        el("div", { class: "q", text: `“${n.quote.length > 200 ? n.quote.slice(0, 200) + "…" : n.quote}”`, onclick: () => scrollToMark(n.id) }),
        el("div", { class: "c", text: n.comment }),
        n.reply ? el("div", { class: "r" }, el("b", { text: "Claude" }), n.reply) : null,
        el(
          "div",
          { class: "meta" },
          el("span", { class: `pill ${n.status}`, text: NOTE_STATUS[n.status] || n.status }),
          d.locked
            ? null
            : n.status === "open"
              ? el("button", { type: "button", text: "Delete", onclick: () => api(`/api/notes/${n.id}`, { method: "DELETE" }).then(() => refreshViewer(false)) })
              : el("button", { type: "button", text: "Reopen", onclick: () => api(`/api/notes/${n.id}`, { body: { status: "open" } }).then(() => refreshViewer(false)) }),
        ),
      ),
    ),
  );
  if (!notes.length) $("v-notes").append(el("li", { class: "notes-empty", text: d.locked ? "Notes are off for submitted applications." : "No notes on this document yet." }));
}

// Highlights: find each note's quote in the page text (whitespace-insensitive),
// preferring the occurrence that follows its saved prefix, and wrap it in <mark>.
function textIndex(doc) {
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  const map = [];
  let text = "";
  let lastSpace = true;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const s = node.nodeValue;
    for (let i = 0; i < s.length; i++) {
      const ch = /\s/.test(s[i]) ? " " : s[i];
      if (ch === " " && lastSpace) continue;
      text += ch;
      map.push([node, i]);
      lastSpace = ch === " ";
    }
  }
  return { text, map };
}

function highlight() {
  const doc = $("v-frame").contentDocument;
  if (!doc || !doc.body || !viewer.data || viewer.data.locked || !currentDoc().view) return;
  for (const m of doc.querySelectorAll("mark[data-note]")) m.replaceWith(...m.childNodes);
  doc.body.normalize();
  for (const n of viewer.data.notes.filter((x) => x.doc === currentDoc().kind && x.status !== "declined")) {
    const { text, map } = textIndex(doc);
    const quote = n.quote.replace(/\s+/g, " ").trim();
    const hits = [];
    for (let i = text.indexOf(quote); i !== -1; i = text.indexOf(quote, i + 1)) hits.push(i);
    if (!hits.length) continue;
    const tail = n.prefix.trim().slice(-30);
    const start = hits.find((i) => tail && text.slice(0, i).trimEnd().endsWith(tail)) ?? hits[0];
    const end = start + quote.length;
    // One <mark> per text node the quote spans, last node first so offsets stay valid.
    const byNode = new Map();
    for (let k = start; k < end; k++) {
      const [node, off] = map[k];
      const r = byNode.get(node) || [off, off];
      byNode.set(node, [Math.min(r[0], off), Math.max(r[1], off)]);
    }
    for (const [node, [a, b]] of [...byNode].reverse()) {
      const range = doc.createRange();
      range.setStart(node, a);
      range.setEnd(node, b + 1);
      const mark = doc.createElement("mark");
      mark.dataset.note = String(n.id);
      mark.style.cssText = `background:${n.status === "done" ? "#d6f0df" : "#ffeb8a"};color:inherit;border-radius:3px;padding:0 1px;cursor:pointer;transition:background .2s`;
      mark.addEventListener("click", () => focusNote(n.id));
      range.surroundContents(mark);
    }
  }
}

function focusNote(id) {
  for (const li of document.querySelectorAll(".note.focus")) li.classList.remove("focus");
  const li = $(`note-${id}`);
  if (!li) return;
  li.classList.add("focus");
  li.scrollIntoView({ block: "nearest", behavior: "smooth" });
}

function scrollToMark(id) {
  const doc = $("v-frame").contentDocument;
  const mark = doc?.querySelector(`mark[data-note="${id}"]`);
  if (!mark) return;
  mark.scrollIntoView({ block: "center", behavior: "smooth" });
  mark.style.background = "#ffd23f";
  setTimeout(() => highlight(), 900);
  focusNote(id);
}

// ---------------------------------------------------------------- scan button, start
$("btn-scan").addEventListener("click", async () => {
  try {
    await api("/api/scan", { body: {} });
    toast("Scan started");
  } catch (err) {
    toast(err.message, "error");
  }
  await loadState();
  schedulePoll();
});

(async () => {
  await loadState();
  route(location.hash.slice(1));
  schedulePoll();
})();
