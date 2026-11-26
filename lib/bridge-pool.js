/**
 * pi 进程池：每个会话一个 PiBridge，负责启动/复用/回收、SSE 广播、
 * 侧栏运行状态、排队图片暂存、闲置回收、休眠登记，以及退出时的整体清理。
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PiBridge, signalChild } from "./pi-bridge.js";
import { messageText, sessionsDir } from "./sessions.js";
import { activeBranchUserIds, buildBranchSiblings, parseSessionRecords } from "./tree-nav.js";

export const MAX_IDLE_BRIDGES = 8;
const IDLE_DISPOSE_MS = 15 * 60 * 1000;
const MAX_QUEUED_IMAGE_ENTRIES = 16;
const MAX_QUEUED_IMAGE_BYTES = 32 * 1024 * 1024;

export function maxIdleBridges(raw = process.env.PI_MAX_IDLE_BRIDGES) {
  const value = Math.floor(Number(raw));
  // 至少留 1 个：上限为 0 时会把刚打开的会话也立刻收掉。
  return Number.isFinite(value) && value > 0 ? value : MAX_IDLE_BRIDGES;
}

export function childAlive(child) {
  return Boolean(child && child.exitCode === null && child.signalCode === null);
}

/** 只对本应用自己 spawn 的子进程：先给 stdin.end() 的自然退出留时间，再 TERM -> KILL。 */
export function terminateChild(child) {
  if (!child || !child.pid) return Promise.resolve();
  return new Promise((resolveTerminate) => {
    let settled = false;
    const timers = [];
    const done = () => {
      if (settled) return;
      settled = true;
      for (const timer of timers) clearTimeout(timer);
      resolveTerminate();
    };
    // 组长（pi）退得快、组里还有后台孙进程时，exit 事件只是「组长没了」，
    // 退出前必须再向整个进程组补一次 TERM，否则 shutdown 会留下孤儿。
    const sweepGroup = () => { signalChild(child, "SIGTERM"); };
    if (!childAlive(child)) {
      sweepGroup();
      done();
      return;
    }
    child.once("exit", () => {
      sweepGroup();
      done();
    });
    timers.push(setTimeout(() => {
      if (childAlive(child)) signalChild(child, "SIGTERM");
    }, 400));
    timers.push(setTimeout(() => {
      // 不判断 childAlive：组长已退时，这一下清的是组里剩下的孙进程。
      signalChild(child, "SIGKILL");
    }, 1600));
    timers.push(setTimeout(done, 2600));
  });
}

/**
 * @param {{
 *   getWorkspace: () => string | null,
 *   getSessions: () => object,
 *   invalidateSessions: () => void,
 *   log: (...args: any[]) => void,
 * }} options
 */
