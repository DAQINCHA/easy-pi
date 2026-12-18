import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkProperty, gen } from "./helpers/pbt.mjs";
import { deferred, jsonResponse, loadApp } from "./helpers/frontend.mjs";
import {
  PHASE,
  createTaskState,
  describeTask,
  reduceTaskState,
} from "../public/js/task-status.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

function makeSnap(id, extra = {}) {
  return {
    key: `s:${id}`,
    dormant: false,
    workspace: "/tmp/ws",
    sessionFile: `/tmp/sessions/${id}.jsonl`,
    state: {
      sessionId: id,
      sessionName: `Session ${id}`,
      cwd: "/tmp/ws",
      sessionFile: `/tmp/sessions/${id}.jsonl`,
      isStreaming: false,
      isCompacting: false,
      model: { id: "m1", name: "Model 1" },
      thinkingLevel: "off",
    },
    messages: [{ role: "user", content: `msg ${id}` }],
    stats: { userMessages: 1, assistantMessages: 0, context: { percent: 10 } },
    models: [{ id: "m1", name: "Model 1" }],
    thinkingLevels: ["off", "low"],
    commands: [],
    forkMessages: [{ entryId: `u_${id}`, text: `msg ${id}` }],
    branchMap: {},
    pendingUi: [],
    queue: { steering: [], followUp: [] },
    ...extra,
  };
}

