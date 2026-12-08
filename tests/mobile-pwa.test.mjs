import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const HTML = readFileSync(join(ROOT, "public/index.html"), "utf8");
const CSS = readFileSync(join(ROOT, "public/styles.css"), "utf8");
const JS = readFileSync(join(ROOT, "public/js/app.js"), "utf8");
const MANIFEST = JSON.parse(readFileSync(join(ROOT, "public/manifest.webmanifest"), "utf8"));

const EXPECTED_TOPBAR_COLORS = {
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

  it("keeps solid --topbar-bg in CSS aligned with JS SKIN_TOPBAR_COLORS for all 6 skins x light/dark", () => {
    for (const [skin, modes] of Object.entries(EXPECTED_TOPBAR_COLORS)) {
      for (const [mode, hex] of Object.entries(modes)) {
        const header =
          skin === "classic"
            ? `html[data-theme="${mode}"]`
            : `html[data-skin="${skin}"][data-theme="${mode}"]`;
        const idx = CSS.indexOf(header + " {");
        assert.notEqual(idx, -1, `missing CSS block for ${header}`);
        const end = CSS.indexOf("}", idx);
        const block = CSS.slice(idx, end);
        assert.match(
          block,
          new RegExp(`--topbar-bg:\\s*${hex}`),
          `${header} should define solid --topbar-bg: ${hex}`,
        );
        assert.match(block, /--topbar-border:/, `${header} should define --topbar-border`);
      }
    }
    assert.match(JS, /const SKIN_TOPBAR_COLORS = \{/);
    for (const [skin, modes] of Object.entries(EXPECTED_TOPBAR_COLORS)) {
      assert.match(JS, new RegExp(`(?:"${skin}"|${skin}):\\s*\\{\\s*light:\\s*"${modes.light}",\\s*dark:\\s*"${modes.dark}"`));
    }
  });

  it("applies fixed solid edge-to-edge topbar, content clearance, scroll-margin-top, and no backdrop-filter on narrow screens", () => {
    const mobileIdx = CSS.indexOf("@media screen and (max-width: 900px)");
    assert.notEqual(mobileIdx, -1, "missing @media screen and (max-width: 900px) block");
    const printIdx = CSS.indexOf("@media print", mobileIdx);
    assert.notEqual(printIdx, -1, "missing @media print isolation block");
    const mobileBlock = CSS.slice(mobileIdx, printIdx);

    // 6.2.1 & 6.2.2 固定实色贴边顶栏 + 禁用毛玻璃 + .app GPU transform 同步视口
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

    // 6.2.4 顶栏按钮尺寸统一为 36x36 + 扩展热区
    assert.match(mobileBlock, /\.topbar \.nav-toggle,\s*\.topbar \.topbar-new-chat,\s*\.topbar \.topbar-more\s*\{[^}]*width:\s*36px;[^}]*height:\s*36px;/);

    // 6.1.2 正文防遮挡与 scroll-margin-top
    assert.match(mobileBlock, /\.thread\s*\{[^}]*padding-top:\s*calc\(var\(--mobile-topbar-h\) \+ env\(safe-area-inset-top\)\)/);
    assert.match(mobileBlock, /scroll-margin-top:\s*calc\(var\(--mobile-topbar-h\) \+ env\(safe-area-inset-top\) \+ 12px\)/);

    // 6.1.5 极光玻璃窄屏关闭正文毛玻璃
    assert.match(mobileBlock, /html\[data-skin="aurora"\] \.bubble,\s*html\[data-skin="aurora"\] \.session-item\.active\s*\{[^}]*backdrop-filter:\s*none/);

    // 防止 iOS 聚焦放大
    assert.match(mobileBlock, /#input,\s*\.search input[\s\S]*font-size:\s*16px/);

    // 6.1.4 打印隔离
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
    assert.match(JS, /mobileNewChatBtn:\s*\$\("mobileNewChatBtn"\)/);
    assert.match(JS, /pointer:\s*coarse/);
    assert.match(JS, /safeInset\("--sat"\)/);
    assert.match(JS, /safeInset\("--sab"\)/);
    assert.match(JS, /if \(window\.innerWidth > 900\) el\.input\.focus\(\)/);
    assert.match(JS, /visualViewport\.addEventListener\("scroll",\s*syncVisualViewport\)/);
    assert.match(JS, /classList\.toggle\("kb-open"/);
    assert.doesNotMatch(JS, /const orientation = window\.innerWidth > window\.innerHeight/);
    assert.match(JS, /Math\.abs\(curWidth - baseWidth\) > 40/);
    assert.match(JS, /function bindSidebarSwipe\(\)/);
    assert.match(JS, /sidebar-preparing/);
    assert.match(JS, /sidebar-dragging/);
    assert.match(JS, /sidebar-settling/);
    assert.match(JS, /computeVelocity/);
    assert.match(JS, /translate3d\("/);
  });
});
