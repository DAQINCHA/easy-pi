import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { loadApp } from "./helpers/frontend.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const HTML = readFileSync(join(ROOT, "public/index.html"), "utf8");
const CSS = readFileSync(join(ROOT, "public/styles.css"), "utf8");
const MANIFEST = JSON.parse(readFileSync(join(ROOT, "public/manifest.webmanifest"), "utf8"));

const EXPECTED_TOPBAR_COLORS = {
  codex: { light: "#ffffff", dark: "#181818" },
  classic: { light: "#ffffff", dark: "#000000" },
  paper: { light: "#f3efe6", dark: "#191410" },
  cyber: { light: "#f8f9fc", dark: "#090a12" },
  "sea-salt": { light: "#e6eef2", dark: "#0e171c" },
  aurora: { light: "#eef4fb", dark: "#07101f" },
  mint: { light: "#eef3ee", dark: "#0f1713" },
};

describe("mobile PWA UI specification compliance", () => {
  it("enforces viewport-fit=cover and forbids apple-mobile-web-app-status-bar-style black-translucent", () => {
    assert.match(HTML, /<meta\s+name="viewport"[^>]*viewport-fit=cover/);
    assert.doesNotMatch(HTML, /apple-mobile-web-app-status-bar-style[^>]*black-translucent/i);
    assert.match(HTML, /<meta\s+name="theme-color"/);
    assert.equal(MANIFEST.short_name, "Easy-Pi");
    assert.equal(MANIFEST.display, "standalone");
  });

  it("keeps solid --topbar-bg in CSS aligned with JS SKINS topbar colors for every skin in light and dark modes", () => {
    const app = loadApp();
    assert.deepEqual(Array.from(app.SKINS, (s) => s.id).sort(), Object.keys(EXPECTED_TOPBAR_COLORS).sort());
    for (const [skin, modes] of Object.entries(EXPECTED_TOPBAR_COLORS)) {
      const entry = app.SKINS.find((s) => s.id === skin);
      assert.ok(entry, `missing JS SKINS entry for ${skin}`);
      for (const [mode, hex] of Object.entries(modes)) {
        const header =
          skin === "classic"
            ? `html[data-theme="${mode}"]`
            : `html[data-skin="${skin}"][data-theme="${mode}"]`;
        const idx = CSS.indexOf(header + " {");
        assert.notEqual(idx, -1, `missing CSS block for ${header}`);
        const block = CSS.slice(idx, CSS.indexOf("}", idx));
        assert.match(block, new RegExp(`--topbar-bg:\\s*${hex}`), `${header} should define solid --topbar-bg: ${hex}`);
        assert.match(block, /--topbar-border:/, `${header} should define --topbar-border`);
        assert.equal(entry[mode], hex, `JS SKINS.${skin}.${mode} should match ${hex}`);

        // Behavioral check: applySkin + applyTheme writes exact hex into meta[name="theme-color"]
        app.applySkin(skin);
        app.applyTheme(mode);
        assert.equal(app.document.themeMeta.getAttribute("content"), hex);
      }
    }
  });

  it("applies fixed solid edge-to-edge topbar, content clearance, scroll-margin-top, and no backdrop-filter on narrow screens", () => {
    const mobileIdx = CSS.indexOf("@media screen and (max-width: 900px)");
    assert.notEqual(mobileIdx, -1, "missing @media screen and (max-width: 900px) block");
    const printIdx = CSS.indexOf("@media print", mobileIdx);
    assert.notEqual(printIdx, -1, "missing @media print isolation block");
    const mobileBlock = CSS.slice(mobileIdx, printIdx);

    assert.match(mobileBlock, /\.app\s*\{[^}]*position:\s*fixed;[^}]*top:\s*0;[^}]*transform:\s*translate3d\(0,\s*var\(--vv-top,\s*0px\),\s*0\)/);
    assert.match(mobileBlock, /\.topbar[\s\S]*position:\s*fixed/);
    assert.match(mobileBlock, /top:\s*0;\s*left:\s*0;\s*right:\s*0/);
    assert.match(mobileBlock, /border-radius:\s*0/);
    assert.match(mobileBlock, /box-shadow:\s*none/);
    assert.match(mobileBlock, /border-bottom:\s*1px solid var\(--topbar-border/);
    assert.match(mobileBlock, /background:\s*var\(--topbar-bg/);
    assert.match(mobileBlock, /backdrop-filter:\s*none/);
    assert.match(mobileBlock, /html\[data-skin="mint"\] \.topbar/);
    assert.match(mobileBlock, /html\[data-skin="aurora"\] \.topbar/);
    assert.match(mobileBlock, /html\[data-skin="mint"\] \.sidebar[\s\S]*border-radius:\s*0;[\s\S]*background:\s*var\(--topbar-bg/);
    assert.doesNotMatch(mobileBlock, /\.sidebar \.workspace\s*\{[^}]*background:\s*transparent/);
    assert.match(mobileBlock, /\.app\.sidebar-preparing \.sidebar/);
    assert.match(mobileBlock, /\.app\.sidebar-dragging \.sidebar/);
    assert.match(mobileBlock, /\.app\.sidebar-settling \.sidebar/);
    assert.match(mobileBlock, /html\.kb-open \.empty\s*\{\s*display:\s*none;/);
    assert.match(mobileBlock, /html\.kb-open \.composer-shell/);
    assert.match(mobileBlock, /\.topbar \.nav-toggle,\s*\.topbar \.topbar-new-chat\s*\{[^}]*width:\s*36px;[^}]*height:\s*36px;/);
    assert.doesNotMatch(mobileBlock, /\.topbar-more/);
    assert.match(mobileBlock, /#attachBtn\s*\{[^}]*width:\s*36px;[^}]*height:\s*36px;/);
    assert.match(mobileBlock, /#attachBtn::after[^{]*\{[^}]*inset:\s*-4px/);
    assert.match(mobileBlock, /\.settings-menu \.tool-picker \.tool-options[^{]*\{[^}]*position:\s*static/);
    assert.match(mobileBlock, /\.settings-menu\s*\{[^}]*overflow-y:\s*auto/);
    assert.match(mobileBlock, /\.thread\s*\{[^}]*padding-top:\s*calc\(var\(--mobile-topbar-h\) \+ env\(safe-area-inset-top\)\)/);
    assert.match(mobileBlock, /scroll-margin-top:\s*calc\(var\(--mobile-topbar-h\) \+ env\(safe-area-inset-top\) \+ 12px\)/);
    assert.match(mobileBlock, /html\[data-skin="aurora"\] \.bubble,\s*html\[data-skin="aurora"\] \.session-item\.active[^{]*\{[^}]*backdrop-filter:\s*none/);
    assert.match(mobileBlock, /#input,\s*\.search input[\s\S]*font-size:\s*16px/);

    const printBlock = CSS.slice(printIdx);
    assert.match(printBlock, /\.topbar\s*\{[^}]*position:\s*static/);
    assert.match(printBlock, /\.composer-shell[\s\S]*display:\s*none/);
  });

  it("never applies negative deduction to safe-area-inset-bottom on bottom/padding-bottom and balances CSS braces", () => {
    assert.doesNotMatch(CSS, /(?:padding-bottom|bottom)\s*:[^;]*env\(safe-area-inset-bottom\)\s*-/);
    assert.doesNotMatch(CSS, /(?:padding-bottom|bottom)\s*:[^;]*-\s*env\(safe-area-inset-bottom\)/);
    const openBraces = (CSS.match(/\{/g) || []).length;
    const closeBraces = (CSS.match(/\}/g) || []).length;
    assert.equal(openBraces, closeBraces, `unbalanced braces in styles.css: {=${openBraces}, }=${closeBraces}`);
  });

  it("wires mobile quick new-chat button, coarse-pointer Enter newline, visualViewport scroll sync, and edge-swipe drawer", () => {
    assert.match(HTML, /id="mobileNewChatBtn"/);

    // Behavioral check on coarse-pointer mobile viewport
    const vvListeners = new Map();
    const vv = {
      width: 390,
      height: 844,
      offsetTop: 0,
      scale: 1,
      addEventListener(type, fn) { vvListeners.set(type, fn); },
    };
    const app = loadApp({
      innerWidth: 390,
      innerHeight: 844,
      matchMedia: (q) => q.includes("pointer: coarse"),
      visualViewport: vv,
    });
    app.bindEvents();
    const syncVV = vvListeners.get("resize");
    assert.ok(syncVV && vvListeners.get("scroll"), "visualViewport resize & scroll listeners must be registered");
    assert.equal(app.document.documentElement.classList.contains("kb-open"), false);
    assert.equal(app.document.documentElement.style.getPropertyValue("--vvh"), "844px");

    // Soft keyboard opens (height shrinks by 300px, scale === 1) -> kb-open ON
    vv.height = 544;
    vv.offsetTop = 20;
    syncVV();
    assert.equal(app.document.documentElement.classList.contains("kb-open"), true);
    assert.equal(app.document.documentElement.style.getPropertyValue("--vv-top"), "20px");

    // Pinch-zoom (scale > 1.05) must NOT keep kb-open locked on
    vv.scale = 1.8;
    syncVV();
    assert.equal(app.document.documentElement.classList.contains("kb-open"), false);

    // Restore normal scale & height
    vv.scale = 1;
    vv.height = 844;
    syncVV();
    assert.equal(app.document.documentElement.classList.contains("kb-open"), false);

    // Coarse-pointer Enter does NOT trigger submit (leaves preventDefault uncalled so textarea inserts newline)
    app.el.input.value = "第一行";
    let prevented = false;
    app.el.input.emit("keydown", { key: "Enter", shiftKey: false, isComposing: false, preventDefault() { prevented = true; } });
    assert.equal(prevented, false, "coarse-pointer Enter must insert newline instead of sending");
  });
});
