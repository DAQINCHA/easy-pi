import { renderMarkdown, escapeHtml, parseSkillBlock, parseAttachmentBlock } from "./markdown.js";
import {
  PHASE,
  connectionLabel,
  createTaskState,
  describeTask,
  reduceTaskState,
  shouldNotifyDone,
} from "./task-status.js";

const $ = (id) => document.getElementById(id);

const el = {
  app: $("app"),
  scrim: $("scrim"),
  sidebar: $("sidebar"),
  resizer: $("sidebarResizer"),
  rail: $("messageRail"),
  railTicks: $("railTicks"),
  railTip: $("railTip"),
  sessionList: $("sessionList"),
  search: $("sessionSearch"),
  searchClear: $("searchClear"),
  newChat: $("newChatBtn"),
  brand: $("brandHome"),
  workspaceChip: $("workspaceChip"),
  workspaceName: $("workspaceName"),
  menuBtn: $("menuBtn"),
  mobileNewChatBtn: $("mobileNewChatBtn"),
  title: $("sessionTitle"),
  brandVersion: $("brandVersion"),
  settingsBtn: $("settingsBtn"),
  thread: $("thread"),
  messages: $("messages"),
  empty: $("emptyState"),
  suggestions: $("suggestions"),
  emptyPickBtn: $("emptyPickBtn"),
  toBottom: $("toBottom"),
  input: $("input"),
  composer: $("composer"),
  attachRow: $("attachRow"),
  pendingEditBar: $("pendingEditBar"),
  pendingEditText: $("pendingEditText"),
  pendingEditCancel: $("pendingEditCancel"),
  attachBtn: $("attachBtn"),
  fileInput: $("fileInput"),
  sendBtn: $("sendBtn"),
  modelChip: $("modelChip"),
  modelChipIcon: $("modelChipIcon"),
  modelChipText: $("modelChipText"),
  thinkChip: $("thinkChip"),
  thinkChipText: $("thinkChipText"),
  ctxChip: $("ctxChip"),
  ctxArc: $("ctxArc"),
  ctxText: $("ctxText"),
  queuePill: $("queuePill"),
  queueCount: $("queueCount"),
  queueRail: $("queueRail"),
  queueList: $("queueList"),
  ctxWarnBar: $("ctxWarnBar"),
  ctxWarnPercent: $("ctxWarnPercent"),
  ctxWarnCompact: $("ctxWarnCompact"),
  ctxWarnDismiss: $("ctxWarnDismiss"),
  hintText: $("hintText"),
  statusHint: $("statusHint"),
  tokChip: $("tokChip"),
  tokChipText: $("tokChipText"),
  menuLayer: $("menuLayer"),
  modalLayer: $("modalLayer"),
  toasts: $("toasts"),
};

const state = {
  key: null,
  file: null,
  // 只读打开的休眠会话：还没有拉起 pi 进程，发消息 / 改设置前再唤醒。
  dormant: false,
  // 每个有多版本的分支点：{ 用户消息 entryId: { index, total, leaves } }。
  branchMap: {},
  // 空对话里的常用任务卡片（服务端返回，默认 4 条）。
  templates: [],
  templatesCustomized: false,
  workspace: "",
  needsWorkspace: false,
  workspaceError: "",
  platform: "",
  canNativePick: false,
  authEnabled: false,
  authModalOpen: false,
  piVersion: "",
  sessions: [],
  // 侧栏一次只取这么多；点“加载更早的会话”才继续往后翻。
  sessionsLimit: 80,
  sessionsHasMore: false,
  messages: [],
  forkMessages: [],
  forkBusy: false,
  pendingEdit: null,
  turnFiles: new Map(),
  turnSummary: null,
  turnSummaryOpen: false,
  replaying: false,
  models: [],
  commands: [],
  thinkingLevels: ["off"],
  model: null,
  thinkingLevel: "off",
  sessionName: "",
  // 会话标题的最近一次明确来源（改名响应 / session_info_changed / 快照）。
  // 列表刷新是异步的，旧列表或旧快照不能把刚更新的标题盖回去。
  sessionNames: new Map(),
  sessionsSeq: 0,
  sessionsAppliedSeq: 0,
  stats: {},
  streaming: false,
  compacting: false,
  live: null,
  // 流式每秒 token 速率：估算样本 + 结束时用真实 usage 校正（方案 C）。
  liveRate: null,
  rateTimer: 0,
  // 本轮结束后保留的最终速率，跟着「已完成」一起显示，下一轮开始时清掉。
  turnRate: null,
  // 本轮累计：开始时刻 + 各段助手回复的输出 token（真实优先，没有就用估算），用来算整轮平均速度。
  turnStartedAt: 0,
  turnTokens: 0,
  turnEstTokens: 0,
  // 每条还没写进历史的发出消息各占一个乐观气泡，不能共用一个槽位。
  optimistic: [],
  // 当前轮次（turn）的 DOM 节点，重绘时按它定位插入点。
  lastTurnNodes: [],
  toolResults: new Map(),
  toolLive: new Map(),
  toolOpen: new Map(),
  // 过程组（相邻思考/工具）的展开状态，键是 "m<消息序号>:g<组序号>"。
  procOpen: new Map(),
  // skill 折叠块的展开状态，键是用户消息序号。
  skillOpen: new Map(),
  // 附件说明块里「路径」详情的展开状态，键是用户消息序号。
  attachOpen: new Map(),
  openThink: false,
  attachments: [],
  filter: "",
  search: { query: "", results: null, scanned: 0, total: 0, truncated: false, loading: false, error: "" },
  searchSeq: 0,
  searchTimer: 0,
  searchAbort: null,
  // 侧栏显示方式：flat = 平铺，grouped = 按置顶/对话/已归档分组（默认）。
  sessionLayout: "grouped",
  pinnedOpen: true,
  chatsOpen: true,
  archivedOpen: false,
  menuAnchor: null,
  es: null,
  statusEs: null,
  statusRefreshTimer: 0,
  // 首条 /api/session-events 的 status 事件到达前，侧栏也可能已经渲染；
  // 给一个空 Map，避免 renderSessions / markSeen 读到 undefined。
  runtime: new Map(),
  lastSeq: 0,
  // 运行中发出的消息由 pi 排队：steering / followUp 是服务端队列，
  // local 是本页刚发出、还没等到 queue_update 确认的条目。
  queued: { steering: [], followUp: [], local: [], images: [] },
  // 排队总数（兼容旧逻辑，也方便侧栏/提示读取）。
  queue: 0,
  queueBusy: false,
  queueSeq: 0,
  slash: null,
  activity: "",
  railActive: null,
  task: createTaskState(),
  // 上下文提醒：当前占比，以及用户这次会话点过「暂不提醒」时记下 key。
  ctxPercent: null,
  ctxWarnDismissedFor: "",
};

const ICON = (name) => '<svg aria-hidden="true"><use href="#i-' + name + '"/></svg>';

/* 模型关键词 -> 供应商图标。改这里就能加新厂商：按关键词匹配模型名/编号，
 * 命中第一个就返回对应图标。mono 表示原图是单色（黑色），深色主题下要反相。
 * 关键词不区分大小写；后面不紧跟字母：hy4、HY-Image 命中，hyperbolic 不命中。 */
const MODEL_ICONS = [
  { word: "glm", icon: "glm" },
  { word: "kimi", icon: "kimi", mono: true },
  { word: "deepseek", icon: "deepseek" },
  { word: "qwen", icon: "qwen" },
  { word: "minimax", icon: "minimax" },
  { word: "hunyuan", icon: "hy" },
  { word: "hy", icon: "hy" },
  { word: "openai", icon: "openai", mono: true },
  { word: "gpt", icon: "openai", mono: true },
  { word: "grok", icon: "grok", mono: true },
  { word: "xai", icon: "grok", mono: true },
  { word: "gemini", icon: "gemini" },
  { word: "claude", icon: "claude" },
  { word: "anthropic", icon: "claude" },
  { word: "xiaomi", icon: "xiaomi", mono: true },
  { word: "mimo", icon: "xiaomi", mono: true },
];

function modelIcon(model) {
  if (!model) return null;
  const text = ((model.name || "") + " " + (model.id || "")).toLowerCase();
  for (const rule of MODEL_ICONS) {
    if (new RegExp(rule.word.toLowerCase() + "(?![a-z])", "i").test(text)) {
      return { src: "/icons/models/" + rule.icon + ".svg", mono: !!rule.mono };
    }
  }
  return null;
}

const modelIconHtml = (icon) =>
  icon ? '<img src="' + icon.src + '" alt=""' + (icon.mono ? ' class="model-icon-mono"' : '') + '>' : "";

// 与 server.js 的 readBody 上限保持一致：请求体按实际 JSON 字节数预检。
const MAX_REQUEST_BYTES = 32 * 1024 * 1024;

function requestBodyBytes(body) {
  return new TextEncoder().encode(JSON.stringify(body)).length;
}

function requestTooLarge(body, limit = MAX_REQUEST_BYTES) {
  return requestBodyBytes(body) > limit;
}

function requestTooLargeMessage(body) {
  const mb = (requestBodyBytes(body) / (1024 * 1024)).toFixed(1);
  return "发送内容过大（约 " + mb + " MB，上限 32 MB）。请减少图片或文件后再发送，附件已保留。";
}

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */

function isLocalPage() {
  const host = String((typeof location !== "undefined" && location.hostname) || "").toLowerCase();
  return host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]";
}

function canUseNativeWorkspacePick() {
  return Boolean(state.canNativePick) && isLocalPage();
}

async function copyText(rawText) {
  const text = String(rawText ?? "");
  if (typeof navigator !== "undefined" && navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch {
      /* 非安全上下文（如局域网纯 HTTP）下改走降级方案 */
    }
  }
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.top = "-9999px";
  area.style.left = "-9999px";
  area.style.opacity = "0";
  document.body.appendChild(area);
  try {
    area.focus();
    area.select();
    area.setSelectionRange(0, text.length);
    const ok = typeof document.execCommand === "function" && document.execCommand("copy");
    if (!ok) throw new Error("copy failed");
  } finally {
    area.remove();
  }
}

async function api(path, body, opts = {}) {
  const options =
    body === undefined
      ? {}
      : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
  const response = await fetch(path, options);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (response.status === 401 && data && data.code === "auth_required") {
      state.authEnabled = true;
      if (!opts.skipAuthPrompt && !state.authModalOpen) {
        closeEventStreams();
        openAuthModal({ onAuthenticated: () => location.reload() });
      }
    }
    const error = new Error(data.error || "HTTP " + response.status);
    error.data = data;
    error.status = response.status;
    throw error;
  }
  return data;
}

function toast(message, kind) {
  const node = document.createElement("div");
  node.className = "toast" + (kind === "error" ? " error" : "");
  node.textContent = message;
  el.toasts.appendChild(node);
  setTimeout(() => {
    node.style.opacity = "0";
    node.style.transition = "opacity .2s";
    setTimeout(() => node.remove(), 220);
  }, kind === "error" ? 5200 : 2800);
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function basename(path) {
  const parts = String(path || "").split("/").filter(Boolean);
  return parts[parts.length - 1] || path || "";
}

function timeLabel(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit" }).format(date);
}

function relativeTime(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const diff = Date.now() - date.getTime();
  if (diff < 60000) return "刚刚";
  if (diff < 3600000) return Math.floor(diff / 60000) + " 分钟前";
  if (diff < 86400000) return Math.floor(diff / 3600000) + " 小时前";
  if (diff < 7 * 86400000) return Math.floor(diff / 86400000) + " 天前";
  return new Intl.DateTimeFormat("zh-CN", { month: "numeric", day: "numeric" }).format(date);
}

function fmtTokens(value) {
  const n = Number(value) || 0;
  if (n >= 1000000) return (n / 1000000).toFixed(1) + "M";
  if (n >= 10000) return Math.round(n / 1000) + "k";
  if (n >= 1000) return (n / 1000).toFixed(1) + "k";
  return String(n);
}

/** 精确到个位、带千分位：统计面板里看真实数字，不做压缩。 */
function fmtExact(value) {
  return (Number(value) || 0).toLocaleString("en-US") + " tok";
}

function fmtDuration(ms) {
  if (ms === undefined || ms === null) return "";
  if (ms < 1000) return Math.round(ms) + "ms";
  return (ms / 1000).toFixed(ms < 10000 ? 1 : 0) + "s";
}

function truncate(text, limit) {
  const value = String(text ?? "");
  return value.length > limit ? value.slice(0, limit) + "\n…（已截断）" : value;
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

// pi 收下图片时会往用户消息里补一条它自己生成的文本块，比如
// 「[Image: original 2028x1862, displayed at 2000x1836. Multiply coordinates by 1.01 …]」，
// 以及 HEIC 之类转格式时的「[Image converted from image/heic to image/png.]」。
// 那是给模型换算坐标、知道图片被改过的元数据，不是用户说的话，
// 气泡、搜索结果、重新编辑时的输入框都不该出现，所以在这里统一剔掉。
const IMAGE_NOTE_LINES = [
  /^\[Image: original \d+x\d+, displayed at \d+x\d+\. Multiply coordinates by [\d.]+ to map to original image\.\]$/,
  /^\[Image converted from [\w/+.-]+ to [\w/+.-]+\.\]$/,
];

function stripImageNotes(text) {
  if (!text || text.indexOf("[Image") === -1) return text;
  const lines = text.split("\n");
  const kept = lines.filter((line) => !IMAGE_NOTE_LINES.some((re) => re.test(line.trim())));
  return kept.length === lines.length ? text : kept.join("\n").trim();
}

function textOf(message) {
  if (!message) return "";
  const content = message.content;
  if (typeof content === "string") return stripImageNotes(content);
  if (Array.isArray(content)) {
    return stripImageNotes(
      content
        .filter((block) => block && block.type === "text")
        .map((block) => block.text || "")
        .join("\n"),
    );
  }
  return "";
}

function imageBlocks(message) {
  if (!message || !Array.isArray(message.content)) return [];
  return message.content.filter((block) => block && block.type === "image");
}

// 编辑 / 创建分支只回填用户自己写的那部分，不把 Skill 信封和附件说明块塞进输入框。
function visiblePromptText(value) {
  const raw = String(value || "");
  const skill = parseSkillBlock(raw);
  if (skill) {
    const userMessage = skill.userMessage || "";
    const attachment = parseAttachmentBlock(userMessage);
    return stripImageNotes(attachment ? attachment.text : userMessage);
  }
  const attachment = parseAttachmentBlock(raw);
  return stripImageNotes(attachment ? attachment.text : raw);
}

// 助手回复的干净 HTML：只取正文（.markdown / .bubble），
// 不带过程卡片、工具输出和「复制 / 重新生成」按钮。
function assistantCopyHtml(node) {
  if (!node) return "";
  const parts = [];
  for (const block of node.querySelectorAll(".markdown")) {
    if (block.innerHTML) parts.push(block.innerHTML);
  }
  if (!parts.length) {
    const bubble = node.querySelector(".bubble");
    if (bubble && bubble.innerHTML) parts.push(bubble.innerHTML);
  }
  return parts.join("\n").trim();
}

// 默认复制只取当前可见内容：不读隐藏的 Skill 正文、绝对路径和「展开 / 收起」按钮文案。
function userVisibleText(node) {
  const bubble = node.querySelector(".bubble");
  if (!bubble) return "";
  const skill = bubble.querySelector(".skill-invoke");
  const attach = bubble.querySelector(".attach-block");
  const own = bubble.querySelector(".skill-user-text") || bubble.querySelector(".attach-user-text");
  if (!skill && !attach) return bubble.textContent;
  const parts = [];
  if (skill) {
    const body = skill.querySelector(".skill-body");
    if (body && !body.hidden) parts.push(body.textContent);
  }
  if (own) parts.push(own.textContent);
  if (attach) {
    for (const link of attach.querySelectorAll(".attach-file-name")) parts.push(link.textContent);
  }
  // 纯 Skill 消息没有用户文字时，至少复制卡片上可见的 Skill 名字。
  if (!parts.length && skill) {
    const name = skill.querySelector(".skill-name");
    if (name) parts.push(name.textContent);
  }
  return parts.filter((part) => part && part.trim()).join("\n").trim();
}

function formatSize(bytes) {
  const value = Number(bytes) || 0;
  if (value < 1024) return value + " B";
  if (value < 1024 * 1024) return (value / 1024).toFixed(1).replace(/\.0$/, "") + " KB";
  return (value / (1024 * 1024)).toFixed(1).replace(/\.0$/, "") + " MB";
}

function isInlineImageFile(file) {
  const type = String((file && file.type) || "").toLowerCase();
  if (type === "image/svg+xml") return false;
  if (type.startsWith("image/")) return true;
  return /\.(png|jpe?g|gif|webp|bmp|heic|heif)$/i.test((file && file.name) || "");
}

function fileApiUrl(path, mode) {
  return "/api/file?path=" + encodeURIComponent(path) + "&mode=" + encodeURIComponent(mode || "meta");
}

function appendAttachmentContext(text, files) {
  if (!files.length) return text;
  const lines = files.map((item) => {
    const hint = item.note ? "（" + item.note + "）" : "";
    return "- " + item.name + "：" + item.storedPath + hint;
  });
  const block =
    "请读取以下附件（文件已保存，请用工具打开下面提供的绝对路径；不要假设文件内容已经贴在消息里）：\n" +
    lines.join("\n");
  return text ? text + "\n\n" + block : block;
}

function sessionTitle() {
  if (state.sessionName) return state.sessionName;
  const first = state.messages.find((message) => message.role === "user");
  if (first) {
    const flat = textOf(first).replace(/\s+/g, " ").trim();
    if (flat) return flat.length > 42 ? flat.slice(0, 42) + "…" : flat;
  }
  return "新对话";
}

// 列表 / 快照 / 事件是三条异步来源。用单调序号记住每个文件最近一次
// 明确的标题，刷新回来的旧列表只能补数据，不能把新标题覆盖掉。
function nextSessionsSeq() {
  state.sessionsSeq += 1;
  return state.sessionsSeq;
}

function rememberSessionName(file, name, seq = nextSessionsSeq()) {
  if (!file) return String(name || "");
  const value = String(name || "");
  const existing = state.sessionNames.get(file);
  // 空标题不是“明确来源”：快照/列表里暂时没有名字时，不能把
  // 未命名会话锁死，也不能覆盖已经存在的明确标题。
  if (!value) return existing ? existing.name : "";
  if (existing && existing.seq > seq) return existing.name;
  state.sessionNames.set(file, { name: value, seq });
  const entry = state.sessions.find((session) => session.file === file);
  if (entry) entry.name = value;
  const hit = ((state.search && state.search.results) || []).find((item) => item.file === file);
  if (hit) hit.name = value;
  return value;
}

function applySessionList(list) {
  if (!Array.isArray(list)) return state.sessions;
  return list.map((session) => {
    if (!session || !session.file) return session;
    const known = state.sessionNames.get(session.file);
    return known ? { ...session, name: known.name } : session;
  });
}

// 快照只带当前这一页的会话；已经“加载更多”翻出来的旧会话不能因为一次
// 快照就被抹掉。列表刷新（refreshSessions）仍以服务端为准，会清掉失效项。
function mergeSessionList(list) {
  const incoming = applySessionList(list || []);
  if (!Array.isArray(incoming) || !incoming.length) return state.sessions;
  const merged = [];
  const seen = new Set();
  for (const item of incoming) {
    if (!item || !item.file || seen.has(item.file)) continue;
    seen.add(item.file);
    merged.push(item);
  }
  for (const item of state.sessions) {
    if (!item || !item.file || seen.has(item.file)) continue;
    seen.add(item.file);
    merged.push(item);
  }
  merged.sort((a, b) => Date.parse(b.updatedAt || 0) - Date.parse(a.updatedAt || 0));
  return merged;
}

function sessionFileForKey(key) {
  if (!key) return null;
  if (key === state.key) return state.file;
  const id = String(key).replace(/^s:/, "");
  const hit = state.sessions.find((session) => session.id === id);
  if (hit) return hit.file;
  const result = ((state.search && state.search.results) || []).find((item) => item.id === id);
  return result ? result.file : null;
}

function shortenPath(path) {
  const value = String(path || "");
  if (value.length <= 64) return value;
  return "…" + value.slice(-60);
}

/* ------------------------------------------------------------------ */
/* sidebar                                                             */
/* ------------------------------------------------------------------ */

function sessionItemHtml(session) {
  const active = state.key === "s:" + session.id;
  const runtime = state.runtime.get(session.id);
  const running = Boolean(runtime && runtime.running) || (active && state.streaming);
  const errored = !running && Boolean(runtime && runtime.errored);
  const unread = !running && !errored && Boolean(runtime && runtime.unread);
  const label = session.name || session.title;
  const pinned = Boolean(session.pinned) && !session.archived;
  // 当前会话正在输入的内容就在输入框里，不用再挂「草稿」标签。
  const hasDraft = !active && Boolean(draftTextFor(session.file));
  return (
    '<div class="session-wrap' + (session.archived ? " archived" : "") + (pinned ? " pinned" : "") + (running ? " running" : "") + '">' +
    '<button class="session-item' + (active ? " active" : "") + '" data-file="' + escapeHtml(session.file) + '">' +
    '<span class="row"><span class="t">' + escapeHtml(label) + "</span>" +
    (hasDraft ? '<span class="draft-tag" title="有未发出的草稿">草稿</span>' : "") +
    (running
      ? '<span class="session-spin" title="正在工作"></span>'
      : errored
        ? '<span class="error-dot" title="模型错误，会话已终止"></span>'
        : unread
          ? '<span class="unread-dot" title="已完成，未读"></span>'
          : "") +
    "</span>" +
    '<span class="m">' + escapeHtml(relativeTime(session.updatedAt)) + "</span>" +
    "</button>" +
    (session.archived
      ? ""
      : '<button class="session-action pin' + (pinned ? " on" : "") + '" type="button" data-pin-file="' + escapeHtml(session.file) +
        '" title="' + (pinned ? "取消置顶" : "置顶会话") + '" aria-label="' + (pinned ? "取消置顶" : "置顶会话") + '">' +
        ICON("pin") +
        "</button>" +
        '<button class="session-action archive" type="button" data-archive-file="' + escapeHtml(session.file) + '" title="归档会话" aria-label="归档会话">' +
        ICON("archive") +
        "</button>") +
    '<button class="session-action more" type="button" data-menu-file="' + escapeHtml(session.file) + '" title="会话操作" aria-label="会话操作">' +
    ICON("dots") +
    "</button>" +
    "</div>"
  );
}

// 上一次渲染的列表 HTML：内容没变就不重建 DOM。
let lastSessionsHtml = "";

function sessionsForSidebar() {
  const list = state.sessions.slice();
  if (state.file && !list.some((session) => session.file === state.file)) {
    list.unshift({
      file: state.file,
      id: (state.key || "").replace(/^s:/, ""),
      name: state.sessionName || "",
      title: sessionTitle(),
      updatedAt: new Date().toISOString(),
      archived: false,
      pinned: false,
    });
  }
  return list;
}

function sessionByFile(file) {
  if (!file) return null;
  return (
    state.sessions.find((item) => item.file === file) ||
    ((state.search && state.search.results) || []).find((item) => item.file === file) ||
    (state.file === file
      ? {
          file,
          id: (state.key || "").replace(/^s:/, ""),
          name: state.sessionName || "",
          title: sessionTitle(),
          archived: false,
          pinned: false,
        }
      : null)
  );
}

function highlightSearchText(text, query) {
  const value = String(text || "");
  const needle = String(query || "").replace(/\s+/g, " ").trim();
  if (!needle) return escapeHtml(value);
  const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").split(" ").join("\\s+");
  const re = new RegExp(escaped, "gi");
  let last = 0;
  let out = "";
  let match;
  while ((match = re.exec(value))) {
    out += escapeHtml(value.slice(last, match.index));
    out += "<mark>" + escapeHtml(match[0]) + "</mark>";
    last = match.index + match[0].length;
    if (!match[0].length) re.lastIndex += 1;
  }
  return out + escapeHtml(value.slice(last));
}

function searchHitHtml(hit) {
  const active = state.file && state.file === hit.file;
  const label = hit.name || hit.title || "未命名会话";
  const hint = hit.match === "title" ? "标题匹配" : "对话匹配";
  return (
    '<div class="session-wrap search-hit' + (hit.archived ? " archived" : "") + (active ? " current" : "") + '">' +
    '<button class="session-item' + (active ? " active" : "") + '" data-file="' + escapeHtml(hit.file) + '">' +
    '<span class="row"><span class="t">' + highlightSearchText(label, state.filter) + "</span>" +
    (hit.archived ? '<span class="hit-tag">已归档</span>' : "") +
    '<span class="hit-tag">' + hint + "</span></span>" +
    (hit.snippet ? '<span class="hit-snippet">' + highlightSearchText(hit.snippet, state.filter) + "</span>" : "") +
    "</button>" +
    '<button class="session-action more" type="button" data-menu-file="' + escapeHtml(hit.file) + '" title="会话操作" aria-label="会话操作">' +
    ICON("dots") +
    "</button>" +
    "</div>"
  );
}

function searchApiErrorMessage(status, errorText) {
  const detail = String(errorText || "").trim();
  if (status === 404) return "搜索接口不可用。需要先重启 easy-pi-webui 服务，再刷新页面。";
  if (!status) return detail || "搜索失败，请稍后重试";
  return "搜索失败（" + status + "）" + (detail ? "：" + detail : "");
}

function renderSessionSearch() {
  const search = state.search || {};
  let html = "";
  if (search.error) {
    html = '<div class="session-empty search-error">' + escapeHtml(search.error) + "</div>";
  } else if (search.loading && !search.results) {
    html = '<div class="session-empty">正在搜索对话…</div>';
  } else if (!search.results) {
    html = '<div class="session-empty">正在搜索对话…</div>';
  } else {
    const results = search.results || [];
    let meta = "已查看 " + (search.scanned || 0) + " / " + (search.total || 0) + " 个会话";
    if (results.length) meta = "找到 " + results.length + " 条 · " + meta;
    if (search.truncated) meta += "，还有会话没查完或结果已截断";
    html += '<div class="search-meta">' + escapeHtml(meta) + "</div>";
    if (!results.length && !search.loading) {
      html += '<div class="session-empty">没有找到包含这段文字的会话</div>';
    } else {
      for (const hit of results) html += searchHitHtml(hit);
    }
  }
  if (html === lastSessionsHtml) return;
  lastSessionsHtml = html;
  suppressListFade();
  el.sessionList.innerHTML = html;
}

function clearSessionSearch() {
  state.searchSeq += 1;
  if (state.searchTimer) {
    clearTimeout(state.searchTimer);
    state.searchTimer = 0;
  }
  if (state.searchAbort) {
    state.searchAbort.abort();
    state.searchAbort = null;
  }
  state.search = { query: "", results: null, scanned: 0, total: 0, truncated: false, loading: false, error: "" };
}

function syncSearchClear() {
  const hasValue = Boolean(el.search && el.search.value);
  const box = el.search && el.search.parentElement;
  if (box) box.classList.toggle("has-value", hasValue);
  if (el.searchClear) el.searchClear.hidden = !hasValue;
}

function scheduleSessionSearch(query) {
  const seq = ++state.searchSeq;
  if (state.searchTimer) clearTimeout(state.searchTimer);
  state.search.loading = true;
  state.search.error = "";
  state.searchTimer = setTimeout(() => {
    runSessionSearch(query, seq).catch((error) => {
      if (seq !== state.searchSeq) return;
      if (error && error.name === "AbortError") return;
      state.search.loading = false;
      state.search.results = null;
      state.search.error = error && error.searchMessage ? error.searchMessage : searchApiErrorMessage(0, error && error.message);
      toast(state.search.error, "error");
      renderSessions();
    });
  }, 280);
}

async function runSessionSearch(query, seq) {
  if (state.searchAbort) state.searchAbort.abort();
  const abort = new AbortController();
  state.searchAbort = abort;
  const response = await fetch("/api/sessions/search", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ q: query }),
    signal: abort.signal,
  });
  const data = await response.json().catch(() => ({}));
  if (seq !== state.searchSeq) return;
  if (!response.ok) {
    const err = new Error(data.error || "HTTP " + response.status);
    err.searchMessage = searchApiErrorMessage(response.status, data.error);
    throw err;
  }
  state.search = {
    query: data.query || query,
    results: data.results || [],
    scanned: data.scanned || 0,
    total: data.total || 0,
    truncated: Boolean(data.truncated),
    loading: false,
    error: "",
  };
  renderSessions();
}

function groupToggleHtml(label, count, open, attr) {
  return (
    '<button class="session-group-label session-group-toggle' + (open ? " open" : "") + '" type="button" ' + attr + ">" +
    "<span>" + escapeHtml(label) + "</span>" +
    '<span class="count">' + count + "</span>" +
    '<span class="chev">' + ICON("right") + "</span>" +
    "</button>"
  );
}

function renderSessions() {
  const query = state.filter.trim();
  if (query) {
    renderSessionSearch();
    return;
  }
  const list = sessionsForSidebar();

  if (!list.length) {
    const emptyHtml =
      '<div class="session-empty">' +
      (query ? "没有匹配的会话" : "还没有会话<br>发一条消息就会出现在这里") +
      "</div>";
    if (emptyHtml === lastSessionsHtml) return;
    lastSessionsHtml = emptyHtml;
    el.sessionList.innerHTML = emptyHtml;
    return;
  }

  const pinned = list.filter((session) => session.pinned && !session.archived);
  const active = list.filter((session) => !session.archived && !session.pinned);
  const archived = list.filter((session) => session.archived);

  let html = "";
  if (state.sessionLayout === "grouped") {
    if (pinned.length) {
      const open = state.pinnedOpen;
      html += groupToggleHtml("置顶", pinned.length, open, "data-toggle-pinned");
      if (open) {
        for (const session of pinned) html += sessionItemHtml(session);
      }
    }
    if (active.length) {
      const open = state.chatsOpen;
      html += groupToggleHtml("对话", active.length, open, "data-toggle-chats");
      if (open) {
        for (const session of active) html += sessionItemHtml(session);
      }
    }
  } else {
    // 平铺：置顶仍然排在最前，靠常显的图钉识别。
    for (const session of pinned) html += sessionItemHtml(session);
    for (const session of active) html += sessionItemHtml(session);
  }

  if (archived.length) {
    const open = state.archivedOpen || Boolean(query);
    html += groupToggleHtml("归档", archived.length, open, "data-toggle-archive");
    if (open) {
      for (const session of archived) html += sessionItemHtml(session);
    }
  }

  if (state.sessionsHasMore) {
    html +=
      '<button class="session-more" type="button" data-load-more>' +
      '<span>加载更早的会话</span>' +
      "</button>";
  }

  // 内容没变就别重建 DOM：重建会打断悬停状态，还会让图标/时间戳的切换重播一次。
  if (html === lastSessionsHtml) return;
  lastSessionsHtml = html;
  suppressListFade();
  el.sessionList.innerHTML = html;
}

// 刚重建完的几百毫秒内不播过渡：新节点要等下一帧才匹配 :hover，
// 那一下会从透明淡入，看起来就是图标在闪。
let suppressFadeTimer = 0;
function suppressListFade() {
  el.sessionList.classList.add("no-fade");
  clearTimeout(suppressFadeTimer);
  suppressFadeTimer = setTimeout(() => el.sessionList.classList.remove("no-fade"), 240);
}

function updateWorkspace() {
  if (!state.workspace) {
    el.workspaceName.textContent = "未选择工作目录";
    el.workspaceChip.title = "点击选择工作目录";
    return;
  }
  el.workspaceName.textContent = basename(state.workspace) || state.workspace;
  el.workspaceChip.title = "切换工作区 · " + state.workspace;
}

// 未选择工作区时：不建会话、不发消息，只留「选目录」这一条路。
function updateWorkspaceGate() {
  const heading = el.empty.querySelector("h1");
  if (heading) heading.textContent = state.needsWorkspace ? "请先选择工作目录" : "今天想做点什么？";
  el.suggestions.hidden = Boolean(state.needsWorkspace);
  el.emptyPickBtn.hidden = !state.needsWorkspace;
  updateSendState();
  setStatus(state.needsWorkspace ? "请先选择工作目录" : "已连接");
}

function dismissModal() {
  el.modalLayer.hidden = true;
  el.modalLayer.innerHTML = "";
  el.modalLayer.onclick = null;
}

const PICKER_LABEL = '<svg><use href="#i-folder"/></svg><span>选择工作区</span>';
const WORKSPACE_RECENT_KEY = "piwebui.workspaces";

