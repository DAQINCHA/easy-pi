import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileFingerprint, parseSessionRecords } from "../lib/tree-nav.js";
import { searchWorkspaceSessions, exportSessionFile, parseSessionEntries, activeBranch } from "../lib/history.js";
import { sessionsDir } from "../lib/sessions.js";
import { startServer } from "./helpers/harness.mjs";

function line(obj) {
  return JSON.stringify(obj);
}

function writeJsonl(dir, name, records) {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, name);
  writeFileSync(file, records.map(line).join("\n") + "\n");
  return file;
}

function sample(id, title, extra = []) {
  const rows = [
    { type: "session", version: 3, id, cwd: "/tmp/ws", timestamp: "2026-01-01T00:00:00.000Z" },
  ];
  if (title) rows.push({ type: "session_info", name: title });
  return [
    ...rows,
    { type: "model_change", id: "mc1", parentId: "", timestamp: "2026-01-01T00:00:00.100Z", provider: "demo", modelId: "demo-1" },
    {
      type: "message",
      id: "u1",
      parentId: "mc1",
      timestamp: "2026-01-01T00:00:01.000Z",
      message: { role: "user", content: "请在 ubuntu 上安装 nginx" },
    },
    {
      type: "message",
      id: "tr1",
      parentId: "u1",
      timestamp: "2026-01-01T00:00:01.500Z",
      message: { role: "toolResult", content: "ran apt" },
    },
    {
      type: "message",
      id: "a1",
      parentId: "tr1",
      timestamp: "2026-01-01T00:00:02.000Z",
      message: { role: "assistant", content: "已经装好了" },
    },
    ...extra,
  ];
}

function commandsOf(logFile) {
  if (!existsSync(logFile)) return [];
  return readFileSync(logFile, "utf8").split(/\n/).filter(Boolean).map((row) => {
    try { return JSON.parse(row); } catch { return {}; }
  });
}

function modelPrompts(logFile) {
  return commandsOf(logFile).filter((row) => row.type === "prompt" && !String(row.message || "").startsWith("/"));
}

function treePrompts(logFile) {
  return commandsOf(logFile).filter((row) => row.type === "prompt" && String(row.message || "").startsWith("/easy-pi-webui-tree"));
}

function sessionFiles(folder) {
  return readdirSync(folder).filter((name) => name.endsWith(".jsonl"));
}

function isolatedSessionDir(server) {
  const previous = process.env.PI_SESSION_DIR;
  process.env.PI_SESSION_DIR = server.envHome.sessions;
  try {
    const folder = sessionsDir(realpathSync(server.workspace));
    mkdirSync(folder, { recursive: true });
    return folder;
  } finally {
    if (previous == null) delete process.env.PI_SESSION_DIR;
    else process.env.PI_SESSION_DIR = previous;
  }
}

async function withSessionEnv(server, fn) {
  const previous = process.env.PI_SESSION_DIR;
  process.env.PI_SESSION_DIR = server.envHome.sessions;
  try {
    return await fn();
  } finally {
    if (previous == null) delete process.env.PI_SESSION_DIR;
    else process.env.PI_SESSION_DIR = previous;
  }
}

