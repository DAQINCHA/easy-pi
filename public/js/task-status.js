/**
 * 纯函数任务状态推导（无 DOM / 无网络 / 无依赖）：
 * 把 SSE / RPC 事件规约成人可读的阶段、提示和变更文件清单。
 */

export const PHASE = Object.freeze({
  IDLE: "idle", THINKING: "thinking", WRITING: "writing", TOOL: "tool",
  WAITING: "waiting", WORKING: "working", RETRYING: "retrying",
  COMPLETED: "completed", FAILED: "failed", STOPPED: "stopped",
  DISCONNECTED: "disconnected", UNKNOWN: "unknown",
});

const DIALOG_METHODS = new Set(["confirm", "select", "input", "editor"]);
const BUSY_PHASES = new Set(["thinking", "writing", "tool", "working", "retrying"]);
const TONE_MAP = {
  thinking: "busy", writing: "busy", tool: "busy", working: "busy", retrying: "busy",
  waiting: "wait", completed: "done", failed: "error", stopped: "stop",
  disconnected: "warn", unknown: "warn", idle: "idle",
};
const WAIT_LABELS = { select: "等待你选择", input: "等待你输入", editor: "等待你编辑" };
const TOOL_META = {
  read: { verb: "读取文件", act: (p) => (p ? `正在读取「${p}」` : "正在读取文件") },
  write: { verb: "写入文件", act: (p) => (p ? `正在写入「${p}」` : "正在写入文件") },
  edit: { verb: "修改文件", act: (p) => (p ? `正在修改「${p}」` : "正在修改文件") },
  bash: { verb: "运行命令", act: () => "正在运行命令" },
  codemode: { verb: "运行脚本", act: () => "正在运行脚本" },
  grep: { verb: "搜索", act: () => "正在搜索" },
  glob: { verb: "查找文件", act: () => "正在查找文件" },
  ls: { verb: "查看目录", act: () => "正在查看目录" },
  find: { verb: "查找文件", act: () => "正在查找文件" },
};

export function clipText(text, limit) {
  const v = String(text || "").replace(/\s+/g, " ").trim();
  if (!v || v.length <= limit) return v;
  return v.slice(0, limit).replace(/[，,。.；;：:\s]+$/, "") + "…";
}

export function extractErrorText(raw) {
  const text = String(raw || "");
  const start = text.indexOf("{"), end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return raw;
  let parsed;
  try { parsed = JSON.parse(text.slice(start, end + 1)); } catch { return raw; }
  if (!parsed || typeof parsed !== "object") return raw;
  const msg = [parsed.message, parsed.error, parsed.error?.message].find((v) => typeof v === "string" && v.trim())?.trim() || "";
  if (!msg) return raw;
  return [text.slice(0, start).trim(), msg, text.slice(end + 1).trim()].filter(Boolean).join(" ");
}

export function baseName(path) {
  const norm = String(path || "").replace(/\\/g, "/");
  const slash = norm.lastIndexOf("/");
  return (slash >= 0 ? norm.slice(slash + 1) : norm) || String(path || "");
}

export function toolPathOf(toolOrArgs) {
  if (!toolOrArgs || typeof toolOrArgs !== "object") return "";
  const args = toolOrArgs.args || toolOrArgs.arguments || toolOrArgs;
  return typeof args?.path === "string" ? args.path : "";
}

export const isFileChangingTool = (name) => name === "edit" || name === "write";
export const waitingLabel = (w) => WAIT_LABELS[w?.method] || "等待你确认";

export function toolVerb(name) {
  const v = String(name || "");
  if (TOOL_META[v]) return TOOL_META[v].verb;
  if (v.startsWith("mcp__")) return v.slice(5) ? `使用扩展「${v.slice(5)}」` : "使用扩展工具";
  return v ? `使用工具「${v}」` : "使用工具";
}

export function toolActivity(tool) {
  const name = String(tool?.name || "");
  if (TOOL_META[name]) return TOOL_META[name].act(baseName(toolPathOf(tool)));
  if (name.startsWith("mcp__")) return "正在" + toolVerb(name);
  return name ? `正在使用工具「${name}」` : "正在使用工具";
}

export function createTaskState(sessionKey = null) {
  return {
    sessionKey, connection: "idle", replaying: false, streaming: false,
    thinking: false, writing: false, retrying: false, retryNote: "",
    tools: {}, waiting: null, aborted: false, agentError: "",
    turnFiles: [], queue: 0, settledKind: null, settledFresh: false,
    processExit: null, phase: PHASE.IDLE,
  };
}