/** 目录浏览器：支持局域网 / Tailscale / Linux 远程点选文件夹或手输路径。 */
function openWorkspaceBrowser(initialPath) {
  let currentPath = String(initialPath || state.workspace || "").trim();
  let includeHidden = false;
  let loadSeq = 0;
  let inputDirty = false;

  const modal = openModal({
    title: "选择工作目录",
    className: "modal-dir-browser",
    body:
      '<div class="dir-browser">' +
      '<div class="dir-bar">' +
      '<input class="field dir-path-input" id="dirPathInput" placeholder="/绝对/路径" autocomplete="off" spellcheck="false">' +
      '<button class="btn dir-go-btn" type="button" id="dirGoBtn">前往</button>' +
      "</div>" +
      '<div class="dir-nav" id="dirNav">' +
      '<button class="dir-nav-btn" type="button" id="dirUpBtn" disabled>上级</button>' +
      '<div class="dir-roots" id="dirRoots"></div>' +
      '<label class="dir-hidden-toggle"><input type="checkbox" id="dirShowHidden"><span id="dirHiddenLabel">隐藏目录</span></label>' +
      "</div>" +
      '<div class="dir-error" id="dirError" hidden></div>' +
      '<div class="dir-list" id="dirList" role="list"></div>' +
      '<div class="dir-note" id="dirNote" hidden></div>' +
      "</div>",
    actions: [
      { label: "取消" },
      {
        label: "选择当前目录",
        kind: "primary",
        onClick: (card) => {
          const typed = card.querySelector("#dirPathInput").value.trim();
          const target = typed || currentPath;
          if (!target) {
            toast("请先选择或输入目录路径", "error");
            return false;
          }
          switchToWorkspace(target);
          return false;
        },
      },
    ],
  });

  const input = modal.card.querySelector("#dirPathInput");
  const goBtn = modal.card.querySelector("#dirGoBtn");
  const upBtn = modal.card.querySelector("#dirUpBtn");
  const rootsBox = modal.card.querySelector("#dirRoots");
  const hiddenCheck = modal.card.querySelector("#dirShowHidden");
  const hiddenLabel = modal.card.querySelector("#dirHiddenLabel");
  const errorBox = modal.card.querySelector("#dirError");
  const listBox = modal.card.querySelector("#dirList");
  const noteBox = modal.card.querySelector("#dirNote");

  let parentPath = null;

  async function loadDir(targetPath, { forceSyncInput = true } = {}) {
    const seq = ++loadSeq;
    if (forceSyncInput) inputDirty = false;
    errorBox.hidden = true;
    errorBox.textContent = "";
    noteBox.hidden = true;
    listBox.innerHTML = '<div class="dir-empty">正在读取目录…</div>';

    const params = new URLSearchParams();
    if (targetPath) params.set("path", targetPath);
    if (includeHidden) params.set("hidden", "1");

    try {
      const data = await api("/api/workspace/list" + (params.toString() ? "?" + params.toString() : ""));
      if (seq !== loadSeq || !document.body.contains(modal.card)) return;
      currentPath = data.path || "";
      parentPath = data.parent || null;
      if (!inputDirty) input.value = currentPath;
      upBtn.disabled = !parentPath;
      hiddenLabel.textContent = data.hiddenCount ? "隐藏目录 (" + data.hiddenCount + ")" : "隐藏目录";

      rootsBox.innerHTML = (data.roots || [])
        .map(
          (root) =>
            '<button class="dir-nav-btn' +
            (root.path === currentPath ? " active" : "") +
            '" type="button" data-root-path="' +
            escapeHtml(root.path) +
            '">' +
            escapeHtml(root.label) +
            "</button>",
        )
        .join("");
      for (const btn of rootsBox.querySelectorAll("[data-root-path]")) {
        btn.addEventListener("click", () => void loadDir(btn.getAttribute("data-root-path")));
      }

      const entries = Array.isArray(data.entries) ? data.entries : [];
      if (!entries.length) {
        listBox.innerHTML = '<div class="dir-empty">此目录下没有子文件夹，可直接点击右下角「选择当前目录」</div>';
      } else {
        listBox.innerHTML = entries
          .map(
            (entry) =>
              '<button class="dir-entry' +
              (entry.hidden ? " is-hidden" : "") +
              '" type="button" role="listitem" data-dir-path="' +
              escapeHtml(entry.path) +
              '">' +
              '<span class="dir-entry-icon"><svg><use href="#i-folder"/></svg></span>' +
              '<span class="dir-entry-name">' +
              escapeHtml(entry.name) +
              "</span>" +
              '<span class="dir-entry-arrow"><svg><use href="#i-right"/></svg></span>' +
              "</button>",
          )
          .join("");
        for (const item of listBox.querySelectorAll("[data-dir-path]")) {
          item.addEventListener("click", () => void loadDir(item.getAttribute("data-dir-path")));
        }
      }

      if (data.truncated) {
        noteBox.textContent = "子目录较多，当前仅显示前 " + entries.length + " 项；可在上方直接输入完整路径跳转。";
        noteBox.hidden = false;
      }
    } catch (error) {
      if (seq !== loadSeq || !document.body.contains(modal.card)) return;
      errorBox.textContent = error.message || "无法读取该目录";
      errorBox.hidden = false;
      listBox.innerHTML = '<div class="dir-empty">请检查路径是否正确，或点击「主目录」重新浏览。</div>';
    }
  }

  input.addEventListener("input", () => {
    inputDirty = true;
  });
  goBtn.addEventListener("click", () => void loadDir(input.value.trim()));
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      void loadDir(input.value.trim());
    }
  });
  upBtn.addEventListener("click", () => {
    if (parentPath) void loadDir(parentPath);
  });
  hiddenCheck.addEventListener("change", () => {
    includeHidden = hiddenCheck.checked;
    void loadDir(currentPath, { forceSyncInput: false });
  });

  void loadDir(currentPath);
}

/** 首次/失效配置时的选目录弹窗：沿用现有 openModal + .field + /api/workspace。 */
function openWorkspacePicker() {
  if (!el.modalLayer.hidden) return;
  const recent = readRecentWorkspaces();
  const recentHtml = recent.length
    ? '<div class="ws-menu-label">最近使用</div><div class="ws-menu-list">' +
      recent
        .map(
          (item) =>
            '<button class="recent-item" type="button" data-pick-recent="' + escapeHtml(item) + '">' +
            '<span class="recent-name">' + escapeHtml(basename(item) || item) + "</span>" +
            '<span class="recent-path">' + escapeHtml(item) + "</span>" +
            "</button>",
        )
        .join("") +
      "</div>"
    : "";
  const hint = state.workspaceError
    ? '<div class="ws-menu-hint">启动提示：' + escapeHtml(state.workspaceError) + "</div>"
    : '<div class="ws-menu-hint">首次使用 Easy-Pi WebUI。选一个目录作为工作区，选择会保存在服务端配置中，以后自动记住。</div>';
  const nativePick = canUseNativeWorkspacePick();
  const pickButtonId = nativePick ? "workspacePickInModal" : "workspaceBrowseInModal";

  const modal = openModal({
    title: "选择工作目录",
    body:
      hint +
      '<input class="field" id="workspacePath" placeholder="/绝对/路径" autocomplete="off">' +
      '<div style="margin-top:10px"><button class="picker-btn" type="button" id="' + pickButtonId + '">' +
      PICKER_LABEL +
      "</button></div>" +
      recentHtml,
    actions: [
      { label: "取消" },
      {
        label: "使用这个目录",
        kind: "primary",
        onClick: (card) => {
          const path = card.querySelector("#workspacePath").value.trim();
          if (!path) {
            toast("请输入目录路径", "error");
            return false;
          }
          switchToWorkspace(path);
          return false;
        },
      },
    ],
  });

  const input = modal.card.querySelector("#workspacePath");
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      modal.card.querySelector(".btn.primary").click();
    }
  });
  const pick = modal.card.querySelector("#workspacePickInModal");
  if (pick) {
    pick.addEventListener("click", async () => {
      const label = pick.innerHTML;
      pick.disabled = true;
      try {
        const data = await api("/api/workspace/pick", {});
        if (data.cancelled || !data.path) return;
        input.value = data.path;
        switchToWorkspace(data.path);
      } catch (error) {
        toast(error.message, "error");
      } finally {
        if (document.body.contains(pick)) {
          pick.disabled = false;
          pick.innerHTML = label;
        }
      }
    });
  }
  const browse = modal.card.querySelector("#workspaceBrowseInModal");
  if (browse) {
    browse.addEventListener("click", () => {
      const start = input.value.trim();
      modal.close();
      openWorkspaceBrowser(start);
    });
  }
  for (const row of modal.card.querySelectorAll("[data-pick-recent]")) {
    row.addEventListener("click", () => switchToWorkspace(row.getAttribute("data-pick-recent")));
  }
  input.focus();
}

function readRecentWorkspaces() {
  try {
    const raw = JSON.parse(localStorage.getItem(WORKSPACE_RECENT_KEY) || "[]");
    return Array.isArray(raw) ? raw.filter((item) => typeof item === "string").slice(0, 8) : [];
  } catch {
    return [];
  }
}

function rememberWorkspace(path) {
  const list = [path, ...readRecentWorkspaces().filter((item) => item !== path)].slice(0, 8);
  try {
    localStorage.setItem(WORKSPACE_RECENT_KEY, JSON.stringify(list));
  } catch {
    /* ignore */
  }
}

function forgetWorkspace(path) {
  const list = readRecentWorkspaces().filter((item) => item !== path);
  try {
    localStorage.setItem(WORKSPACE_RECENT_KEY, JSON.stringify(list));
  } catch {
    /* ignore */
  }
}

function openWorkspaceMenu() {
  const current = state.workspace || "";
  const recent = readRecentWorkspaces().filter((item) => item !== current);
  const recentHtml = recent.length
    ? '<div class="ws-menu-label">最近使用</div><div class="ws-menu-list">' +
      recent
        .map(
          (item) =>
            '<div class="recent-row">' +
            '<button class="recent-item" type="button" data-recent="' + escapeHtml(item) + '">' +
            '<span class="recent-name">' + escapeHtml(basename(item) || item) + "</span>" +
            '<span class="recent-path">' + escapeHtml(item) + "</span>" +
            "</button>" +
            '<button class="recent-remove" type="button" data-remove-recent="' + escapeHtml(item) + '" title="从最近使用中移除" aria-label="从最近使用中移除">' +
            ICON("x") +
            "</button>" +
            "</div>",
        )
        .join("") +
      "</div>"
    : '<div class="ws-menu-empty">还没有其他目录</div>';
  const nativePick = canUseNativeWorkspacePick();
  const actionButton = nativePick
    ? '<button class="picker-btn" type="button" id="workspacePick">' + PICKER_LABEL + "</button>"
    : '<button class="picker-btn" type="button" id="workspaceBrowse">' + PICKER_LABEL + "</button>";
  const html =
    '<div class="ws-menu-head">' +
    '<div class="ws-menu-name">' + escapeHtml(basename(current) || current) + "</div>" +
    '<div class="ws-menu-path" title="' + escapeHtml(current) + '">' + escapeHtml(current) + "</div>" +
    "</div>" +
    actionButton +
    '<div class="ws-menu-hint">' +
    (state.streaming ? "当前会话会在后台继续，不会中断。" : "旧目录的会话不会丢。") +
    "</div>" +
    recentHtml;

  openMenu(el.workspaceChip, [], {
    html,
    align: "left",
    preferUp: true,
    className: "workspace-menu",
    matchAnchorWidth: true,
  });

  const pick = el.menuLayer.querySelector("#workspacePick");
  if (pick) pick.addEventListener("click", () => pickWorkspace(pick));
  const browse = el.menuLayer.querySelector("#workspaceBrowse");
  if (browse) {
    browse.addEventListener("click", () => {
      closeMenu();
      openWorkspaceBrowser(state.workspace);
    });
  }
  for (const row of el.menuLayer.querySelectorAll("[data-recent]")) {
    row.addEventListener("click", () => switchToWorkspace(row.getAttribute("data-recent")));
  }
  for (const button of el.menuLayer.querySelectorAll("[data-remove-recent]")) {
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      forgetWorkspace(button.getAttribute("data-remove-recent"));
      openWorkspaceMenu();
    });
  }
}

async function pickWorkspace(button) {
  if (state.switching) return;
  const label = button.innerHTML;
  button.disabled = true;
  button.textContent = "正在打开…";
  try {
    const data = await api("/api/workspace/pick", {});
    if (data.cancelled || !data.path) {
      toast("已取消选择");
      return;
    }
    await switchToWorkspace(data.path);
  } catch (error) {
    toast(error.message, "error");
  } finally {
    if (document.body.contains(button)) {
      button.disabled = false;
      button.innerHTML = label;
    }
  }
}

async function switchToWorkspace(path) {
  if (!path || state.switching) return;
  if (!state.needsWorkspace && path === state.workspace) {
    toast("当前已经是这个目录");
    closeMenu();
    dismissModal();
    return;
  }
  state.switching = true;
  try {
    const data = await api("/api/workspace", { path });
    if (!state.needsWorkspace && data.workspace === state.workspace) {
      toast("当前已经是这个目录");
      closeMenu();
      dismissModal();
      return;
    }
    rememberWorkspace(data.workspace);
    closeMenu();
    state.needsWorkspace = false;
    state.workspaceError = "";
    dismissModal();
    await resetToWorkspace(data);
    if (!data.saved) {
      toast(
        "目录已切换，但没能保存到本机配置：" +
          (data.saveError || "未知原因") +
          "；重启后需要重新选择",
        "error",
      );
    } else {
      toast("已切换到 " + (basename(data.workspace) || data.workspace));
    }
  } catch (error) {
    toast("切换失败：" + error.message, "error");
  } finally {
    state.switching = false;
  }
}

async function resetToWorkspace(data) {
  if (state.es) {
    state.es.close();
    state.es = null;
  }
  state.key = null;
  state.file = null;
  state.workspace = data.workspace || state.workspace;
  state.piVersion = data.piVersion || state.piVersion;
  // 常用任务按工作区分开存，换目录后重新拉一份。
  loadTemplates();
  state.messages = [];
  state.models = [];
  state.commands = [];
  state.thinkingLevels = ["off"];
  state.model = null;
  state.thinkingLevel = "off";
  state.sessionName = "";
  state.sessionNames.clear();
  // 切换工作区后，丢弃切换前发出、还没回来的列表响应。
  state.sessionsAppliedSeq = nextSessionsSeq();
  state.stats = {};
  state.streaming = false;
  clearQueued();
  for (const item of state.attachments) {
    if (item && item.abort) item.abort.abort();
  }
  state.attachments = [];
  state.live = null;
  stopLiveRate();
  state.turnRate = null;
  state.turnStartedAt = 0;
  state.turnTokens = 0;
  state.turnEstTokens = 0;
  clearOptimistic();
  state.toolResults.clear();
  state.toolLive.clear();
  state.toolOpen.clear();

  state.sessions = applySessionList(data.sessions || []);
  state.sessionsLimit = 80;
  state.sessionsHasMore = Boolean(data.hasMore);
  state.task = createTaskState();
  state.turnFiles = new Map();
  state.turnSummary = null;
  state.turnSummaryOpen = false;
  state.filter = "";
  if (el.search) el.search.value = "";
  syncSearchClear();
  clearSessionSearch();
  renderAttachments();
  renderThread();
  renderSessions();
  updateWorkspace();
  updateWorkspaceGate();
  updateChips();
  updateStats();
  updateSendState();
  updateWorking();
  updateHeader();

  try {
    await newSession();
  } catch (error) {
    toast("已切换目录，但新建会话失败：" + error.message, "error");
  }
}

/* ------------------------------------------------------------------ */
/* header + composer chips                                             */
/* ------------------------------------------------------------------ */

function updateHeader() {
  const title = sessionTitle();
  el.title.textContent = title;
  if (el.brandVersion) el.brandVersion.textContent = ("Pi " + state.piVersion).trim();
  document.title = title + " · Easy-Pi WebUI";
}

function updateChips() {
  const modelName = state.model ? state.model.name || state.model.id : "模型";
  el.modelChipIcon.innerHTML = modelIconHtml(modelIcon(state.model)) || ICON("spark");
  el.modelChipText.textContent = modelName;
  el.modelChip.title = state.model ? modelName + " · 点击切换模型" : "选择模型";
  el.thinkChipText.textContent = "思考 " + (state.thinkingLevel || "off");
  el.thinkChip.hidden = !state.model || !state.model.reasoning;
  updateHeader();
}

/* 上下文超过 80% 时在输入框上方软提醒一次；这次会话点过「暂不提醒」就不再出现。
   压缩中、压缩后（占比变成 null）或切到别的会话时都自动隐藏。 */
function updateCtxWarning() {
  const bar = el.ctxWarnBar;
  if (!bar) return;
  const percent = Number(state.ctxPercent);
  if (!Number.isFinite(percent) || percent < 80) state.ctxWarnDismissedFor = "";
  const dismissed = Boolean(state.key) && state.ctxWarnDismissedFor === state.key;
  const visible = Number.isFinite(percent) && percent >= 80 && !state.compacting && !dismissed;
  bar.hidden = !visible;
  if (visible && el.ctxWarnPercent) el.ctxWarnPercent.textContent = Math.round(percent) + "%";
  syncQueueOffset();
}

function updateStats() {
  updateTokenChip();
  const usage = state.stats && state.stats.contextUsage;
  if (!usage || !usage.contextWindow) {
    state.ctxPercent = null;
    updateCtxWarning();
    el.ctxChip.hidden = true;
    return;
  }
  const circumference = 2 * Math.PI * 6;
  // 压缩后 pi 在下一轮回复前报告不出占比（percent 为 null）：
  // 圆环保留但置灰、弧清空，避免看起来「直接消失」。
  if (usage.percent === null || usage.percent === undefined) {
    state.ctxPercent = null;
    updateCtxWarning();
    el.ctxChip.classList.add("ctx-pending");
    el.ctxChip.hidden = false;
    el.ctxText.textContent = "—";
    el.ctxArc.style.strokeDasharray = circumference.toFixed(2);
    el.ctxArc.style.strokeDashoffset = circumference.toFixed(2);
    el.ctxChip.title = "上下文已压缩，等下一轮回复后重新统计";
    return;
  }
  el.ctxChip.classList.remove("ctx-pending");
  const percent = Math.max(0, Math.min(100, Number(usage.percent) || 0));
  state.ctxPercent = percent;
  updateCtxWarning();
  const label = Math.round(percent) + "%";
  // 圆环按真实占比走：之前用平方根放大，30% 会画成一半，对不上数字
  const fraction = percent / 100;
  el.ctxChip.hidden = false;
  el.ctxText.textContent = label;
  el.ctxArc.style.strokeDasharray = circumference.toFixed(2);
  el.ctxArc.style.strokeDashoffset = (circumference * (1 - fraction)).toFixed(2);
  el.ctxChip.title =
    "上下文 " + label + " · " + fmtTokens(usage.tokens) + " / " + fmtTokens(usage.contextWindow) +
    " · 累计 " + fmtTokens(state.stats.tokens ? state.stats.tokens.total : 0) + " tokens";
}

// 缓存命中率：做成输入框里的一颗胶囊，点开看 Token 用量明细。
function tokenUsage() {
  const tokens = (state.stats && state.stats.tokens) || {};
  const total = Number(tokens.total) || 0;
  const fresh = Number(tokens.input) || 0;
  const cached = Number(tokens.cacheRead) || 0;
  const output = Number(tokens.output) || 0;
  // 命中率 = 缓存读取 / 全部输入（未缓存输入 + 缓存读取）
  const hit = fresh + cached > 0 ? (cached / (fresh + cached)) * 100 : 0;
  // 保留一位小数：99.93% 直接取整会显示成 100%，看起来像算错了
  const hitLabel = (Math.round(hit * 10) / 10).toFixed(1).replace(/\.0$/, "") + "%";
  return { total, fresh, cached, output, hitLabel };
}

function updateTokenChip() {
  if (!el.tokChip) return;
  const usage = tokenUsage();
  if (!usage.total) {
    el.tokChip.hidden = true;
    return;
  }
  el.tokChip.hidden = false;
  el.tokChipText.textContent = "缓存 " + usage.hitLabel;
  el.tokChip.title = "Token 用量 · 缓存命中 " + usage.hitLabel;
}

function openTokenMenu(anchor) {
  const usage = tokenUsage();
  openMenu(
    anchor,
    [
      { label: "缓存情况", labelOnly: true },
      { info: ["Token 用量", fmtExact(usage.total)] },
      { info: ["未缓存输入", fmtExact(usage.fresh)] },
      { info: ["输出", fmtExact(usage.output)] },
      { info: ["缓存读取", fmtExact(usage.cached)] },
      { info: ["缓存命中", usage.hitLabel] },
    ],
    { align: "left", preferUp: true },
  );
}

function setHidden(node, hidden) {
  if (!node) return;
  if (hidden) node.setAttribute("hidden", "");
  else node.removeAttribute("hidden");
}

function updateSendState() {
  if (state.needsWorkspace) {
    el.input.disabled = true;
    el.input.placeholder = "请先选择工作目录";
    el.sendBtn.disabled = true;
    el.sendBtn.classList.remove("is-stop");
    setHidden(el.sendBtn.querySelector(".send-icon"), false);
    setHidden(el.sendBtn.querySelector(".stop-icon"), true);
    el.sendBtn.title = "请先选择工作目录";
    el.hintText.textContent = "请先选择工作目录";
    return;
  }
  el.input.disabled = false;
  el.input.placeholder = "给 pi 发消息，输入 / 查看命令";
  const hasText = el.input.value.trim().length > 0 || state.attachments.length > 0;
  // 运行中且输入框有内容时，主按钮默认「排队到下一轮」；没内容时才变成停止。
  const stop = state.streaming && !hasText;
  el.sendBtn.classList.toggle("is-stop", stop);
  el.sendBtn.disabled = !state.streaming && !hasText;
  setHidden(el.sendBtn.querySelector(".send-icon"), stop);
  setHidden(el.sendBtn.querySelector(".stop-icon"), !stop);
  el.sendBtn.title = stop
    ? "停止（Esc）"
    : state.streaming
      ? "发送并排队到下一轮（Enter）"
      : hasText
        ? "发送"
        : "输入内容后发送";
  el.hintText.textContent = state.streaming
    ? hasText
      ? "Enter 排队到下一轮 · 排队项可插入当前任务 · Esc 停止"
      : "Enter 排队到下一轮 · Esc 停止"
    : "Enter 发送 · Shift + Enter 换行";
}

function setStatus(text) {
  el.statusHint.textContent = text || "";
}

function dispatchTask(event) {
  state.task = reduceTaskState(state.task, event);
}

function syncConnectionHint(extra) {
  if (state.needsWorkspace) {
    setStatus("请先选择工作目录");
    return;
  }
  const text = connectionLabel(state.task, { needsWorkspace: false, bootError: extra === "后端未连接" });
  if (state.task.connection !== "open") {
    setStatus(text || extra || "");
    return;
  }
  setStatus(extra || text || "已连接");
}

function syncTurnFilesFromTask() {
  const files = (state.task && state.task.turnFiles) || [];
  if (!files.length) return;
  for (const file of files) {
    if (!state.turnFiles.has(file)) state.turnFiles.set(file, "write");
  }
  if (!state.streaming) state.turnSummary = buildTurnSummary();
}

/* ------------------------------------------------------------------ */
/* thread rendering                                                    */
/* ------------------------------------------------------------------ */

function scrollNearBottom() {
  const thread = el.thread;
  return thread.scrollHeight - thread.scrollTop - thread.clientHeight < 160;
}

function scrollBottom(force) {
  if (!force && !scrollNearBottom()) return;
  requestAnimationFrame(() => {
    el.thread.scrollTop = el.thread.scrollHeight;
  });
}

function indexToolResults() {
  state.toolResults.clear();
  for (const message of state.messages) {
    if (message.role === "toolResult" && message.toolCallId) {
      state.toolResults.set(message.toolCallId, {
        content: message.content,
        isError: message.isError,
        durationMs: message.durationMs,
        done: true,
      });
    }
  }
}

function thinkHtml(text, live) {
  const value = String(text || "");
  return (
    '<details class="think' + (live ? " is-live" : "") + '"' + (state.openThink ? " open" : "") + ">" +
    '<summary>' + ICON("spark") +
    '<span class="think-label">' + (live ? "正在思考" : "思考过程") + "</span>" +
    '<span class="think-meta">' + fmtTokens(value.length) + " 字</span>" +
    '<span class="chev">' + ICON("right") + "</span>" +
    "</summary><div class=\"think-body\">" + escapeHtml(value) + "</div></details>"
  );
}

function resultOutput(result) {
  if (!result) return "";
  const content = result.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((block) => {
        if (!block) return "";
        if (block.type === "text") return block.text || "";
        if (block.type === "image") return "[图片]";
        return "";
      })
      .filter(Boolean)
      .join("\n");
  }
  return "";
}

// 工具结果里的图片块只认 data / mimeType 两个字段：白名单图片类型、base64 字符集、
// 单张体积和总张数都设上限，任何一项不合规就整块跳过，文字部分仍退回 resultOutput 的 "[图片]"。
const TOOL_IMAGE_LIMIT = 4;
const TOOL_IMAGE_MAX_CHARS = 8 * 1024 * 1024;
const TOOL_IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp", "image/bmp"];
const TOOL_IMAGE_BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

function toolImages(result) {
  const content = result && result.content;
  if (!Array.isArray(content)) return [];
  const images = [];
  for (const block of content) {
    if (!block || block.type !== "image") continue;
    const data = typeof block.data === "string" ? block.data : "";
    const mimeType = typeof block.mimeType === "string" ? block.mimeType.trim().toLowerCase() : "";
    if (!TOOL_IMAGE_TYPES.includes(mimeType)) continue;
    if (!data || data.length > TOOL_IMAGE_MAX_CHARS || !TOOL_IMAGE_BASE64_RE.test(data)) continue;
    images.push({ data, mimeType });
    if (images.length >= TOOL_IMAGE_LIMIT) break;
  }
  return images;
}

function imagesHtml(images) {
  if (!images || !images.length) return "";
  let html = '<div class="tool-images">';
  for (const image of images) {
    html +=
      '<img src="data:' + escapeHtml(image.mimeType) + ";base64," + escapeHtml(image.data) +
      '" alt="工具返回的图片" loading="lazy" decoding="async">';
  }
  return html + "</div>";
}

function toolImagesHtml(result) {
  return imagesHtml(toolImages(result));
}

// 已并进工具卡片的图片，也直接放到本轮最后一条有正文的助手消息里。
// 这样生成的图在回复中就能看到，不用展开折叠的过程卡片。
function collectTurnImages(turn) {
  const callIds = new Set();
  for (const part of turn.parts) {
    const message = part.message;
    if (!message || message.role !== "assistant") continue;
    for (const block of contentBlocks(message)) {
      if (block && block.type === "toolCall" && block.id) callIds.add(block.id);
    }
  }
  const images = [];
  for (const part of turn.parts) {
    const message = part.message;
    if (!message || message.role !== "toolResult") continue;
    if (!message.toolCallId || !callIds.has(message.toolCallId)) continue;
    for (const image of toolImages({ content: message.content })) {
      images.push(image);
      if (images.length >= TOOL_IMAGE_LIMIT) return images;
    }
  }
  return images;
}

function toolMeta(call) {
  const name = String(call.name || "tool");
  const args = call.arguments || {};
  if (name === "bash") return { icon: "terminal", title: "运行命令", arg: String(args.command || "") };
  if (name === "read") return { icon: "file", title: "读取文件", arg: shortenPath(args.path) };
  if (name === "edit") return { icon: "edit", title: "编辑文件", arg: shortenPath(args.path) };
  if (name === "write") return { icon: "file", title: "写入文件", arg: shortenPath(args.path) };
  if (name === "codemode") return { icon: "code", title: "运行脚本", arg: "" };
  if (name.startsWith("mcp__")) return { icon: "globe", title: name.replace(/^mcp__/, ""), arg: "" };
  return { icon: "bolt", title: name, arg: "" };
}

// 卡片一律默认折叠，只留一行简略动态（标题 + 参数 + 状态）；是否展开只由用户点击决定。
function isToolOpen(call) {
  return state.toolOpen.get(call.id) || false;
}

function diffHtml(args) {
  const edits = Array.isArray(args.edits) ? args.edits : [];
  if (!edits.length) return "";
  let lines = 0;
  let html = '<div class="diff">';
  for (const edit of edits) {
    if (lines > 160) {
      html += '<div class="diff-line ctx">…（差异过长，已截断）</div>';
      break;
    }
    const oldLines = String(edit.oldText || "").split("\n");
    const newLines = String(edit.newText || "").split("\n");
    for (const line of oldLines) {
      html += '<div class="diff-line del">- ' + escapeHtml(line) + "</div>";
      lines += 1;
    }
    for (const line of newLines) {
      html += '<div class="diff-line add">+ ' + escapeHtml(line) + "</div>";
      lines += 1;
    }
  }
  return html + "</div>";
}

function toolBodyHtml(call, result) {
  const args = call.arguments || {};
  const output = resultOutput(result);
  const images = toolImagesHtml(result);
  const running = !result || result.partial;
  if (call.name === "bash") {
    const body = output || (running ? "正在运行…" : "（没有输出）");
    return (
      '<div class="tool-cmd">' + escapeHtml(args.command || "") + "</div>" +
      '<pre class="term' + (result && result.isError ? " is-error" : "") + '">' + escapeHtml(truncate(body, 14000)) + "</pre>" + images
    );
  }
  if (call.name === "edit") {
    const diff = diffHtml(args);
    if (diff) return '<div class="diff-file">' + escapeHtml(args.path || "") + "</div>" + diff + images;
    return '<pre class="term">' + escapeHtml(truncate(output || JSON.stringify(args, null, 2), 14000)) + "</pre>" + images;
  }
  if (call.name === "write") {
    const content = String(args.content || "");
    return (
      '<div class="diff-file">' + escapeHtml(args.path || "") + "</div>" +
      '<pre class="term">' + escapeHtml(truncate(content || output, 14000)) + "</pre>" + images
    );
  }
  if (call.name === "read") {
    return (
      '<div class="diff-file">' + escapeHtml(args.path || "") + "</div>" +
      '<pre class="term">' + escapeHtml(truncate(output || "读取中…", 14000)) + "</pre>" + images
    );
  }
  const body = output || (running ? "运行中…" : "（没有输出）");
  return '<pre class="term' + (result && result.isError ? " is-error" : "") + '">' + escapeHtml(truncate(body, 14000)) + "</pre>" + images;
}

function toolCardHtml(call, result) {
  const meta = toolMeta(call);
  const pending = !result || result.partial;
  // 没有结果又已经不在流式里，说明这一条是被中止/中断的，不要再转圈。
  const running = pending && state.streaming;
  const stopped = pending && !state.streaming;
  const error = Boolean(result && result.isError);
  const open = isToolOpen(call, result);
  const duration = result && result.durationMs ? fmtDuration(result.durationMs) : "";
  const status = running
    ? '<span class="spin"></span>'
    : stopped
      ? '<span class="stopped">' + ICON("stop") + "已停止</span>"
      : (error ? '<span class="err">' + ICON("alert") + "</span>" : '<span class="ok">' + ICON("check") + "</span>") +
        (duration ? "<span>" + duration + "</span>" : "");
  return (
    '<div class="tool' + (error ? " is-error" : "") + (open ? " open" : "") + '" data-tool-id="' + escapeHtml(call.id || "") + '">' +
    '<button class="tool-head" type="button" data-tool-toggle>' +
    '<span class="tool-ico">' + ICON(meta.icon) + "</span>" +
    '<span class="tool-title">' + escapeHtml(meta.title) + "</span>" +
    '<span class="tool-arg">' + escapeHtml(meta.arg || "") + "</span>" +
    '<span class="tool-status">' + status + "</span>" +
    '<span class="chev">' + ICON("right") + "</span>" +
    "</button>" +
    '<div class="tool-body"' + (open ? "" : " hidden") + ">" + toolBodyHtml(call, result) + "</div>" +
    "</div>"
  );
}

function contentBlocks(message) {
  if (typeof message.content === "string") return [{ type: "text", text: message.content }];
  return Array.isArray(message.content) ? message.content : [];
}

/* ------------------------- 轮次（turn）模型 ------------------------ */

// 一轮 = 一条用户消息之后、下一条用户消息之前的全部内容。
// 过程组的边界只看「连续」，不看消息：同一轮里跨消息相邻的思考/工具也合成一条。
function buildTurns(messages) {
  const turns = [];
  let current = null;
  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index];
    if (!message || message.role === "system") continue;
    if (message.role === "user") {
      current = { index: turns.length, user: { message, index }, parts: [] };
      turns.push(current);
      continue;
    }
    if (!current) {
      current = { index: turns.length, user: null, parts: [] };
      turns.push(current);
    }
    current.parts.push({ message, index });
  }
  return turns;
}

// 工具结果已经并进调用卡片里，只有找不到对应调用的孤儿结果才单独成节点。
function collectToolCallIds(extraBlocks) {
  const ids = new Set();
  const add = (blocks) => {
    for (const block of blocks || []) {
      if (block && block.type === "toolCall" && block.id) ids.add(block.id);
    }
  };
  for (const message of state.messages) {
    if (message && message.role === "assistant") add(contentBlocks(message));
  }
  add(extraBlocks);
  return ids;
}

