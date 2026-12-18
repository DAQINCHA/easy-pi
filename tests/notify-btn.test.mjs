import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { loadApp } from "./helpers/frontend.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const HTML = readFileSync(join(ROOT, "public/index.html"), "utf8");
const JS = readFileSync(join(ROOT, "public/js/app.js"), "utf8");

describe("completion notification settings", () => {
  it("keeps the piwebui.notify key and only enables it with granted permission", () => {
    const cases = [
      ["unsupported", undefined, "unsupported", false],
      ["denied", { permission: "denied" }, "denied", false],
      ["default", { permission: "default" }, "default", false],
      ["granted", { permission: "granted" }, "granted", true],
    ];
    for (const [name, notif, permission, expected] of cases) {
      const app = loadApp({ localStorage: { "piwebui.notify": "1" }, Notification: notif });
      assert.equal(app.notificationPermissionState(), permission, name);
      assert.equal(app.notifyEnabled(), expected, name);
    }

    const granted = { permission: "granted" };
    assert.equal(loadApp({ localStorage: { "piwebui.notify": "0" }, Notification: granted }).notifyEnabled(), false);
    assert.equal(loadApp({ Notification: granted }).notifyEnabled(), false);
  });

  it("requests permission only when it is still default, and never from the render path", async () => {
    let calls = 0;
    const notif = {
      permission: "default",
      async requestPermission() {
        calls += 1;
        this.permission = "granted";
        return "granted";
      },
    };
    const app = loadApp({ Notification: notif });
    assert.equal(app.notificationPermissionState(), "default");
    assert.equal(app.notifyEnabled(), false);
    app.openSettingsMenu(app.el.settingsBtn);
    assert.equal(calls, 0, "reading state or opening menu must never call requestPermission");

    await app.setNotifyPref(true);
    assert.equal(calls, 1, "enabling from default must requestPermission once");
    assert.equal(app.localStorage.getItem("piwebui.notify"), "1");
    assert.equal(app.notifyEnabled(), true);

    // Already granted: toggling off and back on does not call requestPermission again
    await app.setNotifyPref(false);
    assert.equal(app.localStorage.getItem("piwebui.notify"), "0");
    await app.setNotifyPref(true);
    assert.equal(calls, 1, "must not re-request when already granted");
    assert.equal((JS.match(/Notification\.requestPermission/g) || []).length, 1);
  });

  it("shows two explicit on / off rows under the notify group, with the current state checked", () => {
    const app = loadApp({ localStorage: { "piwebui.notify": "1" }, Notification: { permission: "granted" } });
    app.openSettingsMenu(app.el.settingsBtn);
    const menu = app.el.menuLayer.querySelector(".menu");
    assert.ok(menu, "settings menu should render");
    const labels = menu.querySelectorAll(".menu-label").map((n) => n.textContent.trim());
    assert.equal(labels[0], "通知");
    const items = menu.querySelectorAll(".menu-item");
    const onRow = items.find((i) => i.textContent.trim() === "开");
    const offRow = items.find((i) => i.textContent.trim() === "关");
    assert.ok(onRow && offRow, "expected explicit 开 and 关 rows");
    assert.equal(onRow.classList.contains("active"), true);
    assert.equal(offRow.classList.contains("active"), false);
    assert.equal(menu.textContent.includes("完成时通知"), false);

    // When off, 关 is active
    const appOff = loadApp({ localStorage: { "piwebui.notify": "0" }, Notification: { permission: "granted" } });
    appOff.openSettingsMenu(appOff.el.settingsBtn);
    const itemsOff = appOff.el.menuLayer.querySelectorAll(".menu-item");
    assert.equal(itemsOff.find((i) => i.textContent.trim() === "开").classList.contains("active"), false);
    assert.equal(itemsOff.find((i) => i.textContent.trim() === "关").classList.contains("active"), true);
  });

  it("ships hollow bell and shirt symbols", () => {
    const bell = HTML.match(/<symbol id="i-bell"[\s\S]*?<\/symbol>/);
    const bellOff = HTML.match(/<symbol id="i-bell-off"[\s\S]*?<\/symbol>/);
    assert.ok(bell, "missing i-bell symbol");
    assert.ok(bellOff, "missing i-bell-off symbol");
    assert.match(bellOff[0], /M4 20L20 4/);
    for (const symbol of [bell[0], bellOff[0]]) {
      assert.doesNotMatch(symbol, /fill\s*:\s*currentColor/i);
      assert.doesNotMatch(symbol, /fill\s*=\s*["']?(?:currentColor|#[0-9a-f]{3,8})/i);
    }
    assert.ok(HTML.match(/<symbol id="i-shirt"[\s\S]*?<\/symbol>/), "missing i-shirt symbol");
  });
});
