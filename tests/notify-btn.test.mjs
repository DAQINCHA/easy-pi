import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { createBridgePool } from "../lib/bridge-pool.js";
import { PiBridge } from "../lib/pi-bridge.js";
import { jsonResponse, loadApp } from "./helpers/frontend.mjs";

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
    assert.equal(loadApp({ Notification: granted }).notifyEnabled(), true);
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
    app.window.isSecureContext = true;
    app.bindEvents();
    assert.equal(app.notificationPermissionState(), "default");
    assert.equal(app.notifyEnabled(), false);
    const { sidebarTools, notificationPicker, taskNotifications, notificationOptions, notifySystem } = app.el;
    sidebarTools.click();
    assert.ok(app.el.menuLayer.contains(notificationPicker));
    taskNotifications.click();
    assert.equal(notificationOptions.hidden, false);
    assert.equal(taskNotifications.getAttribute("aria-expanded"), "true");
    assert.equal(calls, 0, "opening notification settings must never call requestPermission");
    assert.equal(notifySystem.disabled, false);
    assert.equal(notifySystem.checked, false);

    notifySystem.checked = true;
    notifySystem.emit("change");
    // 授权结果要先回到页面的独立 JS 环境，等本轮所有回调完成再检查存储。
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(calls, 1, "enabling from default must requestPermission once");
    assert.equal(app.localStorage.getItem("piwebui.notify"), "1");
    assert.equal(app.notifyEnabled(), true);
    sidebarTools.click();
    assert.ok(notificationOptions.hidden && notificationPicker.closest(".settings-menu").hidden);
    assert.ok(app.el.menuLayer.contains(notificationPicker), "closing tools must keep notification controls mounted");
    assert.equal(taskNotifications.getAttribute("aria-expanded"), "false");
    sidebarTools.click();
    taskNotifications.click();
    assert.equal(notifySystem.checked, true);
    assert.equal(calls, 1);
    taskNotifications.emit("click", { pointerType: "touch", detail: 1 });
    assert.ok(notificationOptions.hidden);
    assert.equal(taskNotifications.getAttribute("aria-expanded"), "false");

    // Already granted: toggling off and back on does not call requestPermission again
    await app.setNotifyPref(false);
    assert.equal(app.localStorage.getItem("piwebui.notify"), "0");
    await app.setNotifyPref(true);
    assert.equal(calls, 1, "must not re-request when already granted");
    assert.equal((JS.match(/Notification\.requestPermission/g) || []).length, 1);
  });

  it("groups the three switches under the notification bell and reflects support and shared preferences", () => {
    const bell = HTML.match(/<button[^>]+id="taskNotifications"[^>]*>[\s\S]*?<\/button>/)?.[0];
    assert.ok(bell);
    assert.match(bell, /aria-controls="notificationOptions" aria-expanded="false"/);
    assert.match(bell, />任务通知</);
    assert.doesNotMatch(HTML, /notificationDialog|closeNotifications/);
    assert.match(bell, /<path class="bell-off" d="m3 3 18 18"/);
    assert.doesNotMatch(bell, /fill\s*(?:=|:)\s*["']?(?:currentColor|#[0-9a-f]{3,8})/i);
    assert.match(HTML, /<symbol id="i-shirt"/);
    const options = HTML.match(/<div id="notificationOptions"[^>]* hidden>[\s\S]*?<p id="notifyStatus"[^>]*><\/p>/)?.[0];
    assert.ok(options);
    assert.deepEqual(Array.from(options.matchAll(/<input id="(\w+)" type="checkbox" role="switch"/g), (m) => m[1]),
      ["notifyBanner", "notifySound", "notifySystem"]);
    assert.match(options, /id="previewSound">试听/);
    const app = loadApp();
    app.bindEvents();
    const { notifyBanner, notifySound, previewSound, notifySystem, taskNotifications } = app.el;
    assert.equal(notifyBanner.checked, true);
    assert.equal(notifySound.checked, false);
    assert.ok(notifySound.disabled && previewSound.disabled);
    assert.ok(notifySystem.disabled);
    assert.match(app.document.getElementById("notifySystemHint").textContent, /HTTPS/);
    assert.equal(taskNotifications.dataset.enabled, "true");
    assert.equal(app.el.notifyValue.textContent, "已开启");
    notifyBanner.checked = false;
    notifyBanner.emit("change");
    assert.equal(taskNotifications.dataset.enabled, "false");
    assert.equal(app.el.notifyValue.textContent, "已关闭");
    assert.equal(app.localStorage.getItem("piwebui.taskBanner"), "0");
    app.localStorage.setItem("piwebui.taskBanner", "1");
    app.window.emit("storage", { key: "piwebui.taskBanner" });
    assert.equal(notifyBanner.checked, true);
    assert.equal(taskNotifications.dataset.enabled, "true");
    assert.equal(app.el.notifyValue.textContent, "已开启");
  });

  it("keeps only three live results, pauses dismissal and opens the selected session", (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const app = loadApp({ fetch: async () => jsonResponse({}) });
    app.bindEvents();
    const { taskBanners, notifyBanner } = app.el;
    const result = { type: "task_result", workspace: "/projects/摄影", sessionId: "a", status: "completed" };
    app.state.workspace = result.workspace;
    app.state.key = "s:other";
    app.handleEvent({ ...result, turnId: "stop", status: "stopped" });
    app.handleEvent({ ...result, turnId: "one", name: "第一轮" });
    app.handleEvent({ ...result, turnId: "one", name: "重复" });
    t.mock.timers.tick(2);
    assert.equal(taskBanners.children.length, 1);
    assert.equal(taskBanners.querySelector("strong").textContent, "任务完成 · 摄影");
    for (const turnId of ["two", "three", "four"]) {
      app.handleEvent({ ...result, turnId, file: "a.jsonl", name: "<b>" + turnId, status: "failed" });
    }
    t.mock.timers.tick(2);
    assert.equal(taskBanners.children.length, 3);
    assert.doesNotMatch(taskBanners.textContent, /第一轮/);
    const first = taskBanners.firstElementChild;
    assert.ok(first.classList.contains("failed"));
    assert.equal(first.querySelector("strong").textContent, "任务失败 · 摄影");
    assert.equal(first.querySelector("small").textContent, "<b>four");
    assert.equal(first.querySelector("b"), null);
    taskBanners.lastElementChild.querySelector(".task-banner-close").click();
    assert.equal(taskBanners.children.length, 2);
    assert.equal(app.fetchCalls.length, 0);
    first.emit("pointerenter");
    t.mock.timers.tick(8000);
    assert.equal(taskBanners.children.length, 1);
    first.emit("focusin");
    first.emit("pointerleave");
    t.mock.timers.tick(8000);
    assert.equal(taskBanners.children.length, 1);
    first.emit("focusout");
    t.mock.timers.tick(6999);
    first.querySelector(".task-banner-open").click();
    assert.equal(taskBanners.children.length, 0);
    assert.equal(app.fetchCalls[0].path, "/api/session/open");
    assert.equal(JSON.parse(app.fetchCalls[0].options.body).file, "a.jsonl");
    app.handleEvent({ ...result, turnId: "five" });
    t.mock.timers.tick(2);
    assert.equal(taskBanners.children.length, 1);
    notifyBanner.checked = false;
    notifyBanner.emit("change");
    assert.equal(taskBanners.children.length, 0);
  });

  it("holds a hidden page's banner until it becomes visible, then shows it for seven seconds", (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const app = loadApp();
    app.bindEvents();
    app.document.hidden = true;
    app.document.visibilityState = "hidden";
    app.handleEvent({ type: "task_result", sessionId: "a", turnId: "one", status: "completed" });
    t.mock.timers.tick(15000);
    assert.equal(app.el.taskBanners.children.length, 1);
    app.document.hidden = false;
    app.document.visibilityState = "visible";
    app.document.emit("visibilitychange");
    t.mock.timers.tick(6999);
    assert.equal(app.el.taskBanners.children.length, 1);
    t.mock.timers.tick(1);
    assert.equal(app.el.taskBanners.children.length, 0);
  });

  it("prefers the focused tab, hides message text on the lock screen and scrolls the original chat on click", (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const notices = [];
    class Notice {
      static permission = "granted";
      static requestPermission() { assert.fail("already granted"); }
      constructor(label, options) { this.label = label; this.options = options; notices.push(this); }
      close() { this.closed = true; }
    }
    const app = loadApp({ Notification: Notice });
    app.window.isSecureContext = true;
    app.bindEvents();
    app.state.key = "s:a";
    app.state.messages = [{ role: "user", content: "不应在锁屏显示" }];
    app.document.hasFocus = () => false;
    const result = { type: "task_result", workspace: "/work/布光", sessionId: "a", status: "completed" };
    app.handleEvent({ ...result, turnId: "one" });
    app.localStorage.setItem("piwebui.notifiedTurns", JSON.stringify(["a:one"]));
    t.mock.timers.tick(101);
    assert.equal(notices.length, 0);
    app.handleEvent({ ...result, turnId: "two" });
    t.mock.timers.tick(101);
    assert.equal(notices.length, 1);
    assert.equal(notices[0].label, "任务完成 · 布光");
    assert.equal(notices[0].options.body, "新对话");
    assert.equal(notices[0].options.silent, true);
    assert.equal(app.el.taskBanners.children.length, 0);
    app.el.thread.scrollHeight = 800;
    notices[0].onclick();
    assert.ok(notices[0].closed);
    assert.equal(app.el.thread.scrollTop, 800);
    app.document.hasFocus = () => true;
    app.handleEvent({ ...result, turnId: "three", status: "failed", name: "拍摄方案" });
    t.mock.timers.tick(2);
    assert.equal(notices.length, 1);
    assert.equal(app.el.taskBanners.querySelector("small").textContent, "拍摄方案");
  });

  it("broadcasts one final result per run, without retries, stops or status replays", async (t) => {
    t.mock.method(PiBridge.prototype, "start", () => {});
    t.mock.method(PiBridge.prototype, "send", async () => ({ success: true, data: { sessionId: "a" } }));
    const pool = createBridgePool({ getWorkspace: () => ROOT, invalidateSessions() {} });
    const bridge = await pool.openBridge(null);
    const live = [], detail = [];
    pool.statusClients.add({ write: (data) => live.push(data) });
    bridge.clients.add({ write: (data) => detail.push(data) });
    const emit = (record) => bridge.emit("record", { record, seq: ++bridge.seq, raw: JSON.stringify(record) });
    emit({ type: "agent_start" });
    emit({ type: "agent_end", willRetry: true });
    emit({ type: "auto_retry_end", success: true });
    emit({ type: "agent_end" });
    assert.ok(!live.some((chunk) => chunk.includes("task_result")));
    emit({ type: "agent_settled" });
    emit({ type: "agent_settled" });
    emit({ type: "agent_start" });
    emit({ type: "agent_settled", aborted: true });
    emit({ type: "agent_start" });
    emit({ type: "message_end", message: { role: "assistant", stopReason: "error" } });
    emit({ type: "agent_settled" });
    pool.broadcastStatus();
    const chunks = live.filter((chunk) => chunk.includes("task_result"));
    assert.deepEqual(chunks, detail.filter((chunk) => chunk.includes("task_result")));
    const results = chunks.map((chunk) => JSON.parse(chunk.split("data: ")[1]));
    assert.deepEqual(results.map((r) => r.status), ["completed", "failed"]);
    assert.ok(results.every((r) => r.sessionId === "a" && r.workspace === ROOT && r.turnId));
    assert.notEqual(results[0].turnId, results[1].turnId);
  });
});