// 把一轮切成可见单元：正文（text）、过程组（proc）、单独成节点的其他内容（other）。
// 正文永远单独一段，不会被吞进过程组。
// 组键 = 轮序号 + 组序号：消息只会往后追加，所以键在流式、重连、重绘之间都稳定。
function turnSegments(turn, liveBlocks) {
  const segments = [];
  let run = null;
  let ordinal = 0;
  const toolCallIds = collectToolCallIds(liveBlocks);

  const addBlocks = (blocks, live) => {
    for (const block of blocks || []) {
      if (!block) continue;
      if (block.type === "thinking" || block.type === "toolCall") {
        // 空的思考块静态渲染时本来就不显示，跳过；组序号已经先占好，不会错位。
        if (block.type === "thinking" && !live && !String(block.thinking || block.text || "").trim()) continue;
        if (!run) {
          run = { type: "proc", key: "t" + turn.index + ":g" + ordinal, ordinal, members: [] };
          ordinal += 1;
          segments.push(run);
        }
        run.members.push({ block, live });
        continue;
      }
      if (block.type !== "text") continue;
      run = null;
      segments.push({ type: "text", block, live });
    }
  };

  for (const part of turn.parts) {
    const message = part.message;
    if (message.role === "assistant") {
      addBlocks(contentBlocks(message), false);
      continue;
    }
    if (message.role === "toolResult") {
      if (message.toolCallId && toolCallIds.has(message.toolCallId)) continue;
      run = null;
      segments.push({ type: "other", message, index: part.index });
      continue;
    }
    if (message.role === "custom" || message.role === "developer") {
      run = null;
      segments.push({ type: "other", message, index: part.index });
    }
  }
  if (liveBlocks && liveBlocks.length) addBlocks(liveBlocks, true);
  return segments.filter((segment) => segment.type !== "proc" || segment.members.length);
}

// 汇总只讲真实数据：步骤总数、真实完成进度、真实失败数；不编比例。
// options.active：这一组是当前仍在进行的那一轮的最后一组，整段过程还没结束。
// 组里最后一条工具刚出结果、下一条还没到时，不能因为「子项都完成了」就显示已完成。
function procStats(members, options = {}) {
  const processRunning = Boolean(options.active);
  let tools = 0;
  let done = 0;
  let failed = 0;
  let aborted = 0;
  let running = 0;
  for (const member of members) {
    if (member.block.type !== "toolCall") continue;
    const id = member.block.id;
    tools += 1;
    const result = state.toolResults.get(id) || state.toolLive.get(id);
    if (!result || result.partial) {
      // 流式中就是真的在跑；已经不在流式还没结果，那就是被中止的。
      if (state.streaming) running += 1;
      else aborted += 1;
      continue;
    }
    if (result.isError) failed += 1;
    done += 1;
  }
  // 最后一项还是流式中的思考块，说明它正在写，不能当已完成。
  const tail = members[members.length - 1];
  const thinkingLive = Boolean(tail && tail.live && tail.block.type === "thinking");

  let icon;
  let stateText;
  let tone;
  if (failed) {
    // 失败优先：只要没有子项在跑，就把真实的错误图标亮出来，别被转圈盖住。
    icon = running || thinkingLive ? '<span class="spin"></span>' : ICON("alert");
    stateText = failed + " 个失败" + (running && tools ? " · " + done + "/" + tools : "");
    tone = "err";
  } else if (processRunning || running || thinkingLive) {
    icon = '<span class="spin"></span>';
    stateText = tools ? "进行中 " + done + "/" + tools : "思考中";
    tone = "run";
  } else if (aborted) {
    icon = ICON("stop");
    stateText = "已停止";
    tone = "stop";
  } else {
    icon = ICON("check");
    stateText = "已完成";
    tone = "ok";
  }
  return { title: members.length + " 个步骤", stateText, icon, tone };
}

// 流式里的工具调用只有 argsJson，得先解析成 arguments 才能渲染参数。
function procMemberHtml(member) {
  const block = member.block;
  if (member.live && block.type === "toolCall") {
    const call = { id: block.id, name: block.name, arguments: parseArgs(block) };
    return toolCardHtml(call, state.toolResults.get(block.id) || state.toolLive.get(block.id));
  }
  return blockHtml(block, member.live);
}

// 折叠时只渲染组头，展开时才渲染里面的卡片：长任务不会因为重绘而变卡。
function procHtml(segment, options = {}) {
  const open = state.procOpen.get(segment.key) || false;
  const stats = procStats(segment.members, { active: options.active });
  const body = open ? segment.members.map(procMemberHtml).join("") : "";
  return (
    '<div class="proc' + (open ? " open" : "") + '" data-proc-key="' + escapeHtml(segment.key) + '">' +
    '<button class="proc-head" type="button" data-proc-toggle aria-expanded="' + (open ? "true" : "false") + '">' +
    '<span class="proc-ico ' + stats.tone + '">' + stats.icon + "</span>" +
    '<span class="proc-title">' + escapeHtml(stats.title) + "</span>" +
    '<span class="proc-state ' + stats.tone + '">' + escapeHtml(stats.stateText) + "</span>" +
    '<span class="chev">' + ICON("right") + "</span>" +
    "</button>" +
    '<div class="proc-body"' + (open ? "" : " hidden") + ">" + body + "</div>" +
    "</div>"
  );
}

function segmentsHtml(segments, options = {}) {
  let html = "";
  segments.forEach((segment, position) => {
    if (segment.type === "proc") {
      html += procHtml(segment, { active: segment.key === options.activeProc });
      return;
    }
    if (segment.type !== "text") return;
    const caret = Boolean(options.caret) && position === segments.length - 1;
    html += blockHtml(segment.block, segment.live, caret);
  });
  return html;
}

function otherHtml(segment) {
  const message = segment.message;
  if (message.role === "toolResult") {
    const call = {
      id: message.toolCallId || "orphan-" + segment.index,
      name: message.toolName || "tool",
      arguments: {},
    };
    return toolCardHtml(call, { content: message.content, isError: message.isError, durationMs: message.durationMs });
  }
  return '<div class="markdown">' + renderMarkdown(textOf(message)) + "</div>";
}

// 由组键反查这一段内容（展开时要按需填充卡片）。
function findProcSegment(key) {
  const match = /^t(\d+):g(\d+)$/.exec(String(key || ""));
  if (!match) return null;
  const turns = buildTurns(state.messages);
  const index = Number(match[1]);
  const turn = turns[index];
  if (!turn) return null;
  const liveBlocks = state.live && index === turns.length - 1 ? state.live.blocks : null;
  const segments = turnSegments(turn, liveBlocks);
  return segments.find((segment) => segment.type === "proc" && segment.ordinal === Number(match[2])) || null;
}

function blockHtml(block, live, caret) {
  if (!block) return "";
  if (block.type === "text") {
    if (!live && !String(block.text || "").trim()) return "";
    return '<div class="markdown' + (caret ? " is-streaming" : "") + '">' + renderMarkdown(block.text || "") + "</div>";
  }
  if (block.type === "thinking") {
    const text = block.thinking || block.text || "";
    if (!live && !String(text).trim()) return "";
    return thinkHtml(text, live);
  }
  if (block.type === "toolCall") {
    const result = state.toolResults.get(block.id) || state.toolLive.get(block.id);
    return toolCardHtml(block, result);
  }
  return "";
}

/* ------------------------------------------------------------------ */
/* fork：编辑 / 重新生成（阶段 B）                                      */
/* ------------------------------------------------------------------ */

// UI 只显示当前分支的用户消息，get_fork_messages 也是当前分支：
// 数量一致时按顺序一一对应，不一致时按文字前缀匹配，匹配不到就没有编辑按钮。
function forkEntryMap() {
  const map = new Map();
  const users = state.messages.filter((message) => message && message.role === "user");
  const forks = state.forkMessages || [];
  if (!forks.length) return map;
  if (users.length === forks.length) {
    users.forEach((message, i) => map.set(message, forks[i].entryId));
    return map;
  }
  for (const message of users) {
    const text = textOf(message).trim();
    if (!text) continue;
    const hit = forks.find((fork) => {
      const target = String(fork.text || "").trim();
      return target && (target.startsWith(text.slice(0, 24)) || text.startsWith(target.slice(0, 24)));
    });
    if (hit) map.set(message, hit.entryId);
  }
  return map;
}

function isTurnLocked() {
  if (state.streaming || state.forkBusy || state.compacting) return true;
  const phase = state.task && state.task.phase;
  return phase === PHASE.WAITING || phase === PHASE.THINKING || phase === PHASE.WRITING || phase === PHASE.TOOL || phase === PHASE.RETRYING || phase === PHASE.WORKING;
}

function turnLockTitle(fallback) {
  if (isTurnLocked()) return "当前对话还在进行或等待确认，结束后再试。这样不会中断现在的任务";
  return fallback;
}

function forkButton(act, entryId, label, hardBlocked, title, icon) {
  const disabled = hardBlocked || isTurnLocked() || !entryId;
  const tip = hardBlocked ? title : turnLockTitle(title);
  return (
    '<button class="action" type="button" data-fork-action' +
    (hardBlocked ? " data-fork-blocked" : "") +
    ' data-act="' + act + '"' +
    ' data-entry-id="' + escapeHtml(entryId || "") + '"' +
    (disabled ? " disabled" : "") +
    ' title="' + escapeHtml(tip) + '"' +
    ' aria-label="' + escapeHtml(label) + '">' +
    (icon ? ICON(icon) : "") + label + "</button>"
  );
}

function setForkButtonsBusy(busy) {
  for (const button of document.querySelectorAll("[data-fork-action]")) {
    const hardBlocked = button.hasAttribute("data-fork-blocked");
    button.disabled = hardBlocked || busy || isTurnLocked() || !button.getAttribute("data-entry-id");
  }
  for (const button of document.querySelectorAll("[data-branch-leaf]")) {
    button.disabled = busy || isTurnLocked() || !button.getAttribute("data-branch-leaf");
  }
}

function attachmentHtml(files, key) {
  const open = state.attachOpen.get(key) === true;
  let html =
    '<div class="attach-block' + (open ? " open" : "") + '" data-attach-key="' + escapeHtml(key) + '">';
  for (const file of files) {
    html +=
      '<div class="attach-file-row">' +
      '<span class="attach-file-label">附件</span>' +
      '<a class="attach-file-name ws-file" href="' + escapeHtml(fileApiUrl(file.path, "download")) + '" data-ws-file="' + escapeHtml(file.path) + '">' +
      escapeHtml(file.name) +
      "</a>" +
      "</div>";
  }
  html +=
    '<button class="attach-file-toggle" type="button" data-attach-toggle aria-expanded="' + (open ? "true" : "false") + '">' +
    '<span class="attach-file-hint">' + (open ? "收起路径" : "路径") + "</span>" +
    "</button>" +
    '<pre class="attach-file-paths"' + (open ? "" : " hidden") + ">" +
    escapeHtml(files.map((file) => file.path + (file.note ? "（" + file.note + "）" : "")).join("\n")) +
    "</pre>" +
    "</div>";
  return html;
}

/** 「‹ 1 / 2 ›」版本切换器。刻意不用 data-act，避免和消息操作按钮混在一起。 */
function branchSwitchHtml(info, locked) {
  if (!info || !Array.isArray(info.leaves) || info.leaves.length < 2) return "";
  const total = info.leaves.length;
  const index = Math.max(1, Math.min(total, Number(info.index) || 1));
  const prev = info.leaves[index - 2] || "";
  const next = info.leaves[index] || "";
  const prevAttr = prev && !locked ? "" : " disabled";
  const nextAttr = next && !locked ? "" : " disabled";
  return (
    '<span class="branch-switch" role="group" aria-label="切换这条提问的历史版本">' +
    '<button class="branch-step" type="button" data-branch-leaf="' + escapeHtml(prev) + '"' + prevAttr +
    ' title="上一个版本" aria-label="上一个版本">‹</button>' +
    '<span class="branch-count">' + index + " / " + total + "</span>" +
    '<button class="branch-step" type="button" data-branch-leaf="' + escapeHtml(next) + '"' + nextAttr +
    ' title="下一个版本" aria-label="下一个版本">›</button>' +
    "</span>"
  );
}

function userNode(message, index, ctx = {}) {
  const node = document.createElement("div");
  node.className = "msg user";
  if (typeof index === "number") node.dataset.userIndex = String(index);
  const images = imageBlocks(message);
  const text = textOf(message);
  const skill = parseSkillBlock(text);
  const skillKey = typeof index === "number" ? String(index) : "";
  const skillOpen = Boolean(skill) && state.skillOpen.get(skillKey) === true;
  const skillAttachments = skill && skill.userMessage ? parseAttachmentBlock(skill.userMessage) : null;
  const attachments = skill ? null : parseAttachmentBlock(text);
  let html = '<div class="bubble">';
  if (images.length) {
    html += '<div class="images">';
    for (const image of images) {
      html += '<img src="data:' + escapeHtml(image.mimeType || "image/png") + ";base64," + escapeHtml(image.data || "") + '" alt="图片">';
    }
    html += "</div>";
  }
  if (skill) {
    html +=
      '<div class="skill-invoke' + (skillOpen ? " open" : "") + '" data-skill-key="' + escapeHtml(skillKey) + '" data-skill-name="' + escapeHtml(skill.name) + '">' +
      '<button class="skill-head" type="button" data-skill-toggle aria-expanded="' + (skillOpen ? "true" : "false") + '">' +
      '<span class="skill-label">skill</span>' +
      '<span class="skill-name">' + escapeHtml(skill.name) + "</span>" +
      '<span class="skill-hint">' + (skillOpen ? "收起" : "展开") + "</span>" +
      "</button>" +
      '<pre class="skill-body"' + (skillOpen ? "" : " hidden") + ">" + escapeHtml(skill.content) + "</pre>" +
      "</div>";
    if (skillAttachments) {
      html += attachmentHtml(skillAttachments.files, skillKey);
      if (skillAttachments.text) html += '<div class="skill-user-text">' + escapeHtml(skillAttachments.text) + "</div>";
    } else if (skill.userMessage) {
      html += '<div class="skill-user-text">' + escapeHtml(skill.userMessage) + "</div>";
    }
  } else if (attachments) {
    html += attachmentHtml(attachments.files, skillKey);
    if (attachments.text) html += '<div class="attach-user-text">' + escapeHtml(attachments.text) + "</div>";
  } else if (text) {
    html += escapeHtml(text);
  }
  html += "</div>";
  node.innerHTML = html;
  node.__copyText = text;
  node.__rawText = text;
  const foot = document.createElement("div");
  foot.className = "msg-foot";
  let footHtml = '<button class="action" type="button" data-act="copy-user" aria-label="复制内容">' + ICON("copy") + "复制内容</button>";
  footHtml += '<button class="action" type="button" data-act="copy-user-full" aria-label="复制完整请求" title="包含机器提示词、绝对路径和 Skill 正文，仅供排障">' + ICON("copy") + "复制完整请求</button>";
  if (ctx.forkEntryId) {
    footHtml += forkButton("edit-user", ctx.forkEntryId, "编辑内容", false, "把这条请求放回输入框。只有发送时才会从这里继续，原来的回答还在。取消则不会改动对话", "edit");
    footHtml += forkButton("branch-user", ctx.forkEntryId, "创建分支", false, "从这条请求之前另开一个独立会话，并把这条请求的文字和图片放入输入框，不会自动发送。原来的对话还在", "branch");
  }
  foot.innerHTML = footHtml;
  node.appendChild(foot);
  return node;
}

function lastUserAndAssistant() {
  let lastUser = null;
  let lastAssistant = null;
  let lastMessage = null;
  for (const message of state.messages) {
    if (!message) continue;
    if (message.role === "user") lastUser = message;
    if (message.role === "assistant") lastAssistant = message;
    if (message.role === "user" || message.role === "assistant") lastMessage = message;
  }
  return { lastUser, lastAssistant, lastMessage };
}

function turnContext(turn, options) {
  const opts = options || {};
  const forkMap = forkEntryMap();
  const { lastUser, lastAssistant, lastMessage } = lastUserAndAssistant();
  const userMessage = turn.user ? turn.user.message : null;
  const userEntryId = userMessage ? forkMap.get(userMessage) || null : null;
  const branchInfo = userEntryId ? state.branchMap[userEntryId] || null : null;
  const locked = isTurnLocked();
  const ownsLastAssistant = Boolean(lastAssistant) && turn.parts.some((part) => part.message === lastAssistant);
  const lastMessageIsAssistant = Boolean(lastMessage) && lastMessage.role === "assistant";
  const streaming = Boolean(opts.streaming);
  return {
    user: {
      forkEntryId: userEntryId,
      hasImages: userMessage ? imageBlocks(userMessage).length > 0 : false,
      isLastUser: Boolean(userMessage) && userMessage === lastUser,
    },
    branch: branchInfo,
    locked,
    regenEntryId: userMessage ? forkMap.get(userMessage) || null : null,
    ownsLastAssistant,
    lastMessageIsAssistant,
    canClone: Boolean(ownsLastAssistant && lastMessageIsAssistant && !streaming && !isTurnLocked()),
    liveBlocks: opts.liveBlocks || null,
    streaming,
    // 整段过程是否还在跑（agent 没结束），用于过程组头：不只看最后一个子步骤。
    processRunning: Boolean(opts.processRunning),
    refresh: Boolean(opts.refresh),
  };
}

// 一轮渲染成若干节点：用户气泡 + 助手内容。
// 过程组跨消息合并，正文独立成段；孤儿工具结果 / 自定义消息单独成节点。
function turnNodes(turn, ctx) {
  const nodes = [];
  if (turn.user) {
    const node = userNode(turn.user.message, turn.user.index, ctx.user);
    node.setAttribute("data-turn", String(turn.index));
    // 重绘出来的节点不播入场动画，否则每帧淡入一次就是闪。
    if (ctx.refresh) node.classList.add("refresh");
    nodes.push(node);
  }

  const segments = turnSegments(turn, ctx.liveBlocks);
  const replyImages = collectTurnImages(turn);
  // 只有「整轮最后一段仍是过程组」时它才是活跃过程；后面已经出现正文，就说明这组步骤结束了。
  const lastSegment = segments[segments.length - 1];
  const activeProc = ctx.processRunning && lastSegment && lastSegment.type === "proc" ? lastSegment.key : null;
  const chunks = [];
  let buffer = [];
  for (const segment of segments) {
    if (segment.type === "other") {
      if (buffer.length) chunks.push({ segments: buffer });
      buffer = [];
      chunks.push({ other: segment });
      continue;
    }
    buffer.push(segment);
  }
  if (buffer.length) chunks.push({ segments: buffer });

  // 脚注挂在最后一个「有正文或过程」的块上，不挂在孤儿卡片上。
  let footAt = -1;
  chunks.forEach((chunk, position) => {
    if (chunk.segments) footAt = position;
  });
  const hasText = segments.some((segment) => segment.type === "text" && String(segment.block.text || "").trim());

  // 图片挂在最后一段有正文的助手消息上；没有正文时等本轮结束再挂到最后一块。
  let imageAt = -1;
  chunks.forEach((chunk, position) => {
    if (chunk.segments && chunk.segments.some((segment) => segment.type === "text" && String(segment.block.text || "").trim())) {
      imageAt = position;
    }
  });
  if (imageAt < 0 && !ctx.streaming && chunks.length) imageAt = chunks.length - 1;

  chunks.forEach((chunk, position) => {
    const node = document.createElement("div");
    node.className = "msg assistant" + (ctx.refresh ? " refresh" : "");
    node.setAttribute("data-turn", String(turn.index));
    // 助手消息不再画 π 头像：正文直接占满整行，折叠/展开过程卡时也不会多一条 32px 的空槽。
    let html = '<div class="body">';
    if (chunk.other) {
      html += otherHtml(chunk.other);
    } else {
      html += segmentsHtml(chunk.segments, {
        caret: ctx.streaming && position === chunks.length - 1,
        activeProc: position === chunks.length - 1 ? activeProc : null,
      });
    }
    if (replyImages.length && position === imageAt) html += imagesHtml(replyImages);
    if (position === footAt) {
      const branchHtml = ctx.branch && !ctx.streaming ? branchSwitchHtml(ctx.branch, ctx.locked) : "";
      // 纯过程的一轮没有正文，就不放一个点了没反应的「复制」。
      let footHtml = branchHtml;
      footHtml += hasText ? '<button class="action" type="button" data-act="copy-bot" aria-label="复制内容">' + ICON("copy") + "复制内容</button>" : "";
      if (ctx.regenEntryId && !ctx.streaming) {
        footHtml += forkButton("retry-bot", ctx.regenEntryId, "重新生成", false, "在同一会话里按原来的请求重新生成。原来的回答还在。重新生成会重新执行任务；已修改文件不会自动回滚", "refresh");
      }
      if (ctx.canClone && ctx.regenEntryId) {
        footHtml += forkButton("clone-bot", ctx.regenEntryId, "创建分支", false, "复制当前完整对话（含最后回复）到一个新的独立会话。输入框是空的，不会自动发送。原来的对话还在", "branch");
      }
      if (footHtml) html += '<div class="msg-foot' + (branchHtml ? " has-branch" : "") + '">' + footHtml + "</div>";
    }
    html += "</div>";
    node.innerHTML = html;
    nodes.push(node);
  });
  return nodes;
}

// 重绘当前轮：流式逐帧、工具状态变化、消息结束都走这里。
// 过程组折叠时只渲染组头，所以重绘成本只跟可见内容有关。
function captureFocus() {
  const active = document.activeElement;
  if (!active || !el.messages.contains(active)) return null;
  const group = active.closest("[data-proc-key]");
  if (group) return '[data-proc-key="' + group.getAttribute("data-proc-key") + '"] [data-proc-toggle]';
  const tool = active.closest("[data-tool-id]");
  if (tool) return '[data-tool-id="' + tool.getAttribute("data-tool-id") + '"] [data-tool-toggle]';
  return null;
}

function restoreFocus(selector) {
  if (!selector) return;
  const target = el.messages.querySelector(selector);
  if (target) target.focus();
}

// 过程组重绘时按组键复用原节点：只改文字和状态类，正在转的 .spin 元素原样保留。
// 之前每次工具事件都整轮重建，新的 .spin 会把 CSS 动画从 0deg 重新开始，看起来就是闪一下。
function syncProcNode(prev, next) {
  const prevIco = prev.querySelector(".proc-ico");
  const nextIco = next.querySelector(".proc-ico");
  if (prevIco && nextIco) {
    // 两边都还在跑：保留原来的转圈节点（以及它的动画进度），只同步状态类。
    const keepSpin = Boolean(prevIco.querySelector(".spin") && nextIco.querySelector(".spin"));
    if (!keepSpin) prevIco.innerHTML = nextIco.innerHTML;
    prevIco.className = nextIco.className;
  }
  const prevTitle = prev.querySelector(".proc-title");
  const nextTitle = next.querySelector(".proc-title");
  if (prevTitle && nextTitle && prevTitle.textContent !== nextTitle.textContent) {
    prevTitle.textContent = nextTitle.textContent;
  }
  const prevState = prev.querySelector(".proc-state");
  const nextState = next.querySelector(".proc-state");
  if (prevState && nextState) {
    if (prevState.textContent !== nextState.textContent) prevState.textContent = nextState.textContent;
    prevState.className = nextState.className;
  }
  const open = next.classList.contains("open");
  prev.classList.toggle("open", open);
  const prevHead = prev.querySelector(".proc-head");
  if (prevHead) prevHead.setAttribute("aria-expanded", open ? "true" : "false");
  const prevBody = prev.querySelector(".proc-body");
  const nextBody = next.querySelector(".proc-body");
  if (prevBody && nextBody) {
    prevBody.hidden = nextBody.hidden;
    // 展开时卡片会随流式更新；内容真的变了才重填，避免无谓替换。
    if (open && prevBody.innerHTML !== nextBody.innerHTML) prevBody.innerHTML = nextBody.innerHTML;
    if (!open) prevBody.innerHTML = "";
  }
}

// 找到容器的直接子元素里带某个 class 的那个：避免 querySelector 匹配到更深的同名 class。
function directChildByClass(node, className) {
  for (const child of node.childNodes) {
    if (child.nodeType === 1 && child.classList.contains(className)) return child;
  }
  return null;
}

// 就地调和 .body 的子节点：过程组按组键原地保留，正文/脚注/工具卡重建。
// 关键点：过程组和它的祖先（.body / .msg）一次都不移动，转圈的 CSS 动画不会被打断。
// 传统 DOM 里 insertBefore(existingNode) / replaceWith(existingNode) 仍是「摘下再插回」，
// 只保留对象身份并不能保住动画时间线，所以这里必须原地更新。
function reconcileBody(prevBody, nextBody) {
  const prevProcs = new Map();
  for (const child of prevBody.childNodes) {
    if (child.nodeType === 1 && child.hasAttribute("data-proc-key")) {
      prevProcs.set(child.getAttribute("data-proc-key"), child);
    }
  }
  const desired = Array.from(nextBody.childNodes);
  const wanted = new Set();
  for (const child of desired) {
    if (child.nodeType === 1 && child.hasAttribute("data-proc-key")) {
      wanted.add(child.getAttribute("data-proc-key"));
    }
  }

  // 先清掉所有非过程组节点（正文、脚注、工具卡），以及已经不存在的过程组。
  // 这些节点不是转圈节点的祖先，移除它们不影响动画。
  for (const child of Array.from(prevBody.childNodes)) {
    if (child.nodeType === 1 && child.hasAttribute("data-proc-key")) {
      if (!wanted.has(child.getAttribute("data-proc-key"))) prevBody.removeChild(child);
      continue;
    }
    prevBody.removeChild(child);
  }

  // 剩下的过程组保持原顺序；内容一律插到「下一个过程组」之前，过程组本身不动。
  let cursor = prevBody.childNodes[0] || null;
  for (const child of desired) {
    if (child.nodeType === 1 && child.hasAttribute("data-proc-key")) {
      const prev = prevProcs.get(child.getAttribute("data-proc-key"));
      if (prev && prev.parentNode === prevBody) {
        // 正常追加流里顺序不会变；只有真的换位时才移动。
        if (prev !== cursor) prevBody.insertBefore(prev, cursor);
        syncProcNode(prev, child);
        cursor = prev.nextSibling;
      } else {
        prevBody.insertBefore(child, cursor);
      }
      continue;
    }
    prevBody.insertBefore(child, cursor);
  }
}

// 复用旧的助手包装器：只同步类名和 .body 内容，包装器与 .body 节点本身不移动。
function patchAssistantNode(prev, next) {
  if (prev.className !== next.className) prev.className = next.className;
  const prevBody = directChildByClass(prev, "body");
  const nextBody = directChildByClass(next, "body");
  if (!prevBody || !nextBody) return false;
  reconcileBody(prevBody, nextBody);
  return true;
}

function refreshCurrentTurn(options) {
  const turns = buildTurns(state.messages);
  const turn = turns[turns.length - 1] || (state.live ? { index: 0, user: null, parts: [] } : null);
  if (!turn) return;
  const focus = captureFocus();
  const nodes = turnNodes(
    turn,
    turnContext(turn, Object.assign({}, options, { refresh: true, processRunning: Boolean(state.streaming) })),
  );

  const old = state.lastTurnNodes || [];
  const oldFirst = old[0];
  const sameTurn = Boolean(oldFirst) && oldFirst.getAttribute("data-turn") === String(turn.index);

  // 用户气泡是静止内容，重绘时直接复用：重建它会让图片重新解码，也会把入场动画再播一遍。
  let keepUser = null;
  if (sameTurn && turn.user && oldFirst.classList.contains("user")) {
    keepUser = oldFirst;
    nodes[0] = keepUser;
  }

  if (sameTurn && oldFirst.parentNode) {
    // 助手包装器按顺序与旧节点配对后就地打补丁：包装器、.body、过程组都留在原地。
    // 只有本轮多出来的新包装器才插入文档，结构变短时才移除多余的旧包装器。
    const oldAssistants = old.filter((node) => node !== keepUser && node.classList.contains("assistant"));
    const nextNodes = [];
    let paired = 0;
    for (const node of nodes) {
      if (node === keepUser) {
        nextNodes.push(node);
        continue;
      }
      if (node.classList.contains("assistant") && paired < oldAssistants.length) {
        const prev = oldAssistants[paired];
        paired += 1;
        if (patchAssistantNode(prev, node)) {
          nextNodes.push(prev);
        } else {
          // 兜底：结构异常时退回替换，保证内容正确。
          if (prev.parentNode) prev.parentNode.insertBefore(node, prev);
          prev.remove();
          nextNodes.push(node);
        }
        continue;
      }
      nextNodes.push(node);
    }
    for (let index = paired; index < oldAssistants.length; index += 1) {
      oldAssistants[index].remove();
    }

    // 新节点插到旧轮末尾之后；已复用的节点还连在文档里，跳过。
    const lastOld = old[old.length - 1];
    const after = lastOld ? lastOld.nextSibling : null;
    const anchor = after && after.parentNode ? after : null;
    for (const node of nextNodes) {
      if (node.parentNode) continue;
      if (node.classList.contains("user") && oldFirst.parentNode) {
        oldFirst.parentNode.insertBefore(node, oldFirst);
      } else if (anchor && anchor.parentNode) {
        anchor.parentNode.insertBefore(node, anchor);
      } else {
        el.messages.appendChild(node);
      }
    }
    state.lastTurnNodes = nextNodes;
  } else {
    appendToThread(nodes);
    state.lastTurnNodes = nodes;
  }
  el.empty.hidden = state.messages.length > 0 || state.streaming;
  restoreFocus(focus);
}

// 胶囊只讲「文件更改情况」：只统计 edit / write 的 args.path。
// bash / codemode 之类间接写文件拿不到路径，这一轮没记录到文件就不显示胶囊。
function buildTurnSummary() {
  const files = [...state.turnFiles.keys()];
  return files.length ? { files } : null;
}

/** 相对工作区显示文件所在目录；不在工作区里就退回原目录。 */
function turnFileDir(file) {
  const normalized = String(file || "").replace(/\\/g, "/");
  const slash = normalized.lastIndexOf("/");
  const dir = slash >= 0 ? normalized.slice(0, slash) : "";
  const ws = String(state.workspace || "").replace(/\\/g, "/").replace(/\/+$/, "");
  if (ws && (dir === ws || dir.startsWith(ws + "/"))) {
    const rel = dir.slice(ws.length).replace(/^\/+/, "");
    return rel || basename(ws) || ".";
  }
  return dir;
}

function renderTurnOutcome() {
  const view = describeTask(state.task);
  if (state.streaming) return;
  if (!state.task || !state.task.settledKind || !view.summary) return;
  const node = document.createElement("div");
  node.className = "turn-status is-" + view.tone;
  node.setAttribute("role", "status");
  node.setAttribute("aria-live", view.settledFresh ? view.live : "off");
  node.setAttribute("aria-atomic", "true");
  node.textContent = view.summary;
  if (state.turnRate && state.turnRate.value >= 1) {
    const rate = document.createElement("span");
    rate.className = "turn-rate";
    rate.setAttribute("aria-hidden", "true");
    rate.textContent = Math.round(state.turnRate.value) + " tok/s";
    node.appendChild(rate);
  }
  el.messages.appendChild(node);
}

function renderTurnSummary() {
  renderTurnOutcome();
  const summary = state.turnSummary;
  if (!summary || !summary.files.length) return;
  const files = summary.files;

  const node = document.createElement("div");
  node.className = "turn-summary";

  // 默认收起的胶囊：只显示文件数，不显示增删行数、不显示命令数。
  const label = files.length + " 个文件已更改";
  const pill = document.createElement("button");
  pill.type = "button";
  pill.className = "turn-pill" + (state.turnSummaryOpen ? " open" : "");
  pill.setAttribute("aria-expanded", String(state.turnSummaryOpen));
  pill.innerHTML =
    "<span>" + escapeHtml(label) + "</span>" +
    '<span class="turn-chev">' + ICON("down") + "</span>";

  // 点开后的清单：文件名 + 所在目录，逐文件列全。
  const card = document.createElement("div");
  card.className = "turn-card";
  card.hidden = !state.turnSummaryOpen;
  const list = document.createElement("div");
  list.className = "turn-list";
  for (const file of files) {
    const row = document.createElement("div");
    row.className = "turn-file";
    const button = document.createElement("button");
    button.type = "button";
    button.className = "turn-file-btn";
    button.title = "预览或下载";
    button.setAttribute("data-ws-file", file);
    button.innerHTML =
      '<span class="turn-file-name">' + escapeHtml(basename(file) || file) + "</span>" +
      '<span class="turn-file-dir">' + escapeHtml(turnFileDir(file)) + "</span>";
    button.addEventListener("click", () => openWorkspaceFile(file));
    row.appendChild(button);
    list.appendChild(row);
  }
  card.appendChild(list);

  pill.addEventListener("click", () => {
    state.turnSummaryOpen = !state.turnSummaryOpen;
    card.hidden = !state.turnSummaryOpen;
    pill.classList.toggle("open", state.turnSummaryOpen);
    pill.setAttribute("aria-expanded", String(state.turnSummaryOpen));
    // 胶囊贴在对话底部，展开后清单往下长；不滚到底就会被下面的输入框切掉一截。
    // 这里直接滚到最底（胶囊永远是最后一项），露出整张清单。
    if (state.turnSummaryOpen) scrollBottom(true);
  });

  node.appendChild(pill);
  node.appendChild(card);
  el.messages.appendChild(node);
}