describe("tree navigation HTTP", { concurrency: 6 }, () => {
  async function openAndBranch(server, file, body, headers = {}) {
    const opened = await fetch(server.base + "/api/session/open", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ file }),
    });
    const snapshot = await opened.json().catch(() => ({}));
    assert.equal(opened.status, 200, snapshot.error || "open failed");
    const res = await fetch(server.base + "/api/session/branch", {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify({ file, key: snapshot.key, ...body }),
    });
    const data = await res.json().catch(() => ({}));
    return { res, data, snapshot };
  }

  it("preview does not navigate or change the session file", async () => {
    const server = await startServer();
    try {
      const folder = isolatedSessionDir(server);
      const file = writeJsonl(folder, "preview.jsonl", sample("preview", "预览"));
      const before = fileFingerprint(file);
      const { res, data, snapshot } = await openAndBranch(server, file, { mode: "preview", entryId: "a1", from: "assistant" });
      assert.equal(res.status, 200, data.error);
      assert.equal(data.navigated, false);
      assert.equal(data.sent, false);
      assert.equal(data.prompt.text, "请在 ubuntu 上安装 nginx");
      assert.equal(fileFingerprint(file).hash, before.hash);
      assert.equal(fileFingerprint(file).mtimeMs, before.mtimeMs);
      assert.equal(snapshot.key, "s:preview");
      assert.equal(treePrompts(server.envHome.log).length, 0);
      assert.equal(modelPrompts(server.envHome.log).length, 0);
      assert.equal(sessionFiles(folder).length, 1);
    } finally {
      await server.stop();
    }
  });

  it("retries in the same session, keeps the old branch, and then sends the original request", async () => {
    const server = await startServer();
    try {
      const folder = isolatedSessionDir(server);
      const file = writeJsonl(folder, "retry.jsonl", sample("retry", "重试会话"));
      const before = fileFingerprint(file);
      const { res, data, snapshot } = await openAndBranch(server, file, { mode: "retry", entryId: "a1", from: "assistant" });
      assert.equal(res.status, 200, data.error);
      assert.equal(data.ok, true);
      assert.equal(data.sameSession, true);
      assert.equal(data.navigated, true);
      assert.equal(data.sent, true);
      assert.equal(data.snapshot.key, snapshot.key);
      assert.equal(data.snapshot.sessionFile === file || data.snapshot.sessionFile === realpathSync(file), true);
      assert.match(data.warning, /不会自动回滚/);
      const after = readFileSync(file, "utf8");
      assert.equal(after.includes("已经装好了"), true);
      assert.equal(after.includes("请在 ubuntu 上安装 nginx"), true);
      const parsed = parseSessionRecords(after);
      const newUser = parsed.records.filter((item) => item.type === "message" && item.message && item.message.role === "user").pop();
      assert.ok(newUser);
      assert.equal(newUser.id === "u1", false);
      assert.equal(newUser.parentId, "mc1");
      assert.equal(sessionFiles(folder).filter((name) => name !== "retry.jsonl").length, 0);
      const trees = treePrompts(server.envHome.log);
      const models = modelPrompts(server.envHome.log);
      assert.equal(trees.length, 1);
      assert.match(trees[0].message, /easy-pi-webui-tree u1/);
      assert.equal(models.length, 1);
      assert.equal(models[0].message, "请在 ubuntu 上安装 nginx");
      assert.ok(fileFingerprint(file).hash !== before.hash);

      const cwd = realpathSync(server.workspace);
      const { search, exported } = await withSessionEnv(server, async () => ({
        search: await searchWorkspaceSessions(cwd, "已经装好了"),
        exported: await exportSessionFile(file, cwd, { format: "md" }),
      }));
      // Active branch after retry is the new prompt; the old assistant reply stays in the file but is not on the active path.
      assert.equal(search.results.some((item) => item.file === file || item.file === realpathSync(file)), false);
      assert.match(exported.body, /请在 ubuntu 上安装 nginx/);
      assert.doesNotMatch(exported.body, /已经装好了/);
      const raw = parseSessionEntries(after);
      assert.equal(raw.messages.some((item) => String(item.text || "").includes("已经装好了")), true);
    } finally {
      await server.stop();
    }
  });

  it("edit-send uses the edited text, stays in the same session, and keeps the old reply in the file", async () => {
    const server = await startServer();
    try {
      const folder = isolatedSessionDir(server);
      const file = writeJsonl(folder, "edit.jsonl", sample("edit", "编辑会话"));
      const { res, data, snapshot } = await openAndBranch(server, file, {
        mode: "edit-send",
        entryId: "u1",
        from: "user",
        message: "改写成安装 apache",
      });
      assert.equal(res.status, 200, data.error);
      assert.equal(data.sameSession, true);
      assert.equal(data.snapshot.key, snapshot.key);
      const body = readFileSync(file, "utf8");
      assert.equal(body.includes("已经装好了"), true);
      assert.equal(body.includes("改写成安装 apache"), true);
      const models = modelPrompts(server.envHome.log);
      assert.equal(models.length, 1);
      assert.equal(models[0].message, "改写成安装 apache");
    } finally {
      await server.stop();
    }
  });

  it("preserves images on retry and refuses incomplete attachments", async () => {
    const server = await startServer();
    try {
      const folder = isolatedSessionDir(server);
      const withImage = sample("img", "带图", []);
      withImage[3] = {
        type: "message",
        id: "u1",
        parentId: "mc1",
        timestamp: "2026-01-01T00:00:01.000Z",
        message: {
          role: "user",
          content: [
            { type: "text", text: "看这张图" },
            { type: "image", mimeType: "image/png", data: "QUFB" },
          ],
        },
      };
      const file = writeJsonl(folder, "img.jsonl", withImage);
      const { res, data } = await openAndBranch(server, file, { mode: "retry", entryId: "a1", from: "assistant" });
      assert.equal(res.status, 200, data.error);
      const models = modelPrompts(server.envHome.log);
      assert.equal(models.length, 1);
      assert.equal(models[0].message, "看这张图");
      assert.equal((models[0].images || []).length, 1);
      assert.equal(models[0].images[0].data, "QUFB");

      const incomplete = sample("badimg", "缺图");
      incomplete[3] = {
        type: "message",
        id: "u1",
        parentId: "mc1",
        timestamp: "2026-01-01T00:00:01.000Z",
        message: { role: "user", content: [{ type: "image", mimeType: "image/png" }] },
      };
      const bad = writeJsonl(folder, "badimg.jsonl", incomplete);
      const failed = await openAndBranch(server, bad, { mode: "retry", entryId: "u1", from: "user" });
      assert.equal(failed.res.status, 400);
      assert.match(failed.data.error, /附件不完整/);
      assert.equal(modelPrompts(server.envHome.log).length, 1);
    } finally {
      await server.stop();
    }
  });

  it("refuses to send a model prompt when the tree command is missing, mis-sourced, errors, or does not move the leaf", async () => {
    async function attempt(env, expectStatus, expectCode) {
      const isolated = await startServer({ env });
      try {
        const folder = isolatedSessionDir(isolated);
        const file = writeJsonl(folder, "blocked.jsonl", sample("blocked", "阻塞"));
        const before = fileFingerprint(file);
        const { res, data } = await openAndBranch(isolated, file, { mode: "retry", entryId: "a1", from: "assistant" });
        assert.equal(res.status, expectStatus, data.error || "status");
        if (expectCode) assert.equal(data.code, expectCode);
        assert.equal(modelPrompts(isolated.envHome.log).length, 0);
        assert.equal(fileFingerprint(file).hash, before.hash);
      } finally {
        await isolated.stop();
      }
    }
    await Promise.all([
      attempt({ FAKEPI_NO_TREE_COMMAND: "1" }, 503, "tree_command_missing"),
      attempt({ FAKEPI_TREE_SOURCE: "/tmp/other-extension.ts" }, 503, "tree_command_missing"),
      attempt({ FAKEPI_TREE_ERROR: "1" }, 502, "tree_nav_failed"),
      attempt({ FAKEPI_TREE_NOMOVE: "1" }, 502, "tree_nav_failed"),
    ]);
  });

  it("creates an independent alternate session with official fork and does not auto-prompt", async () => {
    const server = await startServer();
    try {
      const folder = isolatedSessionDir(server);
      const file = writeJsonl(folder, "origin.jsonl", sample("origin", "整理会议"));
      const before = fileFingerprint(file);
      const namesBefore = new Set(sessionFiles(folder));
      const { res, data, snapshot } = await openAndBranch(server, file, { mode: "alternate", entryId: "a1", from: "assistant" });
      assert.equal(res.status, 200, data.error);
      assert.equal(data.newSession, true);
      assert.equal(data.sent, false);
      assert.equal(data.draft, "请在 ubuntu 上安装 nginx");
      assert.equal(data.originalUnchanged, true);
      assert.equal(fileFingerprint(file).hash, before.hash);
      assert.notEqual(data.snapshot.key, snapshot.key);
      assert.equal(data.snapshot.state.sessionName, "整理会议 · 另一分支");
      assert.equal(modelPrompts(server.envHome.log).length, 0);
      const created = sessionFiles(folder).filter((name) => !namesBefore.has(name));
      assert.equal(created.length, 1);
      const newBody = readFileSync(join(folder, created[0]), "utf8");
      assert.equal(newBody.includes("请在 ubuntu 上安装 nginx"), false);
      assert.equal(newBody.includes("已经装好了"), false);
      assert.equal(readFileSync(file, "utf8").includes("已经装好了"), true);
    } finally {
      await server.stop();
    }
  });

  it("names an alternate session from the first user message when there is no explicit name", async () => {
    const server = await startServer();
    try {
      const folder = isolatedSessionDir(server);
      const file = writeJsonl(folder, "derived.jsonl", sample("derived", ""));
      const { res, data, snapshot } = await openAndBranch(server, file, { mode: "alternate", entryId: "a1", from: "assistant" });
      assert.equal(res.status, 200, data.error);
      assert.equal(data.newSession, true);
      assert.notEqual(data.snapshot.key, snapshot.key);
      assert.equal(data.snapshot.state.sessionName, "请在 ubuntu 上安装 nginx · 另一分支");
    } finally {
      await server.stop();
    }
  });

  it("uses an explicit rename, and does not stack the branch suffix on a later branch", async () => {
    const server = await startServer();
    try {
      const folder = isolatedSessionDir(server);
      const file = writeJsonl(folder, "renamed.jsonl", sample("renamed", ""));
      const opened = await fetch(server.base + "/api/session/open", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ file }),
      });
      const snapshot = await opened.json();
      assert.equal(opened.status, 200, snapshot.error);
      const renamed = await fetch(server.base + "/api/rename", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ key: snapshot.key, name: "整理会议" }),
      });
      const renamedData = await renamed.json().catch(() => ({}));
      assert.equal(renamed.status, 200, renamedData.error || "rename failed");

      const first = await fetch(server.base + "/api/session/branch", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ file, key: snapshot.key, mode: "alternate", entryId: "a1", from: "assistant" }),
      });
      const firstData = await first.json();
      assert.equal(first.status, 200, firstData.error);
      assert.equal(firstData.snapshot.state.sessionName, "整理会议 · 另一分支");

      const already = writeJsonl(folder, "already.jsonl", sample("already", "整理会议 · 另一分支"));
      const again = await openAndBranch(server, already, { mode: "alternate", entryId: "a1", from: "assistant" });
      assert.equal(again.res.status, 200, again.data.error);
      assert.equal(again.data.snapshot.state.sessionName, "整理会议 · 另一分支");
      assert.notEqual(again.data.snapshot.key, firstData.snapshot.key);
      assert.equal(again.data.newSession, true);
    } finally {
      await server.stop();
    }
  });

  it("falls back to an unnamed label when the original session has no visible title", async () => {
    const server = await startServer();
    try {
      const folder = isolatedSessionDir(server);
      const records = sample("blank", "");
      const user = records.find((item) => item.id === "u1");
      user.message = { role: "user", content: [{ type: "image", mimeType: "image/png", data: "QUFB" }] };
      const file = writeJsonl(folder, "blank.jsonl", records);
      const { res, data } = await openAndBranch(server, file, { mode: "alternate", entryId: "a1", from: "assistant" });
      assert.equal(res.status, 200, data.error);
      assert.equal(data.snapshot.state.sessionName, "未命名会话 · 另一分支");
    } finally {
      await server.stop();
    }
  });

  it("rejects untrusted origins, missing entries, reserved chat slashes, and escaping symlinks", async () => {
    const server = await startServer();
    try {
      const folder = isolatedSessionDir(server);
      const file = writeJsonl(folder, "safe.jsonl", sample("safe", "安全"));
      const opened = await fetch(server.base + "/api/session/open", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ file }),
      });
      const snapshot = await opened.json();
      assert.equal(opened.status, 200, snapshot.error);

      const originRes = await fetch(server.base + "/api/session/branch", {
        method: "POST",
        headers: { "content-type": "application/json", origin: "https://evil.example" },
        body: JSON.stringify({ file, key: snapshot.key, mode: "retry", entryId: "a1" }),
      });
      assert.equal(originRes.status, 403);

      const missing = await fetch(server.base + "/api/session/branch", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ file, key: snapshot.key, mode: "retry", entryId: "nope" }),
      });
      assert.equal(missing.status, 400);

      const reserved = await fetch(server.base + "/api/chat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ key: snapshot.key, message: "/easy-pi-webui-tree u1" }),
      });
      const reservedData = await reserved.json();
      assert.equal(reserved.status, 400);
      assert.equal(reservedData.code, "reserved_command");
      assert.equal(treePrompts(server.envHome.log).length, 0);

      const outside = join(server.envHome.dir, "outside.jsonl");
      writeFileSync(outside, sample("out", "外面").map(line).join("\n") + "\n");
      const link = join(folder, "escape.jsonl");
      try { symlinkSync(outside, link); } catch { /* already */ }
      const escaped = await fetch(server.base + "/api/session/branch", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ file: link, key: snapshot.key, mode: "retry", entryId: "u1" }),
      });
      assert.equal(escaped.status, 403);
    } finally {
      await server.stop();
    }
  });

  it("refuses a live running, compacting, or waiting session without aborting it", async () => {
    async function withServer(extraEnv, filename, title, mode, expect) {
      const isolated = await startServer({ env: extraEnv });
      try {
        const folder = isolatedSessionDir(isolated);
        mkdirSync(folder, { recursive: true });
        const file = writeJsonl(folder, filename, sample(filename.replace(/\.jsonl$/, ""), title));
        const { res, data } = await openAndBranch(isolated, file, { mode, entryId: "a1", from: "assistant" });
        const before = fileFingerprint(file);
        assert.equal(res.status, 409, data.error || "expected busy");
        assert.match(data.error, expect);
        assert.equal(fileFingerprint(file).hash, before.hash);
        assert.equal(modelPrompts(isolated.envHome.log).length, 0);
      } finally {
        await isolated.stop();
      }
    }
    await Promise.all([
      withServer({ FAKEPI_IS_STREAMING: "1" }, "busy.jsonl", "进行中", "retry", /进行/),
      withServer({ FAKEPI_IS_COMPACTING: "1" }, "compact.jsonl", "压缩中", "retry", /进行/),
      withServer({ FAKEPI_PENDING_UI: "1" }, "wait.jsonl", "等确认", "alternate", /确认/),
    ]);
  });

  it("forks from before a user request, keeps a complete draft, and does not auto-prompt", async () => {
    const server = await startServer();
    try {
      const folder = isolatedSessionDir(server);
      const file = writeJsonl(folder, "fork-user.jsonl", sample("fork-user", "整理会议"));
      const before = fileFingerprint(file);
      const namesBefore = new Set(sessionFiles(folder));
      const { res, data, snapshot } = await openAndBranch(server, file, { mode: "fork", entryId: "u1", from: "user" });
      assert.equal(res.status, 200, data.error);
      assert.equal(data.newSession, true);
      assert.equal(data.sent, false);
      assert.equal(data.draft, "请在 ubuntu 上安装 nginx");
      assert.deepEqual(data.images || [], []);
      assert.equal(data.originalUnchanged, true);
      assert.equal(fileFingerprint(file).hash, before.hash);
      assert.notEqual(data.snapshot.key, snapshot.key);
      assert.equal(data.snapshot.state.sessionName, "整理会议 · 另一分支");
      assert.equal(modelPrompts(server.envHome.log).length, 0);
      assert.ok(commandsOf(server.envHome.log).some((row) => row.type === "fork" && row.entryId === "u1"));
      const created = sessionFiles(folder).filter((name) => !namesBefore.has(name));
      assert.equal(created.length, 1);
      const newBody = readFileSync(join(folder, created[0]), "utf8");
      assert.equal(newBody.includes("请在 ubuntu 上安装 nginx"), false);
      assert.equal(newBody.includes("已经装好了"), false);
      const original = readFileSync(file, "utf8");
      assert.equal(original.includes("请在 ubuntu 上安装 nginx"), true);
      assert.equal(original.includes("已经装好了"), true);
    } finally {
      await server.stop();
    }
  });

  it("preserves images in a user-fork draft and leaves them in the original session", async () => {
    const server = await startServer();
    try {
      const folder = isolatedSessionDir(server);
      const records = sample("img-fork", "带图");
      const user = records.find((item) => item.id === "u1");
      user.message = {
        role: "user",
        content: [
          { type: "text", text: "请看这张图" },
          { type: "image", mimeType: "image/png", data: "QUFB" },
        ],
      };
      const file = writeJsonl(folder, "img-fork.jsonl", records);
      const before = fileFingerprint(file);
      const namesBefore = new Set(sessionFiles(folder));
      const { res, data } = await openAndBranch(server, file, { mode: "fork", entryId: "u1", from: "user" });
      assert.equal(res.status, 200, data.error);
      assert.equal(data.sent, false);
      assert.equal(data.draft, "请看这张图");
      assert.equal((data.images || []).length, 1);
      assert.equal(data.images[0].data, "QUFB");
      assert.equal(data.images[0].mimeType, "image/png");
      assert.equal(data.originalUnchanged, true);
      assert.equal(fileFingerprint(file).hash, before.hash);
      assert.equal(modelPrompts(server.envHome.log).length, 0);
      const created = sessionFiles(folder).filter((name) => !namesBefore.has(name));
      assert.equal(created.length, 1);
      const newBody = readFileSync(join(folder, created[0]), "utf8");
      assert.equal(newBody.includes("请看这张图"), false);
      assert.equal(newBody.includes("QUFB"), false);
      const original = readFileSync(file, "utf8");
      assert.equal(original.includes("请看这张图"), true);
      assert.equal(original.includes("QUFB"), true);
    } finally {
      await server.stop();
    }
  });

  it("clones the complete active branch including the last reply, with an empty draft", async () => {
    const server = await startServer();
    try {
      const folder = isolatedSessionDir(server);
      const file = writeJsonl(folder, "clone-ok.jsonl", sample("clone-ok", "整理会议"));
      const before = fileFingerprint(file);
      const namesBefore = new Set(sessionFiles(folder));
      const { res, data, snapshot } = await openAndBranch(server, file, { mode: "clone", entryId: "u1", from: "assistant" });
      assert.equal(res.status, 200, data.error);
      assert.equal(data.newSession, true);
      assert.equal(data.sent, false);
      assert.equal(data.draft, "");
      assert.deepEqual(data.images || [], []);
      assert.equal(data.originalUnchanged, true);
      assert.equal(fileFingerprint(file).hash, before.hash);
      assert.notEqual(data.snapshot.key, snapshot.key);
      assert.equal(data.snapshot.state.sessionName, "整理会议 · 另一分支");
      assert.equal(modelPrompts(server.envHome.log).length, 0);
      assert.ok(commandsOf(server.envHome.log).some((row) => row.type === "clone"));
      const created = sessionFiles(folder).filter((name) => !namesBefore.has(name));
      assert.equal(created.length, 1);
      const newBody = readFileSync(join(folder, created[0]), "utf8");
      assert.equal(newBody.includes("请在 ubuntu 上安装 nginx"), true);
      assert.equal(newBody.includes("已经装好了"), true);
      const original = readFileSync(file, "utf8");
      assert.equal(original.includes("已经装好了"), true);
      assert.ok(data.snapshot.sessionFile);
      assert.notEqual(data.snapshot.sessionFile, file);
    } finally {
      await server.stop();
    }
  });

  it("rejects a stale clone after a new user message, without creating a branch", async () => {
    const server = await startServer();
    try {
      const folder = isolatedSessionDir(server);
      const file = writeJsonl(folder, "clone-stale.jsonl", sample("clone-stale", "整理会议"));
      const opened = await fetch(server.base + "/api/session/open", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ file }),
      });
      const snapshot = await opened.json();
      assert.equal(opened.status, 200, snapshot.error);
      const namesBeforeChat = new Set(sessionFiles(folder));
      const chat = await fetch(server.base + "/api/chat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ key: snapshot.key, message: "再问一句" }),
      });
      assert.equal(chat.status, 200, await chat.text());
      const afterChat = fileFingerprint(file);
      const namesAfterChat = new Set(sessionFiles(folder));
      const res = await fetch(server.base + "/api/session/branch", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ file, key: snapshot.key, mode: "clone", entryId: "u1", from: "assistant" }),
      });
      const data = await res.json().catch(() => ({}));
      assert.equal(res.status, 409, data.error || "expected stale clone");
      assert.equal(data.code, "stale_leaf");
      assert.match(data.error, /请等这轮回复完成后再创建分支|已经继续|无法创建分支/);
      assert.equal(fileFingerprint(file).hash, afterChat.hash);
      const created = sessionFiles(folder).filter((name) => !namesAfterChat.has(name));
      assert.equal(created.length, 0);
      assert.equal(namesAfterChat.size, namesBeforeChat.size);
      assert.equal(commandsOf(server.envHome.log).some((row) => row.type === "clone"), false);
    } finally {
      await server.stop();
    }
  });

  it("rejects a clone that still points at an earlier turn after a later reply exists", async () => {
    const server = await startServer();
    try {
      const folder = isolatedSessionDir(server);
      const file = writeJsonl(folder, "clone-old-turn.jsonl", sample("clone-old-turn", "整理会议", [
        {
          type: "message",
          id: "u2",
          parentId: "a1",
          timestamp: "2026-01-01T00:00:03.000Z",
          message: { role: "user", content: "再问一句" },
        },
        {
          type: "message",
          id: "a2",
          parentId: "u2",
          timestamp: "2026-01-01T00:00:04.000Z",
          message: { role: "assistant", content: "这是后一轮回复" },
        },
      ]));
      const before = fileFingerprint(file);
      const namesBefore = new Set(sessionFiles(folder));
      const { res, data } = await openAndBranch(server, file, { mode: "clone", entryId: "u1", from: "assistant" });
      assert.equal(res.status, 409, data.error || "expected stale clone");
      assert.equal(data.code, "stale_leaf");
      assert.match(data.error, /已经继续/);
      assert.equal(fileFingerprint(file).hash, before.hash);
      const created = sessionFiles(folder).filter((name) => !namesBefore.has(name));
      assert.equal(created.length, 0);
      assert.equal(commandsOf(server.envHome.log).some((row) => row.type === "clone"), false);
    } finally {
      await server.stop();
    }
  });

  it("refuses a running, compacting, or waiting clone without aborting the original task", async () => {
    async function withServer(extraEnv, filename, title, expect) {
      const isolated = await startServer({ env: extraEnv });
      try {
        const folder = isolatedSessionDir(isolated);
        mkdirSync(folder, { recursive: true });
        const file = writeJsonl(folder, filename, sample(filename.replace(/\.jsonl$/, ""), title));
        const before = fileFingerprint(file);
        const namesBefore = new Set(sessionFiles(folder));
        const { res, data } = await openAndBranch(isolated, file, { mode: "clone", entryId: "u1", from: "assistant" });
        assert.equal(res.status, 409, data.error || "expected busy");
        assert.equal(data.code, "busy");
        assert.match(data.error, expect);
        assert.equal(fileFingerprint(file).hash, before.hash);
        assert.equal(modelPrompts(isolated.envHome.log).length, 0);
        assert.equal(commandsOf(isolated.envHome.log).some((row) => row.type === "clone"), false);
        const created = sessionFiles(folder).filter((name) => !namesBefore.has(name));
        assert.equal(created.length, 0);
      } finally {
        await isolated.stop();
      }
    }
    await Promise.all([
      withServer({ FAKEPI_IS_STREAMING: "1" }, "clone-busy.jsonl", "进行中", /进行/),
      withServer({ FAKEPI_IS_COMPACTING: "1" }, "clone-compact.jsonl", "压缩中", /进行/),
      withServer({ FAKEPI_PENDING_UI: "1" }, "clone-wait.jsonl", "等确认", /确认/),
    ]);
  });
});