describe("PBT — Domain E: Frontend State Machine, XSS, Queue, Drafts, Task Status & SW", () => {
  it("E1: openSession & resync monotonicity — slow response from session A NEVER hijacks session B", async () => {
    const defA = deferred();
    const defB = deferred();
    const app = loadApp({
      workspace: "/tmp/ws",
      fetch: async (url, init) => {
        const body = init && init.body ? JSON.parse(init.body) : {};
        if (url === "/api/session/open" && body.file === "/tmp/sessions/A.jsonl") return defA.promise;
        if (url === "/api/session/open" && body.file === "/tmp/sessions/B.jsonl") return defB.promise;
        return jsonResponse({ ok: true });
      },
    });
    const pA = app.openSession("/tmp/sessions/A.jsonl");
    const pB = app.openSession("/tmp/sessions/B.jsonl");
    defB.resolve(jsonResponse(makeSnap("B")));
    await pB;
    assert.equal(app.state.key, "s:B");

    defA.resolve(jsonResponse(makeSnap("A")));
    await pA;
    assert.equal(app.state.key, "s:B", "slow openSession(A) hijacked active session B!");

    // Also verify resync(A) cannot overwrite state after switching to B
    const defResync = deferred();
    const app2 = loadApp({
      workspace: "/tmp/ws",
      fetch: async (url) => {
        if (url.startsWith("/api/session/snapshot")) return defResync.promise;
        return jsonResponse({ ok: true });
      },
    });
    app2.applySnapshot(makeSnap("A"));
    const pResync = app2.resync();
    app2.applySnapshot(makeSnap("B"));
    assert.equal(app2.state.key, "s:B");
    defResync.resolve(jsonResponse(makeSnap("A")));
    await pResync;
    assert.equal(app2.state.key, "s:B", "stale resync(A) hijacked active session B!");
  });

  it("E3: mid-stream attach/reconnect initializes state.live lazily so deltas are NOT silently dropped", () => {
    const app = loadApp({ workspace: "/tmp/ws" });
    app.applySnapshot(
      makeSnap("live1", {
        state: {
          sessionId: "live1",
          sessionName: "Live",
          cwd: "/tmp/ws",
          sessionFile: "/tmp/sessions/live1.jsonl",
          isStreaming: true,
          isCompacting: false,
        },
        messages: [{ role: "user", content: "hi" }],
      }),
    );
    // Mid-stream: state.streaming is true, state.live is null (missed message_start)
    assert.equal(app.state.streaming, true);
    app.handleEvent({
      type: "message_update",
      assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "Streamed mid-turn text!" },
    });
    assert.ok(app.state.live, "state.live remained null and dropped live delta!");
    assert.ok(
      app.el.messages.innerHTML.includes("Streamed mid-turn text!"),
      "mid-stream text_delta was not rendered!",
    );
  });

  it("E4: settleOptimisticUser never drops an unrelated optimistic bubble; compaction hides >=80% ctx warning", () => {
    const app = loadApp({ workspace: "/tmp/ws" });
    app.applySnapshot(makeSnap("q1"));
    app.state.streaming = true;
    app.applyQueueUpdate({ steering: [], followUp: ["queued A"] });
    app.addOptimisticUser("steer B", []);
    // Server emits user message_end for "queued A" first
    app.finishMessage({ role: "user", content: "queued A" });
    assert.equal(app.state.optimistic.length, 1, "settleOptimisticUser wrongly deleted unrelated steer B!");
    assert.equal(app.state.optimistic[0].__optimisticText, "steer B");
    assert.equal(app.state.queued.followUp.length, 0, "queued A was not consumed from queue!");

    // Compaction hides >=80% context warning bar
    app.state.ctxPercent = 88;
    if (app.updateCtxWarning) app.updateCtxWarning();
    assert.equal(app.el.ctxWarnBar.hidden, false, "ctxWarnBar should show at 88%");
    app.handleEvent({ type: "compaction_start" });
    assert.equal(app.el.ctxWarnBar.hidden, true, "ctxWarnBar stayed visible during compaction_start!");
  });

  it("E4 (queue double-send & duplicate image-only queue fidelity): Historical 03dc0e2 + S6", async () => {
    let steerCalls = 0;
    const app = loadApp({
      workspace: "/tmp/ws",
      fetch: async (url, init) => {
        const body = init && init.body ? JSON.parse(init.body) : {};
        if (url === "/api/command" && body.type === "clear_queue") {
          // Simulate server already consumed the item right before clear_queue arrived
          return jsonResponse({ ok: true, steering: [], followUp: [], images: {} });
        }
        if (url === "/api/chat" && body.mode === "steer") {
          steerCalls++;
          return jsonResponse({ ok: true });
        }
        return jsonResponse({ ok: true });
      },
    });
    app.applySnapshot(makeSnap("q2"));
    app.state.streaming = true;
    app.applyQueueUpdate({ steering: [], followUp: ["already consumed"] });
    await app.insertQueuedItem({ raw: "already consumed", lane: "followUp", index: 0 });
    assert.equal(steerCalls, 0, "insertQueuedItem double-sent an item already consumed by server!");
  });

  it("E5: clearPendingEdit preserves pre-existing session draft; forkEntryMap distinguishes duplicate messages", () => {
    const app = loadApp({ workspace: "/tmp/ws" });
    app.applySnapshot(makeSnap("d1"));
    app.el.input.value = "my important unsent draft";
    if (app.saveDraftNow) app.saveDraftNow();
    // Enter edit mode then cancel edit
    app.state.pendingEdit = { entryId: "u_d1", text: "old msg", images: [], raw: "old msg" };
    app.el.input.value = "old msg";
    if (app.clearPendingEdit) app.clearPendingEdit(true);
    const saved = app.readDrafts ? app.readDrafts() : {};
    assert.ok(
      saved["/tmp/sessions/d1.jsonl"] && saved["/tmp/sessions/d1.jsonl"].text === "my important unsent draft",
      "cancelling edit destroyed the session's pre-existing draft!",
    );

    // forkEntryMap with repeated identical short text ("继续") & extra fork entry
    app.state.messages = [
      { role: "user", content: "继续" },
      { role: "assistant", content: "r1" },
      { role: "user", content: "继续" },
      { role: "assistant", content: "r2" },
    ];
    app.state.forkMessages = [
      { entryId: "u0", text: "earlier" },
      { entryId: "u1", text: "继续" },
      { entryId: "u2", text: "继续" },
    ];
    const map = app.forkEntryMap();
    assert.equal(map.get(app.state.messages[0]), "u1");
    assert.equal(map.get(app.state.messages[2]), "u2", "forkEntryMap mapped 2nd '继续' back to 1st entryId!");
  });

  it("E6: renderAttachments escapes item.url (blocks DOM XSS); captureFocus handles arbitrary data-tool-id", () => {
    checkProperty(
      "E6 renderAttachments XSS & captureFocus selector safety",
      gen.oneOf([
        'image/png" onerror="alert(1)',
        "image/svg+xml' onload='alert(1)",
        'tool"id]with[quotes',
        "a\\b\"c'd",
      ]),
      (evil) => {
        const app = loadApp({ workspace: "/tmp/ws" });
        app.state.attachments = [
          { id: "1", kind: "image", name: "x.png", url: `data:${evil};base64,AAAA` },
        ];
        app.renderAttachments();
        const html = app.el.attachRow.innerHTML;
        assert.ok(!/\sonerror\s*=/i.test(html), `DOM XSS attribute injected: ${html}`);
        assert.ok(!/\sonload\s*=/i.test(html), `DOM XSS attribute injected: ${html}`);
        // captureFocus / restoreFocus with arbitrary data-tool-id must not throw DOMException
        const btn = app.document.createElement("button");
        btn.setAttribute("data-tool-id", evil);
        app.el.messages.appendChild(btn);
        assert.doesNotThrow(() => {
          app.restoreFocus({ type: "tool", id: evil });
        });
      },
      { runs: 16 },
    );
  });

  it("E10 & E11: task-status reducer purity, nested JSON error unwrap, reconnect stale tool & bridge_exit waiting cleanup", () => {
    // Purity across arbitrary random event streams
    const evGen = gen.array(
      gen.oneOf([
        { type: "agent_start" },
        { type: "message_start", message: { role: "assistant" } },
        { type: "message_update", assistantMessageEvent: { type: "thinking_delta", delta: "hmm" } },
        { type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "hi" } },
        { type: "tool_execution_start", toolCallId: "t1", toolName: "read", args: { path: "a.js" } },
        { type: "tool_execution_end", toolCallId: "t1", toolName: "read", isError: false },
        { type: "extension_ui_request", id: "ui1", method: "confirm", title: "ok?" },
        { type: "auto_retry_start", attempt: 1, maxAttempts: 3 },
        { type: "agent_settled", reason: "done" },
        { type: "bridge_exit", intentional: true },
      ]),
      { min: 1, max: 20 },
    );
    checkProperty(
      "E10 reducer purity",
      evGen,
      (events) => {
        let state = createTaskState();
        for (const ev of events) {
          const snap = JSON.stringify(state);
          const next = reduceTaskState(state, ev);
          assert.equal(JSON.stringify(state), snap, "reduceTaskState mutated input state!");
          assert.ok(describeTask(next).label.length >= 0);
          state = next;
        }
      },
      { runs: 80 },
    );

    // E11-1: Nested provider JSON error unwrap (OpenAI/Anthropic/Gemini shape)
    let st = createTaskState();
    st = reduceTaskState(st, { type: "agent_start" });
    st = reduceTaskState(st, {
      type: "message_end",
      message: {
        role: "assistant",
        stopReason: "error",
        errorMessage: '429: {"error":{"message":"Rate limit exceeded"}}',
      },
    });
    st = reduceTaskState(st, { type: "agent_settled" });
    const desc = describeTask(st);
    assert.ok(
      desc.label.includes("Rate limit exceeded") && !desc.label.includes('{"error"'),
      `nested error JSON was not unwrapped: ${desc.label}`,
    );

    // E11-2: Intentional bridge_exit clears PHASE.WAITING
    let stWait = createTaskState();
    stWait = reduceTaskState(stWait, { type: "extension_ui_request", id: "u1", method: "confirm", title: "Sure?" });
    assert.equal(stWait.phase, PHASE.WAITING);
    stWait = reduceTaskState(stWait, { type: "bridge_exit", intentional: true });
    assert.notEqual(stWait.phase, PHASE.WAITING, "intentional bridge_exit left task stuck in PHASE.WAITING!");

    // E11-3: Hydrate on reconnect clears finished tools once text streaming resumes
    let stRec = createTaskState();
    stRec = reduceTaskState(stRec, { type: "agent_start" });
    stRec = reduceTaskState(stRec, { type: "tool_execution_start", toolCallId: "t_old", toolName: "read", args: { path: "x.js" } });
    stRec = reduceTaskState(stRec, {
      type: "__hydrate",
      sameSession: true,
      snapshot: {
        state: { isStreaming: true },
        messages: [
          { role: "user", content: "go" },
          { role: "assistant", content: [{ type: "toolCall", id: "t_old", name: "read", arguments: { path: "x.js" } }] },
          { role: "toolResult", toolCallId: "t_old", toolName: "read", content: "ok" },
        ],
      },
    });
    stRec = reduceTaskState(stRec, { type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "Answer" } });
    assert.equal(stRec.phase, PHASE.WRITING, `reconnect stuck in ${stRec.phase} instead of WRITING!`);

    // E11-4: Subsequent successful assistant message clears stale agentError
    let stErr = createTaskState();
    stErr = reduceTaskState(stErr, { type: "agent_start" });
    stErr = reduceTaskState(stErr, {
      type: "message_end",
      message: { role: "assistant", stopReason: "error", errorMessage: "transient" },
    });
    stErr = reduceTaskState(stErr, {
      type: "message_end",
      message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "Recovered" }] },
    });
    stErr = reduceTaskState(stErr, { type: "agent_settled" });
    assert.equal(stErr.phase, PHASE.COMPLETED, `recovered turn still reported ${stErr.phase}!`);
  });

  it("E12 & E13: SW never caches /api/* and normalizes navigate cache key to /index.html", async () => {
    const swSrc = readFileSync(join(ROOT, "public/sw.js"), "utf8");
    const vm = await import("node:vm");
    const listeners = new Map();
    const cacheMap = new Map();
    const fetchOpts = [];
    const ctx = vm.createContext({
      self: {
        location: { origin: "http://127.0.0.1:30142" },
        addEventListener: (t, fn) => listeners.set(t, fn),
        skipWaiting: async () => {},
        clients: { claim: async () => {}, matchAll: async () => [], openWindow: async () => {} },
      },
      URL,
      Request: class { constructor(url, o = {}) { this.url = url; this.cache = o.cache; } },
      caches: {
        open: async () => ({
          add: async () => {},
          put: async (k, v) => cacheMap.set(typeof k === "string" ? k : k.url, v),
          match: async (k) => cacheMap.get(typeof k === "string" ? k : k.url) || null,
        }),
        keys: async () => [],
        delete: async () => {},
      },
      fetch: async (req, opts) => {
        fetchOpts.push(opts);
        return { ok: true, type: "basic", clone() { return { ...this }; } };
      },
    });
    vm.runInContext(swSrc, ctx, { filename: "public/sw.js" });
    const onFetch = listeners.get("fetch");

    // Generative check: random /api/* paths are NEVER intercepted
    checkProperty(
      "E12 SW /api/* bypass",
      gen.string({ min: 1, max: 20, alphabet: "abcdefghijklmnopqrstuvwxyz0123456789/_-?=" }),
      (suffix) => {
        let hit = false;
        onFetch({
          request: { method: "GET", mode: "cors", url: "http://127.0.0.1:30142/api/" + suffix },
          respondWith() { hit = true; },
        });
        assert.equal(hit, false, `SW intercepted /api/${suffix}`);
      },
      { runs: 60 },
    );

    // Navigate requests with random query params normalize cache key to /index.html and use cache: "no-cache"
    for (const q of ["?a=1", "?foo=bar&baz=2", "/sub?x=9"]) {
      let pending;
      onFetch({
        request: { method: "GET", mode: "navigate", url: "http://127.0.0.1:30142" + (q.startsWith("/") ? q : "/" + q) },
        respondWith(p) { pending = p; },
      });
      assert.ok(pending);
      await pending;
    }
    assert.ok(fetchOpts.every((o) => o && o.cache === "no-cache"), "networkFirst must pass cache: 'no-cache'");
    assert.deepEqual([...cacheMap.keys()], ["/index.html"], "navigate cache keys must normalize to /index.html only");
  });
});