function renderThread() {
  indexToolResults();
  el.messages.innerHTML = "";
  let lastNodes = [];
  const turns = buildTurns(state.messages);
  turns.forEach((turn, position) => {
    const liveBlocks = state.live && position === turns.length - 1 ? state.live.blocks : null;
    const nodes = turnNodes(
      turn,
      turnContext(turn, {
        liveBlocks,
        streaming: Boolean(liveBlocks),
        processRunning: state.streaming && position === turns.length - 1,
      }),
    );
    for (const node of nodes) el.messages.appendChild(node);
    lastNodes = nodes;
  });
  state.lastTurnNodes = lastNodes;
  el.empty.hidden = state.messages.length > 0 || state.streaming;
  // 摘要不写进 state.messages，每次重绘都重新插入一次，天然避免重复。
  renderTurnSummary();
  // 还没写进历史的发出消息重新挂回去；它们各自保留自己的气泡，不能重绘一次就丢。
  for (const node of state.optimistic) appendToThread([node], { beforeOptimistic: false });
  updateWorking();
  renderRail();
  scrollBottom(true);
}

function updateRailVisibility() {
  el.rail.classList.toggle("tight", el.thread.clientWidth < 860);
}

function renderRail() {
  const users = [];
  state.messages.forEach((message, index) => {
    if (message.role === "user") users.push({ index });
  });
  if (!users.length) {
    el.rail.hidden = true;
    el.railTicks.innerHTML = "";
    el.railTip.hidden = true;
    return;
  }
  el.rail.hidden = false;
  el.railTip.hidden = true;
  state.railActive = null;
  el.railTicks.innerHTML = users
    .map(
      ({ index }) =>
        '<button class="rail-tick" type="button" data-index="' + index + '" aria-label="跳转到这条消息"></button>',
    )
    .join("");
  requestAnimationFrame(() => {
    const count = users.length;
    const height = el.railTicks.clientHeight || 0;
    const gap = count > 1 ? Math.max(3, Math.min(10, (height - count * 2) / (count - 1))) : 8;
    el.railTicks.style.gap = Math.round(gap) + "px";
    updateRailVisibility();
  });
}

function showRailTip(tick, message) {
  const raw = textOf(message || {}).replace(/\s+/g, " ").trim();
  el.railTip.textContent = raw ? (raw.length > 120 ? raw.slice(0, 120) + "…" : raw) : "（图片消息）";
  el.railTip.hidden = false;
  const tickRect = tick.getBoundingClientRect();
  const railRect = el.rail.getBoundingClientRect();
  const maxTop = Math.max(8, railRect.height - el.railTip.offsetHeight - 8);
  const centered = tickRect.top - railRect.top + tickRect.height / 2 - el.railTip.offsetHeight / 2;
  el.railTip.style.top = Math.round(Math.min(maxTop, Math.max(8, centered))) + "px";
}

function scrollToUserMessage(index) {
  const node = el.messages.querySelector('[data-user-index="' + index + '"]');
  if (!node) return;
  const threadRect = el.thread.getBoundingClientRect();
  const nodeRect = node.getBoundingClientRect();
  el.thread.scrollTo({
    top: el.thread.scrollTop + nodeRect.top - threadRect.top - 18,
    behavior: "smooth",
  });
}

function resetRail() {
  state.railActive = null;
  for (const item of el.railTicks.children) {
    item.style.width = "";
    item.classList.remove("hot");
  }
  el.railTip.hidden = true;
}

function activateRailTick(tick) {
  state.railActive = tick;
  const ticks = [...el.railTicks.children];
  const hovered = ticks.indexOf(tick);
  ticks.forEach((item, index) => {
    const distance = Math.abs(index - hovered);
    item.style.width = (distance === 0 ? 26 : distance === 1 ? 20 : distance === 2 ? 15 : 10) + "px";
    item.classList.toggle("hot", distance === 0);
  });
  showRailTip(tick, state.messages[Number(tick.dataset.index)]);
}

function bindRail() {
  // 整条竖条都能命中：取离鼠标最近的那条，不用精准点到 2px 的线
  el.railTicks.addEventListener("pointermove", (event) => {
    const ticks = [...el.railTicks.children];
    if (!ticks.length) return;
    const y = event.clientY;
    let best = null;
    let bestDistance = Infinity;
    for (const tick of ticks) {
      const rect = tick.getBoundingClientRect();
      const distance = Math.abs(y - (rect.top + rect.height / 2));
      if (distance < bestDistance) {
        bestDistance = distance;
        best = tick;
      }
    }
    if (!best || bestDistance > 18) {
      resetRail();
      return;
    }
    if (best !== state.railActive) activateRailTick(best);
  });
  el.railTicks.addEventListener("pointerleave", resetRail);
  el.railTicks.addEventListener("click", (event) => {
    event.preventDefault();
    const tick = state.railActive || event.target.closest(".rail-tick");
    if (tick) scrollToUserMessage(Number(tick.dataset.index));
  });
}

/* ------------------------------------------------------------------ */
/* live streaming                                                      */
/* ------------------------------------------------------------------ */

let liveFrame = 0;

function parseArgs(block) {
  if (block.arguments && typeof block.arguments === "object") return block.arguments;
  if (block.argsJson) {
    const parsed = parseJson(block.argsJson);
    if (parsed && typeof parsed === "object") return parsed;
  }
  return {};
}

function renderLiveNow() {
  if (!state.live) return;
  const near = scrollNearBottom();
  refreshCurrentTurn({ liveBlocks: state.live.blocks, streaming: true });
  if (near) scrollBottom(true);
}

function scheduleLive() {
  if (liveFrame) return;
  liveFrame = requestAnimationFrame(() => {
    liveFrame = 0;
    renderLiveNow();
  });
}

function dropStream() {
  state.live = null;
}

/* 每秒 token：生成中用增量估算，回答结束时用真实 usage 校正。 */
const RATE_WINDOW_MS = 2000;
const RATE_TICK_MS = 400;

// 粗略估算一段文字大概占多少 token：中日韩字符按 1 字≈1 token，其余按 4 字符≈1 token。
function estimateTokens(text) {
  if (!text) return 0;
  let cjk = 0;
  let other = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0);
    if (
      (code >= 0x2e80 && code <= 0x9fff) ||
      (code >= 0xac00 && code <= 0xd7af) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0xff00 && code <= 0xffef)
    ) {
      cjk += 1;
    } else {
      other += 1;
    }
  }
  return cjk + Math.ceil(other / 4);
}

function startLiveRate() {
  if (state.replaying) return;
  state.liveRate = { startedAt: Date.now(), samples: [], real: 0, realSamples: [], final: null };
  startRateTimer();
}

// 切回一个还在跑的会话时，message_start 早就过去了，这里补一个速率跟踪，
// 让后续流入的增量还能算出速度。本轮累计从切回来时起算。
function ensureLiveRate() {
  if (!state.streaming || state.liveRate || state.replaying) return;
  if (!state.turnStartedAt) state.turnStartedAt = Date.now();
  startLiveRate();
}

function accumulateLiveRate(update, usage) {
  if (!state.liveRate || !update || state.replaying) return;
  const now = Date.now();
  const rate = state.liveRate;
  const cutoff = now - RATE_WINDOW_MS;
  // 估算样本：只要在吐字就算。
  if (update.type === "text_delta" || update.type === "thinking_delta" || update.type === "toolcall_delta") {
    const tokens = estimateTokens(update.delta || "");
    if (tokens) {
      rate.samples.push({ t: now, tokens });
      state.turnEstTokens += tokens;
    }
  }
  while (rate.samples.length && rate.samples[0].t < cutoff) rate.samples.shift();
  // 真实样本：有些模型会中途报累计用量，报得比上次多就记一笔，用来校正估算。
  const reported = usage ? Number(usage.output) : 0;
  if (reported > rate.real) {
    rate.realSamples.push({ t: now, tokens: reported - rate.real });
    rate.real = reported;
  }
  while (rate.realSamples.length && rate.realSamples[0].t < cutoff) rate.realSamples.shift();
}

function finishLiveRate(message) {
  if (!message || state.replaying) return;
  const output = message.usage ? Number(message.usage.output) : 0;
  if (output > 0) state.turnTokens += output;
  const rate = state.liveRate;
  if (!rate) return;
  const seconds = (Date.now() - rate.startedAt) / 1000;
  if (output > 0 && seconds > 0) rate.final = { tokens: output, rate: output / seconds };
}

// 返回 { value, estimated } 或 null（没有任何可显示的速度）。
function liveTokenRate() {
  const rate = state.liveRate;
  if (!rate) return null;
  if (rate.final) return { value: rate.final.rate, estimated: false };
  const now = Date.now();
  const cutoff = now - RATE_WINDOW_MS;
  const windowMs = Math.max(Math.min(RATE_WINDOW_MS, now - rate.startedAt), 1);
  const seconds = windowMs / 1000;
  const sum = (list) => {
    let tokens = 0;
    for (const sample of list) if (sample.t >= cutoff) tokens += sample.tokens;
    return tokens;
  };
  const real = sum(rate.realSamples);
  if (real) return { value: real / seconds, estimated: false };
  const estimated = sum(rate.samples);
  if (!estimated) return null;
  return { value: estimated / seconds, estimated: true };
}

function startRateTimer() {
  if (state.rateTimer) return;
  state.rateTimer = setInterval(() => {
    if (!state.streaming) return;
    updateWorking();
  }, RATE_TICK_MS);
}

function stopRateTimer() {
  if (!state.rateTimer) return;
  clearInterval(state.rateTimer);
  state.rateTimer = 0;
}

function stopLiveRate() {
  stopRateTimer();
  state.liveRate = null;
}

// 工作提示始终占最后一行：新内容一律插到它前面，而不是追加到它后面。
// 还在排队、尚未写入历史的乐观气泡也要留在新内容后面；只有新气泡自己追加时才跳过这个锚点。
function appendToThread(nodes, options = {}) {
  const working = el.messages.querySelector(".working");
  let anchor = working && working.parentNode === el.messages ? working : null;
  if (options.beforeOptimistic !== false) {
    const pending = state.optimistic.find((node) => node.parentNode === el.messages);
    if (pending) anchor = pending;
  }
  for (const node of nodes) {
    if (anchor) el.messages.insertBefore(node, anchor);
    else el.messages.appendChild(node);
  }
}

// 整轮工作期间一直显示，不再因为「有流式内容」就隐掉又冒出来。
function updateWorking() {
  const view = describeTask(state.task);
  const showBar =
    view.showSpinner ||
    view.waiting ||
    view.phase === "disconnected" ||
    view.phase === "unknown";
  const existing = el.messages.querySelector(".working");
  if (!showBar) {
    if (existing) existing.remove();
    return;
  }
  let node = existing;
  if (!node) {
    node = document.createElement("div");
    node.className = "working";
    node.setAttribute("role", "status");
    node.innerHTML =
      '<span class="dots" aria-hidden="true"><i></i><i></i><i></i></span><span class="working-label"></span><span class="working-rate" aria-hidden="true" hidden></span>';
    el.messages.appendChild(node);
    scrollBottom();
  }
  node.classList.toggle("no-spin", !view.showSpinner);
  node.classList.remove("is-busy", "is-wait", "is-error", "is-warn", "is-done", "is-stop", "is-idle");
  node.classList.add("is-" + (view.tone || "idle"));
  node.setAttribute("aria-live", view.live || "polite");
  node.setAttribute("aria-atomic", "true");
  const labelNode = node.querySelector(".working-label");
  const label = view.label || state.activity || "正在处理你的请求";
  if (labelNode && labelNode.textContent !== label) labelNode.textContent = label;
  const rateNode = node.querySelector(".working-rate");
  if (rateNode) {
    const rate = state.streaming ? liveTokenRate() : null;
    if (rate && rate.value >= 1) {
      rateNode.hidden = false;
      rateNode.textContent = Math.round(rate.value) + " tok/s";
    } else {
      rateNode.hidden = true;
      rateNode.textContent = "";
    }
  }
  if (el.messages.lastElementChild !== node) el.messages.appendChild(node);
}

function addNotice(text) {
  const node = document.createElement("div");
  node.className = "notice";
  node.innerHTML = ICON("refresh") + "<span>" + escapeHtml(text) + "</span>";
  appendToThread([node]);
  scrollBottom();
  return node;
}

/* ------------------------------------------------------------------ */
/* session lifecycle                                                   */
/* ------------------------------------------------------------------ */

/* ---------- 输入草稿：按会话存在浏览器本地 ---------- */

const DRAFT_KEY = "piwebui.drafts";
// 还没写进磁盘的新会话共用一个临时键，聊到一半切走也不会丢。
const DRAFT_TMP_KEY = "__new__";
const DRAFT_LIMIT = 40;
const DRAFT_SAVE_MS = 350;
let draftTimer = 0;

function readDrafts() {
  try {
    const raw = localStorage.getItem(DRAFT_KEY);
    const data = raw ? JSON.parse(raw) : null;
    return data && typeof data === "object" && !Array.isArray(data) ? data : {};
  } catch {
    return {};
  }
}

function writeDrafts(map) {
  try {
    localStorage.setItem(DRAFT_KEY, JSON.stringify(map));
  } catch {
    /* ignore */
  }
}

function draftKeyFor(file) {
  return file || DRAFT_TMP_KEY;
}

function draftTextFor(file) {
  const entry = readDrafts()[draftKeyFor(file)];
  return entry && typeof entry.text === "string" ? entry.text : "";
}

function trimDrafts(map) {
  const keys = Object.keys(map).sort((a, b) => (Number(map[a].at) || 0) - (Number(map[b].at) || 0));
  while (keys.length > DRAFT_LIMIT) delete map[keys.shift()];
  return map;
}

function saveDraftNow() {
  // 编辑旧消息时输入框里是回填的原文，不是普通草稿。
  if (state.pendingEdit) return;
  const key = draftKeyFor(state.file);
  const text = el.input ? el.input.value : "";
  const map = readDrafts();
  if (text) map[key] = { text, at: Date.now() };
  else delete map[key];
  writeDrafts(trimDrafts(map));
}

function scheduleDraftSave() {
  if (draftTimer) return;
  draftTimer = setTimeout(() => {
    draftTimer = 0;
    saveDraftNow();
  }, DRAFT_SAVE_MS);
}

function flushDraftSave() {
  if (draftTimer) {
    clearTimeout(draftTimer);
    draftTimer = 0;
  }
  saveDraftNow();
}

function clearDraftFor(file) {
  const key = draftKeyFor(file);
  const map = readDrafts();
  if (!(key in map)) return;
  delete map[key];
  writeDrafts(map);
}

/** 进入某个会话时恢复它自己的草稿；没有就清空，绝不把上一个会话的话带过来。 */
function restoreDraftFor(file) {
  if (el.input) el.input.value = draftTextFor(file);
  autosize();
  updateSendState();
}

window.addEventListener("pagehide", flushDraftSave);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") flushDraftSave();
});

function applySnapshot(snapshot, seq = nextSessionsSeq(), options = {}) {
  const switched = state.key !== snapshot.key;
  const workspaceChanged = Boolean(snapshot.workspace) && Boolean(state.workspace) && snapshot.workspace !== state.workspace;
  const sameSession = !switched && state.file === (snapshot.sessionFile || null);
  // 切走之前先把当前输入落盘（用旧的 state.file 作为键）。
  // 首次启动时还没有会话、输入框也是空的，此时不能把已有的 "__new__" 草稿删掉。
  if (switched && (state.key || state.file || (el.input && el.input.value))) flushDraftSave();
  state.key = snapshot.key;
  const file = snapshot.sessionFile || null;
  state.file = file;
  state.dormant = Boolean(snapshot.dormant);
  state.branchMap = snapshot.branchMap && typeof snapshot.branchMap === "object" ? snapshot.branchMap : {};
  state.workspace = snapshot.workspace || state.workspace;
  state.messages = (snapshot.messages || []).filter((message) => message.role !== "system");
  state.forkMessages = snapshot.forkMessages || [];
  state.models = snapshot.models || [];
  state.commands = snapshot.commands || [];
  state.thinkingLevels = snapshot.thinkingLevels || ["off"];
  state.stats = snapshot.stats || {};
  state.model = snapshot.state && snapshot.state.model ? snapshot.state.model : null;
  state.thinkingLevel = (snapshot.state && snapshot.state.thinkingLevel) || "off";
  const snapshotName = (snapshot.state && snapshot.state.sessionName) || "";
  const known = file ? state.sessionNames.get(file) : null;
  // 旧快照（比已应用的列表还旧）不能把当前标题改回旧值。
  const stale = sameSession && seq < state.sessionsAppliedSeq;
  // 空快照标题不能覆盖明确标题，也不写进 sessionNames。
  if (known && (known.seq > seq || !snapshotName)) state.sessionName = known.name;
  else if (!stale) state.sessionName = snapshotName;
  state.streaming = Boolean(snapshot.state && snapshot.state.isStreaming);
  state.compacting = Boolean(snapshot.state && snapshot.state.isCompacting);
  if (switched) {
    // 上一个会话的采样不能带到新会话。
    stopLiveRate();
    state.turnRate = null;
    state.turnStartedAt = 0;
    state.turnTokens = 0;
    state.turnEstTokens = 0;
  }
  if (!state.streaming) {
    state.live = null;
    stopLiveRate();
  } else {
    ensureLiveRate();
  }
  // 刷新快照时不要抹掉正在显示的服务端队列；只有切会话或已经停下来才清空。
  if (switched || !state.streaming) clearQueued();
  // 刷新页面后 pi 不会补发历史 queue_update，运行中的会话只能靠快照把排队区填回去。
  // 放在 clearQueued() 之后；同一会话的普通 resync 不覆盖当前队列。
  if (switched && state.streaming && snapshot.queue) applyQueueUpdate(snapshot.queue);
  state.toolResults.clear();
  state.toolLive.clear();
  state.toolOpen.clear();
  state.procOpen.clear();
  state.skillOpen.clear();
  state.attachOpen.clear();
  if (switched) {
    clearOptimistic();
    if (options.resetComposer) {
      for (const item of state.attachments) {
        if (item && item.abort) item.abort.abort();
      }
      state.attachments = [];
      renderAttachments();
    }
    state.pendingEdit = null;
    renderPendingEditHint();
    restoreDraftFor(state.file);
    // 换会话了：上下文提醒的「暂不提醒」只对上一个会话有效。
    state.ctxWarnDismissedFor = "";
    state.ctxPercent = null;
    dispatchTask({ type: "__session", key: snapshot.key });
    state.turnFiles = new Map();
    state.turnSummary = null;
    state.turnSummaryOpen = false;
  }
  dispatchTask({ type: "__connection", status: "open" });
  dispatchTask({ type: "__hydrate", snapshot });
  syncTurnFilesFromTask();
  if (file && !stale && snapshotName) rememberSessionName(file, state.sessionName, seq);
  if (Array.isArray(snapshot.sessions) && seq >= state.sessionsAppliedSeq) {
    state.sessionsAppliedSeq = seq;
    state.sessions = workspaceChanged
      ? applySessionList(snapshot.sessions)
      : mergeSessionList(snapshot.sessions);
    // 快照只按默认一页取；用户已经“加载更多”时，不能被它改回“还有更多”。
    if (typeof snapshot.hasMore === "boolean" && (!snapshot.limit || snapshot.limit >= state.sessionsLimit)) {
      state.sessionsHasMore = snapshot.hasMore;
    }
  }

  if (state.file) {
    try {
      localStorage.setItem(
        "piwebui.last",
        JSON.stringify({ file: state.file, id: (state.key || "").replace(/^s:/, "") }),
      );
    } catch {
      /* ignore */
    }
  }

  updateWorkspace();
  renderThread();
  renderSessions();
  updateChips();
  updateStats();
  updateSendState();
  updateWorking();
  syncConnectionHint("已连接");

  for (const request of snapshot.pendingUi || []) showUiDialog(request);
}

async function openSession(file, { lazy = true } = {}) {
  const seq = nextSessionsSeq();
  // 默认 lazy：侧栏翻看历史会话先只读秒开，不占 SSE、不起 pi；启动恢复首条时传 lazy: false 拉活并预热模型表。
  const snapshot = await api("/api/session/open", { file, lazy: Boolean(lazy) });
  applySnapshot(snapshot, seq);
  if (state.dormant) {
    if (state.es) {
      state.es.close();
      state.es = null;
    }
    state.replaying = false;
  } else {
    connectStream();
  }
  markSeen(true);
}

/**
 * 休眠会话的第一个“真正操作”到来时，换成活进程并接上事件流。
 * 用户已经敲的字和附件要原样保留，不能被恢复草稿覆盖。
 */
async function ensureLiveSession() {
  if (!state.dormant) return true;
  if (!state.file) return true;
  const typed = el.input ? el.input.value : "";
  const attachments = state.attachments.slice();
  const pendingEdit = state.pendingEdit;
  try {
    const seq = nextSessionsSeq();
    const snapshot = await api("/api/session/open", { file: state.file });
    applySnapshot(snapshot, seq);
    if (el.input) el.input.value = typed;
    state.attachments = attachments;
    renderAttachments();
    autosize();
    updateSendState();
    state.pendingEdit = pendingEdit;
    renderPendingEditHint();
    if (state.dormant) {
      // 服务端仍然只给了只读快照（不该发生）：至少别假装已连上。
      toast("会话还没唤醒，请重新打开后再试", "error");
      return false;
    }
    connectStream();
    markSeen(true);
    return true;
  } catch (error) {
    toast("唤醒会话失败：" + error.message, "error");
    return false;
  }
}

async function newSession(options = {}) {
  if (state.needsWorkspace) {
    openWorkspacePicker();
    return;
  }
  const seq = nextSessionsSeq();
  const snapshot = await api("/api/session/new", {});
  applySnapshot(snapshot, seq, options);
  connectStream();
  markSeen(true);
  // 手机端新建对话不自动弹软键盘，保持空白新对话页平稳切换；桌面端保持即刻聚焦输入。
  if (window.innerWidth > 900) el.input.focus();
  await applySavedDefaults();
}

function connectStream() {
  if (state.es) {
    state.es.close();
    state.es = null;
  }
  state.lastSeq = 0;
  let helloed = false;
  // hello 到达之前的事件都是断线重连的历史回放，不给它们补发通知。
  state.replaying = true;
  dispatchTask({ type: "__replay", on: true });
  const source = new EventSource("/api/events?key=" + encodeURIComponent(state.key));
  state.es = source;
  source.addEventListener("hello", (event) => {
    const data = parseJson(event.data || "{}") || {};
    state.lastSeq = data.seq || 0;
    state.replaying = false;
    dispatchTask({ type: "__replay", on: false });
    dispatchTask({ type: "__connection", status: "open" });
    if (helloed) resync();
    helloed = true;
    // 回放结束、回到实时事件流：如果会话还在跑，补上速率跟踪。
    ensureLiveRate();
    syncConnectionHint("已连接");
    updateWorking();
  });
  source.addEventListener("pi", (event) => {
    const record = parseJson(event.data);
    if (!record) return;
    const seq = Number(event.lastEventId || 0);
    if (seq) state.lastSeq = Math.max(state.lastSeq, seq);
    handleEvent(record);
  });
  source.onerror = () => {
    state.replaying = true;
    dispatchTask({ type: "__connection", status: "reconnecting" });
    syncConnectionHint();
    updateWorking();
  };
}

function connectSessionEvents() {
  if (state.statusEs) state.statusEs.close();
  const source = new EventSource("/api/session-events");
  state.statusEs = source;
  source.addEventListener("status", (event) => {
    const data = parseJson(event.data || "{}") || {};
    const statuses = new Map(Object.entries(data.statuses || {}));
    noteFinishedInBackground(state.runtime, statuses);
    state.runtime = statuses;
    renderSessions();
    scheduleSessionRefresh();
  });
}

function scheduleSessionRefresh() {
  if (state.statusRefreshTimer) return;
  state.statusRefreshTimer = setTimeout(() => {
    state.statusRefreshTimer = 0;
    refreshSessions();
  }, 600);
}

function isViewing() {
  return document.visibilityState === "visible" && document.hasFocus();
}

async function markSeen(force = false) {
  if (!state.key) return;
  if (!force && !isViewing()) return;
  const id = state.key.replace(/^s:/, "");
  try {
    await api("/api/session/seen", { key: state.key });
  } catch {
    return;
  }
  const runtime = state.runtime.get(id);
  if (runtime) {
    runtime.unread = false;
    runtime.errored = false;
    renderSessions();
  }
}

async function resync() {
  if (!state.key) return;
  const seq = nextSessionsSeq();
  try {
    const snapshot = await api("/api/session/snapshot", { key: state.key });
    applySnapshot(snapshot, seq);
  } catch {
    /* ignore */
  }
}

// 每轮结束后取最新的可编辑消息和历史版本映射（新用户消息会有新 entryId），再重绘按钮。
async function refreshForkMessages() {
  if (!state.key) return;
  try {
    const data = await api("/api/fork-messages", { key: state.key });
    state.forkMessages = data.forkMessages || [];
    if (data.branchMap && typeof data.branchMap === "object") state.branchMap = data.branchMap;
  } catch {
    /* 用旧的 forkMessages 也重绘，保证摘要/按钮状态一致 */
  }
  renderThread();
}

function branchApiError(error, data) {
  const payload = data || (error && error.data) || null;
  if (payload && payload.navigated && payload.error) {
    return "已经回到这条请求之前，但发送失败：" + payload.error;
  }
  const message = error && error.message ? String(error.message) : "操作失败";
  if (/\b404\b/.test(message) || (payload && payload.code === "tree_command_missing")) {
    return message.indexOf("重启") >= 0 ? message : "导航接口不可用。需要先重启 easy-pi-webui 服务，再刷新页面。";
  }
  return "操作失败：" + message;
}

function fillComposer(text, images) {
  for (const item of state.attachments) {
    if (item && item.abort) item.abort.abort();
  }
  state.attachments = [];
  for (const image of images || []) {
    if (!image || !image.data) continue;
    const mime = image.mimeType || image.mime || "image/png";
    const data = image.data;
    const url = "data:" + mime + ";base64," + data;
    state.attachments.push({ kind: "image", data, mime, url, name: "图片" });
  }
  el.input.value = text || "";
  renderAttachments();
  autosize();
  updateSendState();
  el.input.focus();
}

function renderPendingEditHint() {
  if (!el.pendingEditBar) return;
  const pending = state.pendingEdit;
  el.pendingEditBar.hidden = !pending;
  if (el.pendingEditText) {
    el.pendingEditText.textContent = pending
      ? "原文已放回输入框。发送后会从这里继续，原来的回答还在。取消则不会改动对话。"
      : "";
  }
}

function clearPendingEdit(clearComposer) {
  state.pendingEdit = null;
  if (clearComposer) {
    fillComposer("", []);
    // 取消编辑等于清空输入框，这份草稿也就不该再冒出来。
    clearDraftFor(state.file);
  }
  renderPendingEditHint();
}

async function startEdit(entryId) {
  if (state.forkBusy || !state.file || !state.key) {
    toast(state.file ? "正在处理上一次操作" : "当前会话还没有保存，无法编辑", "error");
    return;
  }
  if (isTurnLocked()) {
    toast(turnLockTitle("当前对话还在进行或等待确认，结束后再试"), "error");
    return;
  }
  state.forkBusy = true;
  setForkButtonsBusy(true);
  try {
    const data = await api("/api/session/branch", {
      key: state.key,
      file: state.file,
      mode: "preview",
      entryId,
      from: "user",
    });
    const prompt = data.prompt || {};
    state.pendingEdit = {
      entryId: data.entryId || entryId,
      file: state.file,
      key: state.key,
      images: prompt.images || [],
    };
    fillComposer(visiblePromptText(prompt.text || ""), prompt.images || []);
    renderPendingEditHint();
    toast("原文已放回输入框。不发送就不会改动当前对话");
  } catch (error) {
    toast(branchApiError(error), "error");
  } finally {
    state.forkBusy = false;
    setForkButtonsBusy(false);
  }
}

async function commitPendingEdit() {
  const pending = state.pendingEdit;
  if (!pending) return;
  if (!(await ensureLiveSession())) return;
  if (state.forkBusy) {
    toast("正在处理上一次操作", "error");
    return;
  }
  if (isTurnLocked()) {
    toast(turnLockTitle("当前对话还在进行或等待确认，结束后再试"), "error");
    return;
  }
  if (state.attachments.some((item) => item.kind === "file" && item.status !== "ready")) {
    toast("还有文件正在上传或失败，请处理后再发送", "error");
    return;
  }
  const text = el.input.value.trim();
  const images = [];
  const seen = new Set();
  for (const item of state.attachments) {
    if (item && item.kind !== "file" && item.data) {
      images.push({ mimeType: item.mime || "image/png", data: item.data });
      seen.add(item.data);
    }
  }
  for (const image of pending.images || []) {
    if (image && image.data && !seen.has(image.data)) images.push(image);
  }
  const files = state.attachments.filter((item) => item.kind === "file" && item.storedPath);
  const message = appendAttachmentContext(text, files);
  if (!message && !images.length) {
    toast("没有可发送的内容", "error");
    return;
  }
  const previousText = el.input.value;
  const previousAttachments = state.attachments.slice();
  const outgoing = message || (images.length ? "请看这张图片。" : text);
  const requestBody = {
    key: pending.key || state.key,
    file: pending.file || state.file,
    mode: "edit-send",
    entryId: pending.entryId,
    from: "user",
    message: outgoing,
    images,
  };
  if (requestTooLarge(requestBody)) {
    toast(requestTooLargeMessage(requestBody), "error");
    return;
  }
  el.input.value = "";
  autosize();
  state.attachments = [];
  renderAttachments();
  updateSendState();
  closeSlash();
  const optimistic = addOptimisticUser(
    outgoing,
    images.map((image) => ({ type: "image", data: image.data, mimeType: image.mimeType })),
  );
  state.forkBusy = true;
  setForkButtonsBusy(true);
  const seq = nextSessionsSeq();
  try {
    const data = await api("/api/session/branch", requestBody);
    state.pendingEdit = null;
    renderPendingEditHint();
    if (data.snapshot) {
      const previousKey = state.key;
      applySnapshot(data.snapshot, seq);
      if (data.snapshot.key !== previousKey) connectStream();
    }
    if (data.ok === false || data.sent === false) {
      removeOptimistic(optimistic);
      fillComposer(previousText, images);
      saveDraftNow();
      toast(branchApiError(null, data), "error");
      return;
    }
    clearDraftFor(state.file);
    clearDraftFor(pending.file);
    toast("已从这条请求继续，原来的回答还在");
  } catch (error) {
    removeOptimistic(optimistic);
    const data = error && error.data;
    if (data && data.snapshot) {
      const previousKey = state.key;
      applySnapshot(data.snapshot, seq);
      if (data.snapshot.key !== previousKey) connectStream();
    }
    if (data && data.navigated) {
      state.pendingEdit = null;
      renderPendingEditHint();
      fillComposer(previousText, images);
      saveDraftNow();
      toast(branchApiError(error, data), "error");
    } else {
      el.input.value = previousText;
      state.attachments = previousAttachments;
      renderAttachments();
      autosize();
      updateSendState();
      renderPendingEditHint();
      saveDraftNow();
      toast(branchApiError(error, data), "error");
    }
  } finally {
    state.forkBusy = false;
    setForkButtonsBusy(false);
  }
}

function confirmRetry(entryId, from) {
  if (isTurnLocked()) {
    toast(turnLockTitle("当前对话还在进行或等待确认，结束后再试"), "error");
    return;
  }
  openModal({
    title: "重新生成",
    body:
      "<p>会保留现在的对话和原来的回答，在同一个会话里按原来的请求再生成一遍。</p>" +
      "<p>重新生成会重新执行任务；已修改文件不会自动回滚。</p>",
    actions: [
      { label: "取消" },
      {
        label: "重新生成",
        kind: "primary",
        onClick: () => {
          runSessionBranch("retry", entryId, from);
        },
      },
    ],
  });
}