const cloneState = (s) => ({
  ...s,
  tools: { ...s.tools },
  turnFiles: Array.isArray(s.turnFiles) ? s.turnFiles.slice() : [],
  waiting: s.waiting ? { ...s.waiting } : null,
  processExit: s.processExit ? { ...s.processExit } : null,
});

const addTurnFile = (next, path) => { if (typeof path === "string" && path && !next.turnFiles.includes(path)) next.turnFiles.push(path); };

function runningTools(s) {
  const out = [];
  for (const k in s.tools) if (s.tools[k]?.running) out.push(s.tools[k]);
  return out;
}

function failedToolCount(s) {
  let n = 0;
  for (const k in s.tools) if (s.tools[k]?.isError && !s.tools[k].running) n += 1;
  return n;
}

function setTool(next, id, patch) {
  const key = String(id || "");
  if (!key) return;
  next.tools[key] = { id: key, name: "", args: {}, running: false, isError: false, ...(next.tools[key] || {}), ...patch, id: key };
}

export function derivePhase(s) {
  if (s.connection === "down" || s.connection === "reconnecting") return PHASE.DISCONNECTED;
  if (s.waiting && (!s.settledKind || s.streaming)) return PHASE.WAITING;
  if (s.streaming) {
    if (s.retrying) return PHASE.RETRYING;
    for (const k in s.tools) if (s.tools[k]?.running) return PHASE.TOOL;
    if (s.thinking && !s.writing) return PHASE.THINKING;
    return s.writing ? PHASE.WRITING : PHASE.WORKING;
  }
  if (s.settledKind === "stopped" || s.aborted) return PHASE.STOPPED;
  if (s.settledKind === "failed" || (s.agentError && s.settledKind)) return PHASE.FAILED;
  if (s.settledKind === "completed") return PHASE.COMPLETED;
  if (s.processExit && !s.processExit.intentional && !s.settledKind) return PHASE.FAILED;
  return PHASE.IDLE;
}

function applyAssistantEvent(next, ev) {
  const t = ev?.type;
  if (t === "thinking_start" || t === "thinking_delta") next.thinking = true;
  else if (t === "thinking_end") next.thinking = false;
  else if (t === "text_start" || t === "text_delta") { next.writing = true; next.thinking = false; }
  else if (t === "text_end") next.writing = false;
  else if (t === "toolcall_start") { next.thinking = false; setTool(next, ev.id, { name: ev.toolName || ev.name || "", running: true, isError: false }); }
  else if (t === "toolcall_end" && ev.toolCall) {
    const call = ev.toolCall, args = call.arguments || {};
    if (ev.id && call.id && String(ev.id) !== String(call.id)) delete next.tools[String(ev.id)];
    setTool(next, call.id || ev.id, { name: call.name || "", args, running: true, isError: false });
    if (isFileChangingTool(call.name)) addTurnFile(next, args.path);
  }
}

export function collectTurnFiles(messages, options = {}) {
  const list = Array.isArray(messages) ? messages : [];
  let start = 0;
  if (options.onlyLastTurn !== false) {
    for (let i = list.length - 1; i >= 0; i -= 1) if (list[i]?.role === "user") { start = i; break; }
  }
  const files = [];
  for (let i = start; i < list.length; i += 1) {
    const m = list[i];
    if (!m) continue;
    if (m.role === "user" && i !== start) break;
    for (const b of Array.isArray(m.content) ? m.content : []) {
      if (!b || (b.type !== "toolCall" && b.type !== "tool_use" && b.type !== "toolcall")) continue;
      const p = toolPathOf(b);
      if (isFileChangingTool(b.name || b.toolName || "") && p && !files.includes(p)) files.push(p);
    }
  }
  return files;
}

const finalize = (s) => { s.phase = derivePhase(s); return s; };

const ASSISTANT_SUBTYPES = new Set(["thinking_start", "thinking_delta", "thinking_end", "text_start", "text_delta", "text_end", "toolcall_start", "toolcall_end"]);

