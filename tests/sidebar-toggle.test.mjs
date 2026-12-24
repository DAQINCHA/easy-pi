import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { jsonResponse, loadApp } from "./helpers/frontend.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const CSS = readFileSync(join(ROOT, "public/styles.css"), "utf8");
const HTML = readFileSync(join(ROOT, "public/index.html"), "utf8");

function cssBlock(selector) {
  const re = new RegExp("(?:^|\\n)" + selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\s*\\{([^}]*)\\}");
  const match = CSS.match(re);
  return match ? match[1] : "";
}

function durationMs(value) {
  const ms = String(value).match(/(\d+(?:\.\d+)?)ms/);
  if (ms) return Number(ms[1]);
  const sec = String(value).match(/(\d+(?:\.\d+)?)s/);
  return sec ? Number(sec[1]) * 1000 : NaN;
}

describe("sidebar open and close motion", () => {
  it("restores collapsed groups and expanded lists on refresh only in the same tab and workspace", async () => {
    const sessions = Array.from({ length: 5 }, (_, i) => ({ id: String(i), file: "/ws/" + i, pinned: true, title: "会话" + i }));
    const sessionGroups = { groups: [{ id: "work", name: "工作" }], byFile: {} };
    const fetch = async () => jsonResponse({ workspace: "/ws", sessions, sessionGroups, messages: [], templates: [] });
    const first = loadApp({ fetch });
    const tabStorage = loadApp().localStorage;
    first.window.sessionStorage = tabStorage;
    await first.boot();
    const list = first.el.sessionList;
    list.emit("click", { target: list.querySelector('[data-toggle-group="work"]') });
    list.emit("click", { target: list.querySelector('[data-group-more="pinned"]') });

    const refreshed = loadApp({ fetch });
    refreshed.window.sessionStorage = tabStorage;
    await refreshed.boot();
    assert.ok(refreshed.state.collapsedGroups.has("work"));
    assert.ok(refreshed.state.fullGroups.has("pinned"));
    assert.equal(refreshed.el.sessionList.querySelectorAll(".session-item").length, 5);
    const otherTab = loadApp({ fetch, localStorage: Object.fromEntries(first.localStorage.store) });
    otherTab.window.sessionStorage = loadApp().localStorage;
    await otherTab.boot();
    assert.equal(otherTab.state.collapsedGroups.has("work"), false);
    assert.equal(otherTab.el.sessionList.querySelectorAll(".session-item").length, 4);
    refreshed.applySnapshot({ workspace: "/other", sessions: [], messages: [] });
    assert.deepEqual([...refreshed.state.collapsedGroups], ["archived"]);
    assert.equal(refreshed.state.fullGroups.size, 0);
  });

  it("animates the desktop grid track on toggle, without display:none or content crush", () => {
    assert.match(CSS, /--sidebar-toggle-ms:\s*200ms/);
    const tokenMs = durationMs((CSS.match(/--sidebar-toggle-ms:\s*([^;]+)/) || [])[1]);
    assert.ok(tokenMs >= 180 && tokenMs <= 220, "duration should stay in the 180-220ms range, got " + tokenMs);

    const hiddenApp = cssBlock(".app.sidebar-hidden");
    assert.match(hiddenApp, /grid-template-columns:\s*0px minmax\(0,\s*1fr\)/);
    const restApp = cssBlock(".app");
    assert.match(restApp, /grid-template-columns:\s*var\(--sidebar-w\) minmax\(0,\s*1fr\)/);
    assert.doesNotMatch(restApp, /transition\s*:/);

    const animApp = cssBlock(".app.sidebar-animating");
    assert.match(animApp, /transition:\s*grid-template-columns var\(--sidebar-toggle-ms\) var\(--ease\)/);
    assert.doesNotMatch(animApp, /--ease-spring/);

    const slot = cssBlock(".sidebar-slot");
    assert.match(slot, /overflow:\s*hidden/);
    const sidebar = cssBlock(".sidebar");
    assert.match(sidebar, /width:\s*var\(--sidebar-w\)/);
    assert.match(sidebar, /min-width:\s*var\(--sidebar-w\)/);
    assert.doesNotMatch(sidebar, /display:\s*none/);
    assert.doesNotMatch(CSS, /\.app\.sidebar-hidden \.sidebar\s*\{[^}]*display:\s*none/);
    assert.match(HTML, /<div class="sidebar-slot" id="sidebarSlot">[\s\S]*id="sidebar"[\s\S]*<\/aside>\s*<\/div>/);
  });

  it("keeps the closing panel paintable until the track finishes, then drops pointer and focus targets", () => {
    const hidden = cssBlock(".app.sidebar-hidden .sidebar");
    assert.match(hidden, /visibility:\s*hidden/);
    assert.match(hidden, /pointer-events:\s*none/);
    const midClose = cssBlock(".app.sidebar-animating.sidebar-hidden .sidebar");
    assert.match(midClose, /visibility:\s*visible/);

    const app = loadApp();
    app.toggleSidebar();
    assert.equal(app.el.app.classList.contains("sidebar-hidden"), true);
    assert.equal(app.el.app.classList.contains("sidebar-animating"), true);
    assert.equal(app.el.sidebar.hasAttribute("inert"), true, "hidden desktop sidebar must be inert");

    app.finishSidebarToggle();
    assert.equal(app.el.app.classList.contains("sidebar-animating"), false);
    assert.equal(app.el.sidebar.hasAttribute("inert"), true);

    app.toggleSidebar();
    assert.equal(app.el.app.classList.contains("sidebar-hidden"), false);
    assert.equal(app.el.sidebar.hasAttribute("inert"), false, "visible sidebar must remove inert");
  });

  it("preserves overlay, persistence, and close paths, and does not animate first load or resize", async () => {
    // Desktop toggle persists hidden/open
    const desktop = loadApp({ innerWidth: 1200 });
    desktop.bindEvents();
    desktop.toggleSidebar();
    assert.equal(desktop.localStorage.getItem("piwebui.sidebar"), "hidden");
    assert.equal(desktop.el.app.classList.contains("sidebar-animating"), true);
    desktop.window.emit("resize");
    assert.equal(desktop.el.app.classList.contains("sidebar-animating"), false, "resize clears sidebar-animating");

    // Mobile overlay drawer toggle & scrim close
    const mobile = loadApp({ innerWidth: 390 });
    mobile.bindEvents();
    mobile.toggleSidebar();
    assert.equal(mobile.el.app.classList.contains("sidebar-open"), true);
    assert.equal(mobile.el.app.classList.contains("sidebar-hidden"), false);
    mobile.el.scrim.click();
    assert.equal(mobile.el.app.classList.contains("sidebar-open"), false);
    assert.equal(mobile.el.app.classList.contains("sidebar-animating"), true);

    // Boot restores saved hidden state WITHOUT animating first load
    const saved = loadApp({
      localStorage: { "piwebui.sidebar": "hidden" },
      fetch: async () => jsonResponse({ sessions: [], workspace: "/ws", models: [], commands: [], templates: [] }),
    });
    await saved.boot();
    assert.equal(saved.el.app.classList.contains("sidebar-hidden"), true);
    assert.equal(saved.el.app.classList.contains("sidebar-animating"), false, "first load must not animate");

    const mobileCss = CSS.slice(CSS.indexOf("@media screen and (max-width: 900px)"), CSS.indexOf("@media screen and (max-width: 560px)"));
    assert.match(mobileCss, /\.sidebar-slot\s*\{\s*display:\s*contents/);
    assert.match(mobileCss, /transform:\s*translate3d\(-102%,\s*0,\s*0\)/);
    assert.match(mobileCss, /\.app\.sidebar-open \.sidebar\s*\{[^}]*transform:\s*translate3d\(0,\s*0,\s*0\)/);
    assert.match(mobileCss, /\.app\.sidebar-animating\s*\{\s*transition:\s*none/);
    assert.match(mobileCss, /\.app\.sidebar-open \.scrim/);
    assert.match(mobileCss, /display:\s*block/);
  });

  it("skips the toggle motion when the user prefers reduced motion", () => {
    const reduced = loadApp({ matchMedia: (q) => q.includes("prefers-reduced-motion") });
    reduced.toggleSidebar();
    assert.equal(reduced.el.app.classList.contains("sidebar-hidden"), true);
    assert.equal(reduced.el.app.classList.contains("sidebar-animating"), false, "reduced motion must finish immediately");
    assert.match(
      CSS,
      /prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*\.app\.sidebar-animating,\s*\.app\.sidebar-animating \.sidebar[^{]*\{\s*transition:\s*none/,
    );
  });
});