async function runSessionBranch(mode, entryId, from) {
  if (state.forkBusy || !state.file) {
    toast(state.file ? "正在处理上一次操作" : "当前会话还没有保存，无法继续", "error");
    return;
  }
  if (isTurnLocked()) {
    toast(turnLockTitle("当前对话还在进行或等待确认，结束后再试"), "error");
    return;
  }
  if (!(await ensureLiveSession())) return;
  state.forkBusy = true;
  setForkButtonsBusy(true);
  const seq = nextSessionsSeq();
  try {
    const data = await api("/api/session/branch", {
      key: state.key,
      file: state.file,
      mode,
      entryId,
      from,
    });
    const previousKey = state.key;
    // 先释放 forkBusy 再重绘，避免新渲染出来的 ‹ / › 按钮被锁成 disabled。
    state.forkBusy = false;
    if (data.snapshot) {
      applySnapshot(data.snapshot, seq);
      if (data.snapshot.key !== previousKey) connectStream();
    }
    if (mode === "retry") {
      if (data.ok === false || data.sent === false) {
        if (data.prompt) fillComposer(data.prompt.text || "", data.prompt.images || []);
        toast(branchApiError(null, data), "error");
        return;
      }
      toast("已在同一会话重新生成。原来的回答还在，文件改动不会自动回滚");
      return;
    }
    if (mode === "clone") {
      fillComposer("", []);
      state.pendingEdit = null;
      renderPendingEditHint();
      toast("已创建分支，复制了当前完整对话。原来的会话还在。输入框是空的，不会自动执行");
      return;
    }
    fillComposer(visiblePromptText(data.draft || ""), data.images || []);
    state.pendingEdit = null;
    renderPendingEditHint();
    toast("已创建分支。原来的会话还在。输入框里是你写的内容和图片，改完再发送，不会自动执行");
  } catch (error) {
    const data = error && error.data;
    if (data && data.snapshot) {
      const previousKey = state.key;
      applySnapshot(data.snapshot, seq);
      if (data.snapshot.key !== previousKey) connectStream();
    }
    toast(branchApiError(error, data), "error");
  } finally {
    state.forkBusy = false;
    setForkButtonsBusy(false);
  }
}

/** 切到同一提问的另一个历史版本：只换 leaf，不发 prompt。 */
async function switchBranch(leafId) {
  if (!state.key || !leafId || state.forkBusy) return;
  if (state.pendingEdit) {
    toast("先取消编辑，再切换版本", "error");
    return;
  }
  if (isTurnLocked()) {
    toast("当前对话还在进行或等待确认，结束后再切换版本", "error");
    return;
  }
  if (!(await ensureLiveSession())) return;
  state.forkBusy = true;
  setForkButtonsBusy(true);
  const seq = nextSessionsSeq();
  try {
    const data = await api("/api/session/branch", {
      key: state.key,
      file: state.file,
      mode: "switch",
      targetLeafId: leafId,
    });
    // 切换后这一轮的改动摘要已经不适用了，别让旧卡片留在页面上。
    state.turnFiles = new Map();
    state.turnSummary = null;
    state.turnSummaryOpen = false;
    const previousKey = state.key;
    // 先释放 forkBusy 再重绘，避免新渲染出来的 ‹ / › 按钮被锁成 disabled。
    state.forkBusy = false;
    if (data.snapshot) {
      applySnapshot(data.snapshot, seq);
      if (data.snapshot.key !== previousKey) connectStream();
    }
    toast("已切到这条提问的另一版");
  } catch (error) {
    toast(branchApiError(error, error && error.data), "error");
  } finally {
    state.forkBusy = false;
    setForkButtonsBusy(false);
  }
}

async function handleForkAction(act, button) {
  const entryId = button && button.getAttribute("data-entry-id");
  if (act === "edit-user") {
    void startEdit(entryId);
    return;
  }
  if (act === "retry-user" || act === "retry-bot") {
    confirmRetry(entryId, act === "retry-user" ? "user" : "assistant");
    return;
  }
  if (act === "branch-user") {
    void runSessionBranch("fork", entryId, "user");
    return;
  }
  if (act === "clone-bot") {
    void runSessionBranch("clone", entryId, "assistant");
  }
}

const NOTIFY_KEY = "piwebui.notify";

function readNotifyPref() {
  try {
    return localStorage.getItem(NOTIFY_KEY) === "1";
  } catch {
    return false;
  }
}

function notificationPermissionState() {
  if (!("Notification" in window)) return "unsupported";
  try {
    const permission = Notification.permission;
    if (permission === "granted" || permission === "denied" || permission === "default") return permission;
    return "unsupported";
  } catch {
    return "unsupported";
  }
}

function notifyEnabled() {
  return readNotifyPref() && notificationPermissionState() === "granted";
}

function writeNotifyPref(on) {
  try {
    localStorage.setItem(NOTIFY_KEY, on ? "1" : "0");
  } catch {
    /* ignore */
  }
}

// 菜单里「开」「关」是两个独立选项。已经处于目标状态时直接返回，
// 避免重复点当前项反而把偏好切走（旧版 toggle 的毛病）。
async function setNotifyPref(on) {
  if (on) {
    if (notifyEnabled()) return;
    if (!("Notification" in window)) {
      toast("当前浏览器不支持系统通知", "error");
      return;
    }
    // 权限请求必须发生在用户点击的手势里；已经是 denied 就不再反复请求。
    let permission = Notification.permission;
    if (permission === "default") {
      try {
        permission = await Notification.requestPermission();
      } catch {
        permission = "denied";
      }
    }
    if (permission !== "granted") {
      toast("通知权限被拒绝，请到浏览器或系统设置里允许", "error");
      return;
    }
    writeNotifyPref(true);
    toast("已开启完成通知");
    return;
  }
  if (!readNotifyPref()) return;
  writeNotifyPref(false);
  toast("已关闭完成通知");
}

/* ---------- 完成提示音的三档开关 ---------- */

const SOUND_KEY = "piwebui.sound";
const SOUND_MODES = ["off", "background", "always"];
const SOUND_LABELS = { off: "关", background: "仅后台时响", always: "总是响" };

// 默认「仅后台时响」：人正看着这个窗口时不打扰，切去做别的事才提醒。
function currentSoundMode() {
  try {
    const value = localStorage.getItem(SOUND_KEY);
    return SOUND_MODES.includes(value) ? value : "background";
  } catch {
    return "background";
  }
}

function setSoundMode(mode) {
  if (!SOUND_MODES.includes(mode)) return;
  try {
    localStorage.setItem(SOUND_KEY, mode);
  } catch {
    /* ignore */
  }
  toast(mode === "off" ? "已关闭提示音" : mode === "always" ? "每轮结束都会响" : "只在页面不在前台时响");
}

async function showDoneNotification(title, body, tag) {
  try {
    // 阶段 D 注册 SW 后优先走 SW。这里用 getRegistration 而不是 ready，
    // 避免尚未注册 SW 时永远等待；SW 版的 notificationclick / clients.matchAll
    // 聚焦窗口由阶段 D 的 sw.js 实现。
    const reg = "serviceWorker" in navigator ? await navigator.serviceWorker.getRegistration() : null;
    if (reg && typeof reg.showNotification === "function") {
      await reg.showNotification(title, { body, tag });
      return;
    }
  } catch {
    /* 退回普通通知 */
  }
  try {
    const note = new Notification(title, { body, tag });
    note.onclick = () => {
      window.focus();
      note.close();
    };
  } catch {
    /* ignore */
  }
}

async function maybeNotifyDone() {
  if (!notifyEnabled()) return;
  // 这一条是「你正看着的那个会话」结束，窗口既然在前台就不打扰。
  if (isViewing()) return;
  const body = (state.sessionName || sessionTitle()) + " · 本轮结束";
  await showDoneNotification("pi 已完成", body, "pi-" + state.key);
}

function sessionLabelById(id) {
  const hit = state.sessions.find((session) => session.id === id);
  if (hit) return hit.name || hit.title || "";
  const result = ((state.search && state.search.results) || []).find((item) => item.id === id);
  return result ? result.name || result.title || "" : "";
}

function notifyBackgroundDone(id, errored) {
  if (!notifyEnabled()) return;
  const label = sessionLabelById(id) || "一个会话";
  const title = errored ? "pi 出错停止" : "pi 已完成";
  const body = label + (errored ? " · 出错停止" : " · 本轮结束");
  void showDoneNotification(title, body, "pi-" + id);
}

/* 后台会话结束的提醒。
 * /api/session-events 一直在广播每个会话的 running 状态（侧栏那个转圈就是它），
 * 但之前只拿来画图标，结束提醒只挂在当前打开的会话的事件流上，
 * 所以切到别的对话之后，后台完成就静悄悄。
 * 这里对比前后两次状态快照：某个「不是当前打开的」会话从跑着变成停了，补一条通知。
 * 当前那个会话由 agent_settled 那条路负责，这里跳过，免得一次结束弹两条；
 * 也正因为目标不是你正看的对话，前台专注时照样提醒。 */
function noteFinishedInBackground(before, after) {
  if (!before || !before.size) return;
  const currentId = state.key ? state.key.replace(/^s:/, "") : "";
  for (const [id, item] of after) {
    const previous = before.get(id);
    if (!previous || !previous.running || item.running) continue;
    if (id === currentId) continue;
    notifyBackgroundDone(id, Boolean(item.errored));
  }
}

/* ---------- 完成音效（一直在，没有开关） ---------- */

// 声音用 Web Audio 现场合成，不带音频文件：省一个静态资源，也不会有格式兼容问题。
// 浏览器只允许在「用户手势」里启动音频，所以每次手势都顺手解锁一次（成本只是一次状态判断）；
// 不设「已解锁」标志位：有的浏览器第一次建出来的还是 suspended，误标一次就再也响不了。
let audioCtx = null;

function ensureAudioContext() {
  const Ctor = window.AudioContext || window.webkitAudioContext;
  if (!Ctor) return null;
  if (!audioCtx) {
    try {
      audioCtx = new Ctor();
    } catch {
      return null;
    }
  }
  if (audioCtx.state === "suspended") audioCtx.resume().catch(() => {});
  return audioCtx;
}

for (const gesture of ["pointerdown", "mousedown", "keydown", "touchend", "click"]) {
  document.addEventListener(gesture, () => ensureAudioContext(), { passive: true });
}

// 两声短正弦音（G5 → D6），带柔和包络，像“叮—咚”，不刺耳。
function scheduleDoneNotes(ctx) {
  const start = ctx.currentTime + 0.01;
  for (const note of [{ freq: 784, at: 0 }, { freq: 1174.7, at: 0.12 }]) {
    const at = start + note.at;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.value = note.freq;
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(0.14, at + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.42);
    osc.connect(gain).connect(ctx.destination);
    osc.start(at);
    osc.stop(at + 0.45);
  }
}

function playDoneSound() {
  const mode = currentSoundMode();
  if (mode === "off") return;
  // background：人在看着这个窗口时不响；always：每轮成功结束都响。
  if (mode === "background" && isViewing()) return;
  const ctx = ensureAudioContext();
  if (!ctx) return;
  if (ctx.state === "running") {
    scheduleDoneNotes(ctx);
    return;
  }
  // 还没解锁：恢复成功再补这一声；恢复不了就安静跳过（浏览器的自动播放规则，绕不过）。
  ctx
    .resume()
    .then(() => {
      if (ctx.state === "running") scheduleDoneNotes(ctx);
    })
    .catch(() => {});
}

/* ---------- PWA：Service Worker + 安装到桌面 ---------- */

function registerServiceWorker() {
  // 安全上下文才注册：https / 127.0.0.1 / localhost。
  // 局域网普通 http 注册必然失败，file:// 也不注册。
  if (!("serviceWorker" in navigator)) return;
  const secure =
    location.protocol === "https:" ||
    location.hostname === "127.0.0.1" ||
    location.hostname === "localhost";
  if (!secure) return;
  // 只在这里注册一次；失败不影响页面其他功能。
  navigator.serviceWorker.register("/sw.js").catch(() => {});
}

async function refreshStats() {
  if (!state.key) return;
  try {
    state.stats = await api("/api/stats", { key: state.key });
    updateStats();
  } catch {
    /* ignore */
  }
}

async function refreshSessions() {
  const seq = nextSessionsSeq();
  try {
    // 带上当前会话：它可能比这一页更早，刷新时不能被挤掉。
    const include = state.file ? [state.file] : [];
    const data = await api("/api/sessions", { limit: state.sessionsLimit, include });
    // 比已应用的列表更旧的响应直接丢掉：它可能把新标题盖回去。
    if (seq < state.sessionsAppliedSeq) return;
    state.sessionsAppliedSeq = seq;
    state.sessions = applySessionList(data.sessions || []);
    state.sessionsHasMore = Boolean(data.hasMore);
    // 当前会话没有明确标题时，列表就是最新来源（快照已经写过明确标题）。
    if (state.file && !state.sessionNames.has(state.file)) {
      const active = state.sessions.find((session) => session.file === state.file);
      if (active) {
        state.sessionName = active.name || "";
        updateHeader();
      }
    }
    renderSessions();
  } catch {
    /* ignore */
  }
}

/* ------------------------------------------------------------------ */
/* pi event stream                                                     */
/* ------------------------------------------------------------------ */

function handleEvent(event) {
  dispatchTask(event);
  switch (event.type) {
    case "agent_start":
      state.streaming = true;
      state.activity = "正在处理你的请求";
      // 新一轮开始，旧的每秒 token 速率作废，本轮累计重新起算。
      state.liveRate = null;
      state.turnRate = null;
      state.turnStartedAt = Date.now();
      state.turnTokens = 0;
      state.turnEstTokens = 0;
      // 每轮重新统计「本轮改了什么」。
      state.turnFiles = new Map();
      state.turnSummary = null;
      state.turnSummaryOpen = false;
      updateSendState();
      updateWorking();
      renderSessions();
      updateHeader();
      // 本轮开始后，已渲染的编辑/重生成按钮要立刻置灰（点击处也有 streaming 兜底）。
      setForkButtonsBusy(false);
      break;

    case "message_start":
      if (event.message && event.message.role === "assistant") {
        state.live = { blocks: [] };
        startLiveRate();
      }
      break;

    case "message_update":
      accumulateLiveRate(event.assistantMessageEvent, event.usage);
      applyLiveUpdate(event.assistantMessageEvent);
      break;

    case "message_end":
      if (event.message && event.message.role === "assistant") finishLiveRate(event.message);
      finishMessage(event.message);
      break;

    case "tool_execution_start": {
      state.toolLive.set(event.toolCallId, { partial: true, content: [], toolName: event.toolName, startedAt: Date.now() });
      // 只认 edit / write 的 args.path（见 buildTurnSummary 的注释）。
      const args = event.args || {};
      if ((event.toolName === "edit" || event.toolName === "write") && args.path) {
        state.turnFiles.set(args.path, event.toolName);
      }
      state.activity = describeTask(state.task).label || "正在使用工具";
      updateToolDom();
      updateWorking();
      break;
    }

    case "tool_execution_update":
      state.toolLive.set(event.toolCallId, {
        partial: true,
        content: event.partialResult && event.partialResult.content ? event.partialResult.content : [],
      });
      updateToolDom();
      break;

    case "tool_execution_end":
      state.toolLive.delete(event.toolCallId);
      state.toolResults.set(event.toolCallId, {
        content: event.result && event.result.content ? event.result.content : [],
        isError: event.isError,
        durationMs: event.durationMs,
        done: true,
      });
      state.activity = describeTask(state.task).label || "正在处理你的请求";
      updateToolDom();
      updateWorking();
      break;

    case "agent_settled": {
      state.streaming = false;
      state.activity = "";
      // 整轮平均：本轮所有助手回复的输出 token ÷ 本轮从开始到结束的耗时。
      const turnSeconds = state.turnStartedAt ? (Date.now() - state.turnStartedAt) / 1000 : 0;
      const turnTokens = state.turnTokens > 0 ? state.turnTokens : state.turnEstTokens;
      state.turnRate = turnTokens > 0 && turnSeconds > 0 ? { value: turnTokens / turnSeconds } : null;
      stopLiveRate();
      clearQueued();
      dropStream();
      updateSendState();
      updateWorking();
      updateHeader();
      collapseTools();
      // 工具卡片收起之后才算本轮摘要；历史回放、主动停止、真正失败都不补完成通知。
      const notifyDone = shouldNotifyDone(state.task);
      // 先响再刷新：下面的重绘/刷新万一抛错，不至于把提示音一并吞掉。
      if (notifyDone) playDoneSound();
      syncTurnFilesFromTask();
      state.turnSummary = buildTurnSummary();
      renderSessions();
      markSeen();
      refreshStats();
      refreshSessions();
      // 新一轮的用户消息会产生新 entryId；重绘时一并插入摘要和本轮状态。
      refreshForkMessages();
      if (notifyDone) maybeNotifyDone();
      break;
    }

    case "queue_update": {
      applyQueueUpdate(event);
      break;
    }

    case "compaction_start":
      state.compacting = true;
      setForkButtonsBusy(false);
      addNotice(event.reason === "manual" ? "正在压缩上下文…" : "上下文接近上限，正在自动压缩…");
      break;

    case "compaction_end":
      state.compacting = false;
      setForkButtonsBusy(false);
      addNotice(event.aborted ? "压缩已取消" : event.errorMessage ? "压缩失败：" + event.errorMessage : "上下文已压缩");
      break;

    case "auto_retry_start":
      addNotice("请求失败，正在重试（" + event.attempt + "/" + event.maxAttempts + "）");
      break;

    case "auto_retry_end":
      if (!event.success) addNotice("重试失败：" + (event.finalError || "未知错误"));
      break;

    case "session_info_changed":
      state.sessionName = rememberSessionName(state.file, event.name || "");
      updateHeader();
      renderSessions();
      refreshSessions();
      break;

    case "thinking_level_changed":
      state.thinkingLevel = event.level;
      updateChips();
      break;

    case "extension_ui_request":
      handleUiRequest(event);
      break;

    case "bridge_exit":
      state.streaming = false;
      stopLiveRate();
      dropStream();
      refreshCurrentTurn();
      updateSendState();
      updateWorking();
      updateHeader();
      // 删除会话、服务端主动回收等正常关闭不弹错误
      if (event.intentional) break;
      syncConnectionHint("pi 进程已退出");
      toast("pi 进程已退出，重新打开会话即可恢复", "error");
      break;

    default:
      break;
  }
}

function applyLiveUpdate(update) {
  if (!state.live || !update) return;
  const blocks = state.live.blocks;
  const index = typeof update.contentIndex === "number" ? update.contentIndex : 0;

  switch (update.type) {
    case "text_start":
      blocks[index] = { type: "text", text: "" };
      break;
    case "text_delta":
      if (!blocks[index]) blocks[index] = { type: "text", text: "" };
      blocks[index].text = (blocks[index].text || "") + (update.delta || "");
      break;
    case "text_end":
      if (!blocks[index]) blocks[index] = { type: "text", text: "" };
      blocks[index].text = update.content || blocks[index].text || "";
      break;
    case "thinking_start":
      blocks[index] = { type: "thinking", thinking: "" };
      break;
    case "thinking_delta":
      if (!blocks[index]) blocks[index] = { type: "thinking", thinking: "" };
      blocks[index].thinking = (blocks[index].thinking || "") + (update.delta || "");
      break;
    case "thinking_end":
      if (!blocks[index]) blocks[index] = { type: "thinking", thinking: "" };
      blocks[index].thinking = update.content || blocks[index].thinking || "";
      break;
    case "toolcall_start":
      blocks[index] = { type: "toolCall", id: update.id, name: update.toolName, argsJson: "", arguments: null };
      state.activity = describeTask(state.task).label || "正在使用工具";
      break;
    case "toolcall_delta":
      if (blocks[index]) blocks[index].argsJson = (blocks[index].argsJson || "") + (update.delta || "");
      break;
    case "toolcall_end":
      if (blocks[index] && update.toolCall) {
        blocks[index].id = update.toolCall.id || blocks[index].id;
        blocks[index].name = update.toolCall.name || blocks[index].name;
        blocks[index].arguments = update.toolCall.arguments || {};
      }
      break;
    default:
      break;
  }
  scheduleLive();
  updateWorking();
}

function finishMessage(message) {
  if (!message) return;
  if (message.role === "assistant") {
    state.live = null;
    state.messages.push(message);
    refreshCurrentTurn();
    el.empty.hidden = true;
    // 最终答案（纯文字、没有继续调工具）出现的那一刻就收起工具卡片
    if (!contentBlocks(message).some((block) => block && block.type === "toolCall")) {
      collapseTools();
    }
    scrollBottom();
    refreshStats();
  } else if (message.role === "user") {
    // 乐观气泡对应「已经在发/插入」的消息；排队到下一轮的消息没有气泡，
    // 等它真正进入历史时才从排队区摘掉。回放旧历史时不要动当前队列。
    const settled = settleOptimisticUser(message);
    if (!settled && !state.replaying) consumeQueued(textOf(message));
    state.messages.push(message);
    // 新用户消息 = 新的一轮：渲染这一轮并追加到末尾。
    const turns = buildTurns(state.messages);
    const turn = turns[turns.length - 1];
    const nodes = turn ? turnNodes(turn, turnContext(turn)) : [];
    appendToThread(nodes);
    state.lastTurnNodes = nodes;
    el.empty.hidden = true;
    renderRail();
    scrollBottom();
  } else if (message.role === "toolResult") {
    state.messages.push(message);
    if (message.toolCallId) {
      state.toolResults.set(message.toolCallId, {
        content: message.content,
        isError: message.isError,
        durationMs: message.durationMs,
        done: true,
      });
    }
    // 孤儿结果也走重绘，它会作为独立节点出现在当前轮里。
    refreshCurrentTurn();
    scrollBottom();
  }
}

function collapseTools() {
  // 卡片始终折叠是常态：把本轮和之前的工具卡、思考卡统一收起；用户之后仍可再点开
  for (const card of el.messages.querySelectorAll(".tool")) {
    card.classList.remove("open");
    const body = card.querySelector(".tool-body");
    if (body) body.hidden = true;
  }
  state.toolOpen.clear();
  for (const card of el.messages.querySelectorAll("details.think[open]")) {
    card.removeAttribute("open");
  }
  state.openThink = false;
}

/* 工具状态一变就重绘当前轮：摘要里的进度/失败数、卡片状态都从这里更新。 */
function updateToolDom() {
  refreshCurrentTurn();
  scrollBottom();
}

/* ------------------------------------------------------------------ */
/* composer                                                            */
/* ------------------------------------------------------------------ */

// 输入框最高能长到视口的三分之一多一点：软键盘弹出或横屏时，
// 发送按钮和最后一行输入不能一起被挤出屏幕。
function maxInputHeight() {
  const viewport = window.visualViewport ? window.visualViewport.height : window.innerHeight;
  return Math.max(96, Math.min(220, Math.round(viewport * 0.36)));
}

function autosize() {
  el.input.style.height = "auto";
  el.input.style.height = Math.min(el.input.scrollHeight, maxInputHeight()) + "px";
}

function sameStringList(a, b) {
  if (a.length !== b.length) return false;
  return a.every((value, index) => value === b[index]);
}

function removeOptimistic(node) {
  const index = state.optimistic.indexOf(node);
  if (index !== -1) state.optimistic.splice(index, 1);
  if (node) node.remove();
}

function clearOptimistic() {
  for (const node of state.optimistic) node.remove();
  state.optimistic = [];
}

function addOptimisticUser(text, images) {
  const content = (images || []).concat(text ? [{ type: "text", text }] : []);
  const node = userNode({ role: "user", content });
  node.__optimisticText = text || "";
  node.__optimisticImages = (images || []).map((image) => image.data || "");
  state.optimistic.push(node);
  appendToThread([node], { beforeOptimistic: false });
  el.empty.hidden = true;
  scrollBottom(true);
  return node;
}

// 收到真实用户消息时只摘掉对应的那一个乐观气泡，不影响还在排队的其他消息。
function settleOptimisticUser(message) {
  if (!state.optimistic.length) return false;
  const text = textOf(message);
  const data = imageBlocks(message).map((block) => block.data || "");
  let index = state.optimistic.findIndex(
    (node) => node.__optimisticText === text && sameStringList(node.__optimisticImages, data),
  );
  if (index === -1) index = state.optimistic.findIndex((node) => node.__optimisticText === text);
  if (index === -1) index = 0;
  const [node] = state.optimistic.splice(index, 1);
  if (node) node.remove();
  return Boolean(node);
}

/* ------------------------------------------------------------------ */
/* queue                                                               */
/* ------------------------------------------------------------------ */

// queue_update 的字段是字符串数组；兼容以后可能变成消息对象的写法。
function queueText(value) {
  if (typeof value === "string") return value;
  if (value && typeof value.text === "string") return value.text;
  return "";
}

// 队列里只显示用户自己能看到的那部分：Skill 信封、附件说明块、绝对路径都不摊开。
function queueSummary(raw) {
  const clip = (text) => (text.length > 160 ? text.slice(0, 160) + "…" : text);
  const visible = visiblePromptText(raw).replace(/\s+/g, " ").trim();
  if (visible) return clip(visible);
  const attachment = parseAttachmentBlock(raw);
  if (attachment && attachment.files.length) return clip(attachment.files.map((file) => file.name).join("、"));
  const skill = parseSkillBlock(raw);
  if (skill) return clip("Skill：" + skill.name);
  return "（无文字内容）";
}

function queueItems() {
  // 排队区只放「等当前任务结束后再发」的 followUp。steering 已经插进当前任务，
  // 会以乐观气泡出现在线程里，不再在排队区重复显示。
  const items = [];
  for (const raw of state.queued.followUp) items.push({ raw, kind: "followUp", local: false });
  for (const item of state.queued.local) {
    items.push({ raw: item.raw, kind: "followUp", local: true, pending: item.pending });
  }
  return items;
}

function queueItemHtml(item, index) {
  const summary = queueSummary(item.raw);
  const kind = "下一轮";
  const actions =
    '<span class="queue-acts">' +
    '<button class="queue-act insert" type="button" data-act="insert-queued" data-queue-index="' + index + '"' +
    ' aria-label="插入当前任务" title="插入当前任务：不再等下一轮，直接交给正在运行的任务"' +
    (state.queueBusy ? " disabled" : "") + ">" + ICON("bolt") + "插入任务</button>" +
    '<button class="queue-act cancel" type="button" data-act="cancel-queued" data-queue-index="' + index + '"' +
    ' aria-label="取消排队" title="取消排队：退回输入框，暂不发送"' +
    (state.queueBusy ? " disabled" : "") + ">" + ICON("x") + "取消</button>" +
    "</span>";
  return (
    '<div class="queue-item is-' + item.kind + '" role="listitem" data-queue-index="' + index + '">' +
    '<span class="queue-kind">' + kind + "</span>" +
    '<span class="queue-text" title="' + escapeHtml(summary) + '">' + escapeHtml(summary) + "</span>" +
    actions +
    "</div>"
  );
}

function renderQueue() {
  const items = queueItems();
  state.queue = items.length;
  if (el.queueRail) el.queueRail.hidden = items.length === 0;
  if (el.queuePill) el.queuePill.hidden = items.length === 0;
  if (el.queueCount) el.queueCount.textContent = String(items.length);
  if (el.queueList) el.queueList.innerHTML = items.length ? items.map(queueItemHtml).join("") : "";
  syncQueueOffset();
}

// 排队区和上下文提醒条把输入框整体顶高，「回到底部」按钮要跟着抬高。
function syncQueueOffset() {
  const queue = el.queueRail && !el.queueRail.hidden ? el.queueRail.offsetHeight + 10 : 0;
  const warn = el.ctxWarnBar && !el.ctxWarnBar.hidden ? el.ctxWarnBar.offsetHeight + 10 : 0;
  const height = queue + warn;
  if (document.documentElement && document.documentElement.style) {
    document.documentElement.style.setProperty("--queue-offset", height + "px");
  }
}

function clearQueued() {
  state.queued.steering = [];
  state.queued.followUp = [];
  state.queued.local = [];
  state.queued.images = [];
  renderQueue();
}

function addLocalQueued(raw, images) {
  state.queueSeq += 1;
  const item = { id: "q" + state.queueSeq, raw, images: (images || []).slice(), pending: null };
  state.queued.local.push(item);
  if (item.images.length) state.queued.images.push({ raw, images: item.images });
  renderQueue();
  return item;
}

function removeLocalQueued(item, keepImages = false) {
  const index = state.queued.local.indexOf(item);
  if (index !== -1) state.queued.local.splice(index, 1);
  if (!keepImages && item && item.images && item.images.length) dropQueuedImages(item.raw);
  renderQueue();
}

function removeLocalByRaw(raw) {
  const index = state.queued.local.findIndex((item) => item.raw === raw);
  if (index === -1) return false;
  state.queued.local.splice(index, 1);
  return true;
}

function takeQueuedImages(raw) {
  const index = state.queued.images.findIndex((entry) => entry.raw === raw);
  if (index === -1) return [];
  const [entry] = state.queued.images.splice(index, 1);
  return entry.images || [];
}

function dropQueuedImages(raw) {
  const index = state.queued.images.findIndex((entry) => entry.raw === raw);
  if (index !== -1) state.queued.images.splice(index, 1);
}

function applyQueueUpdate(event) {
  // 插入/取消正在 clear_queue → 重新入队，中间会产生一串不完整的 queue_update。
  // 这段时间以本页刚设置的状态为准，避免排队区闪空或把还没放回去的条目图片删掉。
  if (state.queueBusy) return;
  const steering = (Array.isArray(event.steering) ? event.steering : []).map(queueText).filter(Boolean);
  const followUp = (Array.isArray(event.followUp) ? event.followUp : []).map(queueText).filter(Boolean);
  // 服务端已经确认的条目不再重复显示；还没等到确认的本地条目继续留在队列区。
  const pending = followUp.slice();
  state.queued.local = state.queued.local.filter((item) => {
    const index = pending.indexOf(item.raw);
    if (index === -1) return true;
    pending.splice(index, 1);
    return false;
  });
  state.queued.steering = steering;
  state.queued.followUp = followUp;
  // 已经不在队列里的条目不再需要保留图片，避免缓存越积越多。
  const present = new Set([...steering, ...followUp, ...state.queued.local.map((item) => item.raw)]);
  state.queued.images = state.queued.images.filter((entry) => present.has(entry.raw));
  renderQueue();
}

function consumeQueued(raw) {
  if (!raw) return;
  let changed = false;
  for (const key of ["steering", "followUp"]) {
    const index = state.queued[key].indexOf(raw);
    if (index !== -1) {
      state.queued[key].splice(index, 1);
      changed = true;
      break;
    }
  }
  if (removeLocalByRaw(raw)) changed = true;
  dropQueuedImages(raw);
  if (changed) renderQueue();
}

function removeQueuedOccurrence(queues, raw) {
  for (const key of ["steering", "followUp"]) {
    const index = queues[key].indexOf(raw);
    if (index !== -1) {
      queues[key].splice(index, 1);
      return true;
    }
  }
  return false;
}

async function sendQueuedRaw(raw, behavior, images) {
  const body = { key: state.key, message: raw, behavior };
  const list = images || takeQueuedImages(raw);
  if (list && list.length) body.images = list;
  return api("/api/chat", body);
}

// clear_queue 只返回文本；服务端会把暂存图片一起带回来，配合本页缓存尽量把每条
// 排队消息的图都拿到（刷新过页面后本页缓存是空的，只能靠服务端）。
function collectQueuedImages(data, raws) {
  const map = new Map();
  for (const raw of raws || []) {
    if (typeof raw !== "string" || map.has(raw)) continue;
    const local = takeQueuedImages(raw);
    const fromServer = data && data.images && data.images[raw];
    map.set(raw, fromServer && fromServer.length ? fromServer : local);
  }
  return map;
}

// 把排队里的消息安全地放回输入框：不覆盖已经打好的草稿，图片也一并带回来。
function restoreQueuedToComposer(raw, images) {
  const text = visiblePromptText(raw);
  if (text) {
    const current = el.input.value;
    el.input.value = current.trim() ? current.replace(/\s+$/, "") + "\n" + text : text;
  }
  for (const image of images || []) {
    if (!image || !image.data) continue;
    const mime = image.mimeType || image.mime || "image/png";
    if (state.attachments.some((item) => item.kind !== "file" && item.data === image.data)) continue;
    state.attachments.push({
      kind: "image",
      data: image.data,
      mime,
      url: "data:" + mime + ";base64," + image.data,
      name: "图片",
    });
  }
  renderAttachments();
  autosize();
  updateSendState();
  el.input.focus();
}

// 把除当前条目以外的队列按原顺序放回去；单条失败不中断，交给调用方回填输入框。
async function resendQueued(queues, images) {
  const failed = [];
  for (const raw of queues.steering) {
    try {
      await sendQueuedRaw(raw, "steer", images.get(raw) || []);
    } catch (error) {
      failed.push({ raw, error });
    }
  }
  for (const raw of queues.followUp) {
    try {
      await sendQueuedRaw(raw, "followUp", images.get(raw) || []);
    } catch (error) {
      failed.push({ raw, error });
    }
  }
  return failed;
}

