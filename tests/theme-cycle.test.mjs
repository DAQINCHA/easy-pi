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

  it("shows current settings in the sidebar and expands one picker at a time", () => {
    const app = loadApp();
    app.bindEvents();
    app.applyTheme("dark");
    app.applySkin("classic");
    app.el.sidebarTools.click();

    const menu = app.el.menuLayer.querySelector(".settings-menu");
    assert.ok(menu.contains(app.el.notificationPicker));
    const mode = menu.querySelector('[aria-controls="themeOptions"]');
    const skin = menu.querySelector('[aria-controls="skinOptions"]');
    assert.equal(mode.textContent.trim(), "明暗模式深色");
    assert.equal(skin.textContent.trim(), "皮肤单色反差");
    assert.match(CSS, /\.settings-menu\s*\{[^}]*overflow:\s*visible/);
    assert.match(CSS, /\.tool-options\s*\{[^}]*left:\s*calc\(100% \+ \d+px\)/);
    const modes = mode.parentNode.querySelector(".tool-options");
    const skins = skin.parentNode.querySelector(".tool-options");
    assert.ok(modes.hidden && skins.hidden);
    assert.deepEqual(modes.querySelectorAll("button").map((n) => n.textContent.trim()), ["浅色", "深色", "跟随系统"]);
    assert.deepEqual(skins.querySelectorAll("button").map((n) => n.textContent.trim()),
      ["简约灰阶", "单色反差", "赭红纸本", "赛博终端", "蓝调海盐", "极光玻璃", "薄荷陶瓷"]);
    assert.equal(modes.querySelector('[aria-checked="true"]').textContent.trim(), "深色");
    assert.equal(skins.querySelector('[aria-checked="true"]').textContent.trim(), "单色反差");

    skin.click();
    assert.equal(skins.hidden, false);
    assert.equal(skin.getAttribute("aria-expanded"), "true");
    mode.click();
    assert.ok(skins.hidden && !modes.hidden);
    assert.equal(skin.getAttribute("aria-expanded"), "false");
    modes.querySelectorAll("button").find((n) => n.textContent.trim() === "浅色").click();
    assert.equal(app.document.documentElement.dataset.theme, "light");
    assert.ok(app.el.menuLayer.hidden);
    app.el.sidebarTools.click();
    const reopened = app.el.menuLayer.querySelector('[aria-controls="skinOptions"]');
    reopened.parentNode.emit("pointerenter", { pointerType: "mouse" });
    assert.equal(reopened.getAttribute("aria-expanded"), "true");
    reopened.parentNode.querySelectorAll("button").find((n) => n.textContent.trim() === "极光玻璃").click();
    assert.equal(app.document.documentElement.dataset.skin, "aurora");
  });

  it("keeps tools beside the workspace switcher in team space and limits team management to the main service", () => {
    const app = loadApp();
    app.bindEvents();
    for (const main of [true, false]) {
      Object.assign(app.state, { workspaceGroups: main ? [] : null, workspaceLocked: !main, guestWorkspacesEnabled: main });
      app.applySnapshot({ key: app.state.key, messages: [] });
      assert.equal(app.el.projectChip.hidden, !main);
      assert.equal(app.el.workspaceChip.hidden, main);
      assert.equal(app.el.sidebarTools.classList.contains("compact"), !main);
      assert.ok(!app.el.sidebarTools.hidden);
      app.el.sidebarTools.click();
      assert.ok(app.el.menuLayer.contains(app.el.notificationPicker));
      assert.equal(app.el.menuLayer.textContent.includes("团队管理"), main);
      assert.equal(app.el.menuLayer.textContent.includes("已归档"), main);
      app.el.sidebarTools.click();
    }
  });

  it("opens sidebar tools with Cmd/Ctrl+, and Escape backs out one level at a time", () => {
    const btn = HTML.match(/<button[^>]*id="sidebarTools"[^>]*>[\s\S]*?<\/button>/);
    assert.ok(btn, "missing #sidebarTools");
    assert.match(btn[0], /type="button"/);
    assert.match(btn[0], /aria-haspopup="menu"/);
    assert.match(btn[0], /aria-expanded="false"/);
    assert.match(btn[0], /#i-settings/);
    assert.doesNotMatch(HTML.match(/<header class="topbar">[\s\S]*?<\/header>/)[0], /taskNotifications|#i-dots/);
    assert.doesNotMatch(HTML + JS, /settingsBtn/);
    assert.equal(HTML.match(/id="taskNotifications"/g)?.length, 1);

    const app = loadApp();
    app.bindEvents();
    app.el.app.classList.add("sidebar-hidden");
    app.document.emit("keydown", { key: ",", metaKey: true });
    assert.ok(!app.el.app.classList.contains("sidebar-hidden"));
    assert.equal(app.state.menuAnchor, app.el.sidebarTools);
    const mode = app.el.menuLayer.querySelector('[aria-controls="themeOptions"]');
    mode.parentNode.emit("keydown", { key: "ArrowRight", target: mode });
    assert.equal(mode.getAttribute("aria-expanded"), "true");
    app.document.emit("keydown", { key: "Escape" });
    assert.equal(mode.getAttribute("aria-expanded"), "false");
    assert.equal(app.el.menuLayer.hidden, false);
    app.document.emit("keydown", { key: "Escape" });
    assert.equal(app.el.menuLayer.hidden, true);
    app.document.emit("keydown", { key: ",", ctrlKey: true });
    assert.ok(app.el.menuLayer.querySelector(".settings-menu"));

    assert.doesNotMatch(JS, /themeBtn|openAppearanceMenu/);
    assert.doesNotMatch(HTML, /themeBtn|openAppearanceMenu/);
    assert.doesNotMatch(CSS, /#themeBtn|#notifyBtn/);
  });
});
