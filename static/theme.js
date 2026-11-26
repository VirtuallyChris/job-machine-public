// Theme: Auto (follow the device), Light or Dark. Loaded in <head> before
// the page draws so there is no flash of the wrong theme. The choice is a
// per-browser convenience kept in localStorage; without it, Auto.
//
// It also keeps the browser's theme color -- the iPhone status bar in the
// home-screen app, the toolbar tint in Safari -- the same as the page's own
// background, so the bar matches Light and Dark, including a choice that
// differs from the device's setting.
"use strict";

// No page zoom (pwa-standards rule 10): the viewport tag turns it off, and
// this stops Safari's pinch where iOS ignores that tag (a browser tab).
for (const type of ["gesturestart", "gesturechange"]) {
  document.addEventListener(type, (e) => e.preventDefault(), { passive: false });
}
(function () {
  const ORDER = ["auto", "light", "dark"];
  const LABEL = { auto: "Theme: Auto", light: "Theme: Light", dark: "Theme: Dark" };
  const dark = window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;

  function read() {
    try {
      const v = localStorage.getItem("theme");
      return ORDER.includes(v) ? v : "auto";
    } catch {
      return "auto";
    }
  }

  /** One theme-color, taken from the page's actual background. */
  function syncBarColor() {
    if (!document.body) return;
    const color = getComputedStyle(document.body).backgroundColor;
    if (!color || color === "rgba(0, 0, 0, 0)") return;
    const metas = document.querySelectorAll('meta[name="theme-color"]');
    metas.forEach((m, i) => (i === 0 ? (m.removeAttribute("media"), m.setAttribute("content", color)) : m.remove()));
  }

  /** While the head is parsed: the two tags hold each theme's color, so a
   *  choice picks its own. iOS keeps a wrong first color over the status bar. */
  function pickBarColor(choice) {
    const kept = document.querySelector(`meta[name="theme-color"][media*="${choice}"]`);
    if (!kept) return;
    document.querySelectorAll('meta[name="theme-color"]').forEach((m) => (m === kept ? m.removeAttribute("media") : m.remove()));
  }

  function apply(choice) {
    if (choice === "auto") document.documentElement.removeAttribute("data-theme");
    else document.documentElement.setAttribute("data-theme", choice);
    const btn = document.getElementById("btn-theme");
    if (btn) {
      btn.textContent = LABEL[choice];
      btn.setAttribute("aria-label", `${LABEL[choice]} (click to change)`);
    }
    syncBarColor();
  }

  let choice = read();
  pickBarColor(choice);
  apply(choice);

  // The app's Settings tab calls this.
  window.setTheme = (c) => {
    choice = ORDER.includes(c) ? c : "auto";
    try {
      localStorage.setItem("theme", choice);
    } catch {
      /* storage unavailable: still switches for this visit */
    }
    apply(choice);
  };
  dark?.addEventListener?.("change", () => choice === "auto" && syncBarColor());

  document.addEventListener("DOMContentLoaded", () => {
    apply(choice);
    const btn = document.getElementById("btn-theme");
    if (!btn) return;
    btn.addEventListener("click", () => window.setTheme(ORDER[(ORDER.indexOf(choice) + 1) % ORDER.length]));
  });
})();