export function reduceTaskState(state, event) {
  if (!event?.type) return state || createTaskState();
  const cur = state || createTaskState();
  const t = event.type;

  // Zero-allocation fast path for high-frequency streaming deltas with unchanged flags.
  if (t === "message_update" || ASSISTANT_SUBTYPES.has(t)) {
    const ev = t === "message_update" ? (event.assistantMessageEvent || event.update || event) : event;
    const st = ev?.type;
    if (!ASSISTANT_SUBTYPES.has(st)) return cur;
    if ((st === "text_delta" || st === "text_start") && cur.writing && !cur.thinking) return cur;
    if ((st === "thinking_delta" || st === "thinking_start") && cur.thinking) return cur;
    const next = cloneState(cur);
    applyAssistantEvent(next, ev);
    return finalize(next);
  }

  if (t === "__session") {
    const fresh = createTaskState(event.key || event.sessionKey || null);
    fresh.connection = cur.connection;
    fresh.replaying = cur.replaying;
    return finalize(fresh);
  }
  if (t === "__hydrate") {
    const snap = event.snapshot || event;
    const same = event.sameSession === true || (snap.key || null) === cur.sessionKey;
    const hydrated = createTaskState(snap.key || cur.sessionKey);
    hydrated.connection = cur.connection && cur.connection !== "idle" ? cur.connection : "open";
    hydrated.streaming = Boolean(snap.state?.isStreaming);
    const pending = (snap.pendingUi || []).filter((i) => i && DIALOG_METHODS.has(i.method));
    if (pending.length) {
      const last = pending[pending.length - 1];
      hydrated.waiting = { id: last.id, method: last.method, title: last.title || "" };
    }
    hydrated.turnFiles = collectTurnFiles(snap.messages || [], { onlyLastTurn: true });
    if (same) {
      if (!hydrated.turnFiles.length) hydrated.turnFiles = cur.turnFiles.slice();
      const finishedIds = new Set();
      for (const m of snap.messages || []) if (m?.role === "toolResult" && (m.toolCallId || m.id)) finishedIds.add(String(m.toolCallId || m.id));
      for (const [tid, tool] of Object.entries(cur.tools || {})) hydrated.tools[tid] = finishedIds.has(tid) ? { ...tool, running: false } : tool;
      if (!hydrated.streaming) { hydrated.settledKind = cur.settledKind; hydrated.agentError = cur.agentError; hydrated.aborted = cur.aborted; }
    }
    return finalize(hydrated);
  }

  const next = cloneState(cur);
  if (t === "__replay") next.replaying = Boolean(event.on);
  else if (t === "__connection") { next.connection = event.status || "idle"; if (event.status === "reconnecting") next.replaying = true; }
  else if (t === "__ui_resolved") { if (!next.waiting || !event.id || next.waiting.id === event.id) next.waiting = null; }
  else if (t === "agent_start") {
    Object.assign(next, { streaming: true, thinking: false, writing: false, retrying: false, retryNote: "", tools: {}, waiting: null, aborted: false, agentError: "", turnFiles: [], settledKind: null, settledFresh: false, processExit: null });
  } else if (t === "message_end") {
    if (event.message?.role === "assistant") {
      next.thinking = false; next.writing = false;
      next.agentError = (event.message.stopReason === "error" || event.message.errorMessage)
        ? clipText(extractErrorText(event.message.errorMessage || "模型请求失败"), 300)
        : "";
    }
  } else if (t === "tool_execution_start") {
    const name = event.toolName || event.name || "", args = event.args || {};
    setTool(next, event.toolCallId || event.id, { name, args, running: true, isError: false });
    if (isFileChangingTool(name)) addTurnFile(next, args.path);
    next.thinking = false;
  } else if (t === "tool_execution_end") {
    const id = event.toolCallId || event.id;
    setTool(next, id, { running: false, isError: Boolean(event.isError), name: next.tools[id]?.name || event.toolName || "" });
  } else if (t === "agent_settled") {
    Object.assign(next, { streaming: false, thinking: false, writing: false, retrying: false, retryNote: "", aborted: Boolean(event.aborted), queue: 0 });
    if (next.aborted) { next.settledKind = "stopped"; next.agentError = ""; }
    else next.settledKind = next.agentError ? "failed" : "completed";
    next.settledFresh = !next.replaying;
  } else if (t === "queue_update") {
    next.queue = (Array.isArray(event.steering) ? event.steering.length : 0) + (Array.isArray(event.followUp) ? event.followUp.length : 0);
  } else if (t === "auto_retry_start") {
    next.retrying = true;
    next.retryNote = event.maxAttempts ? `请求失败，正在重试（${event.attempt}/${event.maxAttempts}）` : "请求失败，正在重试…";
  } else if (t === "auto_retry_end") {
    next.retrying = false; next.retryNote = "";
    if (event.success === false) next.agentError = clipText(extractErrorText(event.finalError || "重试失败"), 300);
    else if (event.success === true) next.agentError = "";
  } else if (t === "extension_ui_request") {
    if (DIALOG_METHODS.has(event.method)) next.waiting = { id: event.id, method: event.method, title: event.title || "" };
  } else if (t === "bridge_exit") {
    Object.assign(next, { streaming: false, thinking: false, writing: false, retrying: false, waiting: null, processExit: { intentional: Boolean(event.intentional), code: event.code ?? null } });
    if (!event.intentional && !next.settledKind) {
      next.agentError = next.agentError || "助手进程已退出";
      next.settledKind = "failed";
      next.settledFresh = !next.replaying;
    }
  } else return cur;
  return finalize(next);
}