export function createBridgePool({ getWorkspace, getSessions, invalidateSessions, log }) {
  /** @type {Map<string, PiBridge>} */
  const bridges = new Map();
  const statusClients = new Set();
  const sessionRuntime = new Map();
  // 只读打开过的历史会话：key -> sessionFile，真正要操作时才拉起 pi。
  const dormantFiles = new Map();
  // 最近一次活进程看到的模型 / 思考档位 / 命令列表；休眠快照直接复用。
  let catalog = { models: [], thinkingLevels: ["off"], commands: [] };
  let autoNamer = null;
  let shuttingDown = false;
  let sweeper = 0;
  const maxIdle = maxIdleBridges();

  function command(bridge, payload, timeout) {
    return bridge.send(payload, timeout).then((response) => {
      if (!response.success) throw new Error(response.error || "pi command failed");
      return response;
    });
  }

  function statusId(bridge) {
    return bridge.key && bridge.key.startsWith("s:") ? bridge.key.slice(2) : null;
  }

  function statusSnapshot() {
    const statuses = {};
    for (const [id, item] of sessionRuntime) {
      statuses[id] = {
        running: item.running,
        unread: !item.running && item.finishedAt > item.seenAt,
        errored: Boolean(item.errored),
      };
    }
    return statuses;
  }

  function broadcastStatus() {
    if (!statusClients.size) return;
    const payload = "event: status\ndata: " + JSON.stringify({ statuses: statusSnapshot() }) + "\n\n";
    for (const res of statusClients) {
      try {
        res.write(payload);
      } catch {
        statusClients.delete(res);
      }
    }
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
    bridge.queuedImages.delete(message);
    bridge.queuedImages.set(message, images);
    while (
      bridge.queuedImages.size > MAX_QUEUED_IMAGE_ENTRIES ||
      [...bridge.queuedImages.values()].flat().reduce(
        (total, image) => total + (image && typeof image.data === "string" ? image.data.length : 0),
        0,
      ) > MAX_QUEUED_IMAGE_BYTES
    ) {
      bridge.queuedImages.delete(bridge.queuedImages.keys().next().value);
    }
  }

  function broadcast(bridge, record, seq) {
    const payload = "id: " + seq + "\nevent: pi\ndata: " + JSON.stringify(record) + "\n\n";
    for (const res of bridge.clients) {
      try {
        res.write(payload);
      } catch {
        bridge.clients.delete(res);
      }
    }
  }

  function wire(bridge) {
    bridge.clients = new Set();
    bridge.pendingUi = new Map();
    bridge.queuedImages = new Map();
    // 最近一次 queue_update 的队列状态。get_state 不返回队列，刷新页面只能靠快照补。
    bridge.queue = { steering: [], followUp: [] };
    bridge.streaming = false;
    bridge.hadError = false;

    bridge.on("record", ({ seq, record }) => {
      if (record.type === "agent_start") {
        bridge.streaming = true;
        bridge.hadError = false;
        setRunning(bridge, true, true, false);
      }
      // 模型请求失败：重试最终失败，或助手消息以 error 结束。
      // agent_start 会重置这个标记，所以自动重试成功后不会误报。
      if (record.type === "auto_retry_end") {
        bridge.hadError = record.success === false;
      }
      if (
        record.type === "message_end" &&
        record.message?.role === "assistant" &&
        (record.message.stopReason === "error" || record.message.errorMessage)
      ) {
        bridge.hadError = true;
      }
      if (record.type === "agent_settled") {
        bridge.streaming = false;
        bridge.pendingUi.clear();
        // 用户主动停止（aborted）不算出错。
        setRunning(bridge, false, true, Boolean(bridge.hadError && !record.aborted));
      }
      // agent_end 是每轮结束的兜底：万一 agent_settled 没到，也不能一直算「运行中」。
      // willRetry 为 true 表示 pi 正在自动重试，这时不能提前清。
      if (record.type === "agent_end" && record.willRetry !== true) {
        bridge.streaming = false;
        setRunning(bridge, false, true, Boolean(bridge.hadError && !record.aborted));
      }

      if (record.type === "extension_ui_request") {
        const dialog = ["select", "confirm", "input", "editor"].includes(record.method);
        if (dialog) bridge.pendingUi.set(record.id, record);
      }
      // 排队消息真正写进历史后，就不用再留着它的图片了。
      if (record.type === "message_end" && record.message?.role === "user") {
        bridge.queuedImages.delete(messageText(record.message));
      }
      // 只记录，不碰 pi 的真实队列；随快照返回给前端恢复排队区。
      if (record.type === "queue_update") {
        bridge.queue = {
          steering: Array.isArray(record.steering) ? record.steering.filter((item) => typeof item === "string") : [],
          followUp: Array.isArray(record.followUp) ? record.followUp.filter((item) => typeof item === "string") : [],
        };
      }
      // pi emits this before the set_session_name response; invalidate here so a
      // refresh triggered by the event cannot read the previous list from cache.
      if (record.type === "session_info_changed") invalidateSessions();
      broadcast(bridge, record, seq);

      if (record.type === "agent_settled") {
        const timer = setTimeout(() => {
          if (!shuttingDown && autoNamer) autoNamer(bridge).catch(() => {});
        }, 500);
        timer.unref?.();
      }
    });

    bridge.on("exit", ({ code, signal, intentional }) => {
      bridge.streaming = false;
      // 进程没了，确认弹窗也不可能再被应答，留着只会让会话一直被算成「忙」。
      bridge.pendingUi.clear();
      // 非预期退出（进程崩溃等）也算会话异常终止；主动回收 / 删除会话不算。
      setRunning(bridge, false, false, intentional ? undefined : true);
      broadcast(
        bridge,
        { type: "bridge_exit", code: code ?? null, signal: signal ?? null, intentional: Boolean(intentional) },
        ++bridge.seq,
      );
    });
  }

  /**
   * 算「历史版本」用的全量条目：get_entries -> get_tree -> 磁盘文件，
   * 三级兜底。新版 pi 都有 get_entries；老 RPC 或扩展环境退回后两级。
   */
  async function branchEntries(bridge) {
    let leafId = "";
    try {
      const response = await command(bridge, { type: "get_entries" });
      const data = response.data || {};
      leafId = String(data.leafId || data.currentLeafId || "");
      const entries = data.entries || data.nodes || [];
      if (entries.length) return { entries, leafId };
    } catch {
      /* 试下一级 */
    }
    try {
      const response = await command(bridge, { type: "get_tree" });
      const data = response.data || {};
      if (!leafId) leafId = String(data.leafId || data.currentLeafId || "");
      const entries = data.entries || data.nodes || [];
      if (entries.length) return { entries, leafId };
    } catch {
      /* 试磁盘 */
    }
    if (bridge.sessionFile) {
      try {
        const parsed = parseSessionRecords(readFileSync(bridge.sessionFile, "utf8"));
        return { entries: parsed.records || [], leafId };
      } catch {
        /* ignore */
      }
    }
    return { entries: [], leafId };
  }

  /**
   * 过滤出当前活动分支的 forkMessages，并顺带算好 branchMap。
   * 真实 pi 的 get_fork_messages 在同会话多分支时会把所有分支的 user 条目全返回，
   * 不过滤的话前端会把活动消息配到旧分支的 entryId 上，导致版本切换器对不上键。
   */
  async function forkAndBranch(bridge, rawForks) {
    const entries = await branchEntries(bridge);
    const list = (rawForks || []).map((item) => ({ entryId: item.entryId, text: item.text }));
    const activeUsers = activeBranchUserIds(entries.entries || [], entries.leafId || "");
    const forkMessages = activeUsers && activeUsers.size
      ? list.filter((item) => activeUsers.has(String(item.entryId || "")))
      : list;
    const branchMap = buildBranchSiblings(entries.entries || [], entries.leafId || "");
    return { forkMessages, branchMap };
  }

  async function snapshot(bridge) {
    const workspace = getWorkspace();
    const [state, messages, stats, models, levels, commands, forks] = await Promise.all([
      command(bridge, { type: "get_state" }),
      command(bridge, { type: "get_messages" }),
      command(bridge, { type: "get_session_stats" }),
      command(bridge, { type: "get_available_models" }),
      command(bridge, { type: "get_available_thinking_levels" }),
      command(bridge, { type: "get_commands" }),
      // 老版本 pi / 异常时不要让整个快照失败。
      command(bridge, { type: "get_fork_messages" }).catch(() => ({ data: { messages: [] } })),
    ]);

    if (state.data?.sessionFile) bridge.sessionFile = state.data.sessionFile;
    // 先拿到最新 sessionFile，再读条目：RPC 不支持时才能正确回落到磁盘。
    const { forkMessages, branchMap } = await forkAndBranch(bridge, forks.data?.messages || []);

    // 缓存给休眠快照用：只读打开时模型芯片和 / 命令候选也能正常显示。
    catalog = {
      models: models.data?.models || [],
      thinkingLevels: levels.data?.levels || ["off"],
      commands: commands.data?.commands || [],
    };

    return {
      key: bridge.key,
      workspace,
      sessionsDir: sessionsDir(workspace),
      sessionFile: bridge.sessionFile,
      state: state.data || {},
      messages: messages.data?.messages || [],
      stats: stats.data || {},
      models: catalog.models,
      thinkingLevels: catalog.thinkingLevels,
      commands: catalog.commands,
      // 只给前端当前活动分支的 entryId + 纯文本，不带图片 / base64。
      forkMessages,
      // 每个有多版本的分支点：{ 当前用户消息 id: { index, total, leaves } }
      branchMap,
      pendingUi: [...bridge.pendingUi.values()],
      // 格式与 pi 的 queue_update 一致：两个字符串数组。
      queue: {
        steering: [...(bridge.queue?.steering || [])],
        followUp: [...(bridge.queue?.followUp || [])],
      },
      ...getSessions(),
    };
  }

  /** 同一个会话文件已经有活进程时直接复用（路径可能写法不同，按 resolve 后比较）。 */
  function findLiveByFile(sessionFile) {
    if (!sessionFile) return null;
    let target;
    try {
      target = resolve(sessionFile);
    } catch {
      return null;
    }
    for (const bridge of bridges.values()) {
      if (bridge.exited || !bridge.sessionFile) continue;
      try {
        if (resolve(bridge.sessionFile) === target) return bridge;
      } catch {
        /* ignore */
      }
    }
    return null;
  }

  /** 闲置 = 不在跑、没有待确认弹窗、也没有人开着 SSE 看它。 */
  function idleBridges() {
    const list = [];
    for (const [key, bridge] of bridges) {
      if (bridge.exited || bridge.streaming) continue;
      if (bridge.pendingUi && bridge.pendingUi.size) continue;
      if (bridge.clients && bridge.clients.size) continue;
      list.push({ key, bridge, at: Number(bridge.lastActivity) || 0 });
    }
    return list.sort((a, b) => a.at - b.at);
  }

  /** 新开一个进程后，把最旧的多余闲置进程收掉；正在跑 / 正在看的绝不碰。 */
  function evictIdleBridges() {
    let over = idleBridges().length - maxIdle;
    if (over <= 0) return;
    for (const entry of idleBridges()) {
      if (over <= 0) break;
      // 刚启动的那个 lastActivity 最新，排在最旧列表的最后，不会被选中。
      log("evict idle session (cap " + maxIdle + ")", entry.key);
      bridgeDispose(entry.key);
      over -= 1;
    }
  }

  async function openBridge(sessionFile) {
    if (sessionFile) {
      const existing = findLiveByFile(sessionFile);
      if (existing) return existing;
    }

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
    if (!sessionId) {
      bridge.dispose();
      throw new Error("pi did not report a session id");
    }

    bridge.key = "s:" + sessionId;
    if (state.data?.sessionFile) bridge.sessionFile = state.data.sessionFile;

    const duplicate = bridges.get(bridge.key);
    if (duplicate && !duplicate.exited) {
      bridge.dispose();
      return duplicate;
    }

    bridges.set(bridge.key, bridge);
    log("session ready", bridge.key, bridge.sessionFile || "(unsaved)");
    evictIdleBridges();
    return bridge;
  }

  function bridgeDispose(key) {
    const bridge = bridges.get(key);
    if (!bridge) return;
    bridge.dispose();
    bridges.delete(key);
  }

  function bridgeFor(key) {
    const bridge = bridges.get(key);
    if (!bridge) throw new Error("unknown session: " + key);
    return bridge;
  }

  /**
   * 取一个活进程；目标只在休眠登记里时，先把 pi 拉起来再返回。
   * 这是“按需唤醒”的唯一入口。
   */
  async function ensureBridge(key) {
    const live = bridges.get(key);
    if (live && !live.exited) return live;
    const file = dormantFiles.get(key);
    if (!file) throw new Error("unknown session: " + key);
    const bridge = await openBridge(file);
    dormantFiles.delete(key);
    if (bridge.key) dormantFiles.delete(bridge.key);
    log("wake dormant session", key, "->", bridge.key);
    return bridge;
  }

  function rememberDormant(key, file) {
    if (!key || !file) return;
    dormantFiles.set(key, file);
  }

  function dormantFileFor(key) {
    return dormantFiles.get(key) || null;
  }

  function forgetDormant(key) {
    dormantFiles.delete(key);
  }

  function forgetDormantFile(file) {
    let target;
    try {
      target = resolve(file);
    } catch {
      return;
    }
    for (const [key, value] of dormantFiles) {
      try {
        if (resolve(value) === target) dormantFiles.delete(key);
      } catch {
        /* ignore */
      }
    }
  }

  function clearDormant() {
    dormantFiles.clear();
  }

  function catalogSnapshot() {
    return {
      models: catalog.models.slice(),
      thinkingLevels: catalog.thinkingLevels.slice(),
      commands: catalog.commands.slice(),
    };
  }

  function startSweeper() {
    if (sweeper) return;
    sweeper = setInterval(() => {
      const now = Date.now();
      for (const [key, bridge] of bridges) {
        const idle = now - bridge.lastActivity > IDLE_DISPOSE_MS;
        if (idle && !bridge.streaming && bridge.clients.size === 0) {
          log("dispose idle session", key);
          bridge.dispose();
          bridges.delete(key);
        }
      }
    }, 60000);
    sweeper.unref?.();
  }

  function stopSweeper() {
    if (!sweeper) return;
    clearInterval(sweeper);
    sweeper = 0;
  }

  /** 退出：关服务、断 SSE、回收所有 pi 和自动标题子进程，确认后结束进程。 */
  async function shutdown({ server, titleJobs = new Set(), signal } = {}) {
    if (shuttingDown) return;
    shuttingDown = true;
    log("shutdown", signal || "requested");

    // 有界兜底：即使有子进程不配合也保证退出；正常路径会提前 process.exit。
    const hardExit = setTimeout(() => process.exit(0), 6000);

    // 1. 先拒绝新任务（handleApi 通过 isShuttingDown() 判断），停止接受新连接。
    try { server?.close(); } catch { /* ignore */ }

    // 2. 清会话回收定时器。
    stopSweeper();

    // 3. 关闭 SSE：server.close() 不会主动断长连接，必须逐个 end。
    for (const res of statusClients) {
      try { res.end(); } catch { /* ignore */ }
    }
    statusClients.clear();
    for (const bridge of bridges.values()) {
      for (const res of bridge.clients) {
        try { res.end(); } catch { /* ignore */ }
      }
      bridge.clients.clear();
    }

    // 4. 清理 pool 中全部 pi、自动标题进程及其计时器。
    for (const bridge of bridges.values()) bridge.dispose();
    for (const job of titleJobs) clearTimeout(job.timer);

    const children = [];
    for (const bridge of bridges.values()) if (bridge.child) children.push(bridge.child);
    for (const job of titleJobs) if (job.child) children.push(job.child);

    // 5. 确认真实退出后再结束。
    await Promise.all(children.map(terminateChild));
    clearTimeout(hardExit);
    process.exit(0);
  }

  function setAutoNamer(fn) {
    autoNamer = typeof fn === "function" ? fn : null;
  }

  return {
    bridges,
    statusClients,
    sessionRuntime,
    dormantFiles,
    maxIdle,
    command,
    statusId,
    statusSnapshot,
    broadcastStatus,
    setRunning,
    rememberQueuedImages,
    forkAndBranch,
    snapshot,
    findLiveByFile,
    openBridge,
    bridgeDispose,
    bridgeFor,
    ensureBridge,
    rememberDormant,
    dormantFileFor,
    forgetDormant,
    forgetDormantFile,
    clearDormant,
    catalogSnapshot,
    setAutoNamer,
    startSweeper,
    stopSweeper,
    isShuttingDown: () => shuttingDown,
    shutdown,
  };
}
