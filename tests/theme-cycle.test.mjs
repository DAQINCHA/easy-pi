import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { loadApp } from "./helpers/frontend.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const JS = readFileSync(join(ROOT, "public/js/app.js"), "utf8");
const HTML = readFileSync(join(ROOT, "public/index.html"), "utf8");
const CSS = readFileSync(join(ROOT, "public/styles.css"), "utf8");

function runInlineBootScript({ store = {}, dark = false } = {}) {
  const htmlBoot = HTML.slice(HTML.indexOf("<script>") + 8, HTML.indexOf("</script>"));
  const dataset = {};
  const meta = { attrs: {}, setAttribute(k, v) { this.attrs[k] = v; } };
  const ctx = vm.createContext({
    window: { matchMedia: (q) => ({ matches: q.includes("dark") && dark }) },
    document: {
      documentElement: { dataset },
      querySelector: (s) => (s === 'meta[name="theme-color"]' ? meta : null),
    },
    localStorage: {
      getItem: (k) => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null),
    },
  });
  vm.runInContext(htmlBoot, ctx, { filename: "public/index.html#boot" });
  return { dataset, themeColor: meta.attrs.content };
}

describe("settings menu appearance controls", () => {
  it("applyTheme persists the preference, sets mode/theme and updates the theme-color meta", () => {
    const light = loadApp();
    light.applyTheme("light");
    assert.equal(light.localStorage.getItem("piwebui.theme"), "light");
    assert.equal(light.document.documentElement.dataset.mode, "light");
    assert.equal(light.document.documentElement.dataset.theme, "light");
    assert.equal(light.document.themeMeta.getAttribute("content"), "#ffffff");

    const unknown = loadApp();
    unknown.applyTheme("not-a-mode");
    assert.equal(unknown.localStorage.getItem("piwebui.theme"), "dark");
    assert.equal(unknown.document.documentElement.dataset.mode, "dark");
    assert.equal(unknown.document.documentElement.dataset.theme, "dark");
    assert.equal(unknown.document.themeMeta.getAttribute("content"), "#181818");

    const systemLight = loadApp({ matchMedia: () => false });
    systemLight.applyTheme("system");
    assert.equal(systemLight.localStorage.getItem("piwebui.theme"), "system");
    assert.equal(systemLight.document.documentElement.dataset.mode, "system");
    assert.equal(systemLight.document.documentElement.dataset.theme, "light");
    assert.equal(systemLight.document.themeMeta.getAttribute("content"), "#ffffff");

    const systemDark = loadApp({ matchMedia: (q) => q.includes("dark") });
    systemDark.applyTheme("system");
    assert.equal(systemDark.document.documentElement.dataset.theme, "dark");
    assert.equal(systemDark.document.themeMeta.getAttribute("content"), "#181818");
  });

  it("applySkin persists the choice, sets data-skin and syncs theme-color, currentSkin reads the key", () => {
    const app = loadApp();
    assert.deepEqual(Array.from(app.SKINS, (s) => s.id), ["codex", "classic", "paper", "cyber", "sea-salt", "aurora", "mint"]);

    const picked = loadApp({ localStorage: { "piwebui.skin": "mint" } });
    picked.applyTheme("light");
    assert.equal(picked.currentSkin(), "mint");
    assert.equal(picked.document.themeMeta.getAttribute("content"), "#eef3ee");
    picked.applySkin("aurora");
    assert.equal(picked.localStorage.getItem("piwebui.skin"), "aurora");
    assert.equal(picked.document.documentElement.dataset.skin, "aurora");
    assert.equal(picked.document.themeMeta.getAttribute("content"), "#eef4fb");
    picked.applyTheme("dark");
    assert.equal(picked.document.themeMeta.getAttribute("content"), "#07101f");

    const alias = loadApp({ localStorage: { "piwebui.skin": "mint-clay" } });
    assert.equal(alias.currentSkin(), "mint");

    const fallback = loadApp({ localStorage: { "piwebui.skin": "gone" } });
    assert.equal(fallback.currentSkin(), "codex");
    fallback.applySkin("gone");
    assert.equal(fallback.document.documentElement.dataset.skin, "codex");
    assert.equal(fallback.localStorage.getItem("piwebui.skin"), "codex");

    assert.equal(app.currentSkin(), "codex");
  });

  it("boot applies the saved theme and skin, and the inline boot script reads both keys", () => {
    const firstVisit = runInlineBootScript();
    assert.equal(firstVisit.dataset.skin, "codex");
    assert.equal(firstVisit.themeColor, "#ffffff");

    const unknown = runInlineBootScript({ store: { "piwebui.skin": "gone" }, dark: true });
    assert.equal(unknown.dataset.skin, "codex");
    assert.equal(unknown.themeColor, "#181818");

    const lightMint = runInlineBootScript({ store: { "piwebui.theme": "light", "piwebui.skin": "mint" } });
    assert.equal(lightMint.dataset.mode, "light");
    assert.equal(lightMint.dataset.theme, "light");
    assert.equal(lightMint.dataset.skin, "mint");
    assert.equal(lightMint.themeColor, "#eef3ee");

    const sysDarkAurora = runInlineBootScript({ store: { "piwebui.skin": "aurora" }, dark: true });
    assert.equal(sysDarkAurora.dataset.mode, "system");
    assert.equal(sysDarkAurora.dataset.theme, "dark");
    assert.equal(sysDarkAurora.dataset.skin, "aurora");
    assert.equal(sysDarkAurora.themeColor, "#07101f");

    const aliasBoot = runInlineBootScript({ store: { "piwebui.theme": "dark", "piwebui.skin": "mint-clay" } });
    assert.equal(aliasBoot.dataset.skin, "mint");
    assert.equal(aliasBoot.themeColor, "#0f1713");

    assert.doesNotMatch(CSS, /theme-mode-dark|theme-mode-light|theme-mode-system/);
  });

  it("keeps appearance controls in settings and the notification bell immediately before settings in the top bar", () => {
    const app = loadApp({ localStorage: { "piwebui.theme": "dark", "piwebui.skin": "classic" } });
    app.applyTheme("dark");
    app.applySkin("classic");
    app.openSettingsMenu(app.el.settingsBtn);

    const menu = app.el.menuLayer.querySelector(".menu");
    assert.ok(menu, "settings menu should render");
    const groups = menu.querySelectorAll(".menu-label").map((n) => n.textContent.trim());
    assert.deepEqual(groups, ["明暗", "皮肤"]);
    assert.doesNotMatch(menu.textContent, /通知|提示音|仅后台时响|总是响/);
    const topbarRight = HTML.match(/<div class="topbar-right">([\s\S]*?)<\/div>/)?.[1] || "";
    const buttons = topbarRight.match(/<button\b[^>]*>/g) || [];
    assert.match(buttons.at(-2), /id="taskNotifications"[^>]*aria-controls="notificationDialog"/);
    assert.match(buttons.at(-1), /id="settingsBtn"/);
    assert.equal(HTML.match(/id="taskNotifications"/g)?.length, 1);

    const items = menu.querySelectorAll(".menu-item");
    const labels = items.map((n) => n.textContent.trim());
    assert.ok(!labels.includes("开") && !labels.includes("关"));
    for (const expected of ["浅色", "深色", "跟随系统", "简约灰阶", "单色反差", "赭红纸本", "赛博终端", "蓝调海盐", "极光玻璃", "薄荷陶瓷"]) {
      assert.ok(labels.includes(expected), "missing settings menu item: " + expected);
    }

    // Clicking a theme item & a skin item applies them live
    items.find((n) => n.textContent.trim() === "浅色").click();
    assert.equal(app.document.documentElement.dataset.theme, "light");
    app.openSettingsMenu(app.el.settingsBtn);
    app.el.menuLayer.querySelectorAll(".menu-item").find((n) => n.textContent.trim() === "极光玻璃").click();
    assert.equal(app.document.documentElement.dataset.skin, "aurora");
  });

  it("uses a #settingsBtn menu button and Cmd/Ctrl+, shortcut instead of the old appearance button", () => {
    const btn = HTML.match(/<button[^>]*id="settingsBtn"[^>]*>[\s\S]*?<\/button>/);
    assert.ok(btn, "missing #settingsBtn");
    assert.match(btn[0], /type="button"/);
    assert.match(btn[0], /aria-haspopup="menu"/);
    assert.match(btn[0], /aria-expanded="false"/);
    assert.match(btn[0], /#i-dots/);

    const app = loadApp();
    app.bindEvents();
    const ev = app.document.emit("keydown", { key: ",", metaKey: true, ctrlKey: false, shiftKey: false, altKey: false });
    assert.ok(app.el.menuLayer.querySelector(".settings-menu"), "Cmd+, should open settings menu");
    void ev;

    assert.doesNotMatch(JS, /themeBtn|openAppearanceMenu/);
    assert.doesNotMatch(HTML, /themeBtn|openAppearanceMenu/);
    assert.doesNotMatch(CSS, /#themeBtn|#notifyBtn/);
  });
});