// 把一条 followUp 改成 steer：pi 没有「单条出队」接口，只能用 clear_queue
// 取出完整队列，再把其余条目按原顺序放回去。
async function insertQueuedItem(item) {
  if (!item || !state.key || state.queueBusy) return;
  if (item.pending) {
    try {
      await item.pending;
    } catch {
      return;
    }
  }
  if (!queueItems().some((entry) => entry.raw === item.raw)) return;
  state.queueBusy = true;
  renderQueue();
  try {
    const response = await api("/api/command", { key: state.key, command: { type: "clear_queue" } });
    if (response && response.success === false) throw new Error(response.error || "清空排队失败");
    const data = (response && response.data) || {};
    const queues = {
      steering: Array.isArray(data.steering) ? data.steering.slice() : [],
      followUp: Array.isArray(data.followUp) ? data.followUp.slice() : [],
    };
    removeQueuedOccurrence(queues, item.raw);
    const images = collectQueuedImages(data, [item.raw, ...queues.steering, ...queues.followUp]);
    state.queued.steering = queues.steering;
    state.queued.followUp = queues.followUp;
    removeLocalByRaw(item.raw);
    renderQueue();

    const chosenImages = images.get(item.raw) || [];
    const failed = [];
    try {
      await sendQueuedRaw(item.raw, "steer", chosenImages);
    } catch (error) {
      failed.push({ raw: item.raw, error });
    }
    failed.push(...(await resendQueued(queues, images)));
    for (const entry of failed) restoreQueuedToComposer(entry.raw, images.get(entry.raw) || []);
    // 只有真正插入成功的那条才占乐观气泡；失败的已回到输入框。
    if (!failed.some((entry) => entry.raw === item.raw)) addOptimisticUser(item.raw, chosenImages);
    if (failed.length) toast("插入未全部完成，" + failed.length + " 条已放回输入框", "error");
    else toast("已插入当前任务");
  } catch (error) {
    toast("插入失败：" + error.message, "error");
  } finally {
    state.queueBusy = false;
    renderQueue();
  }
}

async function cancelQueuedItem(item) {
  if (!item || !state.key || state.queueBusy) return;
  if (item.pending) {
    try {
      await item.pending;
    } catch {
      return;
    }
  }
  if (!queueItems().some((entry) => entry.raw === item.raw)) return;
  state.queueBusy = true;
  renderQueue();
  try {
    const response = await api("/api/command", { key: state.key, command: { type: "clear_queue" } });
    if (response && response.success === false) throw new Error(response.error || "清空排队失败");
    const data = (response && response.data) || {};
    const queues = {
      steering: Array.isArray(data.steering) ? data.steering.slice() : [],
      followUp: Array.isArray(data.followUp) ? data.followUp.slice() : [],
    };
    removeQueuedOccurrence(queues, item.raw);
    const images = collectQueuedImages(data, [item.raw, ...queues.steering, ...queues.followUp]);
    state.queued.steering = queues.steering;
    state.queued.followUp = queues.followUp;
    removeLocalByRaw(item.raw);
    dropQueuedImages(item.raw);
    renderQueue();
    const failed = await resendQueued(queues, images);
    for (const entry of failed) restoreQueuedToComposer(entry.raw, images.get(entry.raw) || []);
    // 「取消排队」不丢内容：这条退回输入框，草稿不会被覆盖。
    restoreQueuedToComposer(item.raw, images.get(item.raw) || []);
    if (failed.length) toast("取消未全部完成，" + failed.length + " 条已放回输入框", "error");
    else toast("已取消排队，内容已放回输入框");
  } catch (error) {
    toast("取消排队失败：" + error.message, "error");
  } finally {
    state.queueBusy = false;
    renderQueue();
  }
}

async function sendMessage() {
  if (state.needsWorkspace) {
    openWorkspacePicker();
    return;
  }
  if (!(await ensureLiveSession())) return;
  if (state.pendingEdit) {
    await commitPendingEdit();
    return;
  }
  // 先留住输入框里的原文：下面 newSession() 会切会话并按草稿恢复输入框。
  const typedText = el.input.value;
  const text = typedText.trim();
  if (!text && !state.attachments.length) return;
  const startedFromNew = !state.key;
  if (!state.key) {
    try {
      await newSession();
    } catch (error) {
      toast("创建会话失败：" + error.message, "error");
      return;
    }
  }

  const pending = state.attachments.slice();
  if (pending.some((item) => item.kind === "file" && item.status !== "ready")) {
    toast("还有文件正在上传或失败，请处理后再发送", "error");
    return;
  }
  const images = pending
    .filter((item) => item.kind !== "file")
    .map((item) => ({ type: "image", data: item.data, mimeType: item.mime }));
  const files = pending.filter((item) => item.kind === "file" && item.storedPath);
  const message = appendAttachmentContext(text, files);
  const outgoing = message || (images.length ? "请看这张图片。" : text);
  const body = { key: state.key, message: outgoing };
  if (images.length) body.images = images;
  // 运行中默认排到下一轮；要插入当前任务，去排队区点那条消息上的按钮。
  if (state.streaming) body.behavior = "followUp";
  if (requestTooLarge(body)) {
    toast(requestTooLargeMessage(body), "error");
    return;
  }

  const previousText = typedText;
  const previousAttachments = state.attachments.slice();
  el.input.value = "";
  autosize();
  state.attachments = [];
  renderAttachments();
  updateSendState();
  closeSlash();

  // 运行中的消息先进排队区，不占线程末尾的「已发送」位置。
  const queued = state.streaming
    ? addLocalQueued(
        outgoing,
        images.map((image) => ({ type: "image", data: image.data, mimeType: image.mimeType })),
      )
    : null;
  const optimistic = queued
    ? null
    : addOptimisticUser(
        outgoing,
        images.map((image) => ({ type: "image", data: image.data, mimeType: image.mimeType })),
      );

  try {
    const request = api("/api/chat", body);
    if (queued) queued.pending = request;
    const data = await request;
    // 真正发出去了：这条会话的草稿（以及新会话的临时草稿）都清掉。
    clearDraftFor(state.file);
    if (startedFromNew) clearDraftFor(null);
    // pi 直接把消息处理掉了（例如扩展命令），没有真正进队列，就不要继续显示成排队中。
    if (queued && data && data.disposition && data.disposition !== "queued") {
      removeLocalQueued(queued);
    }
  } catch (error) {
    if (queued) removeLocalQueued(queued);
    if (optimistic) removeOptimistic(optimistic);
    el.input.value = previousText;
    state.attachments = previousAttachments;
    renderAttachments();
    autosize();
    updateSendState();
    // 发送失败、文字回到输入框：草稿也要在，别让人切走再回来时丢了。
    saveDraftNow();
    // 这句话已经属于新会话，临时键下那份旧草稿不该再冒出来。
    if (startedFromNew && state.file) clearDraftFor(null);
    toast("发送失败：" + error.message, "error");
  }
}

async function abortRun() {
  if (!state.key) return;
  try {
    await api("/api/abort", { key: state.key });
    toast("已请求停止");
    // 先清掉本地「等待确认」，再按 pi 的真实 isStreaming 核对一次：
    // 即使 agent_settled 事件漏发，界面也不会永远停在运行中。只核对这一次，不轮询。
    dispatchTask({ type: "__ui_resolved" });
    const seq = nextSessionsSeq();
    try {
      const snapshot = await api("/api/session/snapshot", { key: state.key });
      applySnapshot(snapshot, seq);
    } catch {
      /* 停止已经生效，核对失败不用再弹一次错误 */
    }
  } catch (error) {
    toast("停止失败：" + error.message, "error");
  }
}

function renderAttachments() {
  if (!state.attachments.length) {
    el.attachRow.hidden = true;
    el.attachRow.innerHTML = "";
    updateSendState();
    return;
  }
  el.attachRow.hidden = false;
  el.attachRow.innerHTML = state.attachments
    .map((item, index) => {
      if (item.kind === "file") {
        const status =
          item.status === "uploading" ? "上传中…" : item.status === "error" ? item.error || "上传失败" : formatSize(item.size);
        const cls =
          "attach-thumb attach-file" +
          (item.status === "error" ? " is-error" : item.status === "uploading" ? " is-uploading" : "");
        return (
          '<div class="' + cls + '">' +
          ICON("paperclip") +
          '<div class="attach-meta"><span class="attach-name">' + escapeHtml(item.name || "文件") + "</span>" +
          '<span class="attach-size">' + escapeHtml(status) + "</span></div>" +
          '<button type="button" data-remove="' + index + '">' + ICON("x") + "</button></div>"
        );
      }
      return (
        '<div class="attach-thumb"><img src="' + item.url + '" alt="">' +
        '<button type="button" data-remove="' + index + '">' + ICON("x") + "</button></div>"
      );
    })
    .join("");
  updateSendState();
}

function addFiles(files) {
  if (state.needsWorkspace) {
    toast("请先选择工作目录再添加文件", "error");
    openWorkspacePicker();
    return;
  }
  const list = Array.from(files || []).filter(Boolean);
  if (!list.length) return;
  const room = 6 - state.attachments.length;
  if (room <= 0) {
    toast("一次最多添加 6 个附件", "error");
    return;
  }
  if (list.length > room) toast("一次最多添加 6 个附件，已忽略多出的文件", "error");
  for (const file of list.slice(0, room)) {
    if (isInlineImageFile(file)) {
      if (file.size > 8 * 1024 * 1024) {
        toast("图片过大（上限 8MB）：" + file.name, "error");
        continue;
      }
      const reader = new FileReader();
      reader.onload = () => {
        const url = String(reader.result || "");
        const comma = url.indexOf(",");
        state.attachments.push({
          kind: "image",
          id: Math.random().toString(36).slice(2),
          name: file.name || "image",
          mime: file.type || "image/png",
          data: comma >= 0 ? url.slice(comma + 1) : url,
          url,
        });
        renderAttachments();
      };
      reader.readAsDataURL(file);
      continue;
    }
    if (file.size > 20 * 1024 * 1024) {
      toast("文件过大（上限 20MB）：" + file.name, "error");
      continue;
    }
    const item = {
      kind: "file",
      id: Math.random().toString(36).slice(2),
      name: file.name || "file",
      size: file.size,
      status: "uploading",
      error: "",
      storedPath: "",
      relativePath: "",
      note: "",
      abort: null,
    };
    state.attachments.push(item);
    renderAttachments();
    uploadWorkspaceFile(file, item);
  }
}

async function uploadWorkspaceFile(file, item) {
  const controller = new AbortController();
  item.abort = controller;
  try {
    const res = await fetch("/api/upload", {
      method: "POST",
      headers: {
        "content-type": "application/octet-stream",
        "x-filename": encodeURIComponent(file.name || "file"),
      },
      body: file,
      signal: controller.signal,
    });
    const data = await res.json().catch(() => ({}));
    if (item.abort !== controller) return;
    if (!res.ok) throw new Error(data.error || "上传失败");
    item.status = "ready";
    item.storedPath = data.path;
    item.relativePath = data.relativePath || "";
    item.size = data.size != null ? data.size : file.size;
    item.note = data.note || "";
    item.name = data.name || item.name;
  } catch (error) {
    if (error.name === "AbortError") return;
    if (item.abort !== controller) return;
    item.status = "error";
    item.error = error.message || "上传失败";
    toast("上传失败：" + item.name + " — " + item.error, "error");
  } finally {
    if (item.abort === controller) item.abort = null;
    renderAttachments();
  }
}

/* ------------------------------------------------------------------ */
/* slash commands                                                      */
/* ------------------------------------------------------------------ */

function closeSlash() {
  state.slash = null;
  closeMenu();
}

function updateSlash() {
  const value = el.input.value;
  const match = value.match(/^\/([^\s]*)$/);
  if (!match) {
    if (state.slash) closeSlash();
    return;
  }
  const query = match[1].toLowerCase();
  const items = state.commands
    .filter((command) => {
      if (command.name.startsWith("builtin:")) return false;
      if (command.name === "easy-pi-webui-tree" || command.name.startsWith("easy-pi-webui-tree:")) return false;
      return !query || command.name.toLowerCase().includes(query) || (command.description || "").toLowerCase().includes(query);
    })
    .slice(0, 9);
  // 常用任务也进 / 候选：选中后只把内容放进输入框，方便继续补细节。
  const templates = (state.templates || [])
    .filter((item) => {
      if (!query) return true;
      return String(item.title || "").toLowerCase().includes(query) ||
        String(item.prompt || "").toLowerCase().includes(query);
    })
    .slice(0, 4);
  const menu = [
    ...templates.map((item) => ({
      label: item.title,
      sub: String(item.prompt || "").slice(0, 60),
      badge: "常用",
      onClick: () => applyTemplatePrompt(item.prompt),
    })),
    ...items.map((command) => ({
      label: "/" + command.name,
      sub: command.description || "",
      badge: command.source === "skill" ? "技能" : command.source === "prompt" ? "模板" : "扩展",
      onClick: () => applyCommandName(command.name),
    })),
  ].slice(0, 9);
  if (!menu.length) {
    if (state.slash) closeSlash();
    return;
  }
  openMenu(el.composer, menu, { align: "left", preferUp: true, slash: true });
  state.slash = { items: menu, index: 0 };
  const first = el.menuLayer.querySelector(".menu-item");
  if (first) first.classList.add("active");
}

function applyCommandName(name) {
  el.input.value = "/" + name + " ";
  autosize();
  closeSlash();
  el.input.focus();
  updateSendState();
}

function moveSlash(delta) {
  if (!state.slash) return;
  const buttons = Array.from(el.menuLayer.querySelectorAll(".menu-item"));
  if (!buttons.length) return;
  state.slash.index = (state.slash.index + delta + buttons.length) % buttons.length;
  buttons.forEach((button, index) => button.classList.toggle("active", index === state.slash.index));
  buttons[state.slash.index].scrollIntoView({ block: "nearest" });
}

function chooseSlash() {
  if (!state.slash) return false;
  const buttons = Array.from(el.menuLayer.querySelectorAll(".menu-item"));
  const button = buttons[state.slash.index];
  if (button) button.click();
  return true;
}

/* ------------------------------------------------------------------ */
/* menus                                                               */
/* ------------------------------------------------------------------ */

function closeMenu() {
  if (state.menuAnchor && state.menuAnchor.getAttribute("aria-haspopup") === "menu") {
    state.menuAnchor.setAttribute("aria-expanded", "false");
  }
  el.menuLayer.hidden = true;
  el.menuLayer.innerHTML = "";
  el.menuLayer.onclick = null;
  state.menuAnchor = null;
  if (state.slash) state.slash = null;
}

function openMenu(anchor, items, options) {
  const opts = options || {};
  closeMenu();
  state.menuAnchor = anchor;
  if (anchor && anchor.getAttribute("aria-haspopup") === "menu") {
    anchor.setAttribute("aria-expanded", "true");
  }
  el.menuLayer.hidden = false;
  const menu = document.createElement("div");
  menu.className = "menu" + (opts.className ? " " + opts.className : "");

  if (opts.html) {
    menu.innerHTML = opts.html;
  } else {
  for (const item of items) {
    if (!item) continue;
    if (item.sep) {
      const sep = document.createElement("div");
      sep.className = "menu-sep";
      menu.appendChild(sep);
      continue;
    }
    if (item.labelOnly) {
      const label = document.createElement("div");
      label.className = "menu-label";
      if (item.icon) {
        label.innerHTML = '<span class="mi-ico">' + ICON(item.icon) + "</span>" +
          '<span class="menu-label-text">' + escapeHtml(item.label) + "</span>";
      } else {
        label.textContent = item.label;
      }
      menu.appendChild(label);
      continue;
    }
    if (item.info) {
      const row = document.createElement("div");
      row.className = "menu-info";
      row.innerHTML = "<span>" + escapeHtml(item.info[0]) + "</span><b>" + escapeHtml(item.info[1]) + "</b>";
      menu.appendChild(row);
      continue;
    }
    const button = document.createElement("button");
    button.type = "button";
    button.className = "menu-item" + (item.active ? " active" : "") + (item.danger ? " danger" : "");
    let html = "";
    if (item.img) html += '<span class="mi-ico">' + modelIconHtml(item.img) + "</span>";
    else if (item.icon) html += '<span class="mi-ico">' + ICON(item.icon) + "</span>";
    html += '<span class="grow"><span class="mi-label">' + escapeHtml(item.label) + "</span>";
    if (item.sub) html += '<span class="sub">' + escapeHtml(item.sub) + "</span>";
    html += "</span>";
    if (item.badge) html += '<span class="badge">' + escapeHtml(item.badge) + "</span>";
    if (item.active) html += '<span class="check">' + ICON("check") + "</span>";
    button.innerHTML = html;
    button.addEventListener("click", () => {
      closeMenu();
      if (item.onClick) item.onClick();
    });
    menu.appendChild(button);
  }
  }

  el.menuLayer.appendChild(menu);

  const rect = anchor.getBoundingClientRect();
  // 面板宽度跟触发它的按钮一致（侧栏宽度变了会跟着变）。
  if (opts.matchAnchorWidth) menu.style.width = Math.round(rect.width) + "px";

  const vv = window.visualViewport;
  const vpLeft = vv ? vv.offsetLeft : 0;
  const vpTop = vv ? vv.offsetTop : 0;
  const vpWidth = vv ? vv.width : window.innerWidth;
  const vpHeight = vv ? vv.height : window.innerHeight;
  const rootStyle = typeof getComputedStyle === "function" ? getComputedStyle(document.documentElement) : null;
  const safeInset = (name) => {
    if (!rootStyle) return 0;
    const value = parseFloat(rootStyle.getPropertyValue(name));
    return Number.isFinite(value) ? Math.max(0, value) : 0;
  };
  const safeTop = safeInset("--sat");
  const safeRight = safeInset("--sar");
  const safeBottom = safeInset("--sab");
  const safeLeft = safeInset("--sal");

  const minTop = vpTop + safeTop + 8;
  const maxBottom = vpTop + vpHeight - safeBottom - 8;
  const availHeight = Math.max(140, Math.floor(maxBottom - minTop));
  const downSpace = Math.max(0, Math.floor(maxBottom - (rect.bottom + 6)));
  const upSpace = Math.max(0, Math.floor(rect.top - 6 - minTop));
  const rawHeight = menu.offsetHeight;
  const preferUp = opts.preferUp || (rawHeight > downSpace && upSpace > downSpace);
  const chosenSpace = preferUp ? upSpace : downSpace;
  if (rawHeight > chosenSpace && chosenSpace >= 140) {
    menu.style.maxHeight = chosenSpace + "px";
  } else if (rawHeight > availHeight) {
    menu.style.maxHeight = availHeight + "px";
  }

  const width = menu.offsetWidth;
  const height = menu.offsetHeight;
  let left = opts.align === "right" ? rect.right - width : rect.left;
  left = clamp(left, vpLeft + safeLeft + 8, Math.max(vpLeft + safeLeft + 8, vpLeft + vpWidth - width - safeRight - 8));
  let top = preferUp ? rect.top - height - 6 : rect.bottom + 6;
  top = clamp(top, minTop, Math.max(minTop, maxBottom - height));
  menu.style.left = Math.round(left) + "px";
  menu.style.top = Math.round(top) + "px";

  el.menuLayer.onclick = (event) => {
    if (event.target === el.menuLayer) closeMenu();
  };
}

async function openModelMenu(anchor) {
  if (state.dormant && !(state.models && state.models.length)) {
    openMenu(
      anchor,
      [
        { label: "选择模型", labelOnly: true },
        { label: "正在读取可用模型…", labelOnly: true },
      ],
      { align: "left", preferUp: true },
    );
    const ok = await ensureLiveSession();
    if (!ok || el.menuLayer.hidden || state.menuAnchor !== anchor) return;
  }
  const models = state.models || [];
  const items = [{ label: "选择模型", labelOnly: true }];
  for (const model of models) {
    items.push({
      label: model.name || model.id,
      img: modelIcon(model),
      sub: (model.provider ? model.provider + " · " : "") + model.id + " · " + fmtTokens(model.contextWindow) + " ctx",
      active: state.model && state.model.id === model.id,
      onClick: () => selectModel(model),
    });
  }
  if (!models.length) items.push({ label: "没有可用模型", labelOnly: true });
  openMenu(anchor, items, { align: "left", preferUp: true });
}

/* ---------- 记住上次选用的模型与思考强度 ---------- */
/* pi 的 RPC 接口 set_model / set_thinking_level 不写全局默认值，
 * 所以新建会话时总会回到模型默认（思考强度是 high）。
 * 这里在浏览器本地存一份，新建会话后自己套用回去。 */

const MODEL_PREF_KEY = "piwebui.model";
const THINK_PREF_KEY = "piwebui.thinkingLevel";

function readModelPref() {
  try {
    const raw = localStorage.getItem(MODEL_PREF_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && parsed.provider && parsed.id ? parsed : null;
  } catch {
    return null;
  }
}

function writeModelPref(model) {
  if (!model || !model.provider || !model.id) return;
  try {
    localStorage.setItem(MODEL_PREF_KEY, JSON.stringify({ provider: model.provider, id: model.id }));
  } catch {
    /* ignore */
  }
}

function readThinkPref() {
  try {
    return localStorage.getItem(THINK_PREF_KEY) || "";
  } catch {
    return "";
  }
}

function writeThinkPref(level) {
  try {
    localStorage.setItem(THINK_PREF_KEY, level);
  } catch {
    /* ignore */
  }
}

/** 新建会话后套用上次选用的模型和思考强度；失败就保持 pi 的默认值。 */
async function applySavedDefaults() {
  if (!state.key) return;
  const wanted = readModelPref();
  if (wanted && state.models.some((model) => model.provider === wanted.provider && model.id === wanted.id)) {
    const same = state.model && state.model.provider === wanted.provider && state.model.id === wanted.id;
    if (!same) {
      try {
        const result = await api("/api/command", {
          key: state.key,
          command: { type: "set_model", provider: wanted.provider, modelId: wanted.id },
        });
        if (result.success !== false) {
          state.model = result.data && result.data.id ? result.data : wanted;
          // 切模型会把思考强度重置成模型默认档，重新取一次可用档位
          state.thinkingLevels = await loadThinkingLevels();
          // 快照里的上下文统计还是默认模型的（比如 128k），切完模型重新拉一次
          await refreshStats();
        }
      } catch {
        /* 模型不可用就保持默认 */
      }
    }
  }

  const level = readThinkPref();
  const levels = state.thinkingLevels || [];
  if (level && level !== state.thinkingLevel && levels.includes(level)) {
    try {
      const result = await api("/api/command", {
        key: state.key,
        command: { type: "set_thinking_level", level },
      });
      if (result.success !== false) state.thinkingLevel = level;
    } catch {
      /* 档位不被支持就保持默认 */
    }
  }

  updateChips();
}

async function selectModel(model) {
  if (!state.key) return;
  if (!(await ensureLiveSession())) return;
  try {
    const result = await api("/api/command", {
      key: state.key,
      command: { type: "set_model", provider: model.provider, modelId: model.id },
    });
    if (result.success === false) {
      toast("切换模型失败：" + (result.error || "pi 拒绝了该模型"), "error");
      return;
    }
    state.model = result.data && result.data.id ? result.data : model;
    writeModelPref(state.model);
    state.thinkingLevels = await loadThinkingLevels();
    // 上下文统计按新模型重新拉取，不刷的话还挂着旧模型的窗口大小
    await refreshStats();
    updateChips();
    toast("已切换到 " + (state.model.name || state.model.id));
  } catch (error) {
    toast("切换模型失败：" + error.message, "error");
  }
}

async function loadThinkingLevels() {
  try {
    const data = await api("/api/session/snapshot", { key: state.key });
    return data.thinkingLevels || ["off"];
  } catch {
    return state.thinkingLevels;
  }
}

function openContextMenu(anchor) {
  const stats = state.stats || {};
  const usage = stats.contextUsage || {};
  const percent =
    usage.percent === null || usage.percent === undefined ? "—" : Math.round(Number(usage.percent)) + "%";
  openMenu(
    anchor,
    [
      { label: "会话统计", labelOnly: true },
      { info: ["上下文占用", percent] },
      { info: ["已用", fmtTokens(usage.tokens) + " / " + fmtTokens(usage.contextWindow)] },
      { info: ["用户消息", stats.userMessages || 0] },
      { info: ["助手消息", stats.assistantMessages || 0] },
      { info: ["工具调用", stats.toolCalls || 0] },
      { sep: true },
      { label: "压缩上下文", icon: "refresh", onClick: () => compactSession() },
    ],
    { align: "left", preferUp: true },
  );
}

async function openThinkMenu(anchor) {
  if (state.dormant && (!state.thinkingLevels || state.thinkingLevels.length <= 1)) {
    openMenu(
      anchor,
      [
        { label: "思考深度", labelOnly: true },
        { label: "正在读取思考深度…", labelOnly: true },
      ],
      { align: "left", preferUp: true },
    );
    const ok = await ensureLiveSession();
    if (!ok || el.menuLayer.hidden || state.menuAnchor !== anchor) return;
  }
  const levels = state.thinkingLevels && state.thinkingLevels.length ? state.thinkingLevels : ["off"];
  const items = [{ label: "思考深度", labelOnly: true }];
  for (const level of levels) {
    items.push({
      label: level,
      active: state.thinkingLevel === level,
      onClick: () => selectThink(level),
    });
  }
  openMenu(anchor, items, { align: "left", preferUp: true });
}

async function selectThink(level) {
  if (!state.key) return;
  if (!(await ensureLiveSession())) return;
  try {
    const result = await api("/api/command", {
      key: state.key,
      command: { type: "set_thinking_level", level },
    });
    if (result.success === false) {
      toast("切换思考深度失败：" + (result.error || "pi 拒绝了这个级别"), "error");
      return;
    }
    state.thinkingLevel = level;
    writeThinkPref(level);
    updateChips();
  } catch (error) {
    toast("切换思考深度失败：" + error.message, "error");
  }
}

async function copySessionId(key) {
  try {
    await copyText(String(key || "").replace(/^s:/, ""));
    toast("会话 ID 已复制");
  } catch {
    toast("复制失败", "error");
  }
}

function filenameFromDisposition(header) {
  const value = String(header || "");
  const star = value.match(/filename\*=UTF-8''([^;]+)/i);
  if (star) {
    try {
      return decodeURIComponent(star[1]);
    } catch {
      /* ignore */
    }
  }
  const plain = value.match(/filename="([^"]+)"/i);
  return plain ? plain[1] : "";
}

async function exportSession(file, format) {
  if (!file) {
    toast("当前没有可导出的会话", "error");
    return;
  }
  try {
    const response = await fetch(
      "/api/session/export?file=" + encodeURIComponent(file) + "&format=" + encodeURIComponent(format || "md"),
    );
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw new Error(data.error || "HTTP " + response.status);
    }
    const blob = await response.blob();
    const name = filenameFromDisposition(response.headers.get("content-disposition")) || (format === "html" ? "会话.html" : "会话.md");
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = name;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    toast(format === "html" ? "已导出网页" : "已导出 Markdown");
  } catch (error) {
    toast("导出失败：" + error.message, "error");
  }
}

function locateSearchHit(hit) {
  const raw = String((hit && (hit.quote || hit.snippet)) || "").replace(/[…]/g, "").trim();
  if (!raw) return;
  const needle = raw.slice(0, 48);
  const find = () => {
    const nodes = el.messages.querySelectorAll(".msg");
    for (const node of nodes) {
      if (node.textContent && node.textContent.includes(needle)) {
        node.classList.add("search-flash");
        node.scrollIntoView({ block: "center" });
        return true;
      }
    }
    return false;
  };
  requestAnimationFrame(() => {
    if (!find()) setTimeout(find, 80);
  });
}

function openSessionMenu(anchor, file) {
  const session = sessionByFile(file);
  if (!session) return;
  const key = "s:" + session.id;
  openMenu(
    anchor,
    [
      { label: "重命名", icon: "edit", onClick: () => renameSession(session) },
      { label: "复制会话 ID", icon: "copy", onClick: () => copySessionId(key) },
      { sep: true },
      { label: "导出为 Markdown", icon: "file", onClick: () => exportSession(file, "md") },
      { label: "导出为网页（可离线打开）", icon: "file", onClick: () => exportSession(file, "html") },
      { sep: true },
      session.pinned
        ? { label: "取消置顶", icon: "pin", onClick: () => setPinned(file, false) }
        : { label: "置顶会话", icon: "pin", onClick: () => setPinned(file, true) },
      session.archived
        ? { label: "取消归档", icon: "archive", onClick: () => setArchived(file, false) }
        : { label: "归档会话", icon: "archive", onClick: () => setArchived(file, true) },
      { label: "删除会话", icon: "trash", danger: true, onClick: () => deleteSession(file) },
    ],
    // 侧栏靠左，菜单往右展开才不会被窗口边缘顶回去。
    { align: "left" },
  );
}

function deleteSession(file) {
  const session = state.sessions.find((item) => item.file === file);
  const label = session ? session.name || session.title : "这个会话";
  openModal({
    title: "删除会话",
    body: "<p>「" + escapeHtml(label) + "」的会话文件会被永久删除，无法恢复。</p>",
    actions: [
      { label: "取消" },
      {
        label: "删除",
        kind: "danger",
        onClick: async () => {
          try {
            await api("/api/session/delete", { file });
            toast("会话已删除");
            if (state.file === file) await newSession();
            else await refreshSessions();
          } catch (error) {
            toast("删除失败：" + error.message, "error");
          }
        },
      },
    ],
  });
}

async function setArchived(file, archived) {
  if (!file) return;
  try {
    await api("/api/archive", { file, archived });
    toast(archived ? "已归档" : "已取消归档");
    await refreshSessions();
  } catch (error) {
    toast("操作失败：" + error.message, "error");
  }
}

async function setPinned(file, pinned) {
  if (!file) return;
  try {
    await api("/api/pin", { file, pinned });
    toast(pinned ? "已置顶" : "已取消置顶");
    await refreshSessions();
  } catch (error) {
    toast("操作失败：" + error.message, "error");
  }
}

/* ------------------------------------------------------------------ */
/* modal + stats + rename                                              */
/* ------------------------------------------------------------------ */

async function openWorkspaceFile(path) {
  if (!path) return;
  let meta;
  try {
    const res = await fetch(fileApiUrl(path, "meta"));
    meta = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(meta.error || "无法打开文件");
  } catch (error) {
    toast("打不开这个文件：" + error.message, "error");
    return;
  }
  const downloadHref = fileApiUrl(path, "download");
  const isWebPage = /\.(html?|svg)$/i.test(meta.name || basename(path));
  let body = "";
  let webText = null;
  if (meta.note && !isWebPage) body += '<p class="file-preview-note">' + escapeHtml(meta.note) + "</p>";
  if (meta.preview === "image") {
    body += '<img src="' + escapeHtml(fileApiUrl(path, "preview")) + '" alt="' + escapeHtml(meta.name || "") + '">';
  } else if (meta.preview === "text") {
    try {
      const res = await fetch(fileApiUrl(path, "preview"));
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "预览失败");
      if (data.note && data.note !== meta.note) body += '<p class="file-preview-note">' + escapeHtml(data.note) + "</p>";
      if (data.preview === "text") {
        if (isWebPage) {
          webText = data.text || "";
          body +=
            '<p class="file-preview-note">沙箱预览：页面里的脚本被隔离，读不到本界面的数据。</p>' +
            '<div class="file-preview-tabs">' +
            '<button type="button" class="btn primary" data-view="page">网页预览</button>' +
            '<button type="button" class="btn" data-view="source">源码</button>' +
            "</div>" +
            '<div class="file-preview-page"></div>' +
            '<div class="file-preview-source" hidden></div>';
        } else {
          body += "<pre>" + escapeHtml(data.text || "") + "</pre>";
        }
      }
      else if (data.note) body += '<p class="file-preview-note">' + escapeHtml(data.note) + "</p>";
    } catch (error) {
      toast("预览失败：" + error.message, "error");
      return;
    }
  } else if (!meta.note) {
    body += '<p class="file-preview-note">此格式不在本界面预览，请下载后用本机应用打开。</p>';
  }
  const handle = openModal({
    title: (meta.name || basename(path)) + (meta.size != null ? " · " + formatSize(meta.size) : ""),
    body: '<div class="file-preview">' + body + "</div>",
    actions: [
      {
        label: "下载",
        kind: "primary",
        onClick: () => {
          const link = document.createElement("a");
          link.href = downloadHref;
          link.download = meta.name || "";
          document.body.appendChild(link);
          link.click();
          link.remove();
          return false;
        },
      },
      { label: "关闭" },
    ],
  });
  if (webText !== null) {
    handle.card.classList.add("modal-wide");
    const pageBox = handle.card.querySelector(".file-preview-page");
    const sourceBox = handle.card.querySelector(".file-preview-source");
    const iframe = document.createElement("iframe");
    iframe.className = "file-preview-frame";
    iframe.setAttribute("sandbox", "allow-scripts");
    iframe.srcdoc = webText;
    pageBox.appendChild(iframe);
    sourceBox.innerHTML = "<pre>" + escapeHtml(webText) + "</pre>";
    const viewButtons = handle.card.querySelectorAll(".file-preview-tabs [data-view]");
    const setView = (view) => {
      pageBox.hidden = view !== "page";
      sourceBox.hidden = view !== "source";
      for (const b of viewButtons) b.classList.toggle("primary", b.getAttribute("data-view") === view);
    };
    for (const b of viewButtons) b.addEventListener("click", () => setView(b.getAttribute("data-view")));
  }
}

