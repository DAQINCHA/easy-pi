import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkProperty, checkPropertyAsync, gen } from "./helpers/pbt.mjs";
import {
  activeBranch,
  buildHtmlExport,
  buildMarkdownExport,
  makeExportView,
  parseSessionEntries,
  renderSafeMarkdown,
  searchWorkspaceSessions,
} from "../lib/history.js";
import {
  activeBranchUserIds,
  branchTitle,
  buildBranchSiblings,
  parseSessionRecords,
  reservedTreeCommand,
  treeCommandMessage,
} from "../lib/tree-nav.js";
import { buildDormantSnapshot } from "../lib/dormant.js";
import { listSessionPage, sessionsDir } from "../lib/sessions.js";
import { readFlags, resolveWorkspace } from "../lib/config.js";

function withTempDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), "easy-pi-pbt-tree-"));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function withTempDirAsync(fn) {
  const dir = mkdtempSync(join(tmpdir(), "easy-pi-pbt-tree-"));
  try {
    return await fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function toJsonl(entries, { trailingNewline = true, header = true } = {}) {
  const lines = [];
  if (header) {
    lines.push(JSON.stringify({ type: "session", id: "sess-pbt", timestamp: "2026-12-01T00:00:00.000Z", cwd: "/tmp/ws" }));
  }
  for (const e of entries) lines.push(JSON.stringify(e));
  return lines.join("\n") + (trailingNewline ? "\n" : "");
}

describe("PBT — Domain A: Session Tree, Active Branch, History, Sessions, Templates & Config", () => {
  it("A1: parent-walk terminates on arbitrary cyclic/orphan session graphs", () => {
    checkProperty(
      "A1 parent-walk termination",
      gen.sessionGraph({ maxTurns: 10, allowCycles: true }),
      (entries) => {
        const text = toJsonl(entries);
        const parsed = parseSessionEntries(text);
        const branch = activeBranch(parsed.messages);
        assert.ok(branch.length <= entries.length + 1);
        const ids = activeBranchUserIds(entries);
        assert.ok(ids === null || ids.size <= entries.length);
        const sibs = buildBranchSiblings(entries);
        assert.equal(typeof sibs, "object");
      },
      { runs: 80 },
    );
  });

  it("A2: dormant, history, and tree-nav agree on active branch (including trailing session_info & orphan meta)", () => {
    checkProperty(
      "A2 three-way active branch equivalence",
      gen.tuple(
        gen.sessionGraph({ maxTurns: 6, allowCycles: false, allowMeta: true }),
        gen.oneOf(["none", "trailing_on_earlier", "trailing_orphan"]),
      ),
      ([baseEntries, suffixMode]) => {
        const entries = baseEntries.map((e) => ({ ...e }));
        const msgEntries = entries.filter((e) => e.type === "message");
        if (!msgEntries.length) return;
        if (suffixMode === "trailing_on_earlier") {
          entries.push({ type: "session_info", id: "si_end", parentId: msgEntries[0].id, name: "Renamed" });
        } else if (suffixMode === "trailing_orphan") {
          entries.push({ type: "session_info", id: "si_orphan", parentId: null, name: "OrphanMeta" });
        }
        const text = toJsonl(entries);
        withTempDir((dir) => {
          const file = join(dir, "s.jsonl");
          writeFileSync(file, text);
          const snap = buildDormantSnapshot({ file, workspace: dir });
          const histParsed = parseSessionEntries(text);
          const histMsgs = activeBranch(histParsed.messages).filter((m) => m.role === "user" || m.role === "assistant");
          const snapMsgs = snap.messages.filter((m) => m.role === "user" || m.role === "assistant");
          assert.equal(snapMsgs.length, histMsgs.length, "dormant vs history message count mismatch");

          const treeUserIds = activeBranchUserIds(parseSessionRecords(text).records) || new Set();
          const snapUserIds = new Set(snap.forkMessages.map((f) => f.entryId));
          assert.deepEqual(treeUserIds, snapUserIds, "tree-nav vs dormant user IDs mismatch");
        });
      },
      { runs: 60 },
    );
  });

  it("A3: dormant model/thinking come ONLY from active branch, and empty session_info clears name everywhere", () => {
    checkProperty(
      "A3 active-branch model/thinking & cleared sessionName",
      gen.record({
        activeModel: gen.oneOf(["claude-active", "gpt-active", "gemini-active"]),
        abandonedModel: gen.oneOf(["claude-dead", "gpt-dead"]),
        activeThink: gen.oneOf(["low", "medium", "high"]),
        abandonedThink: gen.oneOf(["off", "max"]),
        clearName: gen.bool(),
      }),
      ({ activeModel, abandonedModel, activeThink, abandonedThink, clearName }) => {
        const entries = [
          { type: "model_change", id: "mc1", parentId: null, provider: "p", modelId: activeModel },
          { type: "thinking_level_change", id: "tl1", parentId: "mc1", thinkingLevel: activeThink },
          { type: "message", id: "u1", parentId: "tl1", message: { role: "user", content: "hi" } },
          { type: "message", id: "a1", parentId: "u1", message: { role: "assistant", content: "hello" } },
          // Abandoned branch created later in file with different model/thinking
          { type: "model_change", id: "mc_dead", parentId: "u1", provider: "p", modelId: abandonedModel },
          { type: "thinking_level_change", id: "tl_dead", parentId: "mc_dead", thinkingLevel: abandonedThink },
          // Continue on active branch from a1
          { type: "message", id: "u2", parentId: "a1", message: { role: "user", content: "follow up" } },
          { type: "message", id: "a2", parentId: "u2", message: { role: "assistant", content: "done" } },
          { type: "session_info", id: "si1", parentId: "a2", name: "Old Name" },
          ...(clearName ? [{ type: "session_info", id: "si2", parentId: "si1", name: "" }] : []),
        ];
        withTempDir((dir) => {
          const file = join(dir, "s.jsonl");
          const text = toJsonl(entries);
          writeFileSync(file, text);
          const snap = buildDormantSnapshot({ file, workspace: dir });
          assert.equal(snap.state.model && snap.state.model.id, activeModel);
          assert.equal(snap.state.thinkingLevel, activeThink);
          const expectedName = clearName ? "" : "Old Name";
          assert.equal(snap.state.sessionName, expectedName);
          assert.equal(parseSessionRecords(text).name, expectedName);
          assert.equal(parseSessionEntries(text).name, expectedName);
        });
      },
      { runs: 40 },
    );
  });

  it("A4: buildBranchSiblings detects retries even with intervening model_change/thinking_level_change (commit b36c3e9/af5307a)", () => {
    checkProperty(
      "A4 sibling detection across control entries",
      gen.int(2, 5),
      (versions) => {
        const entries = [
          { type: "message", id: "u0", parentId: null, message: { role: "user", content: "root" } },
          { type: "message", id: "a0", parentId: "u0", message: { role: "assistant", content: "root-reply" } },
        ];
        let lastLeaf = "a0";
        for (let v = 1; v <= versions; v++) {
          let parent = "a0";
          if (v > 1) {
            const mc = `mc_${v}`;
            entries.push({ type: "model_change", id: mc, parentId: "a0", provider: "p", modelId: `m${v}` });
            parent = mc;
          }
          const uid = `u1_v${v}`;
          const aid = `a1_v${v}`;
          entries.push({ type: "message", id: uid, parentId: parent, message: { role: "user", content: `try ${v}` } });
          entries.push({ type: "message", id: aid, parentId: uid, message: { role: "assistant", content: `ans ${v}` } });
          lastLeaf = aid;
        }
        const map = buildBranchSiblings(entries, lastLeaf);
        const key = `u1_v${versions}`;
        assert.ok(map[key], `missing branchMap entry for ${key}`);
        assert.equal(map[key].total, versions);
        assert.equal(map[key].index, versions);
        assert.equal(map[key].leaves.length, versions);
      },
      { runs: 20 },
    );
  });

  it("Historical 73f1c78 / 5f7fd89: branchTitle never stacks suffix; treeCommandMessage rejects injection", () => {
    checkProperty(
      "branchTitle idempotence & slash safety",
      gen.tuple(gen.edgeString({ max: 40 }), gen.edgeString({ max: 20 })),
      ([title, rawId]) => {
        const once = branchTitle(title);
        const twice = branchTitle(once);
        assert.equal(once, twice, "branchTitle stacked suffix");
        if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(rawId)) {
          assert.throws(() => treeCommandMessage("easy-pi-webui-tree", rawId));
        } else {
          const cmd = treeCommandMessage("easy-pi-webui-tree", rawId);
          assert.ok(reservedTreeCommand(cmd));
        }
      },
      { runs: 100 },
    );
  });

  it("A7: readFlags never turns bare --password into literal 'true'; resolveWorkspace only expands ~ or ~/", () => {
    checkProperty(
      "A7 CLI flags & tilde expansion",
      gen.oneOf(["--password", "--workspace", "--port", "--host"]),
      (flag) => {
        const parsed = readFlags([flag]);
        const key = flag.slice(2);
        assert.notEqual(parsed[key], true, `flag ${flag} must not yield boolean true`);
        const parsedNext = readFlags([flag, "--port", "8080"]);
        assert.notEqual(parsedNext[key], true, `flag ${flag} followed by another flag must not yield true`);
      },
      { runs: 20 },
    );
    const badTilde = resolveWorkspace("~nonexistent_user_xyz_easy_pi/dir");
    assert.ok(badTilde.error && !badTilde.error.includes("/home/urban/nonexistent_user_xyz_easy_pi"));
  });

  it("A9 & Historical 9859d8d: sessions.js scanHead parses 1-line JSONL without trailing newline & multibyte titles", () => {
    const origDir = process.env.PI_SESSION_DIR;
    withTempDir((dir) => {
      const ws = join(dir, "ws");
      const sRoot = join(dir, "sessions");
      mkdirSync(ws, { recursive: true });
      process.env.PI_SESSION_DIR = sRoot;
      const sDir = sessionsDir(ws);
      mkdirSync(sDir, { recursive: true });
      try {
        checkProperty(
          "A9 scanHead unterminated final line",
          gen.string({ min: 1, max: 30, alphabet: "abc中文标题123 " }),
          (title) => {
            const clean = title.trim() || "测试";
            const file = join(sDir, "single.jsonl");
            const content =
              JSON.stringify({ type: "session", id: "s-unterm", timestamp: "2026-12-01T00:00:00.000Z", cwd: ws }) +
              "\n" +
              JSON.stringify({ type: "message", id: "u1", parentId: null, message: { role: "user", content: clean } });
            writeFileSync(file, content); // intentionally NO trailing \n
            const page = listSessionPage(ws, { limit: 10 });
            assert.equal(page.sessions.length, 1);
            assert.equal(page.sessions[0].title, clean.replace(/\s+/g, " ").trim());
          },
          { runs: 25 },
        );
      } finally {
        if (origDir === undefined) delete process.env.PI_SESSION_DIR;
        else process.env.PI_SESSION_DIR = origDir;
      }
    });
  });

  it("A9 (templates): workspace B can delete defaults after workspace A customizes; reset(all) keeps other workspaces", async () => {
    // Run in isolated child module import via temp EASY_PI_STATE_DIR
    await withTempDirAsync(async (dir) => {
      const stateDir = join(dir, "state");
      mkdirSync(stateDir, { recursive: true });
      const origState = process.env.EASY_PI_STATE_DIR;
      process.env.EASY_PI_STATE_DIR = stateDir;
      try {
        // Cache-busting query imports fresh module instance bound to temp STATE_DIR
        const mod = await import(`../lib/templates.js?pbt=${Date.now()}_${Math.random()}`);
        const wsA = join(dir, "wsA");
        const wsB = join(dir, "wsB");
        mod.saveTemplate(wsA, { title: "A1", prompt: "prompt A1", scope: "workspace" });
        // Workspace B still sees defaults and must be able to delete one
        const bList = mod.listTemplates(wsB);
        assert.equal(bList.customized, false);
        const delId = bList.templates[0].id;
        const afterDel = mod.deleteTemplate(wsB, { id: delId, scope: "workspace" });
        assert.ok(!afterDel.templates.some((t) => t.id === delId));
        // Resetting wsB with scope="all" must NOT wipe wsA's workspace templates!
        mod.resetTemplates(wsB, { scope: "all" });
        const aAfter = mod.listTemplates(wsA);
        assert.ok(aAfter.templates.some((t) => t.title === "A1"), "resetTemplates(wsB, all) wiped wsA templates!");
        // Saving templates never silently hides newly saved items past MAX_TEMPLATES
        for (let i = 0; i < 20; i++) {
          mod.saveTemplate(wsA, { title: `G${i}`, prompt: `global ${i}`, scope: "global" });
        }
        const saved = mod.saveTemplate(wsA, { title: "WS_VISIBLE", prompt: "must stay visible", scope: "workspace" });
        assert.ok(
          saved.templates.some((t) => t.title === "WS_VISIBLE"),
          "saved workspace template was silently hidden by listTemplates slice!",
        );
      } finally {
        if (origState === undefined) delete process.env.EASY_PI_STATE_DIR;
        else process.env.EASY_PI_STATE_DIR = origState;
      }
    });
  });

  it("Historical 4eeaadb & A2-3: history search/export stay linear (no ReDoS), keep toolResult chains, surface truncation", async () => {
    checkProperty(
      "history export linear time & XSS safety",
      gen.tuple(gen.int(300, 1500), gen.int(40, 120)),
      ([dashes, links]) => {
        const doc = `| a | b |\n| ${"-".repeat(dashes)} x\n\n${"[x](".repeat(links)}end\n<script>alert(1)</script>`;
        const t0 = performance.now();
        const html = renderSafeMarkdown(doc);
        const elapsed = performance.now() - t0;
        assert.ok(elapsed < 40, `renderSafeMarkdown took ${elapsed.toFixed(1)}ms (ReDoS)`);
        assert.ok(!/<script/i.test(html), "unescaped script tag in export");
      },
      { runs: 15 },
    );

    const view = makeExportView({
      header: { id: "s1", timestamp: "2026-12-01T00:00:00.000Z" },
      name: "Test",
      messages: [
        { id: "u1", parentId: null, kind: "message", searchable: true, role: "user", text: "hi", timestamp: "2026-12-01T00:00:00.000Z" },
        { id: "a1", parentId: "u1", kind: "message", searchable: true, role: "assistant", text: "ok", timestamp: "2026-12-01T00:00:01.000Z" },
      ],
      truncated: true,
      skippedBad: 2,
    });
    assert.ok(view.warning && view.warning.length > 0, "makeExportView dropped truncated/skippedBad warning");
    assert.ok(buildMarkdownExport(view).includes("hi"));
    assert.ok(buildHtmlExport(view).includes("Content-Security-Policy"));

    await withTempDirAsync(async (dir) => {
      const ws = join(dir, "ws");
      const sRoot = join(dir, "sessions");
      mkdirSync(ws, { recursive: true });
      const origDir = process.env.PI_SESSION_DIR;
      process.env.PI_SESSION_DIR = sRoot;
      try {
        const sDir = sessionsDir(ws);
        mkdirSync(sDir, { recursive: true });
        writeFileSync(
          join(sDir, "chain.jsonl"),
          toJsonl([
            { type: "message", id: "u1", parentId: null, message: { role: "user", content: "find_magic_token_42" } },
            { type: "message", id: "t1", parentId: "u1", message: { role: "toolResult", content: "noise" } },
            { type: "message", id: "a1", parentId: "t1", message: { role: "assistant", content: "done" } },
          ]),
        );
        const res = await searchWorkspaceSessions(ws, "find_magic_token_42");
        assert.equal(res.results.length, 1);
      } finally {
        if (origDir === undefined) delete process.env.PI_SESSION_DIR;
        else process.env.PI_SESSION_DIR = origDir;
      }
    });
  });
});
