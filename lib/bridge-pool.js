/**
 * pi 进程池：启动/复用/回收、SSE 广播、侧栏运行态、排队图片暂存、休眠登记与优雅退出。
 */
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { canonicalizePath, externalizeMessageImages } from "./files.js";
import { PiBridge, signalChild } from "./pi-bridge.js";
import { findSessionFileById, isSessionFile, messageText, sessionsDir } from "./sessions.js";
import { activeBranchUserIds, buildBranchSiblings, parseSessionRecords, samePath } from "./tree-nav.js";

export const MAX_IDLE_BRIDGES = 8;
const IDLE_DISPOSE_MS = 15 * 60 * 1000;
const MAX_QUEUED_IMAGE_ENTRIES = 16;
const MAX_QUEUED_IMAGE_BYTES = 32 * 1024 * 1024;
const DIALOG_METHODS = new Set(["select", "confirm", "input", "editor"]);

export const piEvent = ({ seq, raw }) => "id: " + seq + "\nevent: pi\ndata: " + raw + "\n\n";

export function maxIdleBridges(raw = process.env.PI_MAX_IDLE_BRIDGES) {
  const v = Math.floor(Number(raw));
  return Number.isFinite(v) && v > 0 ? v : MAX_IDLE_BRIDGES;
}

export function childAlive(child) {
  return Boolean(child && child.exitCode === null && child.signalCode === null);
}

/** 先等自然退出，再 TERM -> KILL 清理整个进程组。 */
export function terminateChild(child) {
  if (!child || !child.pid) return Promise.resolve();
  return new Promise((donePromise) => {
    let settled = false;
    const timers = [];
    const done = () => {
      if (settled) return;
      settled = true;
      for (const t of timers) clearTimeout(t);
      donePromise();
    };
    const sweep = () => { signalChild(child, "SIGTERM"); };
    if (!childAlive(child)) { sweep(); return done(); }
    child.once("exit", () => { sweep(); done(); });
    timers.push(setTimeout(() => { if (childAlive(child)) signalChild(child, "SIGTERM"); }, 400));
    timers.push(setTimeout(() => { signalChild(child, "SIGKILL"); }, 1600));
    timers.push(setTimeout(done, 2600));
  });
}

function imgBytes(imgs) {
  let n = 0;
  for (const img of imgs || []) if (img && typeof img.data === "string") n += img.data.length;
  return n;
}