function openModal(options) {
  el.modalLayer.hidden = false;
  el.modalLayer.innerHTML = "";
  const locked = Boolean(options.locked);
  const card = document.createElement("div");
  card.className = "modal" + (options.className ? " " + options.className : "");
  card.innerHTML =
    '<div class="modal-head"><h3>' + escapeHtml(options.title || "") + "</h3>" +
    (locked ? "" : '<button class="icon-btn" type="button" data-close>' + ICON("x") + "</button>") +
    "</div>" +
    '<div class="modal-body">' + (options.body || "") + "</div>" +
    '<div class="modal-foot"></div>';
  const foot = card.querySelector(".modal-foot");
  for (const action of options.actions || []) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "btn " + (action.kind || "");
    button.textContent = action.label;
    button.addEventListener("click", () => {
      const keep = action.onClick ? action.onClick(card) : undefined;
      if (keep !== false) close();
    });
    foot.appendChild(button);
  }
  el.modalLayer.appendChild(card);
  el.modalLayer.onclick = locked
    ? null
    : (event) => {
        if (event.target === el.modalLayer) close();
      };

  function close() {
    el.modalLayer.hidden = true;
    el.modalLayer.innerHTML = "";
    el.modalLayer.onclick = null;
    if (options.onClose) options.onClose();
  }

  const closeBtn = card.querySelector("[data-close]");
  if (closeBtn) closeBtn.addEventListener("click", close);
  return { card, close };
}

function closeEventStreams() {
  if (state.es) {
    state.es.close();
    state.es = null;
  }
  if (state.statusEs) {
    state.statusEs.close();
    state.statusEs = null;
  }
}

function openAuthModal({ onAuthenticated } = {}) {
  if (state.authModalOpen) return;
  state.authModalOpen = true;
  let submitting = false;

  const modal = openModal({
    title: "输入访问密码",
    className: "modal-auth",
    locked: true,
    body:
      '<p class="auth-hint">此服务已启用访问密码保护，请输入密码后继续。</p>' +
      '<input class="field" id="authPasswordInput" type="password" autocomplete="current-password" placeholder="访问密码">' +
      '<div class="auth-error" id="authError" hidden></div>',
    actions: [
      {
        label: "登录",
        kind: "primary",
        onClick: () => {
          void submit();
          return false;
        },
      },
    ],
    onClose: () => {
      state.authModalOpen = false;
    },
  });

  const input = modal.card.querySelector("#authPasswordInput");
  const errorBox = modal.card.querySelector("#authError");
  const submitBtn = modal.card.querySelector(".btn.primary");

  async function submit() {
    if (submitting) return;
    const password = input.value;
    if (!password) {
      errorBox.textContent = "请输入访问密码";
      errorBox.hidden = false;
      input.focus();
      return;
    }
    submitting = true;
    errorBox.hidden = true;
    submitBtn.disabled = true;
    submitBtn.textContent = "登录中…";
    try {
      await api("/api/auth/login", { password }, { skipAuthPrompt: true });
      state.authEnabled = true;
      modal.close();
      if (onAuthenticated) onAuthenticated();
    } catch (error) {
      errorBox.textContent = error.message || "登录失败";
      errorBox.hidden = false;
      input.focus();
      input.select();
    } finally {
      submitting = false;
      if (document.body.contains(submitBtn)) {
        submitBtn.disabled = false;
        submitBtn.textContent = "登录";
      }
    }
  }

  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      void submit();
    }
  });
  input.focus();
}

async function logoutAuth() {
  try {
    await api("/api/auth/logout", {}, { skipAuthPrompt: true });
  } catch {
    /* ignore */
  }
  closeEventStreams();
  openAuthModal({ onAuthenticated: () => location.reload() });
}

function renameSession(session) {
  const current = !session || "s:" + session.id === state.key;
  const key = current ? state.key : "s:" + session.id;
  const initial = current ? state.sessionName || sessionTitle() : session.name || session.title || "";
  openModal({
    title: "重命名",
    body: '<input class="field" id="renameInput" value="' + escapeHtml(initial) + '">',
    actions: [
      { label: "取消" },
      {
        label: "保存",
        kind: "primary",
        onClick: (card) => {
          const value = card.querySelector("#renameInput").value.trim();
          saveName(value, key, current);
        },
      },
    ],
    onClose: () => {},
  });
  const input = el.modalLayer.querySelector("#renameInput");
  if (input) {
    input.focus();
    input.select();
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        const value = input.value.trim();
        el.modalLayer.hidden = true;
        el.modalLayer.innerHTML = "";
        saveName(value, key, current);
      }
    });
  }
}

async function saveName(name, key, current) {
  if (!key) return;
  if (!name) {
    toast("名字不能为空", "error");
    return;
  }
  // 请求期间用户可能已经切到别的会话：文件/是否当前会话都要在 await 前定下来。
  const wasCurrent = Boolean(current) && state.key === key;
  const file = wasCurrent ? state.file : sessionFileForKey(key);
  // 改的是当前这个只读会话：先唤醒再改名。
  if (wasCurrent && state.dormant && !(await ensureLiveSession())) return;
  try {
    await api("/api/rename", { key, name });
    const value = rememberSessionName(file, name);
    if (wasCurrent && state.key === key) {
      state.sessionName = value;
      updateHeader();
    }
    renderSessions();
    refreshSessions();
    toast("已重命名");
  } catch (error) {
    const message = String((error && error.message) || "");
    // 重命名是发给那个会话的 pi 进程的：进程不在了（闲置回收）就改不了。
    toast(
      message.includes("unknown session") ? "这个会话已不在运行，打开它之后才能改名" : "重命名失败：" + message,
      "error",
    );
  }
}

async function compactSession() {
  if (!state.key) return;
  if (!(await ensureLiveSession())) return;
  toast("正在压缩上下文…");
  try {
    const result = await api("/api/command", { key: state.key, command: { type: "compact" } });
    if (result.success === false) {
      toast("压缩失败：" + (result.error || "未知错误"), "error");
      return;
    }
    toast("上下文已压缩");
    refreshStats();
  } catch (error) {
    toast("压缩失败：" + error.message, "error");
  }
}

/* ------------------------------------------------------------------ */
/* extension dialogs                                                   */
/* ------------------------------------------------------------------ */

function handleUiRequest(request) {
  if (!request || !request.method) return;
  if (request.method === "notify") {
    toast(request.message || "", request.notifyType === "error" ? "error" : "");
    return;
  }
  if (request.method === "setTitle") {
    document.title = request.title || "Easy-Pi WebUI";
    return;
  }
  if (request.method === "set_editor_text") {
    el.input.value = request.text || "";
    autosize();
    updateSendState();
    return;
  }
  if (request.method === "setStatus") {
    if (request.statusText && state.task.connection === "open") setStatus(request.statusText);
    return;
  }
  if (request.method === "setWidget" || request.method === "setWorkingMessage") return;
  if (["confirm", "select", "input", "editor"].includes(request.method)) showUiDialog(request);
}

function respondUi(id, payload) {
  if (!state.key) return;
  api("/api/ui", { key: state.key, id, payload }).catch((error) => toast("响应失败：" + error.message, "error"));
}

function showUiDialog(request) {
  const id = request.id;
  let dialog = null;
  let responded = false;
  let timer = 0;

  const dismiss = () => {
    if (timer) clearTimeout(timer);
    if (responded) return;
    responded = true;
    dispatchTask({ type: "__ui_resolved", id, cancelled: true });
    respondUi(id, { cancelled: true });
    updateWorking();
  };

  const finish = (payload) => {
    responded = true;
    if (timer) clearTimeout(timer);
    dispatchTask({ type: "__ui_resolved", id, cancelled: Boolean(payload && payload.cancelled) });
    respondUi(id, payload);
    if (dialog) dialog.close();
    updateWorking();
  };

  if (request.timeout) {
    timer = setTimeout(() => {
      if (dialog) dialog.close();
    }, request.timeout + 300);
  }

  if (request.method === "confirm") {
    dialog = openModal({
      title: request.title || "确认",
      body: "<p>" + escapeHtml(request.message || "") + "</p>",
      actions: [
        { label: "拒绝", onClick: () => finish({ confirmed: false }) },
        { label: "允许", kind: "primary", onClick: () => finish({ confirmed: true }) },
      ],
      onClose: dismiss,
    });
    return;
  }

  if (request.method === "select") {
    const options = Array.isArray(request.options) ? request.options : [];
    dialog = openModal({
      title: request.title || "请选择",
      body: '<div class="options"></div>',
      actions: [{ label: "取消", onClick: () => finish({ cancelled: true }) }],
      onClose: dismiss,
    });
    const box = dialog.card.querySelector(".options");
    for (const option of options) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = option;
      button.addEventListener("click", () => finish({ value: option }));
      box.appendChild(button);
    }
    return;
  }

  if (request.method === "input") {
    dialog = openModal({
      title: request.title || "输入",
      body: '<input class="field" id="uiInput" placeholder="' + escapeHtml(request.placeholder || "") + '">',
      actions: [
        { label: "取消", onClick: () => finish({ cancelled: true }) },
        {
          label: "确定",
          kind: "primary",
          onClick: (card) => {
            const value = card.querySelector("#uiInput").value;
            finish({ value });
          },
        },
      ],
      onClose: dismiss,
    });
    const input = dialog.card.querySelector("#uiInput");
    input.focus();
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") finish({ value: input.value });
    });
    return;
  }

  if (request.method === "editor") {
    dialog = openModal({
      title: request.title || "编辑",
      body: '<textarea class="field" id="uiEditor"></textarea>',
      actions: [
        { label: "取消", onClick: () => finish({ cancelled: true }) },
        {
          label: "保存",
          kind: "primary",
          onClick: (card) => finish({ value: card.querySelector("#uiEditor").value }),
        },
      ],
      onClose: dismiss,
    });
    const area = dialog.card.querySelector("#uiEditor");
    area.value = request.prefill || "";
    area.focus();
  }
}

/* ------------------------------------------------------------------ */
/* theme + shortcuts + wiring                                          */
/* ------------------------------------------------------------------ */

const systemTheme = window.matchMedia("(prefers-color-scheme: dark)");

function resolvedTheme(mode) {
  if (mode === "system") return systemTheme.matches ? "dark" : "light";
  return mode === "light" ? "light" : "dark";
}

const THEME_CYCLE = ["light", "dark", "system"];
const THEME_LABELS = { light: "浅色", dark: "深色", system: "跟随系统" };

function themePreference(mode) {
  return mode === "light" || mode === "system" ? mode : "dark";
}

function nextTheme(mode) {
  const current = themePreference(mode);
  return THEME_CYCLE[(THEME_CYCLE.indexOf(current) + 1) % THEME_CYCLE.length];
}

const SKIN_TOPBAR_COLORS = {
  classic: { light: "#ffffff", dark: "#000000" },
  paper: { light: "#f3efe6", dark: "#191410" },
  cyber: { light: "#f8f9fc", dark: "#090a12" },
  "sea-salt": { light: "#e6eef2", dark: "#0e171c" },
  aurora: { light: "#eef4fb", dark: "#07101f" },
  mint: { light: "#eef3ee", dark: "#0f1713" },
};

function themeColorFor(skinId, theme) {
  const skin = resolveSkinId(skinId);
  const palette = SKIN_TOPBAR_COLORS[skin] || SKIN_TOPBAR_COLORS.classic;
  return theme === "light" ? palette.light : palette.dark;
}

function syncThemeColor() {
  const meta = document.querySelector('meta[name="theme-color"]');
  if (!meta) return;
  const resolved = document.documentElement.dataset.theme === "light" ? "light" : "dark";
  const skin = resolveSkinId(document.documentElement.dataset.skin || currentSkin());
  meta.setAttribute("content", themeColorFor(skin, resolved));
}

function applyTheme(mode) {
  const next = themePreference(mode);
  const resolved = resolvedTheme(next);
  document.documentElement.dataset.theme = resolved;
  document.documentElement.dataset.mode = next;
  try {
    localStorage.setItem("piwebui.theme", next);
  } catch {
    /* ignore */
  }
  syncThemeColor();
}

const SKINS = [
  { id: "classic", label: "单色反差" },
  { id: "paper", label: "赭红纸本" },
  { id: "cyber", label: "赛博终端" },
  { id: "sea-salt", label: "蓝调海盐" },
  { id: "aurora", label: "极光玻璃" },
  { id: "mint", label: "薄荷陶瓷" },
];

// 旧备份皮肤的 id，迁移到正式皮肤上，避免已选的人被重置成默认皮肤。
const SKIN_ALIASES = { "mint-clay": "mint" };

function resolveSkinId(id) {
  const resolved = SKIN_ALIASES[id] || id;
  return SKINS.some((skin) => skin.id === resolved) ? resolved : SKINS[0].id;
}

function currentSkin() {
  try {
    return resolveSkinId(localStorage.getItem("piwebui.skin"));
  } catch {
    return SKINS[0].id;
  }
}

function applySkin(id) {
  const skin = resolveSkinId(id);
  document.documentElement.dataset.skin = skin;
  try {
    localStorage.setItem("piwebui.skin", skin);
  } catch {
    /* ignore */
  }
  syncThemeColor();
}

const SESSION_LAYOUT_KEY = "piwebui.sessionLayout";

// 默认分组：没有存过偏好的用户首次使用就是分组；存过平铺/分组的一律照旧。
function currentSessionLayout() {
  try {
    return localStorage.getItem(SESSION_LAYOUT_KEY) === "flat" ? "flat" : "grouped";
  } catch {
    return "grouped";
  }
}

function applySessionLayout(layout) {
  const next = layout === "grouped" ? "grouped" : "flat";
  state.sessionLayout = next;
  try {
    localStorage.setItem(SESSION_LAYOUT_KEY, next);
  } catch {
    /* ignore */
  }
  renderSessions();
}

function openSettingsMenu(anchor) {
  // 同一个按钮再点一次就收起：菜单已经开在这个锚点上时直接关掉。
  if (!el.menuLayer.hidden && state.menuAnchor === anchor) {
    closeMenu();
    return;
  }
  const mode = themePreference(document.documentElement.dataset.mode);
  const notifyOn = notifyEnabled();
  const soundMode = currentSoundMode();
  const layout = currentSessionLayout();
  openMenu(anchor, [
    { labelOnly: true, label: "通知", icon: notifyOn ? "bell" : "bell-off" },
    { label: "开", active: notifyOn, onClick: () => void setNotifyPref(true) },
    { label: "关", active: !notifyOn, onClick: () => void setNotifyPref(false) },
    { sep: true },
    { labelOnly: true, label: "提示音", icon: soundMode === "off" ? "bell-off" : "bolt" },
    { label: "关", active: soundMode === "off", onClick: () => setSoundMode("off") },
    { label: "仅后台时响", active: soundMode === "background", onClick: () => setSoundMode("background") },
    { label: "总是响", active: soundMode === "always", onClick: () => setSoundMode("always") },
    { sep: true },
    { labelOnly: true, label: "对话", icon: "bubble" },
    { label: "分组", active: layout === "grouped", onClick: () => applySessionLayout("grouped") },
    { label: "平铺", active: layout === "flat", onClick: () => applySessionLayout("flat") },
    { sep: true },
    { labelOnly: true, label: "明暗", icon: mode === "light" ? "sun" : mode === "dark" ? "moon" : "monitor" },
    { label: THEME_LABELS.light, active: mode === "light", onClick: () => applyTheme("light") },
    { label: THEME_LABELS.dark, active: mode === "dark", onClick: () => applyTheme("dark") },
    { label: THEME_LABELS.system, active: mode === "system", onClick: () => applyTheme("system") },
    { sep: true },
    { labelOnly: true, label: "皮肤", icon: "shirt" },
    ...SKINS.map((skin) => ({
      label: skin.label,
      active: currentSkin() === skin.id,
      onClick: () => applySkin(skin.id),
    })),
    ...(state.authEnabled
      ? [{ sep: true }, { label: "退出登录", danger: true, onClick: () => void logoutAuth() }]
      : []),
  ], { align: "right", className: "settings-menu" });
}

function sidebarVisible() {
  if (window.innerWidth <= 900) return el.app.classList.contains("sidebar-open");
  return !el.app.classList.contains("sidebar-hidden");
}

function prefersReducedSidebarMotion() {
  return Boolean(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
}

const SIDEBAR_TOGGLE_MS = 200;
let sidebarToggleTimer = 0;
let cancelSidebarSettle = null;

function finishSidebarToggle() {
  if (cancelSidebarSettle) cancelSidebarSettle();
  if (sidebarToggleTimer) {
    clearTimeout(sidebarToggleTimer);
    sidebarToggleTimer = 0;
  }
  el.app.classList.remove("sidebar-animating");
  syncSidebarAvailability();
}

function syncSidebarAvailability() {
  if (!el.sidebar) return;
  if (sidebarVisible()) el.sidebar.removeAttribute("inert");
  else el.sidebar.setAttribute("inert", "");
}

function beginSidebarToggle() {
  if (cancelSidebarSettle) cancelSidebarSettle();
  if (prefersReducedSidebarMotion()) {
    finishSidebarToggle();
    return;
  }
  el.app.classList.add("sidebar-animating");
  if (sidebarToggleTimer) clearTimeout(sidebarToggleTimer);
  sidebarToggleTimer = setTimeout(finishSidebarToggle, SIDEBAR_TOGGLE_MS + 40);
}

function syncNavToggle() {
  const label = sidebarVisible() ? "收起侧栏" : "展开侧栏";
  el.menuBtn.title = label;
  el.menuBtn.setAttribute("aria-label", label);
  syncSidebarAvailability();
}

function toggleSidebar() {
  if (window.innerWidth <= 900) {
    const opening = !el.app.classList.contains("sidebar-open");
    if (opening && document.activeElement === el.input) el.input.blur();
    el.app.classList.toggle("sidebar-open");
  } else {
    el.app.classList.toggle("sidebar-hidden");
    try {
      localStorage.setItem("piwebui.sidebar", el.app.classList.contains("sidebar-hidden") ? "hidden" : "shown");
    } catch {
      /* ignore */
    }
  }
  beginSidebarToggle();
  syncNavToggle();
  requestAnimationFrame(updateRailVisibility);
}

// ⌘F 直接进搜索框。侧栏收起时先展开，否则输入框是 inert 的，focus() 无效。
function focusSessionSearch() {
  if (!sidebarVisible()) toggleSidebar();
  el.search.focus();
  el.search.select();
}

function initSidebarResizer() {
  try {
    const saved = Number(localStorage.getItem("piwebui.sidebarWidth") || 0);
    if (saved >= 220 && saved <= 520 && window.innerWidth > 900) {
      const width = Math.min(saved, Math.round(window.innerWidth * 0.45));
      el.app.style.setProperty("--sidebar-w", Math.round(width) + "px");
    }
  } catch {
    /* ignore */
  }

  let dragging = false;
  let startX = 0;
  let startWidth = 0;

  const onMove = (event) => {
    if (!dragging) return;
    const max = Math.max(260, Math.min(520, Math.round(window.innerWidth * 0.45)));
    const width = clamp(startWidth + event.clientX - startX, 220, max);
    el.app.style.setProperty("--sidebar-w", Math.round(width) + "px");
  };

  const stop = () => {
    if (!dragging) return;
    dragging = false;
    document.body.classList.remove("resizing");
    try {
      localStorage.setItem("piwebui.sidebarWidth", String(Math.round(el.sidebar.getBoundingClientRect().width)));
    } catch {
      /* ignore */
    }
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", stop);
    renderRail();
  };

  el.resizer.addEventListener("pointerdown", (event) => {
    if (window.innerWidth <= 900) return;
    event.preventDefault();
    dragging = true;
    startX = event.clientX;
    startWidth = el.sidebar.getBoundingClientRect().width;
    document.body.classList.add("resizing");
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", stop);
  });

  el.resizer.addEventListener("dblclick", () => {
    el.app.style.setProperty("--sidebar-w", "248px");
    try {
      localStorage.setItem("piwebui.sidebarWidth", "248");
    } catch {
      /* ignore */
    }
    renderRail();
  });
}

/* ------------------------------------------------------------------ */
/* 常用任务模板                                                        */
/* ------------------------------------------------------------------ */

function renderSuggestions() {
  if (!el.suggestions) return;
  const list = (state.templates || []).slice(0, 8);
  let html = "";
  for (const item of list) {
    const title = item.title || item.prompt || "常用任务";
    html +=
      '<button type="button" data-suggest="' + escapeHtml(item.prompt || "") + '" title="' +
      escapeHtml(item.prompt || "") + '">' + escapeHtml(title) + "</button>";
  }
  html += '<button type="button" class="suggest-manage" data-manage-templates>管理常用</button>';
  el.suggestions.innerHTML = html;
}

async function loadTemplates() {
  try {
    const data = await api("/api/templates");
    state.templates = Array.isArray(data.templates) ? data.templates : [];
    state.templatesCustomized = Boolean(data.customized);
    renderSuggestions();
  } catch {
    /* 后端暂时不可用：保留现有卡片 */
  }
}

function applyTemplatePrompt(prompt) {
  el.input.value = String(prompt || "");
  autosize();
  updateSendState();
  scheduleDraftSave();
  closeSlash();
  el.input.focus();
}

async function submitTemplate(body, modal) {
  try {
    const data = await api("/api/templates", body);
    state.templates = Array.isArray(data.templates) ? data.templates : [];
    state.templatesCustomized = Boolean(data.customized);
    renderSuggestions();
    if (modal) modal.close();
    toast(body.action === "delete" ? "已删除" : body.action === "reset" ? "已恢复默认" : "已保存");
    openTemplateManager();
  } catch (error) {
    toast("保存常用任务失败：" + error.message, "error");
  }
}

async function openTemplateManager() {
  let data;
  try {
    data = await api("/api/templates");
  } catch (error) {
    toast("读取常用任务失败：" + error.message, "error");
    return;
  }
  state.templates = Array.isArray(data.templates) ? data.templates : [];
  state.templatesCustomized = Boolean(data.customized);
  renderSuggestions();

  const rows = state.templates
    .map((item, index) => (
      '<div class="tpl-row" data-tpl-index="' + index + '">' +
      '<div class="tpl-main"><b>' + escapeHtml(item.title) + "</b>" +
      '<span class="tpl-scope">' + (item.scope === "global" ? "全部项目" : "仅当前项目") + "</span>" +
      "<p>" + escapeHtml(String(item.prompt || "").slice(0, 120)) + "</p></div>" +
      '<button type="button" class="tpl-op" data-tpl-edit="' + index + '">编辑</button>' +
      '<button type="button" class="tpl-op danger" data-tpl-del="' + index + '">删除</button>' +
      "</div>"
    ))
    .join("");

  const body =
    '<div class="tpl-manage">' +
    '<div class="tpl-list">' + (rows || '<p class="tpl-empty">还没有自定义常用任务。</p>') + "</div>" +
    '<div class="tpl-form">' +
    '<input class="field" id="tplTitle" maxlength="60" placeholder="短标题，例如：检查最近的改动">' +
    '<textarea class="field" id="tplPrompt" maxlength="4000" placeholder="点选后填入输入框的完整内容（不会自动发送）"></textarea>' +
    '<div class="tpl-scope-pick">' +
    '<label><input type="radio" name="tplScope" value="workspace" checked> 仅当前项目</label>' +
    '<label><input type="radio" name="tplScope" value="global"> 全部项目</label>' +
    "</div>" +
    '<div class="tpl-actions">' +
    '<button type="button" class="btn" data-tpl-reset>恢复默认</button>' +
    '<button type="button" class="btn primary" data-tpl-save>保存这条</button>' +
    "</div></div></div>";

  const modal = openModal({ title: "管理常用任务", body, actions: [{ label: "关闭" }] });
  const card = modal.card;
  let editing = null;

  const titleNode = () => card.querySelector("#tplTitle");
  const promptNode = () => card.querySelector("#tplPrompt");
  const scopeNode = () => Array.from(card.querySelectorAll('input[name="tplScope"]')).find((node) => node.checked);
  const scopeButtons = () => Array.from(card.querySelectorAll('input[name="tplScope"]'));

  const fill = (item) => {
    editing = item ? { id: item.id, scope: item.scope === "global" ? "global" : "workspace" } : null;
    const title = titleNode();
    const prompt = promptNode();
    if (title) title.value = item ? item.title : "";
    if (prompt) prompt.value = item ? item.prompt : "";
    for (const node of scopeButtons()) node.checked = node.value === (editing ? editing.scope : "workspace");
    const save = card.querySelector("[data-tpl-save]");
    if (save) save.textContent = editing ? "保存修改" : "保存这条";
  };

  card.addEventListener("click", (event) => {
    const edit = event.target.closest("[data-tpl-edit]");
    if (edit) {
      const item = state.templates[Number(edit.getAttribute("data-tpl-edit"))];
      if (item) fill(item);
      return;
    }
    const remove = event.target.closest("[data-tpl-del]");
    if (remove) {
      const item = state.templates[Number(remove.getAttribute("data-tpl-del"))];
      if (!item) return;
      submitTemplate(
        { action: "delete", id: item.id, scope: item.scope === "global" ? "global" : "workspace" },
        modal,
      );
      return;
    }
    if (event.target.closest("[data-tpl-save]")) {
      const scope = scopeNode();
      const payload = {
        action: "save",
        title: titleNode() ? titleNode().value.trim() : "",
        prompt: promptNode() ? promptNode().value : "",
        scope: scope ? scope.value : "workspace",
      };
      if (editing) payload.id = editing.id;
      submitTemplate(payload, modal);
      return;
    }
    if (event.target.closest("[data-tpl-reset]")) {
      if (typeof window.confirm === "function" && !window.confirm("清空所有自定义常用任务，恢复默认的 4 条？")) return;
      submitTemplate({ action: "reset" }, modal);
    }
  });
}

function bindEvents() {
  const startNewChat = () => {
    if (window.innerWidth <= 900 && document.activeElement === el.input) el.input.blur();
    if (window.innerWidth <= 900 && el.app.classList.contains("sidebar-open")) {
      el.app.classList.remove("sidebar-open");
      beginSidebarToggle();
      syncNavToggle();
    }
    newSession({ resetComposer: true }).catch((error) => toast("新建失败：" + error.message, "error"));
  };
  el.newChat.addEventListener("click", startNewChat);
  if (el.mobileNewChatBtn) el.mobileNewChatBtn.addEventListener("click", startNewChat);
  el.brand.addEventListener("click", (event) => {
    event.preventDefault();
    startNewChat();
  });

  el.sessionList.addEventListener("click", (event) => {
    const loadMore = event.target.closest("[data-load-more]");
    if (loadMore) {
      loadMore.disabled = true;
      // 服务端一页最多 1000；到顶后再点也不会更多，交给搜索。
      state.sessionsLimit = Math.min(1000, state.sessionsLimit + 80);
      refreshSessions().finally(() => {
        if (document.body.contains(loadMore)) loadMore.disabled = false;
      });
      return;
    }

    const pinnedToggle = event.target.closest("[data-toggle-pinned]");
    if (pinnedToggle) {
      state.pinnedOpen = !state.pinnedOpen;
      renderSessions();
      return;
    }

    const chatsToggle = event.target.closest("[data-toggle-chats]");
    if (chatsToggle) {
      state.chatsOpen = !state.chatsOpen;
      renderSessions();
      return;
    }

    const toggle = event.target.closest("[data-toggle-archive]");
    if (toggle) {
      state.archivedOpen = !state.archivedOpen;
      renderSessions();
      return;
    }

    const pinButton = event.target.closest("[data-pin-file]");
    if (pinButton) {
      event.stopPropagation();
      const file = pinButton.getAttribute("data-pin-file");
      const session = state.sessions.find((item) => item.file === file);
      setPinned(file, !(session && session.pinned));
      return;
    }

    const archiveButton = event.target.closest("[data-archive-file]");
    if (archiveButton) {
      event.stopPropagation();
      setArchived(archiveButton.getAttribute("data-archive-file"), true);
      return;
    }

    const menuButton = event.target.closest("[data-menu-file]");
    if (menuButton) {
      event.stopPropagation();
      openSessionMenu(menuButton, menuButton.getAttribute("data-menu-file"));
      return;
    }

    const button = event.target.closest("[data-file]");
    if (!button) return;
    const file = button.getAttribute("data-file");
    openSession(file).then(() => {
      const hit = ((state.search && state.search.results) || []).find((item) => item.file === file);
      if (hit) locateSearchHit(hit);
    })
      .then(() => {
        if (window.innerWidth <= 900) {
          el.app.classList.remove("sidebar-open");
          beginSidebarToggle();
          syncNavToggle();
        }
      })
      .catch((error) => toast("打开会话失败：" + error.message, "error"));
  });

  el.search.addEventListener("input", () => {
    state.filter = el.search.value;
    syncSearchClear();
    const query = state.filter.trim();
    if (!query) {
      clearSessionSearch();
      renderSessions();
      return;
    }
    scheduleSessionSearch(query);
    renderSessions();
  });

  if (el.searchClear) {
    el.searchClear.addEventListener("click", () => {
      el.search.value = "";
      state.filter = "";
      syncSearchClear();
      clearSessionSearch();
      renderSessions();
      el.search.focus();
    });
  }

  el.menuBtn.addEventListener("click", toggleSidebar);
  el.scrim.addEventListener("click", () => {
    el.app.classList.remove("sidebar-open");
    beginSidebarToggle();
    syncNavToggle();
  });

  el.settingsBtn.addEventListener("click", () => openSettingsMenu(el.settingsBtn));
  el.workspaceChip.addEventListener("click", () => (state.needsWorkspace ? openWorkspacePicker() : openWorkspaceMenu()));
  el.emptyPickBtn.addEventListener("click", openWorkspacePicker);
  el.modelChip.addEventListener("click", () => openModelMenu(el.modelChip));
  el.thinkChip.addEventListener("click", () => openThinkMenu(el.thinkChip));
  el.ctxChip.addEventListener("click", () => openContextMenu(el.ctxChip));
  el.tokChip.addEventListener("click", () => openTokenMenu(el.tokChip));

  if (el.ctxWarnCompact) {
    el.ctxWarnCompact.addEventListener("click", () => {
      if (el.ctxWarnBar) el.ctxWarnBar.hidden = true;
      syncQueueOffset();
      compactSession();
    });
  }
  if (el.ctxWarnDismiss) {
    el.ctxWarnDismiss.addEventListener("click", () => {
      state.ctxWarnDismissedFor = state.key || "";
      updateCtxWarning();
    });
  }

  el.attachBtn.addEventListener("click", () => el.fileInput.click());
  el.fileInput.addEventListener("change", () => {
    addFiles(el.fileInput.files || []);
    el.fileInput.value = "";
  });

  el.input.addEventListener("input", () => {
    autosize();
    updateSendState();
    updateSlash();
    scheduleDraftSave();
  });

  el.input.addEventListener("keydown", (event) => {
    // IME 组合中一律不当作发送：部分旧版 Safari 只报 keyCode 229 而不给 isComposing
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter" && !event.shiftKey) {
      if (state.slash && chooseSlash()) {
        event.preventDefault();
        return;
      }
      // 触屏软键盘上按 Enter 应允许换行，点右侧发送键提交；桌面端保持 Enter 发送。
      const coarse = Boolean(window.matchMedia && window.matchMedia("(pointer: coarse)").matches);
      if (coarse) return;
      event.preventDefault();
      if (!state.streaming && el.sendBtn.disabled) return;
      sendMessage();
    }
    if (state.slash && event.key === "ArrowDown") {
      event.preventDefault();
      moveSlash(1);
    }
    if (state.slash && event.key === "ArrowUp") {
      event.preventDefault();
      moveSlash(-1);
    }
    if (state.slash && event.key === "Tab") {
      event.preventDefault();
      chooseSlash();
    }
    if (event.key === "Escape" && state.slash) {
      event.preventDefault();
      event.stopPropagation();
      closeSlash();
    }
  });

  el.sendBtn.addEventListener("click", () => {
    if (el.sendBtn.classList.contains("is-stop")) abortRun();
    else sendMessage();
  });

  el.queueList.addEventListener("click", (event) => {
    const button = event.target.closest("[data-act]");
    if (!button || state.queueBusy) return;
    const index = Number(button.getAttribute("data-queue-index"));
    const item = queueItems()[index];
    if (!item) return;
    if (button.getAttribute("data-act") === "insert-queued") insertQueuedItem(item);
    else if (button.getAttribute("data-act") === "cancel-queued") cancelQueuedItem(item);
  });
  // 首次进入页面时把 HTML 里的隐藏状态和内存队列对齐。
  renderQueue();

  el.suggestions.addEventListener("click", (event) => {
    if (event.target.closest("[data-manage-templates]")) {
      openTemplateManager();
      return;
    }
    const button = event.target.closest("[data-suggest]");
    if (!button) return;
    el.input.value = button.getAttribute("data-suggest");
    autosize();
    updateSendState();
    el.input.focus();
  });

  el.thread.addEventListener("scroll", () => {
    el.toBottom.hidden = scrollNearBottom();
  });
  el.toBottom.addEventListener("click", () => scrollBottom(true));

  el.messages.addEventListener("click", (event) => {
    // 聊天区三类图片（用户发图、工具返回图、Markdown 图）点一下放大看原图。
    // 只认这三种结构，附件缩略图、图标之类不受影响；包在链接里的图交给链接自己的点击逻辑。
    const previewImage = event.target.closest(".bubble .images img, .tool-images img, .markdown img");
    if (previewImage && !previewImage.closest("a")) {
      const alt = (previewImage.getAttribute("alt") || "").trim();
      const previewModal = openModal({
        title: alt || "图片预览",
        body:
          '<div class="image-preview"><img src="' + escapeHtml(previewImage.src) +
          '" alt="' + escapeHtml(alt || "图片预览") + '"></div>',
      });
      // 宽一点的弹窗单独用类，不动 .modal 的通用宽度。
      previewModal.card.classList.add("modal-image");
      return;
    }

    const procToggle = event.target.closest("[data-proc-toggle]");
    if (procToggle) {
      const group = procToggle.closest(".proc");
      if (group) {
        const key = group.getAttribute("data-proc-key");
        const open = !(state.procOpen.get(key) || false);
        if (open) state.procOpen.set(key, true);
        else state.procOpen.delete(key);
        group.classList.toggle("open", open);
        procToggle.setAttribute("aria-expanded", open ? "true" : "false");
        const body = group.querySelector(".proc-body");
        if (body) {
          // 折叠时组体是空的，展开才按需把卡片填进去。
          if (open && !body.innerHTML) {
            const segment = findProcSegment(key);
            if (segment) body.innerHTML = segment.members.map(procMemberHtml).join("");
          }
          body.hidden = !open;
        }
      }
      return;
    }

    const toggle = event.target.closest("[data-tool-toggle]");
    if (toggle) {
      const card = toggle.closest(".tool");
      const body = card.querySelector(".tool-body");
      const open = body.hidden;
      body.hidden = !open;
      card.classList.toggle("open", open);
      state.toolOpen.set(card.getAttribute("data-tool-id"), open);
      return;
    }

    const attachToggle = event.target.closest("[data-attach-toggle]");
    if (attachToggle) {
      const block = attachToggle.closest(".attach-block");
      const paths = block.querySelector(".attach-file-paths");
      const open = paths.hidden;
      paths.hidden = !open;
      block.classList.toggle("open", open);
      attachToggle.setAttribute("aria-expanded", open ? "true" : "false");
      const hint = attachToggle.querySelector(".attach-file-hint");
      if (hint) hint.textContent = open ? "收起路径" : "路径";
      const key = block.getAttribute("data-attach-key");
      if (key) {
        if (open) state.attachOpen.set(key, true);
        else state.attachOpen.delete(key);
      }
      return;
    }

    const skillToggle = event.target.closest("[data-skill-toggle]");
    if (skillToggle) {
      const block = skillToggle.closest(".skill-invoke");
      const body = block.querySelector(".skill-body");
      const open = body.hidden;
      body.hidden = !open;
      block.classList.toggle("open", open);
      skillToggle.setAttribute("aria-expanded", open ? "true" : "false");
      const hint = skillToggle.querySelector(".skill-hint");
      if (hint) hint.textContent = open ? "收起" : "展开";
      const key = block.getAttribute("data-skill-key");
      if (key) {
        if (open) state.skillOpen.set(key, true);
        else state.skillOpen.delete(key);
      }
      return;
    }

    const copy = event.target.closest("[data-copy]");
    if (copy) {
      const code = copy.closest(".code");
      const pre = code ? code.querySelector("pre") : null;
      if (pre) {
        copyText(pre.textContent || "").then(
          () => {
            copy.textContent = "已复制";
            setTimeout(() => (copy.textContent = "复制"), 1400);
          },
          () => toast("复制失败", "error"),
        );
      }
      return;
    }

    const action = event.target.closest("[data-act]");
    if (action) {
      const act = action.getAttribute("data-act");
      if (act === "edit-user" || act === "retry-user" || act === "retry-bot" || act === "branch-user" || act === "clone-bot" || act === "regen-user" || act === "regen-bot") {
        handleForkAction(act, action);
        return;
      }
      const node = action.closest(".msg");
      if (!node) return;
      // 默认复制只取当前可见内容；完整原始请求只走单独的「复制完整请求」。
      let text = "";
      if (act === "copy-user-full") {
        text = typeof node.__rawText === "string" ? node.__rawText : "";
      } else if (node.classList.contains("user")) {
        text = userVisibleText(node);
      } else {
        // 助手回复只复制正文，不要把过程摘要、卡片内容和操作按钮文字带进去。
        const parts = [];
        const bubble = node.querySelector(".bubble");
        if (bubble) {
          parts.push(bubble.innerText);
        } else {
          for (const child of node.querySelectorAll(".body > .markdown")) parts.push(child.innerText);
        }
        text = parts.join("\n").trim();
      }
      if (text) {
        const copyPlain = () =>
          copyText(text).then(
            () => toast("已复制"),
            () => toast("复制失败", "error"),
          );
        // 助手回复优先给富文本：粘贴到邮件 / 文档里保留标题、列表和代码块。
        const isUser = node.classList.contains("user") || act === "copy-user-full";
        const html = isUser ? "" : assistantCopyHtml(node);
        const canRich =
          Boolean(html) &&
          typeof ClipboardItem !== "undefined" &&
          navigator.clipboard &&
          typeof navigator.clipboard.write === "function";
        if (canRich) {
          navigator.clipboard
            .write([
              new ClipboardItem({
                "text/html": new Blob([html], { type: "text/html" }),
                "text/plain": new Blob([text], { type: "text/plain" }),
              }),
            ])
            .then(
              () => toast("已复制"),
              // 某些浏览器不支持 HTML 剪贴板：退回纯文本，别让人点了没反应。
              () => copyPlain(),
            );
        } else {
          copyPlain();
        }
      }
    }
  });

  // 版本切换器用独立属性 + 独立监听：不能混进 data-act，消息按钮的列表有测试在数。
  el.messages.addEventListener("click", (event) => {
    const step = event.target.closest("[data-branch-leaf]");
    if (!step) return;
    const leaf = step.getAttribute("data-branch-leaf");
    if (!leaf || step.disabled) return;
    event.preventDefault();
    switchBranch(leaf);
  });

  el.messages.addEventListener(
    "toggle",
    (event) => {
      if (event.target.classList && event.target.classList.contains("think")) {
        state.openThink = event.target.open;
      }
    },
    true,
  );

  el.composer.addEventListener("dragover", (event) => {
    event.preventDefault();
    el.composer.classList.add("dragover");
  });
  el.composer.addEventListener("dragleave", () => el.composer.classList.remove("dragover"));
  el.composer.addEventListener("drop", (event) => {
    event.preventDefault();
    el.composer.classList.remove("dragover");
    if (event.dataTransfer && event.dataTransfer.files) addFiles(event.dataTransfer.files);
  });

  // 兜底拦一道 document 级的拖放：拖文件到窗口空白处（不在 #composer 里）时，
  // WebKit 默认会把本地文件当成一次主框架导航（file:// 跳转），把整个界面顶成白屏。
  // 只有拖的是文件才 preventDefault，其他类型的拖放照常；#composer 的监听在冒泡路上
  // 先执行、这里后执行，重复 preventDefault 没有副作用。
  // 这里只拦默认行为，绝不收文件——收文件仍然只由 #composer 自己的 drop 负责。
  document.addEventListener("dragover", (event) => {
    if (event.dataTransfer && Array.from(event.dataTransfer.types).includes("Files")) {
      event.preventDefault();
    }
  });
  document.addEventListener("drop", (event) => {
    if (event.dataTransfer && Array.from(event.dataTransfer.types).includes("Files")) {
      event.preventDefault();
    }
  });

  document.addEventListener("paste", (event) => {
    if (document.activeElement !== el.input) return;
    const items = event.clipboardData ? Array.from(event.clipboardData.items) : [];
    const files = items.map((item) => item.getAsFile()).filter(Boolean);
    if (files.length) {
      event.preventDefault();
      addFiles(files);
    }
  });

  el.messages.addEventListener("click", (event) => {
    const link = event.target.closest && event.target.closest("[data-ws-file]");
    if (!link || !el.messages.contains(link)) return;
    event.preventDefault();
    openWorkspaceFile(link.getAttribute("data-ws-file"));
  });

  if (el.pendingEditCancel) {
    el.pendingEditCancel.addEventListener("click", () => {
      clearPendingEdit(true);
      toast("已取消编辑，当前对话没有改动");
    });
  }
  el.attachRow.addEventListener("click", (event) => {
    const button = event.target.closest("[data-remove]");
    if (!button) return;
    const index = Number(button.getAttribute("data-remove"));
    const item = state.attachments[index];
    if (item && item.abort) item.abort.abort();
    state.attachments.splice(index, 1);
    renderAttachments();
  });

  document.addEventListener("pointerdown", (event) => {
    if (el.menuLayer.hidden) return;
    if (event.target.closest && event.target.closest(".menu")) return;
    if (state.menuAnchor && state.menuAnchor.contains(event.target)) return;
    closeMenu();
  }, true);

  document.addEventListener("keydown", (event) => {
    if (!el.modalLayer.hidden) {
      if (event.key === "Escape") {
        const closeButton = el.modalLayer.querySelector("[data-close]");
        if (closeButton) closeButton.click();
      }
      return;
    }
    const meta = event.metaKey || event.ctrlKey;
    if (meta && event.key.toLowerCase() === "n") {
      event.preventDefault();
      newSession({ resetComposer: true }).catch(() => {});
      return;
    }
    if (meta && event.key.toLowerCase() === "b") {
      event.preventDefault();
      toggleSidebar();
      return;
    }
    if (meta && event.key.toLowerCase() === "f") {
      event.preventDefault();
      focusSessionSearch();
      return;
    }
    // ⌘, / Ctrl+, 打开设置菜单。必须 preventDefault，否则浏览器会先打开自己的首选项页。
    if (meta && event.key === ",") {
      event.preventDefault();
      openSettingsMenu(el.settingsBtn);
      return;
    }
    if (event.key === "Escape") {
      if (!el.modalLayer.hidden) return;
      if (!el.menuLayer.hidden) {
        closeMenu();
        return;
      }
      if (state.streaming) {
        event.preventDefault();
        abortRun();
      }
    }
  });

  window.addEventListener("beforeunload", () => {
    if (state.es) state.es.close();
  });
  window.addEventListener("resize", () => {
    finishSidebarToggle();
    syncNavToggle();
    renderRail();
    autosize();
  });
  // 软键盘弹出会改变 visualViewport.height 与 offsetTop（iOS 26 下 window.innerHeight 也会跟着缩）：
  // 严禁用 innerWidth > innerHeight 判横竖屏（弹键盘缩窄高度会误判成横屏并重置 baseHeight），
  // 改按视口宽度变化与物理屏幕基线维护 baseHeight，稳定判定 html.kb-open 并锁死可视区。
  if (window.visualViewport) {
    const root = document.documentElement;
    const isCoarsePointer = () => Boolean(window.matchMedia && window.matchMedia("(pointer: coarse)").matches);
    const portraitHeightFloor = (width) => {
      if (!isCoarsePointer() || width > 520 || !window.screen) return 0;
      const sw = Number(window.screen.width || 0);
      const sh = Number(window.screen.height || 0);
      const shortSide = Math.min(sw, sh);
      const longSide = Math.max(sw, sh);
      if (shortSide > 0 && shortSide <= 520 && longSide > shortSide) {
        return Math.round(longSide * 0.84);
      }
      return 0;
    };
    let baseWidth = Math.round(window.innerWidth || 0);
    let baseHeight = Math.max(
      window.innerHeight || 0,
      window.visualViewport.height || 0,
      portraitHeightFloor(baseWidth),
    );
    const syncVisualViewport = () => {
      const vv = window.visualViewport;
      const curWidth = Math.round(window.innerWidth || 0);
      if (Math.abs(curWidth - baseWidth) > 40) {
        baseWidth = curWidth;
        baseHeight = Math.max(
          window.innerHeight || 0,
          (vv && vv.height) || 0,
          portraitHeightFloor(curWidth),
        );
      }
      if (curWidth <= 900 && vv && Number.isFinite(vv.height) && vv.height > 0) {
        const vvHeight = Math.round(vv.height);
        const vvTop = Math.max(0, Math.round(vv.offsetTop || 0));
        const inputFocused = document.activeElement === el.input || document.activeElement === el.search;
        const floor = portraitHeightFloor(curWidth);
        if (!inputFocused) {
          baseHeight = Math.max(baseHeight, window.innerHeight || 0, vvHeight, floor);
        } else {
          baseHeight = Math.max(baseHeight, window.innerHeight || 0, floor);
        }
        const heightDrop = baseHeight - vvHeight;
        const kbOpen = heightDrop > 100 || (inputFocused && heightDrop > 40);
        root.style.setProperty("--vvh", vvHeight + "px");
        root.style.setProperty("--vv-top", vvTop + "px");
        if (root.classList) root.classList.toggle("kb-open", kbOpen);
        // 键盘收起后若残留文档/视口滚动再归零；键盘动画期间不强行 scrollTo(0, 0) 与 iOS 抢视口。
        if (!kbOpen && (vvTop > 0 || window.scrollY > 0) && typeof window.scrollTo === "function") {
          window.scrollTo(0, 0);
        }
      } else {
        root.style.removeProperty("--vvh");
        root.style.removeProperty("--vv-top");
        if (root.classList) root.classList.remove("kb-open");
      }
      autosize();
      if (window.innerWidth <= 900 && document.activeElement === el.input && scrollNearBottom()) {
        scrollBottom(true);
      }
    };
    window.visualViewport.addEventListener("resize", syncVisualViewport);
    window.visualViewport.addEventListener("scroll", syncVisualViewport);
    window.addEventListener("orientationchange", () => setTimeout(syncVisualViewport, 120));
    for (const field of [el.input, el.search]) {
      if (!field) continue;
      field.addEventListener("focus", () => {
        syncVisualViewport();
        setTimeout(syncVisualViewport, 80);
        setTimeout(syncVisualViewport, 320);
        setTimeout(syncVisualViewport, 520);
      });
      field.addEventListener("blur", () => {
        syncVisualViewport();
        setTimeout(syncVisualViewport, 100);
        setTimeout(syncVisualViewport, 280);
      });
    }
    syncVisualViewport();
  }
  window.addEventListener("focus", () => markSeen());
  document.addEventListener("visibilitychange", () => {
    if (isViewing()) markSeen();
  });
  bindRail();
  bindSidebarSwipe();
}

