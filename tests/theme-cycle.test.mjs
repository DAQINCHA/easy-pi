import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { jsonResponse, loadApp } from "./helpers/frontend.mjs";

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
    assert.equal(mode.textContent.trim(), "外观深色");
    assert.equal(skin.textContent.trim(), "皮肤单色反差");
    assert.match(CSS, /\.settings-menu\s*\{[^}]*overflow:\s*visible/);
    assert.match(CSS, /\.tool-options\s*\{[^}]*left:\s*calc\(100% \+ \d+px\)/);
    const modes = mode.parentNode.querySelector(".tool-options");
    const skins = skin.parentNode.querySelector(".tool-options");
    assert.ok(modes.hidden && skins.hidden);
    assert.equal(modes.getAttribute("aria-label"), "外观");
    assert.deepEqual(modes.querySelectorAll("button").map((n) => n.textContent.trim()), ["跟随系统", "浅色", "深色"]);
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
    assert.equal(reopened, skin, "the picker should be reused");
    assert.equal(mode.textContent.trim(), "外观浅色");
    assert.equal(modes.querySelector('[aria-checked="true"]').textContent.trim(), "浅色");
    reopened.parentNode.emit("pointerenter", { pointerType: "mouse" });
    assert.equal(reopened.getAttribute("aria-expanded"), "true");
    reopened.parentNode.querySelectorAll("button").find((n) => n.textContent.trim() === "极光玻璃").click();
    assert.equal(app.document.documentElement.dataset.skin, "aurora");
  });

  it("keeps the prebuilt tools menu separate from slash command selection", () => {
    const app = loadApp();
    app.bindEvents();
    const menu = app.el.menuLayer.querySelector(".settings-menu");
    assert.ok(menu.hidden);
    assert.match(CSS, /\.settings-menu\s*\{[^}]*animation:\s*rise\b/);
    app.el.sidebarTools.click();
    assert.equal(app.state.menu, menu);
    assert.equal(menu.hidden, false);
    app.el.sidebarTools.click();
    assert.equal(menu.hidden, true);

    app.state.commands = [{ name: "alpha" }, { name: "beta" }];
    app.el.input.value = "/";
    app.el.input.emit("input");
    app.el.input.emit("keydown", { key: "ArrowDown" });
    app.el.input.emit("keydown", { key: "Enter" });
    assert.equal(app.el.input.value, "/beta ");
    assert.ok(app.el.menuLayer.hidden);
    app.el.sidebarTools.click();
    assert.equal(app.state.menu, menu);
    assert.equal(menu.hidden, false);
  });

  it("orders visible tools in both services and keeps team management on the main service", () => {
    const app = loadApp();
    app.bindEvents();
    for (const main of [true, false]) {
      Object.assign(app.state, { workspaceGroups: main ? [] : null, workspaceLocked: !main, guestWorkspacesEnabled: main });
      app.applySnapshot({ key: app.state.key, messages: [] });
      assert.equal(app.el.projectChip.hidden, !main);
      assert.equal(app.el.workspaceChip.hidden, main);
      assert.ok(!app.el.sidebarTools.hidden);
      app.el.sidebarTools.click();
      assert.ok(app.el.menuLayer.contains(app.el.notificationPicker));
      assert.doesNotMatch(app.state.menu.textContent, /退出登录/);
      const rows = app.state.menu.children.filter((row) => !row.hidden);
      const labels = rows.map((row) => {
        if (row === app.el.notificationPicker) return "任务通知";
        return row.querySelector(".grow").textContent;
      });
      assert.deepEqual(labels, main
        ? ["已归档", "团队管理", "任务通知", "外观", "皮肤"]
        : ["任务通知", "外观", "皮肤"]);
      app.el.sidebarTools.click();
    }
  });

  it("confirms changes in team management without a native dialog and reads service state independently of the password", async () => {
    const changes = [];
    const app = loadApp({ fetch: async (path, options) => {
      if (path === "/api/guest-workspaces") return jsonResponse({ items: [], guestAccess: { configured: true, port: 30143 } });
      assert.equal(path, "/api/guest-service");
      if (!options.body) return jsonResponse({ state: "stopped" });
      const { action } = JSON.parse(options.body);
      changes.push(action);
      return jsonResponse(action === "start" ? { state: "running", online: true } : { state: "stopped" });
    } });
    app.bindEvents();
    app.state.guestWorkspacesEnabled = true;
    app.el.sidebarTools.click();
    app.state.menu.querySelectorAll("button").find((button) => button.textContent === "团队管理").click();
    await new Promise((resolve) => setImmediate(resolve));
    const toggle = app.el.modalLayer.querySelector("[data-service-toggle]");
    const status = app.el.modalLayer.querySelector("[data-service-status]");
    const panel = app.el.modalLayer.querySelector("[data-service-confirm]");
    const cancel = panel.querySelector("[data-service-cancel]");
    const accept = panel.querySelector("[data-service-accept]");
    app.window.confirm = () => assert.fail("the embedded client cannot show native confirmation dialogs");
    assert.equal(status.textContent, "团队访问已关闭");
    assert.equal(toggle.textContent, "开启访问");
    assert.equal(panel.hidden, true);
    toggle.click();
    assert.equal(panel.hidden, false);
    assert.match(panel.textContent, /可信成员/);
    assert.equal(accept.textContent, "确认开启");
    cancel.click();
    assert.equal(panel.hidden, true);
    assert.equal(toggle.parentNode.hidden, false);
    assert.deepEqual(changes, []);
    toggle.click();
    assert.deepEqual(changes, []);
    accept.click();
    assert.equal(panel.hidden, true);
    assert.equal(status.textContent, "正在开启团队访问…");
    assert.equal(toggle.disabled, true);
    accept.click();
    toggle.click();
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(changes, ["start"]);
    assert.equal(status.textContent, "团队访问已开启");
    assert.equal(toggle.textContent, "关闭访问");
    toggle.click();
    assert.match(panel.textContent, /中断/);
    assert.equal(accept.textContent, "确认关闭");
    app.el.modalLayer.querySelector(".team-manage").emit("keydown", { key: "Escape" });
    assert.equal(panel.hidden, true);
    assert.deepEqual(changes, ["start"]);
    toggle.click();
    accept.click();
    assert.equal(status.textContent, "正在关闭团队访问…");
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(changes, ["start", "stop"]);
    assert.equal(status.textContent, "团队访问已关闭");
  });

  it("shows the startup error in team management and lets the owner retry after refreshing status", async () => {
    const message = "请先添加可用的团队工作区。";
    const app = loadApp({ fetch: async (path, options) => {
      if (path === "/api/guest-workspaces") return jsonResponse({ items: [], guestAccess: { port: 30143 } });
      assert.equal(path, "/api/guest-service");
      if (!options.body) return jsonResponse({ state: "stopped" });
      return jsonResponse({ error: message }, { status: 409 });
    } });
    app.bindEvents();
    app.state.guestWorkspacesEnabled = true;
    app.el.sidebarTools.click();
    app.state.menu.querySelectorAll("button").find((button) => button.textContent === "团队管理").click();
    await new Promise((resolve) => setImmediate(resolve));
    const toggle = app.el.modalLayer.querySelector("[data-service-toggle]");
    toggle.click();
    app.el.modalLayer.querySelector("[data-service-accept]").click();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(app.el.modalLayer.querySelector("[data-service-error]").textContent, message);
    assert.equal(app.el.modalLayer.querySelector("[data-service-status]").textContent, "团队访问已关闭");
    assert.equal(toggle.disabled, false);
    toggle.click();
    assert.equal(app.el.modalLayer.querySelector("[data-service-confirm]").hidden, false);
  });

  it("opens sidebar tools with Cmd/Ctrl+, and Escape backs out one level at a time", () => {
    const btn = HTML.match(/<button[^>]*id="sidebarTools"[^>]*>[\s\S]*?<\/button>/);
    assert.ok(btn, "missing #sidebarTools");
    assert.match(btn[0], /type="button"/);
    assert.match(btn[0], /aria-haspopup="menu"/);
    assert.match(btn[0], /aria-expanded="false"/);
    assert.match(btn[0], /#i-settings/);
    assert.match(btn[0], /aria-label="工具与设置"/);
    assert.match(btn[0], /title="工具与设置"/);
    assert.doesNotMatch(btn[0], /ws-caret|#i-down|>工具与设置</);
    assert.match(CSS, /#sidebarTools\s*\{[^}]*width:\s*44px;[^}]*height:\s*44px;/);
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
    assert.equal(app.el.menuLayer.querySelector(".settings-menu").hidden, false);

    assert.doesNotMatch(JS, /themeBtn|openAppearanceMenu/);
    assert.doesNotMatch(HTML, /themeBtn|openAppearanceMenu/);
    assert.doesNotMatch(CSS, /#themeBtn|#notifyBtn/);
  });
});