export const reduceAll = (events, initial) => (events || []).reduce((s, e) => reduceTaskState(s, e), initial || createTaskState());

export function describeTask(state) {
  const cur = state || createTaskState();
  const phase = cur.phase || derivePhase(cur);
  const files = Array.isArray(cur.turnFiles) ? cur.turnFiles : [];
  const failedTools = failedToolCount(cur);
  let label = "";
  if (phase === PHASE.THINKING) label = "正在思考";
  else if (phase === PHASE.WRITING) label = "正在写回复";
  else if (phase === PHASE.TOOL) {
    const running = runningTools(cur);
    label = running.length === 1 ? toolActivity(running[0])
      : running.length > 1 ? `正在同时处理 ${running.length} 项（${running.map((t) => toolVerb(t.name)).join("、")}）`
      : "正在使用工具";
  } else if (phase === PHASE.WAITING) label = waitingLabel(cur.waiting);
  else if (phase === PHASE.RETRYING) label = cur.retryNote || "请求失败，正在重试…";
  else if (phase === PHASE.WORKING) label = "正在处理你的请求";
  else if (phase === PHASE.COMPLETED) label = "已完成";
  else if (phase === PHASE.FAILED) label = cur.agentError ? "没有完成：" + cur.agentError : "没有完成";
  else if (phase === PHASE.STOPPED) label = "已停止";
  else if (phase === PHASE.DISCONNECTED) {
    label = cur.connection === "reconnecting" ? "连接已断开，正在重连…任务状态可能不是最新的"
      : cur.connection === "down" ? "后端未连接，任务状态可能不是最新的"
      : "连接已断开，任务状态可能不是最新的";
  } else if (phase === PHASE.UNKNOWN) label = "状态未知";

  let summary = "";
  if (phase === PHASE.COMPLETED) {
    summary = "已完成。" + (files.length ? `改了 ${files.length} 个文件，点下面的文件名可预览或下载。` : "") + (failedTools ? `其中有 ${failedTools} 个步骤没有成功。` : "");
  } else if (phase === PHASE.FAILED) {
    summary = (cur.agentError ? `没有完成：${cur.agentError}。` : "没有完成。") + (files.length ? `已改的 ${files.length} 个文件仍可在下面预览或下载。` : "");
  } else if (phase === PHASE.STOPPED) {
    summary = "已停止。" + (files.length ? `已改的 ${files.length} 个文件仍可在下面预览或下载。` : "");
  }

  return {
    phase, label, tone: TONE_MAP[phase] || "idle",
    live: phase === "waiting" || phase === "failed" || phase === "disconnected" ? "assertive" : "polite",
    showSpinner: BUSY_PHASES.has(phase), summary, files,
    settledFresh: Boolean(cur.settledFresh && (phase === PHASE.COMPLETED || phase === PHASE.FAILED || phase === PHASE.STOPPED)),
    waiting: phase === PHASE.WAITING,
  };
}

export function connectionLabel(state, extras = {}) {
  if (extras.needsWorkspace) return "请先选择工作目录";
  if (state?.connection === "open") return "已连接";
  if (state?.connection === "reconnecting") return "连接中断，正在重连…";
  if (state?.connection === "down" || extras.bootError) return "后端未连接";
  return "";
}

export const shouldNotifyDone = (s) => Boolean(s?.settledFresh && s.settledKind === "completed" && !s.replaying);