export function createBridgePool({ getWorkspace, getSessions, invalidateSessions, canNotify = () => true, log = () => {} }) {
  const bridges = new Map();
  const inFlightOpens = new Map();
  const statusClients = new Set();
  const sessionRuntime = new Map();
  const dormantFiles = new Map();
  let catalog = { models: [], thinkingLevels: ["off"], commands: [] };
  let autoNamer = null;
  let shuttingDown = false;
  let sweeper = 0;
  const maxIdle = maxIdleBridges();

  const command = (bridge, payload, timeout) =>
    bridge.send(payload, timeout).then((r) => {
      if (!r.success) throw new Error(r.error || "pi command failed");
      return r;
    });

  const statusId = (bridge) => (bridge.key && bridge.key.startsWith("s:") ? bridge.key.slice(2) : null);

  function statusSnapshot() {
    const out = {};
    for (const [id, s] of sessionRuntime) {
      out[id] = { running: s.running, unread: !s.running && s.finishedAt > s.seenAt, errored: Boolean(s.errored) };
    }
    return out;
  }

  function sendToClients(clients, payload) {
    if (!clients.size) return;
    for (const res of clients) {
      try { res.write(payload); } catch { clients.delete(res); }
    }
  }

  function broadcastStatus() {
    if (!statusClients.size) return;
    sendToClients(statusClients, "event: status\ndata: " + JSON.stringify({ statuses: statusSnapshot() }) + "\n\n");
  }

  // 只有主会话的实际运行才有编号。agent_end 之后还可能重试、压缩或取消，
  // 最终结果只实时发送，不写入历史回放或重连时的状态快照。
  function finishTask(bridge, aborted) {
    const turnId = bridge.turnId;
    bridge.turnId = null;
    const sessionId = statusId(bridge);
    if (!turnId || aborted || !sessionId || shuttingDown || !canNotify(bridge.cwd)) return;
    const result = {
      type: "task_result", sessionId, turnId, status: bridge.hadError ? "failed" : "completed",
      workspace: bridge.cwd, file: bridge.sessionFile, name: bridge.sessionName,
    };
    const payload = "event: pi\ndata: " + JSON.stringify(result) + "\n\n";
    sendToClients(statusClients, payload);
    // 会话列表的连接中断时，当前会话仍能收到同一编号的通知。
    sendToClients(bridge.clients, payload);
  }

  function setRunning(bridge, running, finished = true, errored) {
    const id = statusId(bridge);
    if (!id) return;
    const item = sessionRuntime.get(id) || { running: false, finishedAt: 0, seenAt: 0 };
    item.running = Boolean(running);
    if (!running && finished) item.finishedAt = Date.now();
    if (errored !== undefined) item.errored = Boolean(errored);
    sessionRuntime.set(id, item);
    broadcastStatus();
  }

  function rememberQueuedImages(bridge, message, images) {
    if (!bridge.queuedImages) bridge.queuedImages = new Map();
    const list = bridge.queuedImages.get(message) || [];
    list.push(images);
    bridge.queuedImages.delete(message);
    bridge.queuedImages.set(message, list);
    let entries = 0, bytes = 0;
    for (const q of bridge.queuedImages.values()) {
      for (const imgs of q) { entries += 1; bytes += imgBytes(imgs); }
    }
    while (bridge.queuedImages.size && (entries > MAX_QUEUED_IMAGE_ENTRIES || bytes > MAX_QUEUED_IMAGE_BYTES)) {
      const oldestKey = bridge.queuedImages.keys().next().value;
      const oldestList = bridge.queuedImages.get(oldestKey);
      bytes -= imgBytes(oldestList.shift());
      entries -= 1;
      if (!oldestList.length) bridge.queuedImages.delete(oldestKey);
    }
  }

  function peekQueuedImages(bridge, message) {
    const list = bridge.queuedImages?.get(message);
    return list?.length ? list[0] : null;
  }

  function takeQueuedImages(bridge, message) {
    const list = bridge.queuedImages?.get(message);
    if (!list?.length) return null;
    const next = list.shift();
    if (!list.length) bridge.queuedImages.delete(message);
    return next;
  }

  function wire(bridge) {
    bridge.clients = new Set();
    bridge.pendingUi = new Map();
    bridge.queuedImages = new Map();
    bridge.queue = { steering: [], followUp: [] };
    bridge.streaming = false;
    bridge.hadError = false;

    bridge.on("record", (item) => {
      const { record } = item;
      const t = record.type;
      if (t === "agent_start") {
        bridge.turnId ||= randomUUID();
        bridge.streaming = true;
        bridge.hadError = false;
        setRunning(bridge, true, true, false);
      } else if (t === "auto_retry_end") {
        bridge.hadError = record.success === false;
      } else if (t === "message_end") {
        if (record.message?.role === "assistant") {
          bridge.hadError = Boolean(record.message.stopReason === "error" || record.message.errorMessage);
          if (record.message.stopReason === "aborted") bridge.turnId = null;
        } else if (record.message?.role === "user") {
          takeQueuedImages(bridge, messageText(record.message));
        }
      } else if (t === "agent_settled") {
        bridge.streaming = false;
        bridge.pendingUi.clear();
        setRunning(bridge, false, true, Boolean(bridge.hadError && !record.aborted));
        finishTask(bridge, record.aborted);
      } else if (t === "agent_end" && record.willRetry !== true) {
        bridge.streaming = false;
        setRunning(bridge, false, true, Boolean(bridge.hadError && !record.aborted));
      } else if (t === "extension_ui_request" && DIALOG_METHODS.has(record.method)) {
        bridge.pendingUi.set(record.id, record);
      } else if (t === "queue_update") {
        bridge.queue = {
          steering: Array.isArray(record.steering) ? record.steering.filter((s) => typeof s === "string") : [],
          followUp: Array.isArray(record.followUp) ? record.followUp.filter((s) => typeof s === "string") : [],
        };
      } else if (t === "session_info_changed") {
        bridge.sessionName = record.name || "";
        invalidateSessions();
      }
      if (bridge.clients.size) sendToClients(bridge.clients, piEvent(item));
      if (t === "agent_settled") {
        const timer = setTimeout(() => { if (!shuttingDown && autoNamer) autoNamer(bridge).catch(() => {}); }, 500);
        timer.unref?.();
      }
    });

    bridge.on("exit", ({ code, signal, intentional }) => {
      bridge.hadError = true;
      finishTask(bridge, intentional);
      bridge.streaming = false;
      bridge.pendingUi.clear();
      if (bridge.key && bridges.get(bridge.key) === bridge) {
        bridges.delete(bridge.key);
        if (!intentional && bridge.sessionFile) dormantFiles.set(bridge.key, bridge.sessionFile);
      }
      setRunning(bridge, false, false, intentional ? undefined : true);
      const raw = JSON.stringify({ type: "bridge_exit", code: code ?? null, signal: signal ?? null, intentional: Boolean(intentional) });
      sendToClients(bridge.clients, piEvent({ seq: ++bridge.seq, raw }));
    });
  }

  /** 三级兜底获取全量条目：get_entries -> get_tree -> 磁盘文件。 */
  async function branchEntries(bridge) {
    let leafId = "";
    for (const type of ["get_entries", "get_tree"]) {
      try {
        const d = (await command(bridge, { type })).data || {};
        if (!leafId) leafId = String(d.leafId || d.currentLeafId || "");
        const entries = d.entries || d.nodes || [];
        if (entries.length) return { entries, leafId };
      } catch { /* next fallback */ }
    }
    if (bridge.sessionFile) {
      try { return { entries: parseSessionRecords(readFileSync(bridge.sessionFile, "utf8")).records || [], leafId }; } catch { /* ignore */ }
    }
    return { entries: [], leafId };
  }

  async function forkAndBranch(bridge, rawForks) {
    const { entries, leafId } = await branchEntries(bridge);
    const list = (rawForks || []).map((i) => ({ entryId: i.entryId, text: i.text }));
    const activeUsers = activeBranchUserIds(entries, leafId);
    const forkMessages = activeUsers?.size ? list.filter((i) => activeUsers.has(String(i.entryId || ""))) : list;
    return { forkMessages, branchMap: buildBranchSiblings(entries, leafId, activeUsers) };
  }

  async function snapshot(bridge, { modelOnly = false } = {}) {
    const workspace = getWorkspace();
    const [state, stats, levels, messages, models, commands, forks] = await Promise.all([
      command(bridge, { type: "get_state" }),
      command(bridge, { type: "get_session_stats" }),
      command(bridge, { type: "get_available_thinking_levels" }),
      ...(modelOnly ? [] : [
        command(bridge, { type: "get_messages" }),
        command(bridge, { type: "get_available_models" }),
        command(bridge, { type: "get_commands" }),
        command(bridge, { type: "get_fork_messages" }).catch(() => ({ data: { messages: [] } })),
      ]),
    ]);
    if (state.data?.sessionFile) bridge.sessionFile = state.data.sessionFile;
    bridge.sessionName = state.data?.sessionName || "";
    const thinkingLevels = levels.data?.levels || ["off"];
    if (modelOnly) {
      catalog.thinkingLevels = thinkingLevels;
      return { state: { thinkingLevel: state.data?.thinkingLevel || "off" }, thinkingLevels, stats: stats.data || {} };
    }
    const { forkMessages, branchMap } = await forkAndBranch(bridge, forks.data?.messages || []);
    catalog = {
      models: models.data?.models || [],
      thinkingLevels,
      commands: commands.data?.commands || [],
    };
    return {
      key: bridge.key,
      workspace,
      sessionsDir: sessionsDir(workspace),
      sessionFile: bridge.sessionFile,
      state: state.data || {},
      messages: externalizeMessageImages(messages.data?.messages || []),
      stats: stats.data || {},
      models: catalog.models,
      thinkingLevels: catalog.thinkingLevels,
      commands: catalog.commands,
      forkMessages,
      branchMap,
      pendingUi: [...bridge.pendingUi.values()],
      queue: { steering: [...(bridge.queue?.steering || [])], followUp: [...(bridge.queue?.followUp || [])] },
      ...getSessions(),
    };
  }

  function findLiveByFile(sessionFile) {
    if (!sessionFile) return null;
    for (const b of bridges.values()) {
      if (!b.exited && b.sessionFile && samePath(b.sessionFile, sessionFile)) return b;
    }
    return null;
  }

  const isIdle = (b) => !b.exited && !b.streaming && !(b.pendingUi && b.pendingUi.size) && !(b.clients && b.clients.size);

  function evictIdleBridges(excludeKey = "") {
    const list = [];
    for (const [key, b] of bridges) {
      if (key !== excludeKey && isIdle(b)) list.push({ key, at: Number(b.lastActivity) || 0 });
    }
    list.sort((a, b) => a.at - b.at);
    let over = list.length + (excludeKey && bridges.has(excludeKey) ? 1 : 0) - maxIdle;
    for (const entry of list) {
      if (over <= 0) break;
      log("evict idle session (cap " + maxIdle + ")", entry.key);
      bridgeDispose(entry.key);
      over -= 1;
    }
  }

  async function spawnBridge(sessionFile) {
    const bridge = new PiBridge({ cwd: getWorkspace(), sessionFile: sessionFile || null });
    wire(bridge);
    bridge.start();
    let state;
    try {
      state = await command(bridge, { type: "get_state" }, 30000);
    } catch (error) {
      bridge.dispose();
      throw error;
    }
    const sessionId = state.data?.sessionId;
    if (!sessionId) { bridge.dispose(); throw new Error("pi did not report a session id"); }
    bridge.key = "s:" + sessionId;
    if (state.data?.sessionFile) bridge.sessionFile = state.data.sessionFile;
    const dup = bridges.get(bridge.key);
    if (dup && !dup.exited) { bridge.dispose(); return dup; }
    bridges.set(bridge.key, bridge);
    log("session ready", bridge.key, bridge.sessionFile || "(unsaved)");
    evictIdleBridges(bridge.key);
    return bridge;
  }

  async function openBridge(sessionFile) {
    if (!sessionFile) return spawnBridge(null);
    const existing = findLiveByFile(sessionFile);
    if (existing) return existing;
    const canonical = canonicalizePath(sessionFile);
    if (inFlightOpens.has(canonical)) return inFlightOpens.get(canonical);
    const pending = spawnBridge(sessionFile).finally(() => inFlightOpens.delete(canonical));
    inFlightOpens.set(canonical, pending);
    return pending;
  }

  function bridgeDispose(key, options = {}) {
    const b = bridges.get(key);
    if (!b) return;
    const rememberDormant = options.rememberDormant !== false;
    if (rememberDormant && b.sessionFile) dormantFiles.set(key, b.sessionFile);
    b.dispose();
    bridges.delete(key);
  }

  function bridgeFor(key) {
    const b = bridges.get(key);
    if (!b) throw new Error("unknown session: " + key);
    return b;
  }

  async function ensureBridge(key, options = {}) {
    const live = bridges.get(key);
    if (live && !live.exited) return live;
    const workspace = getWorkspace();
    let file = dormantFiles.get(key) || "";
    if (!file && options?.file && workspace && isSessionFile(options.file, workspace)) {
      file = resolve(options.file);
    }
    if (!file && workspace) {
      const id = String(key || "").replace(/^s:/, "");
      if (id) file = findSessionFileById(workspace, id) || "";
    }
    if (!file) throw new Error("unknown session: " + key);
    const bridge = await openBridge(file);
    dormantFiles.delete(key);
    if (bridge.key) dormantFiles.delete(bridge.key);
    log("wake dormant session", key, "->", bridge.key);
    return bridge;
  }

  function forgetDormantFile(file) {
    for (const [k, v] of dormantFiles) if (samePath(v, file)) dormantFiles.delete(k);
  }

  function startSweeper() {
    if (sweeper) return;
    sweeper = setInterval(() => {
      const now = Date.now();
      for (const [key, b] of bridges) {
        if (now - b.lastActivity > IDLE_DISPOSE_MS && isIdle(b)) {
          log("dispose idle session", key);
          bridgeDispose(key);
        }
      }
    }, 60000);
    sweeper.unref?.();
  }

  function stopSweeper() {
    if (sweeper) { clearInterval(sweeper); sweeper = 0; }
  }

  async function shutdown({ server, titleJobs = new Set(), signal } = {}) {
    if (shuttingDown) return;
    shuttingDown = true;
    log("shutdown", signal || "requested");
    const hardExit = setTimeout(() => process.exit(0), 6000);
    try { server?.close(); } catch { /* ignore */ }
    stopSweeper();
    for (const res of statusClients) try { res.end(); } catch { /* ignore */ }
    statusClients.clear();
    const children = [];
    for (const b of bridges.values()) {
      for (const res of b.clients) try { res.end(); } catch { /* ignore */ }
      b.clients.clear();
      b.dispose();
      if (b.child) children.push(b.child);
    }
    for (const job of titleJobs) {
      clearTimeout(job.timer);
      if (job.child) children.push(job.child);
    }
    await Promise.all(children.map(terminateChild));
    clearTimeout(hardExit);
    process.exit(0);
  }

  return {
    bridges, statusClients, sessionRuntime, dormantFiles, maxIdle,
    command, statusId, statusSnapshot, broadcastStatus, setRunning,
    rememberQueuedImages, peekQueuedImages, takeQueuedImages,
    branchEntries, forkAndBranch, snapshot, findLiveByFile, openBridge,
    bridgeDispose, bridgeFor, ensureBridge,
    rememberDormant: (k, f) => { if (k && f) dormantFiles.set(k, f); },
    forgetDormantFile,
    clearDormant: () => dormantFiles.clear(),
    catalogSnapshot: () => ({ models: [...catalog.models], thinkingLevels: [...catalog.thinkingLevels], commands: [...catalog.commands] }),
    setAutoNamer: (fn) => { autoNamer = typeof fn === "function" ? fn : null; },
    startSweeper, stopSweeper,
    isShuttingDown: () => shuttingDown,
    shutdown,
  };
}
