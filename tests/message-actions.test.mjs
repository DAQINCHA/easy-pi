import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { jsonResponse, loadApp } from "./helpers/frontend.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SOURCE = readFileSync(join(ROOT, "public/js/app.js"), "utf8");
const HTML = readFileSync(join(ROOT, "public/index.html"), "utf8");
const CSS = readFileSync(join(ROOT, "public/styles.css"), "utf8");

function makeApp(fetchImpl) {
  const app = loadApp({
    fetch: fetchImpl || (async (path) => {
      if (path === "/api/sessions") return jsonResponse({ sessions: [] });
      if (path === "/api/stats") return jsonResponse({});
      return jsonResponse({ success: true });
    }),
  });
  app.state.key = "s:1";
  app.state.file = "/ws/s.jsonl";
  app.state.workspace = "/ws";
  app.bindEvents();
  return app;
}

describe("message action buttons", () => {
  it("keeps copy, full-request copy and edit on user messages, adds create-branch, and does not put regenerate or clone there", () => {
    const app = makeApp();
    app.state.messages = [{ role: "user", content: [{ type: "text", text: "你好世界" }] }];
    app.state.forkMessages = [{ entryId: "u1", text: "你好世界" }];
    app.renderThread();

    const userEl = app.el.messages.querySelector(".msg.user");
    const buttons = userEl.querySelectorAll(".msg-foot [data-act]");
    assert.deepEqual(
      buttons.map((b) => b.getAttribute("data-act")),
      ["copy-user", "copy-user-full", "edit-user", "branch-user"],
    );
    assert.equal(buttons[0].getAttribute("aria-label"), "复制内容");
    assert.match(buttons[0].textContent, /复制内容/);
    assert.equal(buttons[1].getAttribute("aria-label"), "复制完整请求");
    assert.match(buttons[1].textContent, /复制完整请求/);
    assert.equal(buttons[2].getAttribute("aria-label"), "编辑内容");
    assert.equal(buttons[3].getAttribute("aria-label"), "创建分支");

    // Full-request copy appears on skill/attachment-wrapped user messages
    const skillEnv = '<skill name="t" location="/s/SKILL.md">\nReferences are relative to /s.\n\nbody\n</skill>\n\nhi';
    app.state.messages = [{ role: "user", content: [{ type: "text", text: skillEnv }] }];
    app.state.forkMessages = [{ entryId: "u2", text: skillEnv }];
    app.renderThread();
    const skillBtns = app.el.messages.querySelector(".msg.user").querySelectorAll(".msg-foot [data-act]");
    assert.deepEqual(
      skillBtns.map((b) => b.getAttribute("data-act")),
      ["copy-user", "copy-user-full", "edit-user", "branch-user"],
    );
    assert.match(skillBtns[1].textContent, /复制完整请求/);
    for (const bad of ["retry-user", "retry-bot", "clone-bot", "alternate-bot", "重新生成", "另开分支", "另开方案"]) {
      assert.equal(app.el.messages.querySelector(".msg.user").innerHTML.includes(bad), false, "unexpected " + bad);
    }
  });

  it("keeps copy and regenerate on assistant replies, and only shows create-branch on the last completed reply", () => {
    const app = makeApp();
    app.state.messages = [
      { role: "user", content: "问 1" },
      { role: "assistant", content: [{ type: "text", text: "答 1" }] },
      { role: "user", content: "问 2" },
      { role: "assistant", content: [{ type: "text", text: "答 2" }] },
    ];
    app.state.forkMessages = [
      { entryId: "u1", text: "问 1" },
      { entryId: "u2", text: "问 2" },
    ];
    app.renderThread();

    const replies = app.el.messages.querySelectorAll(".msg.assistant");
    assert.equal(replies.length, 2);
    assert.deepEqual(
      replies[0].querySelectorAll(".msg-foot [data-act]").map((b) => b.getAttribute("data-act")),
      ["copy-bot", "retry-bot"],
      "non-last assistant reply must not show clone-bot",
    );
    const lastBtns = replies[1].querySelectorAll(".msg-foot [data-act]");
    assert.deepEqual(
      lastBtns.map((b) => b.getAttribute("data-act")),
      ["copy-bot", "retry-bot", "clone-bot"],
    );
    assert.equal(lastBtns[0].getAttribute("aria-label"), "复制内容");
    assert.equal(lastBtns[1].getAttribute("aria-label"), "重新生成");
    assert.equal(lastBtns[2].getAttribute("aria-label"), "创建分支");

    // While streaming, create-branch on assistant reply is suppressed
    app.state.streaming = true;
    app.renderThread();
    const streamingLast = app.el.messages.querySelectorAll(".msg.assistant").at(-1);
    assert.equal(streamingLast.querySelector('[data-act="clone-bot"]'), null);
  });

  it("routes copy-user and copy-bot through the copy handler, not fork actions, and routes branch/clone correctly", async () => {
    const branchCalls = [];
    const app = makeApp(async (path, opts) => {
      if (path === "/api/session/branch") {
        branchCalls.push(JSON.parse(opts.body));
        return jsonResponse({ success: true, snapshot: { key: "s:2", sessionFile: "/ws/s2.jsonl", state: {}, messages: [] } });
      }
      return jsonResponse({ success: true, sessions: [], messages: [] });
    });
    const copied = [];
    app.navigator.clipboard.writeText = async (t) => copied.push(t);
    app.state.messages = [
      { role: "user", content: "提问内容" },
      { role: "assistant", content: [{ type: "text", text: "回复内容" }] },
    ];
    app.state.forkMessages = [{ entryId: "u1", text: "提问内容" }];
    app.renderThread();

    const copyUserBtn = app.el.messages.querySelector('[data-act="copy-user"]');
    const copyBotBtn = app.el.messages.querySelector('[data-act="copy-bot"]');
    app.el.messages.emit("click", { target: copyUserBtn });
    app.el.messages.emit("click", { target: copyBotBtn });
    await new Promise((r) => setTimeout(r, 0));

    assert.deepEqual(copied, ["提问内容", "回复内容"]);
    assert.equal(branchCalls.length, 0, "copy must never hit /api/session/branch");
    assert.match(app.el.toasts.textContent, /已复制/);

    // Fork & clone routing via real button clicks
    const branchBtn = app.el.messages.querySelector('[data-act="branch-user"]');
    const cloneBtn = app.el.messages.querySelector('[data-act="clone-bot"]');
    app.el.messages.emit("click", { target: branchBtn });
    await new Promise((r) => setTimeout(r, 10));
    app.el.messages.emit("click", { target: cloneBtn });
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(branchCalls[0].mode, "fork");
    assert.equal(branchCalls[0].from, "user");
    assert.equal(branchCalls[1].mode, "clone");
    assert.equal(branchCalls[1].from, "assistant");
  });

  it("has no leftover user-visible 另开分支 or 另开方案 copy", () => {
    assert.equal(SOURCE.includes("另开分支"), false);
    assert.equal(SOURCE.includes("另开方案"), false);
    assert.equal(SOURCE.includes("已另开"), false);
  });

  it("puts shared linear icons on every message action and keeps copy feedback from dropping the icon", async () => {
    for (const id of ["i-copy", "i-edit", "i-refresh", "i-branch"]) {
      assert.match(HTML, new RegExp(`symbol id="${id}"`));
    }
    assert.match(CSS, /\.action svg\s*\{\s*width:\s*13px;\s*height:\s*13px;/);

    const app = makeApp();
    app.navigator.clipboard.writeText = async () => {};
    app.state.messages = [
      { role: "user", content: "hi" },
      { role: "assistant", content: [{ type: "text", text: "hello" }] },
    ];
    app.state.forkMessages = [{ entryId: "u1", text: "hi" }];
    app.renderThread();

    const allBtns = app.el.messages.querySelectorAll(".msg-foot [data-act]");
    assert.ok(allBtns.length >= 5);
    for (const btn of allBtns) {
      assert.ok(btn.querySelector("svg"), `missing icon on ${btn.getAttribute("data-act")}`);
    }

    const copyBtn = app.el.messages.querySelector('[data-act="copy-bot"]');
    app.el.messages.emit("click", { target: copyBtn });
    await new Promise((r) => setTimeout(r, 0));
    assert.ok(copyBtn.querySelector("svg"), "copy click must not overwrite button icon");
  });
});