/* 窄屏侧栏手势：左边缘快速跟手 + 正文区水平右滑呼出 + 任意位置左滑关闭。
   特性：touchstart 预抬升 GPU 合成层、rAF 亚像素 translate3d、瞬时速度惯性判定、
   动画中途可随时接住打断、松手按剩余距离与速度自适应减速收尾（无跳帧）。 */
let sidebarSwipeBound = false;
function bindSidebarSwipe() {
  if (sidebarSwipeBound || !el.app || !el.sidebar || !el.scrim) return;
  sidebarSwipeBound = true;

  const EDGE_ZONE = 48;
  const EDGE_SLOP = 6;
  const BODY_SLOP = 12;
  const SETTLE_EASE = "cubic-bezier(0.22, 1, 0.36, 1)";
  const now = () => (typeof performance !== "undefined" && performance.now ? performance.now() : Date.now());

  let tracking = false;
  let dragging = false;
  let settling = false;
  let wasOpen = false;
  let inEdgeZone = false;
  let caughtMidFlight = false;
  let startX = 0;
  let startY = 0;
  let dragOriginX = 0;
  let startProgress = 0;
  let drawerWidth = 300;
  let progress = 0;
  let rafId = 0;
  let settleTimer = 0;
  let settleEndHandler = null;
  const samples = [];

  const clearFrame = () => {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
  };

  const clearInline = () => {
    el.app.classList.remove("sidebar-preparing", "sidebar-dragging", "sidebar-settling");
    el.sidebar.style.transition = "";
    el.sidebar.style.transform = "";
    el.scrim.style.transition = "";
    el.scrim.style.opacity = "";
  };

  const stopSettle = (keepPosition = false) => {
    clearFrame();
    if (settleTimer) {
      clearTimeout(settleTimer);
      settleTimer = 0;
    }
    if (settleEndHandler) {
      el.sidebar.removeEventListener("transitionend", settleEndHandler);
      settleEndHandler = null;
    }
    settling = false;
    if (!keepPosition) clearInline();
  };

  cancelSidebarSettle = () => stopSettle(false);

  const readSidebarTranslateX = (width) => {
    try {
      const style = window.getComputedStyle && window.getComputedStyle(el.sidebar);
      const tf = style && style.transform;
      if (!tf || tf === "none") return el.app.classList.contains("sidebar-open") ? 0 : -width;
      if (typeof DOMMatrixReadOnly === "function") {
        const m = new DOMMatrixReadOnly(tf);
        if (Number.isFinite(m.m41)) return m.m41;
      }
      const m2d = tf.match(/^matrix\(([^)]+)\)$/);
      if (m2d) {
        const tx = Number(m2d[1].split(",")[4]);
        if (Number.isFinite(tx)) return tx;
      }
      const m3d = tf.match(/^matrix3d\(([^)]+)\)$/);
      if (m3d) {
        const tx = Number(m3d[1].split(",")[12]);
        if (Number.isFinite(tx)) return tx;
      }
    } catch {
      /* ignore */
    }
    return el.app.classList.contains("sidebar-open") ? 0 : -width;
  };

  const isSwipeBlockedTarget = (target, closing) => {
    let node = target && target.nodeType === 1 ? target : target && target.parentElement;
    while (node && node !== el.app) {
      const tag = node.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || node.isContentEditable) return true;
      if (!closing && node.scrollWidth > node.clientWidth + 2) {
        try {
          const ox = window.getComputedStyle(node).overflowX;
          if (ox === "auto" || ox === "scroll") return true;
        } catch {
          /* ignore */
        }
      }
      node = node.parentElement;
    }
    if (!closing) {
      try {
        const sel = window.getSelection && window.getSelection();
        if (sel && !sel.isCollapsed && String(sel).length > 0) return true;
      } catch {
        /* ignore */
      }
    }
    return false;
  };

  const paintProgress = (p) => {
    const tx = ((p - 1) * drawerWidth).toFixed(2);
    el.sidebar.style.transform = "translate3d(" + tx + "px, 0, 0)";
    el.scrim.style.opacity = p.toFixed(3);
  };

  const schedulePaint = () => {
    if (rafId) return;
    rafId = requestAnimationFrame(() => {
      rafId = 0;
      if (dragging) paintProgress(progress);
    });
  };

  const recordSample = (x, t) => {
    samples.push({ x, t });
    while (samples.length > 2 && t - samples[0].t > 100) samples.shift();
    if (samples.length > 8) samples.shift();
  };

  const computeVelocity = (endTime) => {
    if (samples.length < 2) return 0;
    const last = samples[samples.length - 1];
    // 抬手前手指已停顿 > 90ms，视为静止松手，不触发惯性甩动
    if (endTime - last.t > 90) return 0;
    let first = samples[0];
    for (let i = samples.length - 2; i >= 0; i -= 1) {
      first = samples[i];
      if (last.t - first.t >= 45) break;
    }
    const dt = last.t - first.t;
    if (dt < 4) return 0;
    return clamp((last.x - first.x) / dt, -3.5, 3.5);
  };

  const settleTo = (shouldOpen, vx) => {
    clearFrame();
    const targetProgress = shouldOpen ? 1 : 0;
    const remPx = Math.abs(targetProgress - progress) * drawerWidth;

    el.app.classList.remove("sidebar-preparing", "sidebar-dragging");
    el.app.classList.toggle("sidebar-open", shouldOpen);
    syncNavToggle();

    if (remPx < 1 || prefersReducedSidebarMotion()) {
      stopSettle(false);
      requestAnimationFrame(updateRailVisibility);
      return;
    }

    // 锁定起点并做一次同步样式提交，确保 WebKit 严格从松手坐标平滑过渡，零跳帧
    paintProgress(progress);
    void el.sidebar.offsetWidth;

    const speed = Math.max(0.45, Math.abs(vx));
    const duration = clamp(Math.round((remPx / speed) * 0.55 + 90), 140, 290);

    settling = true;
    el.app.classList.add("sidebar-settling");
    el.sidebar.style.transition = "transform " + duration + "ms " + SETTLE_EASE;
    el.scrim.style.transition = "opacity " + duration + "ms " + SETTLE_EASE;
    el.sidebar.style.transform = shouldOpen ? "translate3d(0, 0, 0)" : "translate3d(-102%, 0, 0)";
    el.scrim.style.opacity = shouldOpen ? "1" : "0";

    const done = () => {
      if (!settling) return;
      stopSettle(false);
      requestAnimationFrame(updateRailVisibility);
    };
    settleEndHandler = (event) => {
      if (event.target === el.sidebar && event.propertyName === "transform") done();
    };
    el.sidebar.addEventListener("transitionend", settleEndHandler);
    settleTimer = setTimeout(done, duration + 60);
  };

  el.app.addEventListener(
    "touchstart",
    (event) => {
      if (window.innerWidth > 900) return;
      if (!event.touches || event.touches.length !== 1) return;
      if ((el.modalLayer && !el.modalLayer.hidden) || (el.menuLayer && !el.menuLayer.hidden)) return;
      const touch = event.touches[0];
      drawerWidth = Math.max(200, Math.round(el.sidebar.getBoundingClientRect().width || 300));
      wasOpen = el.app.classList.contains("sidebar-open");
      caughtMidFlight = settling || el.app.classList.contains("sidebar-animating");

      if (caughtMidFlight) {
        const liveTx = readSidebarTranslateX(drawerWidth);
        startProgress = clamp(1 + liveTx / drawerWidth, 0, 1);
        stopSettle(true);
        if (sidebarToggleTimer) {
          clearTimeout(sidebarToggleTimer);
          sidebarToggleTimer = 0;
        }
        el.app.classList.remove("sidebar-animating");
        el.sidebar.style.transition = "";
        el.scrim.style.transition = "";
        paintProgress(startProgress);
        el.app.classList.add("sidebar-preparing");
      } else {
        startProgress = wasOpen ? 1 : 0;
      }

      inEdgeZone = touch.clientX <= EDGE_ZONE;
      if (!wasOpen && !caughtMidFlight && !inEdgeZone && isSwipeBlockedTarget(event.target, false)) return;
      if (wasOpen && isSwipeBlockedTarget(event.target, true)) return;

      tracking = true;
      dragging = false;
      startX = touch.clientX;
      startY = touch.clientY;
      dragOriginX = startX;
      progress = startProgress;
      samples.length = 0;
      recordSample(startX, now());

      if (!wasOpen && inEdgeZone && !caughtMidFlight) {
        el.app.classList.add("sidebar-preparing");
      }
    },
    { passive: true },
  );

  el.app.addEventListener(
    "touchmove",
    (event) => {
      if (!tracking) return;
      if (!event.touches || event.touches.length !== 1) {
        if (dragging) finishDrag(true);
        else {
          tracking = false;
          el.app.classList.remove("sidebar-preparing");
        }
        return;
      }
      const touch = event.touches[0];
      const dx = touch.clientX - startX;
      const dy = touch.clientY - startY;
      recordSample(touch.clientX, now());

      if (!dragging) {
        const slop = wasOpen || inEdgeZone || caughtMidFlight ? EDGE_SLOP : BODY_SLOP;
        if (Math.abs(dx) < slop && Math.abs(dy) < slop) return;
        // 竖向滚动优先放行；边缘区更灵敏，正文区要求更明确的水平右滑避免误触。
        const verticalWins = wasOpen || inEdgeZone || caughtMidFlight
          ? Math.abs(dy) >= Math.abs(dx) * 1.15
          : Math.abs(dx) < Math.abs(dy) * 1.45;
        const wrongDir = !caughtMidFlight && ((!wasOpen && dx <= 0) || (wasOpen && dx >= 0));
        if (verticalWins || wrongDir) {
          tracking = false;
          if (caughtMidFlight) {
            settleTo(wasOpen, 0);
          } else {
            el.app.classList.remove("sidebar-preparing");
          }
          return;
        }
        dragging = true;
        dragOriginX = touch.clientX;
        if (!wasOpen && document.activeElement === el.input) el.input.blur();
        el.app.classList.remove("sidebar-preparing");
        el.app.classList.add("sidebar-dragging");
      }

      progress = clamp(startProgress + (touch.clientX - dragOriginX) / drawerWidth, 0, 1);
      schedulePaint();
      if (event.cancelable) event.preventDefault();
    },
    { passive: false },
  );

  const finishDrag = (cancelled) => {
    if (!tracking) return;
    tracking = false;
    if (!dragging) {
      if (caughtMidFlight) {
        caughtMidFlight = false;
        settleTo(wasOpen, 0);
      } else {
        el.app.classList.remove("sidebar-preparing");
      }
      return;
    }
    dragging = false;
    caughtMidFlight = false;
    if (cancelled) {
      settleTo(wasOpen, 0);
      return;
    }
    const vx = computeVelocity(now());
    let shouldOpen;
    if (vx > 0.32) shouldOpen = true;
    else if (vx < -0.32) shouldOpen = false;
    else {
      const projected = progress + (vx * 120) / drawerWidth;
      shouldOpen = wasOpen ? projected >= 0.6 : projected >= 0.32;
    }
    settleTo(shouldOpen, vx);
  };

  el.app.addEventListener("touchend", () => finishDrag(false), { passive: true });
  el.app.addEventListener("touchcancel", () => finishDrag(true), { passive: true });
}

/* ------------------------------------------------------------------ */
/* boot                                                                */
/* ------------------------------------------------------------------ */

const SESSION_SCROLLBAR_HIDE_MS = 1000;
let sessionScrollbarHideTimer = 0;
let sessionScrollbarBound = false;

function bindSessionListScrollbar() {
  if (sessionScrollbarBound || !el.sessionList) return;
  sessionScrollbarBound = true;
  const scroller = el.sessionList;
  const onScroll = () => {
    scroller.classList.add("is-scrolling");
    if (sessionScrollbarHideTimer) clearTimeout(sessionScrollbarHideTimer);
    sessionScrollbarHideTimer = setTimeout(() => {
      scroller.classList.remove("is-scrolling");
      sessionScrollbarHideTimer = 0;
    }, SESSION_SCROLLBAR_HIDE_MS);
  };
  scroller.addEventListener("scroll", onScroll, { passive: true });
}

/* 主对话区滚动槽常驻（保证文字不左右跳），但滑块平时透明，滚动时才淡入。
   颜色由 --thread-scroll-thumb 变量驱动：WKWebView 不会因 .is-scrolling 选择器
   切换去重绘 ::-webkit-scrollbar-thumb，只认变量值变化（侧栏用的就是这套）。 */
function bindThreadScrollbar() {
  const thread = el.thread;
  if (!thread) return;
  let timer = 0;
  const show = () => {
    // 内容没超出时滑块是全高的，滚也滚不动，就别点亮它
    if (thread.scrollHeight - thread.clientHeight < 2) return;
    thread.classList.add("is-scrolling");
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      thread.classList.remove("is-scrolling");
      timer = 0;
    }, SESSION_SCROLLBAR_HIDE_MS);
  };
  // scroll 一定会有，但滚轮/触控手势先点亮更跟手；某些引擎会把 scroll 合并或延后。
  for (const name of ["scroll", "wheel", "touchmove"]) {
    thread.addEventListener(name, show, { passive: true });
  }
}

/* 选中会话行的右边缘要和「新对话」按钮对齐。
   滚动条 / scrollbar-gutter 占多少宽度，不同引擎（尤其 WKWebView 各版本）不一样，
   猜一个固定 10px 会时宽时窄；直接量两个元素的右边缘，差多少补多少右内边距。 */
function syncSessionPad() {
  const scroller = el.sessionList;
  const anchor = el.newChat;
  if (!scroller || !anchor || !scroller.style || !scroller.querySelector) return;
  const item = scroller.querySelector(".session-item");
  if (!item) return;
  // 先清零再量，避免补偿值自己累加
  scroller.style.setProperty("--session-pad", "0px", "important");
  scroller.style.setProperty("--session-pad-neg", "0px", "important");
  const a = item.getBoundingClientRect();
  const b = anchor.getBoundingClientRect();
  if (!a || !b || !Number.isFinite(a.right) || !Number.isFinite(b.right)) return;
  // 正数 = 会话行比按钮宽（右侧多出来）；负数 = 比按钮窄（被滚动条多扣了）
  const delta = Math.round(a.right - b.right);
  scroller.style.setProperty("--session-pad", Math.max(0, delta) + "px", "important");
  scroller.style.setProperty("--session-pad-neg", Math.max(0, -delta) + "px", "important");
}

let sessionAlignBound = false;
function bindSessionAlign() {
  if (sessionAlignBound) return;
  sessionAlignBound = true;
  syncSessionPad();
  // 列表重绘、窗口缩放后重新量；只观察子节点，改 style 不会回环。
  // 侧栏拖宽时会话行和「新对话」按钮同比例变化，差值不变，不用额外监听。
  if (el.sessionList && window.MutationObserver) {
    new MutationObserver(syncSessionPad).observe(el.sessionList, { childList: true, subtree: true });
  }
  window.addEventListener("resize", syncSessionPad);
}

async function loadAppAfterAuth() {
  let last = null;
  try {
    last = JSON.parse(localStorage.getItem("piwebui.last") || "null");
  } catch {
    last = null;
  }

  try {
    // 上次打开的会话可能已经掉出最近 80 条；明确带上它，免得刷新后
    // 找不到而误开一个新会话。
    const include = last && last.file ? "?include=" + encodeURIComponent(last.file) : "";
    const bootstrap = await api("/api/bootstrap" + include, undefined, { skipAuthPrompt: true });
    state.workspace = bootstrap.workspace || "";
    state.needsWorkspace = Boolean(bootstrap.needsWorkspace);
    state.workspaceError = bootstrap.workspaceError || "";
    state.platform = bootstrap.platform || "";
    state.canNativePick = Boolean(bootstrap.canNativePick);
    state.authEnabled = Boolean(bootstrap.authEnabled);
    state.piVersion = bootstrap.piVersion || "";
    state.sessions = applySessionList(bootstrap.sessions || []);
    state.sessionsHasMore = Boolean(bootstrap.hasMore);
    if (state.workspace) rememberWorkspace(state.workspace);
    updateWorkspace();
    updateWorkspaceGate();
    renderSessions();
    updateHeader();
    connectSessionEvents();
    // 空对话的常用任务卡片（服务端合并默认值）。
    loadTemplates();

    // 未选择工作区：不恢复、不新建会话，绝不让后端 spawn pi。
    if (state.needsWorkspace) {
      renderThread();
      if (state.workspaceError) toast(state.workspaceError, "error");
      openWorkspacePicker();
      return;
    }

    // 路径写法偶尔会不一致（软链接 / 真实路径），再按会话 id 兜一次，
    // 免得明明还在列表里却误开一个新会话。
    const existing =
      last && last.file
        ? state.sessions.find((session) => session.file === last.file) ||
          (last.id ? state.sessions.find((session) => session.id === last.id) : null)
        : null;
    // 启动恢复的首个会话直接拉活：拿到真实模型显示名、上下文占用与命令列表并预热服务端缓存；
    // 之后在侧栏点其他历史会话仍走只读秒开，且能直接显示友好模型名。
    if (existing) await openSession(existing.file, { lazy: false });
    else await newSession();
  } catch (error) {
    if (error && error.status === 401 && error.data && error.data.code === "auth_required") {
      state.authEnabled = true;
      closeEventStreams();
      syncConnectionHint("等待登录");
      openAuthModal({ onAuthenticated: () => void loadAppAfterAuth() });
      return;
    }
    dispatchTask({ type: "__connection", status: "down" });
    syncConnectionHint("后端未连接");
    updateWorking();
    toast("无法连接后端：" + error.message, "error");
  }
}

async function boot() {
  bindEvents();
  syncSearchClear();
  registerServiceWorker();
  initSidebarResizer();

  let theme = "system";
  try {
    theme = localStorage.getItem("piwebui.theme") || "system";
    if (localStorage.getItem("piwebui.sidebar") === "hidden" && window.innerWidth > 900) {
      el.app.classList.add("sidebar-hidden");
    }
  } catch {
    /* ignore */
  }
  applyTheme(theme === "light" || theme === "system" ? theme : "dark");
  try {
    applySkin(localStorage.getItem("piwebui.skin") || SKINS[0].id);
  } catch {
    /* ignore */
  }
  state.sessionLayout = currentSessionLayout();
  systemTheme.addEventListener("change", () => {
    if (document.documentElement.dataset.mode === "system") applyTheme("system");
  });
  syncNavToggle();
  autosize();
  updateSendState();
  bindSessionListScrollbar();
  bindThreadScrollbar();
  bindSessionAlign();

  await loadAppAfterAuth();
}

boot();