import { renderMarkdown, patchMarkdownEl, escapeHtml, parseSkillBlock, parseAttachmentBlock, resolveMarkdownFileHref, isVideoFilePath } from "./markdown.js";
import {
  PHASE, connectionLabel, createTaskState, describeTask, reduceTaskState,
} from "./task-status.js";

const $ = (id) => document.getElementById(id);

const isMacShell = Boolean(window.webkit?.messageHandlers?.shellLayout);
if (isMacShell) document.documentElement.classList.add("mac-shell");

const EL_IDS = {
  sidebarActions: "sidebarActions", newFolder: "newFolderBtn", piVersionBadge: "piVersionBadge",
  app: "app", scrim: "scrim", sidebar: "sidebar", resizer: "sidebarResizer",
  rail: "messageRail", railTicks: "railTicks", railTip: "railTip",
  sessionList: "sessionList", search: "sessionSearch", searchBtn: "sidebarSearchButton",
  searchPanel: "sidebarSearchPanel", searchClose: "sidebarSearchClose",
  newChat: "newChatBtn", brand: "brandHome", workspaceChip: "workspaceChip", workspaceName: "workspaceName",
  sidebarTools: "sidebarTools", teamWorkspaceName: "teamWorkspaceName", projectChip: "projectChip", projectName: "projectName",
  menuBtn: "sidebarToggle", mobileNewChatBtn: "mobileNewChatBtn", title: "sessionTitle",
  regenerateTitleBtn: "regenerateTitleBtn",
  thread: "thread", messages: "messages", empty: "emptyState",
  suggestions: "suggestions", emptyPickBtn: "emptyPickBtn", toBottom: "toBottom",
  input: "input", composer: "composer", attachRow: "attachRow",
  pendingEditBar: "pendingEditBar", pendingEditText: "pendingEditText", pendingEditCancel: "pendingEditCancel",
  attachBtn: "attachBtn", fileInput: "fileInput", sendBtn: "sendBtn",
  modelChip: "modelChip", modelChipIcon: "modelChipIcon", modelChipText: "modelChipText",
  modelChipLevel: "modelChipLevel",
  ctxChip: "ctxChip", ctxArc: "ctxArc", ctxText: "ctxText",
  queuePill: "queuePill", queueCount: "queueCount", queueRail: "queueRail", queueList: "queueList",
  ctxWarnBar: "ctxWarnBar", ctxWarnPercent: "ctxWarnPercent", ctxWarnCompact: "ctxWarnCompact", ctxWarnDismiss: "ctxWarnDismiss",
  statusHint: "statusHint", tokChip: "tokChip", tokChipText: "tokChipText",
  menuLayer: "menuLayer", modalLayer: "modalLayer", toasts: "toasts",
  taskBanners: "taskBanners", taskNotifications: "taskNotifications", notifyValue: "notifyValue",
  notificationPicker: "notificationPicker", notificationOptions: "notificationOptions",
  notifyBanner: "notifyBanner", notifySound: "notifySound", notifySystem: "notifySystem", notifyStatus: "notifyStatus",
  previewSound: "previewSound",
};
const el = {};
for (const [k, id] of Object.entries(EL_IDS)) el[k] = $(id);

const state = {
  key: null, file: null, dormant: false, branchMap: {}, templates: [],
  workspace: "", needsWorkspace: false, workspaceError: "", canNativePick: false,
  workspaceLocked: false, allowedWorkspaces: [], accessRoots: null, guestWorkspacesEnabled: false,
  workspaceGroups: null, teamWorkspaces: [], defaultWorkspace: "", switching: false, opening: 0,
  authModalOpen: false, piVersion: "",
  sessions: [], sessionsLimit: 80, sessionsHasMore: false,
  messages: [], forkMessages: [], forkBusy: false, pendingEdit: null,
  turnFiles: new Map(), turnSummary: null, turnSummaryOpen: false, replaying: false,
  models: [], commands: [], thinkingLevels: ["off"], model: null, thinkingLevel: "off",
  sessionName: "", sessionNames: new Map(), sessionsSeq: 0, sessionsAppliedSeq: 0, stats: {},
  regeneratingTitles: new Set(),
  streaming: false, compacting: false, live: null,
  liveRate: null, rateTimer: 0, turnRate: null, turnStartedAt: 0, turnTokens: 0, turnEstTokens: 0,
  optimistic: [], lastTurnNodes: [],
  toolResults: new Map(), toolLive: new Map(), toolOpen: new Map(),
  procOpen: new Map(), skillOpen: new Map(), attachOpen: new Map(), openThink: false,
  attachments: [], filter: "",
  search: { results: null, scanned: 0, total: 0, truncated: false, loading: false, error: "" },
  searchSeq: 0, searchTimer: 0, searchAbort: null, scrollBeforeSearch: 0,
  sessionGroups: null, collapsedGroups: new Set(["archived"]), fullGroups: new Set(),
  menu: null, menuAnchor: null, es: null, statusEs: null, statusRefreshTimer: 0, runtime: new Map(), lastSeq: 0,
  streamGraceTimer: 0, streamRetryTimer: 0, streamRetryCount: 0, streamNeedsResume: false,
  statusRetryTimer: 0, statusRetryCount: 0, statusNeedsResume: false, lastHiddenAt: 0, bootFailed: false,
  pwaResetting: false, pendingTaskVisit: null,
  queued: { steering: [], followUp: [], local: [], images: [] }, queue: 0, queueBusy: false,
  pendingQueueEvent: null, sessionEpoch: 0, wakingPromise: null, stopping: false, slash: null,
  activity: "", railActive: null, task: createTaskState(), ctxPercent: null, ctxWarnDismissedFor: "",
};

const ICON = (name) => `<svg aria-hidden="true"><use href="#i-${name}"/></svg>`;
const store = {
  get(k, fb = "") { try { const v = localStorage.getItem(k); return v === null ? fb : v; } catch { return fb; } },
  set(k, v) { try { localStorage.setItem(k, String(v)); } catch { /* ignore */ } },
  json(k, fb = null) { try { const r = localStorage.getItem(k); return r ? JSON.parse(r) : fb; } catch { return fb; } },
  setJson(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* ignore */ } },
};

const PWA_STALE_MS = 30 * 60 * 1000;
const PWA_ALIVE_KEY = "piwebui.pwa.alive";
const PWA_LAST_ACTIVE_KEY = "piwebui.pwa.lastActiveAt";
const isStandalonePwa = () => Boolean(window.matchMedia?.("(display-mode: standalone)")?.matches || window.navigator?.standalone === true);
function readSessionFlag(key) {
  try { return window.sessionStorage.getItem(key); } catch { return null; }
}
function writeSessionFlag(key, val) {
  try { window.sessionStorage.setItem(key, String(val)); } catch { /* ignore */ }
}

const MODEL_ICONS = [
  ["glm", "glm"], ["kimi", "kimi", 1], ["deepseek", "deepseek"], ["qwen", "qwen"], ["minimax", "minimax"],
  ["hunyuan", "hy"], ["hy", "hy"], ["openai", "openai", 1], ["gpt", "openai", 1], ["grok", "grok", 1],
  ["xai", "grok", 1], ["gemini", "gemini"], ["claude", "claude"], ["anthropic", "claude"],
  ["xiaomi", "xiaomi", 1], ["mimo", "xiaomi", 1],
].map(([word, icon, mono]) => ({ re: new RegExp(word + "(?![a-z])", "i"), src: `/icons/models/${icon}.svg`, mono: Boolean(mono) }));

function modelIcon(model) {
  if (!model) return null;
  const text = `${model.name || ""} ${model.id || ""}`;
  for (const r of MODEL_ICONS) if (r.re.test(text)) return { src: r.src, mono: r.mono };
  return null;
}
const modelIconHtml = (icon) => icon ? `<img src="${icon.src}" alt=""${icon.mono ? ' class="model-icon-mono"' : ""}>` : "";

const MAX_REQUEST_BYTES = 32 * 1024 * 1024;
const requestBodyBytes = (body) => new TextEncoder().encode(JSON.stringify(body)).length;
const requestTooLarge = (body, limit = MAX_REQUEST_BYTES) => requestBodyBytes(body) > limit;
const requestTooLargeMessage = (body) =>
  `发送内容过大（约 ${(requestBodyBytes(body) / (1024 * 1024)).toFixed(1)} MB，上限 32 MB）。请减少图片或文件后再发送，附件已保留。`;

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */

const clamp = (v, min, max) => Math.min(max, Math.max(min, v));
const basename = (p) => String(p || "").split("/").filter(Boolean).pop() || p || "";
const truncate = (t, n) => { const v = String(t ?? ""); return v.length > n ? v.slice(0, n) + "\n…（已截断）" : v; };
const parseJson = (t) => { try { return JSON.parse(t); } catch { return null; } };
const isLocalPage = () => ["127.0.0.1", "localhost", "::1", "[::1]"].includes(String((typeof location !== "undefined" && location.hostname) || "").toLowerCase());
const canUseNativeWorkspacePick = () => Boolean(state.canNativePick) && isLocalPage();
// 文件链接和实时连接不能带自定义请求头，地址也必须记住生成它的工作区。
function scopedUrl(url, workspace = state.workspace) {
  return workspace ? url + (url.includes("?") ? "&" : "?") + "workspace=" + encodeURIComponent(workspace) : url;
}
const fileApiUrl = (p, m) => scopedUrl(`/api/file?path=${encodeURIComponent(p)}&mode=${encodeURIComponent(m || "meta")}`);
const videoPosterUrl = (p, meta) => {
  const base = fileApiUrl(p, "poster");
  if (meta?.mtimeMs != null || meta?.size != null) {
    return `${base}&v=${encodeURIComponent(`${meta.mtimeMs || 0}-${meta.size || 0}`)}`;
  }
  return base;
};
const shortenPath = (p) => { const v = String(p || ""); return v.length <= 64 ? v : "…" + v.slice(-60); };
const fmtExact = (v) => (Number(v) || 0).toLocaleString("en-US") + " tok";
const fmtDuration = (ms) => ms == null ? "" : ms < 1000 ? Math.round(ms) + "ms" : (ms / 1000).toFixed(ms < 10000 ? 1 : 0) + "s";

function fmtTokens(v) {
  const n = Number(v) || 0;
  return n >= 1e6 ? (n / 1e6).toFixed(1) + "M" : n >= 1e4 ? Math.round(n / 1e3) + "k" : n >= 1e3 ? (n / 1e3).toFixed(1) + "k" : String(n);
}

function relativeTime(iso, now = Date.now()) {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return "";
  const diff = now - ts;
  if (diff < 60000) return "刚刚";
  if (diff < 3600000) return Math.floor(diff / 60000) + " 分钟前";
  if (diff < 86400000) return Math.floor(diff / 3600000) + " 小时前";
  if (diff < 7 * 86400000) return Math.floor(diff / 86400000) + " 天前";
  const d = new Date(ts);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

async function copyText(rawText) {
  const text = String(rawText ?? "");
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try { await navigator.clipboard.writeText(text); return; } catch { /* fallback */ }
  }
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  Object.assign(area.style, { position: "fixed", top: "-9999px", left: "-9999px", opacity: "0" });
  document.body.appendChild(area);
  try {
    area.focus();
    area.select();
    area.setSelectionRange(0, text.length);
    if (!(typeof document.execCommand === "function" && document.execCommand("copy"))) throw new Error("copy failed");
  } finally { area.remove(); }
}

function recoverWorkspace() {
  if (state.authModalOpen || state.needsWorkspace) return;
  flushDraftSave();
  closeEventStreams();
  clearSessionSearch();
  clearTaskBanners();
  closeMenu();
  dismissModal();
  writeSessionFlag(TAB_KEY, "");
  state.sessionEpoch++;
  state.needsWorkspace = true;
  state.opening = 0;
  state.runtime.clear();
  state.sessionNames.clear();
  for (const item of state.attachments) item.abort?.abort();
  attachmentDrafts.clear();
  Object.assign(state, { key: null, file: null, workspace: "", messages: [], attachments: [], sessions: [], sessionGroups: null, sessionName: "", filter: "", live: null, streaming: false });
  el.input.value = el.search.value = "";
  setSessionSearchOpen(false);
  state.pendingEdit = null;
  renderPendingEditHint();
  clearQueued();
  clearOptimistic();
  renderAttachments(); renderThread(); renderSessions(); updateHeader(); updateWorkspaceGate();
  void loadAppAfterAuth();
}

async function api(path, body, opts = {}) {
  const options = body === undefined ? {} : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
  const workspace = opts.workspace ?? state.workspace;
  if (workspace && !path.startsWith("/api/auth/")) {
    options.headers = { ...options.headers, "x-pi-workspace": encodeURIComponent(workspace) };
  }
  const response = await fetch(path, options);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (response.status === 401 && data?.code === "auth_required") {
      if (!opts.skipAuthPrompt && !state.authModalOpen) {
        closeEventStreams();
        openAuthModal({ team: Boolean(data?.team), disabled: Boolean(data?.disabled), onAuthenticated: () => { writeSessionFlag(PWA_ALIVE_KEY, "1"); location.reload(); } });
      }
    }
    if (data?.code === "workspace_unavailable" && workspace === state.workspace) recoverWorkspace();
    const err = new Error(data.error || "HTTP " + response.status);
    err.data = data;
    err.status = response.status;
    throw err;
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

const IMAGE_NOTE_LINES = [
  /^\[Image: original \d+x\d+, displayed at \d+x\d+\. Multiply coordinates by [\d.]+ to map to original image\.\]$/,
  /^\[Image converted from [\w/+.-]+ to [\w/+.-]+\.\]$/,
];

function stripImageNotes(text) {
  if (!text || !text.includes("[Image")) return text;
  const lines = text.split("\n");
  const kept = lines.filter((l) => !IMAGE_NOTE_LINES.some((re) => re.test(l.trim())));
  return kept.length === lines.length ? text : kept.join("\n").trim();
}

function textOf(message) {
  const c = message?.content;
  if (typeof c === "string") return stripImageNotes(c);
  if (Array.isArray(c)) return stripImageNotes(c.filter((b) => b?.type === "text").map((b) => b.text || "").join("\n"));
  return "";
}

const imageBlocks = (m) => Array.isArray(m?.content) ? m.content.filter((b) => b?.type === "image") : [];

function visiblePromptText(value) {
  const raw = String(value || "");
  const skill = parseSkillBlock(raw);
  const body = skill ? (skill.userMessage || "") : raw;
  const att = parseAttachmentBlock(body);
  return stripImageNotes(att ? att.text : body);
}

function assistantCopyHtml(node) {
  if (!node) return "";
  const strip = (h) => String(h || "").replace(/<div class="code-head">[\s\S]*?<\/div>/g, "");
  const parts = [];
  for (const b of node.querySelectorAll(".markdown")) if (b.innerHTML) parts.push(strip(b.innerHTML));
  if (!parts.length) {
    const bubble = node.querySelector(".bubble");
    if (bubble?.innerHTML) parts.push(strip(bubble.innerHTML));
  }
  return parts.join("\n").trim();
}

function userVisibleText(node) {
  const bubble = node.querySelector(".bubble");
  if (!bubble) return "";
  const skill = bubble.querySelector(".skill-invoke");
  const attach = bubble.querySelector(".attach-block");
  const own = bubble.querySelector(".skill-user-text") || bubble.querySelector(".attach-user-text");
  if (!skill && !attach) return bubble.textContent;
  const parts = [];
  if (skill) { const body = skill.querySelector(".skill-body"); if (body && !body.hidden) parts.push(body.textContent); }
  if (own) parts.push(own.textContent);
  if (attach) for (const link of attach.querySelectorAll(".attach-file-name")) parts.push(link.textContent);
  if (!parts.length && skill) { const name = skill.querySelector(".skill-name"); if (name) parts.push(name.textContent); }
  return parts.filter((p) => p?.trim()).join("\n").trim();
}

function formatSize(bytes) {
  const v = Number(bytes) || 0;
  if (v < 1024) return v + " B";
  if (v < 1048576) return (v / 1024).toFixed(1).replace(/\.0$/, "") + " KB";
  return (v / 1048576).toFixed(1).replace(/\.0$/, "") + " MB";
}

function isInlineImageFile(file) {
  const t = String(file?.type || "").toLowerCase();
  if (t === "image/svg+xml") return false;
  return t.startsWith("image/") || /\.(png|jpe?g|gif|webp|bmp|heic|heif)$/i.test(file?.name || "");
}

function appendAttachmentContext(text, files) {
  if (!files.length) return text;
  const lines = files.map((i) => `- ${i.name}：${i.storedPath}${i.note ? `（${i.note}）` : ""}`);
  const block = "请读取以下附件（文件已保存，请用工具打开下面提供的绝对路径；不要假设文件内容已经贴在消息里）：\n" + lines.join("\n");
  return text ? text + "\n\n" + block : block;
}

function sessionTitle() {
  if (state.sessionName) return state.sessionName;
  const first = state.messages.find((m) => m.role === "user");
  if (first) {
    const flat = textOf(first).replace(/\s+/g, " ").trim();
    if (flat) return flat.length > 42 ? flat.slice(0, 42) + "…" : flat;
  }
  return "新对话";
}

const nextSessionsSeq = () => ++state.sessionsSeq;

function rememberSessionName(file, name, seq = nextSessionsSeq()) {
  if (!file) return String(name || "");
  const value = String(name || "");
  const existing = state.sessionNames.get(file);
  if (!value) return existing ? existing.name : "";
  if (existing && existing.seq > seq) return existing.name;
  state.sessionNames.set(file, { name: value, seq });
  const entry = state.sessions.find((s) => s.file === file);
  if (entry) entry.name = value;
  const hit = (state.search?.results || []).find((i) => i.file === file);
  if (hit) hit.name = value;
  return value;
}

function applySessionList(list) {
  if (!Array.isArray(list)) return state.sessions;
  return list.map((s) => {
    const known = s?.file ? state.sessionNames.get(s.file) : null;
    return known ? { ...s, name: known.name } : s;
  });
}

function mergeSessionList(list) {
  const incoming = applySessionList(list || []);
  if (!Array.isArray(incoming) || !incoming.length) return state.sessions;
  const merged = [], seen = new Set();
  for (const item of [...incoming, ...state.sessions]) {
    if (!item?.file || seen.has(item.file)) continue;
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
  return (state.sessions.find((s) => s.id === id) || (state.search?.results || []).find((i) => i.id === id))?.file || null;
}

/* ------------------------------------------------------------------ */
/* sidebar                                                             */
/* ------------------------------------------------------------------ */

function sessionItemHtml(session, now = Date.now(), draftsMap = null) {
  const active = state.file ? state.file === session.file : state.key === "s:" + session.id;
  const rt = state.runtime.get(session.id);
  const running = Boolean(rt?.running) || (active && state.streaming);
  const errored = !running && Boolean(rt?.errored);
  const unread = !running && !errored && Boolean(rt?.unread);
  const label = session.name || session.title || "未命名会话";
  const age = relativeTime(session.updatedAt, now);
  const title = [label, state.workspaceGroups && session.cwd, age].filter(Boolean).join(" · ");
  const pinned = Boolean(session.pinned) && !session.archived;
  const hasDraft = !active && Boolean(draftTextFor(session.file, draftsMap));
  const f = escapeHtml(session.file);
  let origin = "";
  if (pinned && state.workspaceGroups) origin = workspaceCaption(session.cwd);
  else if (pinned && state.sessionGroups) {
    const { groups, byFile } = state.sessionGroups;
    origin = folderCaption(groups.find((g) => g.id === byFile[session.file])?.name || "未分组");
  }
  const dot = running ? '<span class="session-spin" title="正在工作"></span>'
    : errored ? '<span class="error-dot" title="模型错误，会话已终止"></span>'
    : unread ? '<span class="unread-dot" title="已完成，未读"></span>' : "";
  const pinLabel = pinned ? "取消置顶" : "置顶";
  const draggable = !state.workspaceGroups && !!state.sessionGroups?.groups.length && !state.sessionGroups.error;
  const ops = session.archived ? "" :
    `<button class="session-action pin${pinned ? " on" : ""}" type="button" data-pin-file="${f}" title="${pinLabel}" aria-label="${pinLabel}">${ICON("pin")}</button>` +
    `<button class="session-action archive" type="button" data-archive-file="${f}" title="归档" aria-label="归档">${ICON("archive")}</button>`;
  return `<div class="session-wrap${active ? " active" : ""}${session.archived ? " archived" : ""}${pinned ? " pinned" : ""}${running ? " running" : ""}">` +
    `<button class="session-item${active ? " active" : ""}" data-file="${f}" draggable="${draggable}" title="${escapeHtml(title)}"${active ? ' aria-current="true"' : ""}>` +
    `<span class="row"><span class="session-label"><span class="t">${escapeHtml(label)}</span>${origin}</span>${hasDraft ? '<span class="draft-tag" title="有未发出的草稿">草稿</span>' : ""}${dot}</span>` +
    `<span class="m">${escapeHtml(age)}</span></button>${ops}` +
    `<button class="session-action more" type="button" data-menu-file="${f}" title="会话选项" aria-label="会话选项 · ${escapeHtml(label)}" aria-haspopup="menu" aria-expanded="false">${ICON("dots")}</button></div>`;
}

let lastSessionsHtml = "";

function sessionsForSidebar() {
  const list = state.sessions.slice();
  if (state.file && (!state.workspaceGroups || state.messages.length) && !list.some((s) => s.file === state.file)) {
    list.unshift({ file: state.file, cwd: state.workspace, id: (state.key || "").replace(/^s:/, ""), name: state.sessionName || "", title: sessionTitle(), updatedAt: new Date().toISOString(), archived: false, pinned: false });
  }
  return list;
}

function sessionByFile(file) {
  if (!file) return null;
  return state.sessions.find((i) => i.file === file) ||
    (state.search?.results || []).find((i) => i.file === file) ||
    (state.file === file ? { file, id: (state.key || "").replace(/^s:/, ""), name: state.sessionName || "", title: sessionTitle(), archived: false, pinned: false } : null);
}

function highlightSearchText(text, query) {
  const value = String(text || ""), needle = String(query || "").replace(/\s+/g, " ").trim();
  if (!needle) return escapeHtml(value);
  const re = new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").split(" ").join("\\s+"), "gi");
  let last = 0, out = "", m;
  while ((m = re.exec(value))) {
    out += escapeHtml(value.slice(last, m.index)) + "<mark>" + escapeHtml(m[0]) + "</mark>";
    last = m.index + m[0].length;
    if (!m[0].length) re.lastIndex += 1;
  }
  return out + escapeHtml(value.slice(last));
}

function searchHitHtml(hit) {
  const active = Boolean(state.file && state.file === hit.file);
  const f = escapeHtml(hit.file);
  return `<div class="session-wrap search-hit${active ? " active current" : ""}${hit.archived ? " archived" : ""}">` +
    `<button class="session-item${active ? " active" : ""}" data-file="${f}">` +
    `<span class="row"><span class="t">${highlightSearchText(hit.name || hit.title || "未命名会话", state.filter)}</span>` +
    `${hit.archived ? '<span class="hit-tag">已归档</span>' : ""}<span class="hit-tag">${hit.match === "title" ? "标题匹配" : "对话匹配"}</span></span>` +
    `${state.workspaceGroups ? workspaceCaption(hit.cwd) : ""}${hit.snippet ? `<span class="hit-snippet">${highlightSearchText(hit.snippet, state.filter)}</span>` : ""}</button>` +
    `<button class="session-action more" type="button" data-menu-file="${f}" title="会话选项" aria-label="会话选项" aria-haspopup="menu" aria-expanded="false">${ICON("dots")}</button></div>`;
}

const searchApiErrorMessage = (status, err) => status === 404
  ? "搜索接口不可用。需要先重启 easy-pi-webui 服务，再刷新页面。"
  : !status ? (String(err || "").trim() || "搜索失败，请稍后重试")
  : `搜索失败（${status}）${String(err || "").trim() ? "：" + String(err).trim() : ""}`;

function renderSessionSearch() {
  const s = state.search || {};
  let html = "";
  if (s.error) html = `<div class="session-empty search-error">${escapeHtml(s.error)}</div>`;
  else if (!s.results) html = '<div class="session-empty">正在搜索对话…</div>';
  else {
    const res = s.results || [];
    let meta = `已查看 ${s.scanned || 0} / ${s.total || 0} 个会话`;
    if (res.length) meta = `找到 ${res.length} 条 · ` + meta;
    if (s.truncated) meta += "，还有会话没查完或结果已截断";
    html += `<div class="search-meta">${escapeHtml(meta)}</div>`;
    if (!res.length && !s.loading) html += '<div class="session-empty">没有找到包含这段文字的会话</div>';
    else for (const hit of res) html += searchHitHtml(hit);
  }
  if (html === lastSessionsHtml) return;
  lastSessionsHtml = html;
  suppressListFade();
  el.sessionList.innerHTML = html;
}

function clearSessionSearch() {
  state.searchSeq += 1;
  if (state.searchTimer) { clearTimeout(state.searchTimer); state.searchTimer = 0; }
  if (state.searchAbort) { state.searchAbort.abort(); state.searchAbort = null; }
  state.search = { results: null, scanned: 0, total: 0, truncated: false, loading: false, error: "" };
}

function setSessionSearchOpen(open, restoreFocus = false) {
  if (open && !sidebarVisible()) toggleSidebar();
  el.searchPanel.hidden = !open;
  el.searchBtn.setAttribute("aria-expanded", String(open));
  if (open) {
    closeMenu();
    el.search.focus({ preventScroll: true });
    el.search.select();
    return;
  }
  el.search.value = "";
  updateSessionSearch();
  if (restoreFocus) el.searchBtn.focus({ preventScroll: true });
}

function updateSessionSearch(event) {
  if (event && (event.isComposing || el.searchPanel.hidden || state.filter === el.search.value)) return;
  const hadQuery = Boolean(state.filter.trim());
  state.filter = el.search.value;
  const query = state.filter.trim();
  clearSessionSearch();
  el.sidebarActions.hidden = Boolean(query);
  if (!query) {
    if (hadQuery) { renderSessions(); el.sessionList.scrollTop = state.scrollBeforeSearch; }
    return;
  }
  if (!hadQuery) state.scrollBeforeSearch = el.sessionList.scrollTop;
  const seq = state.searchSeq;
  state.search.loading = true;
  el.sessionList.scrollTop = 0;
  renderSessions();
  state.searchTimer = setTimeout(() => {
    state.searchTimer = 0;
    runSessionSearch(query, seq).catch((e) => {
      if (seq !== state.searchSeq || e?.name === "AbortError") return;
      state.search = { ...state.search, loading: false, results: null, error: e?.searchMessage || searchApiErrorMessage(0, e?.message) };
      toast(state.search.error, "error");
      renderSessions();
    });
  }, 280);
}

async function runSessionSearch(query, seq) {
  const workspace = state.workspace;
  const abort = new AbortController();
  state.searchAbort = abort;
  const response = await fetch(scopedUrl("/api/sessions/search"), {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ q: query, scope: state.workspaceGroups ? "all" : "current" }), signal: abort.signal,
  });
  const data = await response.json().catch(() => ({}));
  if (seq !== state.searchSeq) return;
  if (!response.ok) {
    if (data?.code === "workspace_unavailable" && workspace === state.workspace) recoverWorkspace();
    const err = new Error(data.error || "HTTP " + response.status);
    err.searchMessage = searchApiErrorMessage(response.status, data.error);
    throw err;
  }
  state.search = { results: data.results || [], scanned: data.scanned || 0, total: data.total || 0, truncated: Boolean(data.truncated), loading: false, error: "" };
  renderSessions();
}

const TAB_KEY = "piwebui.tabSession";
const REMOVED_KEY = "piwebui.removedWorkspaces";
const FAVORITES_KEY = "piwebui.favoriteWorkspaces";
const PROJECT_VIEW_KEY = "piwebui.projectView";
const GROUP_PREVIEW_LIMIT = 4;
const GROUP_VIEW_KEY = "piwebui.groupView";

function saveGroupView() {
  if (state.workspaceGroups) {
    store.setJson(PROJECT_VIEW_KEY, [...state.collapsedGroups]);
    return;
  }
  writeSessionFlag(GROUP_VIEW_KEY, JSON.stringify({
    workspace: state.workspace, collapsed: [...state.collapsedGroups], full: [...state.fullGroups],
  }));
}

function restoreGroupView() {
  if (state.workspaceGroups) {
    const saved = store.json(PROJECT_VIEW_KEY, []);
    state.collapsedGroups = new Set(Array.isArray(saved) ? saved : []);
    state.fullGroups = new Set();
    return;
  }
  const saved = parseJson(readSessionFlag(GROUP_VIEW_KEY));
  if (saved?.workspace === state.workspace && Array.isArray(saved.collapsed) && Array.isArray(saved.full)) {
    state.collapsedGroups = new Set(saved.collapsed);
    state.fullGroups = new Set(saved.full);
  } else {
    state.collapsedGroups = new Set(["archived"]);
    state.fullGroups = new Set();
    saveGroupView();
  }
}

function sessionWorkspace(file) {
  return (state.workspaceGroups && sessionByFile(file)?.cwd) || state.workspace;
}

function workspaceLabel(path) {
  const team = state.teamWorkspaces.find((item) => item.path === path);
  const name = team?.name || basename(path) || path || "选择工作区";
  if (!team && state.workspaceGroups?.some((g) => g.path !== path && g.name === name)) {
    const parent = path.slice(0, path.lastIndexOf("/"));
    return (parent ? basename(parent) : "") + "/" + name;
  }
  return name;
}

function folderCaption(name, title = name) {
  return `<span class="workspace-caption" title="${escapeHtml(title)}">${ICON("folder-open")}${escapeHtml(name)}</span>`;
}

function workspaceCaption(path) {
  return path ? folderCaption(workspaceLabel(path), path) : "";
}

function savedPaths(key) {
  const paths = store.json(key, []);
  return new Set(Array.isArray(paths) ? paths.filter((p) => typeof p === "string" && p) : []);
}

function changePathSet(key, path, add) {
  const paths = savedPaths(key);
  if (add) paths.add(path); else paths.delete(path);
  store.setJson(key, [...paths]);
}

function removeWorkspace(path) {
  const name = workspaceLabel(path);
  openModal({
    title: "从侧栏移除工作区",
    body: `<p>移除「${escapeHtml(name)}」后，文件、会话和置顶记录都会保留。在输入框左下角的工作区菜单中可以恢复。</p><p class="workspace-path">${escapeHtml(path)}</p>`,
    actions: [{ label: "取消" }, { label: "从侧栏移除", kind: "primary", onClick: () => {
      changePathSet(REMOVED_KEY, path, true);
      renderSessions();
    } }],
  });
}

// 工作区和团队文件夹共用一套行结构，只区分可用的操作和列表分页方式。
function sessionGroupHtml({ id, name, rows, kind, total = rows.length, subtitle, draggable, preferred }, now, drafts) {
  const project = kind === "project", folder = kind === "folder";
  const key = escapeHtml(id), label = escapeHtml(name), open = !state.collapsedGroups.has(id);
  const icon = kind === "pinned" ? "pin" : kind === "archived" ? "archive" : "folder-open";
  const title = project ? key : draggable ? "拖动调整文件夹顺序" : label;
  const current = project && id === state.workspace ? " is-current" : "";
  const drop = folder ? ` data-drop-group="${key}"` : "";
  let html = `<section class="project-group${current}"${drop}><div class="session-group-head">` +
    `<button class="session-group-toggle project-toggle${open ? " open" : ""}" type="button" data-toggle-group="${key}" aria-expanded="${open}" title="${title}"${draggable ? ' draggable="true"' : ""}>` +
    `${ICON(icon)}<span class="group-name">${label}${subtitle ? `<small>${escapeHtml(subtitle)}</small>` : ""}</span>` +
    (preferred ? `<span class="folder-default" title="本机默认">${ICON("star")}</span>` : "") +
    (state.sessionGroups ? `<span class="count">${total}</span>` : "") +
    `<span class="chev">${ICON("right")}</span></button>`;
  if (project || (folder && state.workspaceLocked)) {
    html += `<button class="group-actions project-action" type="button" data-${project ? "project" : "group"}-new="${key}" title="新建会话" aria-label="在${label}中新建会话">${ICON("plus")}</button>`;
  }
  if (project) html += `<button class="group-actions project-action" type="button" data-project-remove="${key}" title="从侧栏移除" aria-label="从侧栏移除${label}">${ICON("x")}</button>`;
  if (folder) html += `<button class="group-actions project-action" type="button" data-group-menu="${key}" title="文件夹选项" aria-haspopup="menu" aria-expanded="false" aria-label="${label}的文件夹选项">${ICON("dots")}</button>`;
  html += "</div>";
  if (open) {
    const allPinned = kind === "pinned" && (state.workspaceGroups || state.workspaceLocked);
    const expandable = kind !== "ungrouped" && !allPinned && total > GROUP_PREVIEW_LIMIT;
    const full = state.fullGroups.has(id);
    html += '<div class="group-items">';
    for (const row of expandable && !full ? rows.slice(0, GROUP_PREVIEW_LIMIT) : rows) html += sessionItemHtml(row, now, drafts);
    if (!rows.length && project) html += '<div class="group-empty">暂无对话</div>';
    if (expandable) {
      const text = full ? "收起" : `展开全部 ${total} 条`;
      html += `<button class="group-more" type="button" data-group-more="${key}" aria-expanded="${full}" aria-label="${text} · ${label}">${ICON("down")}${text}</button>`;
    }
    html += "</div>";
  }
  return html + "</section>";
}

function renderWorkspaceGroups(list, now, drafts) {
  const removed = savedPaths(REMOVED_KEY);
  const groups = new Map(state.workspaceGroups.map((g) => [g.path, { ...g, rows: [] }]));
  const pinned = [];
  const ensure = (path) => {
    if (!groups.has(path)) groups.set(path, { path, name: workspaceLabel(path), rows: [], count: 0 });
    return groups.get(path);
  };
  if (state.workspace) ensure(state.workspace);
  for (const session of list) {
    if (session.archived) continue;
    if (session.pinned) pinned.push(session);
    else if (session.cwd) ensure(session.cwd).rows.push(session);
  }
  const parts = [];
  const names = new Set(), duplicates = new Set();
  for (const { name } of groups.values()) {
    if (names.has(name)) duplicates.add(name);
    names.add(name);
  }
  if (pinned.length) parts.push(sessionGroupHtml({ id: "pinned", name: "置顶", rows: pinned, kind: "pinned" }, now, drafts));
  for (const { path, name, count, rows } of groups.values()) {
    if (removed.has(path) || (!rows.length && path !== state.workspace)) continue;
    const subtitle = duplicates.has(name) ? path.slice(0, path.lastIndexOf("/")) || "/" : "";
    parts.push(sessionGroupHtml({ id: path, name, rows, kind: "project", total: Math.max(count, rows.length), subtitle }, now, drafts));
  }
  if (!parts.length) parts.push(`<div class="session-empty">${removed.size ? "可在输入框左下角的工作区菜单恢复已移除的工作区" : "选择工作区后开始新对话"}</div>`);
  paintSessions(parts);
}

function paintSessions(parts) {
  const html = parts.join("");
  if (html === lastSessionsHtml) return;
  lastSessionsHtml = html;
  suppressListFade();
  el.sessionList.innerHTML = html;
}

function defaultFolder(workspace = state.workspace) {
  return state.workspaceLocked ? store.get("piwebui.defaultFolder:" + workspace) : "";
}

function renderSessions() {
  // 后台更新列表时保留拖动中的节点，松手后再补画。
  if (el.sessionList.classList.contains("moving-session")) return;
  const query = state.filter.trim();
  el.newFolder.hidden = Boolean(state.workspaceGroups || !state.sessionGroups || state.sessionGroups.error);
  if (query) return renderSessionSearch();
  const list = sessionsForSidebar();
  const now = Date.now();
  const drafts = readDrafts();
  if (state.workspaceGroups) return renderWorkspaceGroups(list, now, drafts);
  const { groups, byFile, error } = state.sessionGroups || { groups: [], byFile: {} };
  const grouped = new Map(groups.map((g) => [g.id, []]));
  const pinned = [], ungrouped = [], archived = [];
  for (const s of list) {
    // 置顶和归档只改变显示位置，取消后仍能回到原组。
    if (s.archived) archived.push(s);
    else if (s.pinned) pinned.push(s);
    else (grouped.get(byFile[s.file]) || ungrouped).push(s);
  }
  const parts = [];
  if (error) parts.push(`<div class="session-empty search-error">${escapeHtml(error)}</div>`);
  if (pinned.length) parts.push(sessionGroupHtml({ id: "pinned", name: "置顶", rows: pinned, kind: "pinned" }, now, drafts));
  const preferred = defaultFolder();
  const canReorder = groups.filter((g) => g.id !== preferred).length > 1 && !error;
  const ordered = preferred ? [...groups].sort((a, b) => Number(b.id === preferred) - Number(a.id === preferred)) : groups;
  for (const { id, name } of ordered) {
    parts.push(sessionGroupHtml({
      id, name, rows: grouped.get(id), kind: "folder", preferred: id === preferred,
      draggable: id !== preferred && canReorder,
    }, now, drafts));
  }
  if (state.sessionGroups && (ungrouped.length || groups.length)) {
    parts.push(sessionGroupHtml({ id: "ungrouped", name: "未分组", rows: ungrouped, kind: "ungrouped" }, now, drafts));
  } else {
    for (const s of ungrouped) parts.push(sessionItemHtml(s, now, drafts));
  }
  if (archived.length) parts.push(sessionGroupHtml({ id: "archived", name: "已归档", rows: archived, kind: "archived" }, now, drafts));
  if (!list.length && !groups.length) parts.push('<div class="session-empty">还没有会话<br>发一条消息就会出现在这里</div>');
  if (state.sessionsHasMore) parts.push('<button class="session-more" type="button" data-load-more><span>加载更早的会话</span></button>');
  paintSessions(parts);
}

let suppressFadeTimer = 0;
function suppressListFade() {
  el.sessionList.classList.add("no-fade");
  clearTimeout(suppressFadeTimer);
  suppressFadeTimer = setTimeout(() => el.sessionList.classList.remove("no-fade"), 240);
}

function updateWorkspace() {
  const main = Boolean(state.workspaceGroups);
  const label = workspaceLabel(state.workspace);
  el.projectChip.hidden = !main;
  el.workspaceChip.hidden = main;
  el.workspaceName.textContent = state.workspaceLocked ? "团队空间" : label;
  el.teamWorkspaceName.hidden = !state.workspaceLocked || !state.workspace;
  el.teamWorkspaceName.textContent = label;
  el.workspaceChip.title = state.workspaceLocked ? "切换团队工作区 · " + label : "切换工作区 · " + label;
  el.projectName.textContent = label;
  const scope = main ? "全部工作区" : "当前工作区";
  el.search.placeholder = main ? "搜全部工作区和归档" : "搜标题、正文和归档";
  el.search.setAttribute("aria-label", "搜索" + scope + "的对话和归档");
  el.projectChip.title = state.workspace || "选择工作区";
  el.projectChip.setAttribute("aria-label", state.workspace ? "切换工作区，当前为" + label : "选择工作区");
}

function updateWorkspaceGate() {
  const h = el.empty.querySelector("h1");
  const waiting = state.workspaceLocked ? "暂时没有可用的团队工作区" : "请先选择工作目录";
  const greeting = state.workspaceGroups || state.workspaceLocked ? `我能为 ${workspaceLabel(state.workspace)} 做些什么？` : "今天想做点什么？";
  if (h) h.textContent = state.needsWorkspace ? waiting : greeting;
  el.suggestions.hidden = Boolean(state.needsWorkspace);
  el.emptyPickBtn.hidden = !state.needsWorkspace;
  el.emptyPickBtn.textContent = state.workspaceLocked ? "查看团队空间" : "选择工作目录";
  updateSendState();
  setStatus(state.needsWorkspace ? "请先选择工作目录" : "已连接");
}

function dismissModal() { el.modalLayer.hidden = true; el.modalLayer.innerHTML = ""; el.modalLayer.onclick = null; }

const PICKER_LABEL = '<svg><use href="#i-folder-plus"/></svg><span>选择新工作区</span>';
const WORKSPACE_RECENT_KEY = "piwebui.workspaces";

function readRecentWorkspaces() {
  const raw = store.json(WORKSPACE_RECENT_KEY, []);
  return Array.isArray(raw) ? raw.filter((i) => typeof i === "string").slice(0, 8) : [];
}
const rememberWorkspace = (p) => store.setJson(WORKSPACE_RECENT_KEY, [p, ...readRecentWorkspaces().filter((i) => i !== p)].slice(0, 8));
function allowedShortcut(path) {
  return !state.accessRoots || state.accessRoots.some((root) => path === root || path.startsWith(root.endsWith("/") ? root : root + "/"));
}

function recentListHtml(items, { attr = "data-recent", title = "最近使用" } = {}) {
  const paths = items.filter(allowedShortcut);
  if (!paths.length) return "";
  return `<div class="ws-menu-label">${escapeHtml(title)}</div><div class="ws-menu-list">` + paths.map((item) => {
    const e = escapeHtml(item);
    return `<button class="recent-item" type="button" ${attr}="${e}"><span class="recent-name">${escapeHtml(workspaceLabel(item))}</span><span class="recent-path">${e}</span></button>`;
  }).join("") + "</div>";
}

function removedWorkspacesHtml() {
  const paths = [...savedPaths(REMOVED_KEY)].filter(allowedShortcut);
  if (!paths.length) return "";
  return '<details class="removed-projects"><summary>已移除的工作区</summary>' + paths.map((path) =>
    `<button class="restore-project" type="button" data-restore-project="${escapeHtml(path)}"><span title="${escapeHtml(path)}">${escapeHtml(path)}</span>恢复</button>`
  ).join("") + "</details>";
}

function restoreWorkspace(path) {
  changePathSet(REMOVED_KEY, path, false);
  state.collapsedGroups.delete(path);
  saveGroupView();
  renderSessions();
  toast("已恢复工作区 · " + workspaceLabel(path));
}

function favoriteButton(path) {
  const saved = savedPaths(FAVORITES_KEY).has(path);
  const label = saved ? "取消收藏" : "收藏工作区";
  return `<button type="button" class="favorite-project" data-favorite-project="${escapeHtml(path)}" title="${label}" aria-label="${label} · ${escapeHtml(workspaceLabel(path))}" aria-pressed="${saved}">${ICON("star")}</button>`;
}

function toggleFavorite(button) {
  const path = button.getAttribute("data-favorite-project");
  if (!path) return;
  changePathSet(FAVORITES_KEY, path, !savedPaths(FAVORITES_KEY).has(path));
  button.outerHTML = favoriteButton(path);
}

function openWorkspaceBrowser(initialPath, options = {}) {
  let currentPath = String(initialPath || state.workspace || "").trim(), includeHidden = false, loadSeq = 0, inputDirty = false, parentPath = null;
  const customSelect = typeof options.onSelect === "function" ? options.onSelect : null;
  let selecting = false;
  const modal = openModal({
    title: options.title || "选择工作区", className: "modal-dir-browser",
    body: `<div class="dir-browser"><div class="dir-bar"><input class="field dir-path-input" id="dirPathInput" placeholder="/绝对/路径" autocomplete="off" spellcheck="false">${customSelect ? "" : '<span id="dirFavorite"></span>'}<button class="btn dir-go-btn" type="button" id="dirGoBtn">前往</button></div><div class="dir-nav" id="dirNav"><button class="dir-nav-btn" type="button" id="dirUpBtn" disabled>上级</button><div class="dir-roots" id="dirRoots"></div><label class="dir-hidden-toggle"><input type="checkbox" id="dirShowHidden"><span id="dirHiddenLabel">隐藏目录</span></label></div><div class="dir-error" id="dirError" hidden></div><div class="dir-list" id="dirList" role="list"></div><div class="dir-note" id="dirNote" hidden></div>${customSelect ? "" : removedWorkspacesHtml()}</div>`,
    actions: [
      { label: "取消", onClick: () => {
        if (typeof options.onCancel === "function") {
          modal.close();
          options.onCancel();
          return false;
        }
        return true;
      } },
      { label: options.confirmLabel || "选择当前目录", kind: "primary", onClick: (card) => {
        const target = card.querySelector("#dirPathInput").value.trim() || currentPath;
        if (!target) { toast("请先选择或输入目录路径", "error"); return false; }
        if (!customSelect) { switchToWorkspace(target); return false; }
        if (selecting) return false;
        selecting = true;
        Promise.resolve().then(() => customSelect(target)).then(() => {
          if (document.body.contains(modal.card)) modal.close();
          options.onAfterSelect?.();
        }).catch((e) => {
          toast("操作失败：" + (e?.message || e), "error");
        }).finally(() => { selecting = false; });
        return false;
      } },
    ],
  });
  const q = (sel) => modal.card.querySelector(sel);
  const input = q("#dirPathInput"), upBtn = q("#dirUpBtn"), rootsBox = q("#dirRoots"), hiddenCheck = q("#dirShowHidden");
  const hiddenLabel = q("#dirHiddenLabel"), errorBox = q("#dirError"), listBox = q("#dirList"), noteBox = q("#dirNote");

  async function loadDir(targetPath, { forceSyncInput = true } = {}) {
    const seq = ++loadSeq;
    if (forceSyncInput) inputDirty = false;
    errorBox.hidden = true; errorBox.textContent = ""; noteBox.hidden = true;
    listBox.innerHTML = '<div class="dir-empty">正在读取目录…</div>';
    const params = new URLSearchParams();
    if (targetPath) params.set("path", targetPath);
    if (includeHidden) params.set("hidden", "1");
    try {
      const data = await api("/api/workspace/list" + (params.toString() ? "?" + params : ""));
      if (seq !== loadSeq || !document.body.contains(modal.card)) return;
      currentPath = data.path || ""; parentPath = data.parent || null;
      if (!inputDirty) input.value = currentPath;
      if (!customSelect) q("#dirFavorite").innerHTML = input.value === currentPath ? favoriteButton(currentPath) : "";
      upBtn.disabled = !parentPath;
      hiddenLabel.textContent = data.hiddenCount ? `隐藏目录 (${data.hiddenCount})` : "隐藏目录";
      rootsBox.innerHTML = (data.roots || []).map((r) => `<button class="dir-nav-btn${r.path === currentPath ? " active" : ""}" type="button" data-root-path="${escapeHtml(r.path)}">${escapeHtml(r.label)}</button>`).join("");
      const entries = Array.isArray(data.entries) ? data.entries : [];
      listBox.innerHTML = entries.length
        ? entries.map((e) => `<button class="dir-entry${e.hidden ? " is-hidden" : ""}" type="button" role="listitem" data-dir-path="${escapeHtml(e.path)}"><span class="dir-entry-icon"><svg><use href="#i-folder"/></svg></span><span class="dir-entry-name">${escapeHtml(e.name)}</span><span class="dir-entry-arrow"><svg><use href="#i-right"/></svg></span></button>`).join("")
        : '<div class="dir-empty">此目录下没有子文件夹，可直接点击右下角「选择当前目录」</div>';
      if (data.truncated) { noteBox.textContent = `子目录较多，当前仅显示前 ${entries.length} 项；可在上方直接输入完整路径跳转。`; noteBox.hidden = false; }
    } catch (error) {
      if (seq !== loadSeq || !document.body.contains(modal.card)) return;
      errorBox.textContent = error.message || "无法读取该目录"; errorBox.hidden = false;
      listBox.innerHTML = '<div class="dir-empty">请检查路径是否正确，或点击「主目录」重新浏览。</div>';
    }
  }
  input.addEventListener("input", () => { inputDirty = true; if (!customSelect) q("#dirFavorite").innerHTML = ""; });
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); void loadDir(input.value.trim()); } });
  q("#dirGoBtn").addEventListener("click", () => void loadDir(input.value.trim()));
  upBtn.addEventListener("click", () => { if (parentPath) void loadDir(parentPath); });
  hiddenCheck.addEventListener("change", () => { includeHidden = hiddenCheck.checked; void loadDir(currentPath, { forceSyncInput: false }); });
  modal.card.addEventListener("click", (e) => {
    const favorite = e.target.closest("[data-favorite-project]");
    if (favorite) return toggleFavorite(favorite);
    const restore = e.target.closest("[data-restore-project]");
    if (restore) { restoreWorkspace(restore.getAttribute("data-restore-project")); modal.close(); return; }
    const t = e.target.closest("[data-root-path],[data-dir-path]");
    if (t) void loadDir(t.getAttribute("data-root-path") || t.getAttribute("data-dir-path"));
  });
  void loadDir(currentPath);
}

function openWorkspacePicker() {
  if (!el.modalLayer.hidden) return;
  if (state.workspaceLocked) {
    const allowed = Array.isArray(state.allowedWorkspaces) ? state.allowedWorkspaces : [];
    const hint = state.workspaceError
      ? `<div class="ws-menu-hint">启动提示：${escapeHtml(state.workspaceError)}</div>`
      : '<div class="ws-menu-hint">管理员已限定可用工作目录，请从下面选择一个。</div>';
    const listHtml = allowed.length
      ? '<div class="recent-list">' + allowed.map((p) =>
        `<div class="recent-row"><button class="recent-item" type="button" data-locked-ws="${escapeHtml(p)}"><span class="recent-name">${escapeHtml(workspaceLabel(p))}</span><span class="recent-path">${escapeHtml(p)}</span></button></div>`
      ).join("") + "</div>"
      : '<div class="ws-menu-hint">管理员暂未分配可用目录，添加后点击这里即可刷新</div><div style="margin-top:10px"><button class="btn primary" type="button" id="workspaceRefreshAllowed">刷新目录列表</button></div>';
    const modal = openModal({
      title: "团队空间",
      body: hint + listHtml,
      actions: [{ label: "关闭" }],
    });
    modal.card.addEventListener("click", (e) => {
      const item = e.target.closest("[data-locked-ws]");
      if (item) { switchToWorkspace(item.getAttribute("data-locked-ws")); return; }
      if (e.target.closest("#workspaceRefreshAllowed")) {
        modal.close();
        void loadAppAfterAuth();
      }
    });
    return;
  }
  const hint = state.workspaceError
    ? `<div class="ws-menu-hint">启动提示：${escapeHtml(state.workspaceError)}</div>`
    : '<div class="ws-menu-hint">首次使用 Easy-Pi WebUI。选一个目录作为工作区，选择会保存在服务端配置中，以后自动记住。</div>';
  const pickId = canUseNativeWorkspacePick() ? "workspacePickInModal" : "workspaceBrowseInModal";
  const modal = openModal({
    title: "选择工作目录",
    body: `${hint}<input class="field" id="workspacePath" placeholder="/绝对/路径" autocomplete="off"><div style="margin-top:10px"><button class="picker-btn" type="button" id="${pickId}">${PICKER_LABEL}</button></div>${recentListHtml(readRecentWorkspaces(), { attr: "data-pick-recent" })}`,
    actions: [
      { label: "取消" },
      { label: "使用这个目录", kind: "primary", onClick: (card) => {
        const path = card.querySelector("#workspacePath").value.trim();
        if (!path) toast("请输入目录路径", "error");
        else switchToWorkspace(path);
        return false;
      } },
    ],
  });
  const input = modal.card.querySelector("#workspacePath");
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); modal.card.querySelector(".btn.primary").click(); } });
  modal.card.addEventListener("click", async (e) => {
    if (e.target.closest("#workspacePickInModal")) {
      const btn = modal.card.querySelector("#workspacePickInModal");
      const label = btn.innerHTML; btn.disabled = true;
      try {
        const d = await api("/api/workspace/pick", {});
        if (!d.cancelled && d.path) { input.value = d.path; switchToWorkspace(d.path); }
      } catch (err) { toast(err.message, "error"); }
      finally { if (document.body.contains(btn)) { btn.disabled = false; btn.innerHTML = label; } }
      return;
    }
    if (e.target.closest("#workspaceBrowseInModal")) { const s = input.value.trim(); modal.close(); openWorkspaceBrowser(s); return; }
    const r = e.target.closest("[data-pick-recent]");
    if (r) switchToWorkspace(r.getAttribute("data-pick-recent"));
  });
  input.focus();
}

async function openWorkspaceMenu() {
  const anchor = state.workspaceGroups ? el.projectChip : el.workspaceChip;
  if (state.menuAnchor === anchor && !el.menuLayer.hidden) return closeMenu();
  const current = state.workspace || "";
  if (state.workspaceLocked) {
    try {
      const data = await api("/api/workspace/allowed");
      if (current !== state.workspace) return;
      if (data.workspace !== current) return recoverWorkspace();
      state.allowedWorkspaces = data.workspaces || [];
      state.teamWorkspaces = data.teamWorkspaces || [];
      state.defaultWorkspace = data.defaultWorkspace;
      updateWorkspace();
      updateWorkspaceGate();
    } catch (e) { return toast(e.message, "error"); }
    const items = state.allowedWorkspaces.map((path) => ({
      label: workspaceLabel(path), icon: "folder", sub: path, active: path === current,
      badge: path === state.defaultWorkspace ? "默认" : "",
      onClick: () => { if (path !== current) void switchToWorkspace(path); },
    }));
    openMenu(anchor, items, { align: "left", preferUp: true, radio: true, className: "workspace-menu", matchAnchorWidth: true });
    return;
  }

  const btnId = canUseNativeWorkspacePick() ? "workspacePick" : "workspaceBrowse";
  const favorites = savedPaths(FAVORITES_KEY), removed = savedPaths(REMOVED_KEY);
  const paths = new Set([...(state.workspaceGroups || []).map((g) => g.path), ...readRecentWorkspaces()]);
  const listed = [...paths].filter((p) => p !== current && !favorites.has(p) && !removed.has(p));
  const html = `<div class="ws-menu-head"><div class="ws-menu-name">${escapeHtml(workspaceLabel(current))}</div>` +
    `<div class="ws-menu-path" title="${escapeHtml(current)}">${escapeHtml(current)}</div>${favoriteButton(current)}</div>` +
    `<button class="picker-btn" type="button" id="${btnId}">${PICKER_LABEL}</button>` +
    removedWorkspacesHtml() +
    recentListHtml([...favorites].filter((p) => p !== current && !removed.has(p)), { title: "收藏" }) +
    recentListHtml(listed, { title: "其他工作区" });
  const menu = openMenu(anchor, [], { html, align: "left", preferUp: true, className: "workspace-menu" });
  menu.addEventListener("click", (e) => {
    const restore = e.target.closest("[data-restore-project]");
    if (restore) { restoreWorkspace(restore.getAttribute("data-restore-project")); closeMenu(); return; }
    const favorite = e.target.closest("[data-favorite-project]");
    if (favorite) return toggleFavorite(favorite);
    const pick = e.target.closest("#workspacePick");
    if (pick) return void pickWorkspace(pick);
    if (e.target.closest("#workspaceBrowse")) { closeMenu(); openWorkspaceBrowser(current); return; }
    const rec = e.target.closest("[data-recent]");
    if (rec) switchToWorkspace(rec.getAttribute("data-recent"));
  });
}

async function pickWorkspace(button) {
  if (state.switching) return;
  const label = button.innerHTML;
  button.disabled = true;
  button.textContent = "正在打开…";
  try {
    const data = await api("/api/workspace/pick", {});
    if (data.cancelled || !data.path) toast("已取消选择");
    else await switchToWorkspace(data.path);
  } catch (e) { toast(e.message, "error"); }
  finally { if (document.body.contains(button)) { button.disabled = false; button.innerHTML = label; } }
}

async function switchToWorkspace(path) {
  if (!path || state.switching) return;
  state.switching = true;
  const epoch = state.sessionEpoch;
  try {
    const data = await api("/api/workspace", { path });
    if (epoch !== state.sessionEpoch) return;
    if (Array.isArray(data.allowedWorkspaces)) state.allowedWorkspaces = data.allowedWorkspaces;
    if (data.teamWorkspaces) state.teamWorkspaces = data.teamWorkspaces;
    if (!state.workspaceLocked) {
      rememberWorkspace(data.workspace);
      changePathSet(REMOVED_KEY, data.workspace, false);
    }
    closeMenu();
    dismissModal();
    if (!state.needsWorkspace && data.workspace === state.workspace) { renderSessions(); return; }
    state.piVersion = data.piVersion || state.piVersion;
    await newSession({ workspace: data.workspace });
    if (useSidebarDrawer()) closeMobileSidebar();
    if (!data.saved) toast("工作区已切换，但无法保存选择 · " + (data.saveError || "未知原因"), "error");
  } catch (e) { toast("切换工作区失败 · " + e.message, "error"); }
  finally { state.switching = false; }
}

/* ------------------------------------------------------------------ */
/* header + composer chips                                             */
/* ------------------------------------------------------------------ */

async function copyPiVersion() {
  const version = currentPiVersion();
  if (!version) return;
  try { await copyText(version); toast("版本号已复制"); }
  catch { toast("复制失败，版本号为 " + version, "error"); }
}

function currentPiVersion() {
  return state.piVersion === "unknown" ? "" : state.piVersion;
}

function updateHeader() {
  const title = sessionTitle();
  const button = el.regenerateTitleBtn;
  const busy = state.regeneratingTitles.has(state.key);
  const label = busy ? "正在生成标题…" : title;
  const hidden = !state.key || !state.messages.some((m) => m.role === "user");
  const layoutChanged = el.title.textContent !== label || button.hidden !== hidden;
  if (el.title.textContent !== label) el.title.textContent = label;
  button.hidden = hidden;
  button.disabled = busy;
  button.title = busy ? label : "重新生成标题";
  button.setAttribute("aria-label", button.title);
  button.setAttribute("aria-busy", String(busy));
  // 旧版 Mac 客户端只在窗口布局变化时重新测量可点击区域。
  if (layoutChanged && window.__easyPiShellLayout) window.dispatchEvent(new window.Event("resize"));
  const version = currentPiVersion();
  el.brand.title = version ? "Pi " + version : "";
  el.piVersionBadge.hidden = !isMacShell || !version;
  el.piVersionBadge.textContent = el.brand.title;
  document.title = title + (state.workspaceLocked ? " · Easy Pi 团队空间" : " · Easy-Pi WebUI");
}

const THINKING_LABELS = { off: "关闭", none: "无", minimal: "最低", low: "低", medium: "中", high: "高", xhigh: "极高", max: "最大", ultra: "超高" };
const thinkingLabel = (level) => THINKING_LABELS[level] || level;

function updateChips() {
  const modelName = state.model ? state.model.name || state.model.id : "模型";
  const level = state.model?.reasoning ? thinkingLabel(state.thinkingLevel || "off") : "";
  el.modelChipIcon.innerHTML = modelIconHtml(modelIcon(state.model)) || ICON("spark");
  el.modelChipText.textContent = modelName;
  el.modelChipLevel.textContent = level;
  el.modelChipLevel.hidden = !level;
  el.modelChip.title = level ? `${modelName}，思考强度${level}` : state.model ? modelName : "选择模型";
  el.modelChip.setAttribute("aria-label", el.modelChip.title);
  updateHeader();
}

function updateCtxWarning() {
  const bar = el.ctxWarnBar;
  if (!bar) return;
  const pct = Number(state.ctxPercent);
  if (!Number.isFinite(pct) || pct < 80) state.ctxWarnDismissedFor = "";
  const visible = Number.isFinite(pct) && pct >= 80 && !state.compacting && !(state.key && state.ctxWarnDismissedFor === state.key);
  bar.hidden = !visible;
  if (visible && el.ctxWarnPercent) el.ctxWarnPercent.textContent = Math.round(pct) + "%";
  syncQueueOffset();
}

function updateStats() {
  updateTokenChip();
  const usage = state.stats?.contextUsage;
  if (!usage?.contextWindow) {
    state.ctxPercent = null; updateCtxWarning(); el.ctxChip.hidden = true; return;
  }
  const c = (2 * Math.PI * 6).toFixed(2);
  if (usage.percent == null) {
    state.ctxPercent = null; updateCtxWarning();
    el.ctxChip.classList.add("ctx-pending"); el.ctxChip.hidden = false; el.ctxText.textContent = "—";
    el.ctxArc.style.strokeDasharray = c; el.ctxArc.style.strokeDashoffset = c;
    el.ctxChip.title = "上下文已压缩，等下一轮回复后重新统计";
    return;
  }
  el.ctxChip.classList.remove("ctx-pending");
  const pct = clamp(Number(usage.percent) || 0, 0, 100);
  state.ctxPercent = pct; updateCtxWarning();
  const label = Math.round(pct) + "%";
  el.ctxChip.hidden = false; el.ctxText.textContent = label;
  el.ctxArc.style.strokeDasharray = c;
  el.ctxArc.style.strokeDashoffset = (2 * Math.PI * 6 * (1 - pct / 100)).toFixed(2);
  el.ctxChip.title = `上下文 ${label} · ${fmtTokens(usage.tokens)} / ${fmtTokens(usage.contextWindow)} · 累计 ${fmtTokens(state.stats.tokens?.total || 0)} tokens`;
}

function tokenUsage() {
  const t = state.stats?.tokens || {};
  const total = Number(t.total) || 0, fresh = Number(t.input) || 0, cached = Number(t.cacheRead) || 0, output = Number(t.output) || 0;
  const hit = fresh + cached > 0 ? (cached / (fresh + cached)) * 100 : 0;
  return { total, fresh, cached, output, hitLabel: (Math.round(hit * 10) / 10).toFixed(1).replace(/\.0$/, "") + "%" };
}

function updateTokenChip() {
  if (!el.tokChip) return;
  const u = tokenUsage();
  el.tokChip.hidden = !u.total;
  if (!u.total) return;
  el.tokChipText.textContent = "缓存 " + u.hitLabel;
  el.tokChip.title = "Token 用量 · 缓存命中 " + u.hitLabel;
}

function openTokenMenu(anchor) {
  const u = tokenUsage();
  openMenu(anchor, [
    { label: "缓存情况", labelOnly: true },
    { info: ["Token 用量", fmtExact(u.total)] }, { info: ["未缓存输入", fmtExact(u.fresh)] },
    { info: ["输出", fmtExact(u.output)] }, { info: ["缓存读取", fmtExact(u.cached)] },
    { info: ["缓存命中", u.hitLabel] },
  ], { align: "left", preferUp: true });
}

const setHidden = (node, hidden) => { if (node) hidden ? node.setAttribute("hidden", "") : node.removeAttribute("hidden"); };

function updateSendState() {
  if (state.needsWorkspace) {
    el.input.disabled = true; el.input.placeholder = "请先选择工作目录";
    el.sendBtn.disabled = true; el.sendBtn.classList.remove("is-stop");
    setHidden(el.sendBtn.querySelector(".send-icon"), false);
    setHidden(el.sendBtn.querySelector(".stop-icon"), true);
    el.sendBtn.title = "请先选择工作目录";
    return;
  }
  el.input.disabled = false; el.input.placeholder = "给 pi 发消息，输入 / 查看命令";
  const hasText = el.input.value.trim().length > 0 || state.attachments.length > 0;
  const stop = state.streaming && !hasText;
  el.sendBtn.classList.toggle("is-stop", stop);
  el.sendBtn.disabled = Boolean(state.opening) || (!state.streaming && !hasText);
  setHidden(el.sendBtn.querySelector(".send-icon"), stop);
  setHidden(el.sendBtn.querySelector(".stop-icon"), !stop);
  el.sendBtn.title = stop ? "停止（Esc）" : state.streaming ? "发送并排队到下一轮（Enter） · 排队项可插入当前任务" : hasText ? "发送" : "输入内容后发送";
}

const setStatus = (text) => {
  el.statusHint.hidden = !text || text === "已连接" || state.needsWorkspace;
  el.statusHint.textContent = el.statusHint.hidden ? "" : text;
};
const dispatchTask = (ev) => { state.task = reduceTaskState(state.task, ev); };

function syncConnectionHint(extra) {
  if (state.needsWorkspace) return setStatus("请先选择工作目录");
  const text = connectionLabel(state.task, { needsWorkspace: false, bootError: extra === "后端未连接" });
  setStatus(state.task.connection !== "open" ? (text || extra || "") : (extra || text || "已连接"));
}

function syncTurnFilesFromTask() {
  const files = state.task?.turnFiles || [];
  for (const f of files) if (!state.turnFiles.has(f)) state.turnFiles.set(f, "write");
  if (!state.streaming) state.turnSummary = buildTurnSummary();
}

/* ------------------------------------------------------------------ */
/* thread rendering                                                    */
/* ------------------------------------------------------------------ */

const scrollNearBottom = () => el.thread.scrollHeight - el.thread.scrollTop - el.thread.clientHeight < 160;
function scrollBottom(force) {
  if (!force && !scrollNearBottom()) return;
  requestAnimationFrame(() => { el.thread.scrollTop = el.thread.scrollHeight; });
}

const thinkHtml = (text, live) => {
  const v = String(text || "");
  return `<details class="think${live ? " is-live" : ""}"${state.openThink ? " open" : ""}><summary>${ICON("spark")}` +
    `<span class="think-label">${live ? "正在思考" : "思考过程"}</span><span class="think-meta">${fmtTokens(v.length)} 字</span>` +
    `<span class="chev">${ICON("right")}</span></summary><div class="think-body">${escapeHtml(v)}</div></details>`;
};

function resultOutput(result) {
  const c = result?.content;
  if (typeof c === "string") return c;
  if (!Array.isArray(c)) return "";
  return c.map((b) => (b?.type === "text" ? b.text || "" : b?.type === "image" ? "[图片]" : "")).filter(Boolean).join("\n");
}

const TOOL_IMAGE_LIMIT = 4;
const TOOL_IMAGE_MAX_CHARS = 8 * 1024 * 1024;
const TOOL_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "image/bmp"]);
const TOOL_IMAGE_BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;
const safeSessionImgUrl = (u) => typeof u === "string" && /^\/api\/session-image\?id=[0-9a-f]{24}&variant=(?:thumb|full)$/.test(u) ? u : "";
const toolImageCache = new WeakMap();

function toolImages(result) {
  const content = result?.content;
  if (!Array.isArray(content)) return [];
  const cached = toolImageCache.get(content);
  if (cached) return cached;
  const images = [];
  for (const b of content) {
    if (!b || b.type !== "image") continue;
    const thumbUrl = safeSessionImgUrl(b.thumbUrl), url = safeSessionImgUrl(b.url);
    if (thumbUrl || url) {
      images.push({ thumbUrl: thumbUrl || url, url: url || thumbUrl, mimeType: typeof b.mimeType === "string" ? b.mimeType : "image/png" });
      if (images.length >= TOOL_IMAGE_LIMIT) break;
      continue;
    }
    const data = typeof b.data === "string" ? b.data : "";
    const mimeType = typeof b.mimeType === "string" ? b.mimeType.trim().toLowerCase() : "";
    if (!TOOL_IMAGE_TYPES.has(mimeType) || !data || data.length > TOOL_IMAGE_MAX_CHARS || !TOOL_IMAGE_BASE64_RE.test(data)) continue;
    images.push({ data, mimeType });
    if (images.length >= TOOL_IMAGE_LIMIT) break;
  }
  toolImageCache.set(content, images);
  return images;
}

const imagesHtml = (images) => !images?.length ? "" :
  '<div class="tool-images">' + images.map((i) => (i.thumbUrl || i.url)
    ? `<img src="${escapeHtml(scopedUrl(i.thumbUrl || i.url))}" data-full-src="${escapeHtml(i.url || i.thumbUrl)}" alt="工具返回的图片" loading="lazy" decoding="async">`
    : `<img src="data:${escapeHtml(i.mimeType)};base64,${escapeHtml(i.data)}" alt="工具返回的图片" loading="lazy" decoding="async">`).join("") + "</div>";

function collectTurnImages(turn) {
  const callIds = new Set();
  for (const part of turn.parts) {
    if (part.message?.role === "assistant") {
      for (const b of contentBlocks(part.message)) if (b?.type === "toolCall" && b.id) callIds.add(b.id);
    }
  }
  const images = [];
  for (const part of turn.parts) {
    const m = part.message;
    if (m?.role !== "toolResult" || !m.toolCallId || !callIds.has(m.toolCallId)) continue;
    for (const img of toolImages(m)) {
      images.push(img);
      if (images.length >= TOOL_IMAGE_LIMIT) return images;
    }
  }
  return images;
}

function toolMeta(call) {
  const name = String(call.name || "tool"), args = call.arguments || {};
  if (name === "bash") return { icon: "terminal", title: "运行命令", arg: String(args.command || "") };
  if (name === "read") return { icon: "file", title: "读取文件", arg: shortenPath(args.path) };
  if (name === "edit") return { icon: "edit", title: "编辑文件", arg: shortenPath(args.path) };
  if (name === "write") return { icon: "file", title: "写入文件", arg: shortenPath(args.path) };
  if (name === "codemode") return { icon: "code", title: "运行脚本", arg: "" };
  if (name.startsWith("mcp__")) return { icon: "globe", title: name.slice(5), arg: "" };
  return { icon: "bolt", title: name, arg: "" };
}

const isToolOpen = (call) => state.toolOpen.get(call.id) || false;

function diffHtml(args) {
  const edits = Array.isArray(args.edits) ? args.edits : [];
  if (!edits.length) return "";
  let lines = 0, html = '<div class="diff">';
  for (const e of edits) {
    if (lines > 160) { html += '<div class="diff-line ctx">…（差异过长，已截断）</div>'; break; }
    for (const l of String(e.oldText || "").split("\n")) { html += `<div class="diff-line del">- ${escapeHtml(l)}</div>`; lines += 1; }
    for (const l of String(e.newText || "").split("\n")) { html += `<div class="diff-line add">+ ${escapeHtml(l)}</div>`; lines += 1; }
  }
  return html + "</div>";
}

function toolBodyHtml(call, result) {
  const args = call.arguments || {}, output = resultOutput(result), imgs = imagesHtml(toolImages(result));
  const running = !result || result.partial, errCls = result?.isError ? " is-error" : "";
  if (call.name === "bash") return `<div class="tool-cmd">${escapeHtml(args.command || "")}</div><pre class="term${errCls}">${escapeHtml(truncate(output || (running ? "正在运行…" : "（没有输出）"), 14000))}</pre>${imgs}`;
  if (call.name === "edit") {
    const d = diffHtml(args);
    return d ? `<div class="diff-file">${escapeHtml(args.path || "")}</div>${d}${imgs}` : `<pre class="term">${escapeHtml(truncate(output || JSON.stringify(args, null, 2), 14000))}</pre>${imgs}`;
  }
  if (call.name === "write") return `<div class="diff-file">${escapeHtml(args.path || "")}</div><pre class="term">${escapeHtml(truncate(String(args.content || "") || output, 14000))}</pre>${imgs}`;
  if (call.name === "read") return `<div class="diff-file">${escapeHtml(args.path || "")}</div><pre class="term">${escapeHtml(truncate(output || "读取中…", 14000))}</pre>${imgs}`;
  return `<pre class="term${errCls}">${escapeHtml(truncate(output || (running ? "运行中…" : "（没有输出）"), 14000))}</pre>${imgs}`;
}

function toolCardHtml(call, result) {
  const meta = toolMeta(call), pending = !result || result.partial, running = pending && state.streaming;
  const stopped = pending && !state.streaming, error = Boolean(result?.isError), open = isToolOpen(call);
  const dur = result?.durationMs ? fmtDuration(result.durationMs) : "";
  const status = running ? '<span class="spin"></span>'
    : stopped ? `<span class="stopped">${ICON("stop")}已停止</span>`
    : (error ? `<span class="err">${ICON("alert")}</span>` : `<span class="ok">${ICON("check")}</span>`) + (dur ? `<span>${dur}</span>` : "");
  return `<div class="tool${error ? " is-error" : ""}${open ? " open" : ""}" data-tool-id="${escapeHtml(call.id || "")}">` +
    `<button class="tool-head" type="button" data-tool-toggle><span class="tool-ico">${ICON(meta.icon)}</span>` +
    `<span class="tool-title">${escapeHtml(meta.title)}</span><span class="tool-arg">${escapeHtml(meta.arg || "")}</span>` +
    `<span class="tool-status">${status}</span><span class="chev">${ICON("right")}</span></button>` +
    `<div class="tool-body"${open ? "" : " hidden"}>${toolBodyHtml(call, result)}</div></div>`;
}

const contentBlocks = (m) => typeof m.content === "string" ? [{ type: "text", text: m.content }] : (Array.isArray(m.content) ? m.content : []);

// 快照会替换整个消息数组，流式回复只在消息完成时追加。每条消息只分组一次。
let threadIndex;
function indexMessages() {
  const messages = state.messages;
  if (threadIndex?.messages !== messages || threadIndex.count > messages.length) {
    threadIndex = { messages, count: 0, turns: [], users: [], toolCallIds: new Set(), lastAssistantTurn: null };
    state.toolResults.clear();
  }
  const { turns, users, toolCallIds } = threadIndex;
  while (threadIndex.count < messages.length) {
    const index = threadIndex.count++, message = messages[index];
    if (!message || message.role === "system") continue;
    const part = { message, index };
    if (message.role === "user") {
      turns.push({ index: turns.length, user: part, parts: [] });
      users.push(part);
      threadIndex.lastAssistantTurn = null;
      threadIndex.forkMap = null;
      continue;
    }
    if (!turns.length) turns.push({ index: 0, user: null, parts: [] });
    const turn = turns[turns.length - 1];
    turn.parts.push(part);
    turn.replyImages = null;
    if (message.role === "assistant") {
      threadIndex.lastAssistantTurn = turn;
      for (const b of contentBlocks(message)) if (b?.type === "toolCall" && b.id) toolCallIds.add(b.id);
    } else if (message.role === "toolResult" && message.toolCallId) {
      const { content, isError, durationMs } = message;
      state.toolResults.set(message.toolCallId, { content, isError, durationMs, done: true });
    }
  }
  return threadIndex;
}

function turnSegments(turn, liveBlocks) {
  const segments = [];
  let run = null, ordinal = 0;
  const { toolCallIds } = indexMessages();
  const addBlocks = (blocks, live) => {
    for (const b of blocks || []) {
      if (!b) continue;
      if (b.type === "thinking" || b.type === "toolCall") {
        if (b.type === "thinking" && !live && !String(b.thinking || b.text || "").trim()) continue;
        if (!run) { run = { type: "proc", key: `t${turn.index}:g${ordinal++}`, ordinal: ordinal - 1, members: [] }; segments.push(run); }
        run.members.push({ block: b, live });
      } else if (b.type === "text") {
        run = null;
        segments.push({ type: "text", block: b, live });
      }
    }
  };
  for (const part of turn.parts) {
    const m = part.message;
    if (m.role === "assistant") addBlocks(contentBlocks(m), false);
    else if (m.role === "toolResult" || m.role === "custom" || m.role === "developer") {
      if (m.role === "toolResult" && m.toolCallId && (toolCallIds.has(m.toolCallId) ||
          liveBlocks?.some((b) => b?.type === "toolCall" && b.id === m.toolCallId))) continue;
      run = null;
      segments.push({ type: "other", message: m, index: part.index });
    }
  }
  if (liveBlocks?.length) addBlocks(liveBlocks, true);
  return segments.filter((s) => s.type !== "proc" || s.members.length);
}

function procStats(members, options = {}) {
  let tools = 0, done = 0, failed = 0, aborted = 0, running = 0;
  for (const member of members) {
    if (member.block.type !== "toolCall") continue;
    tools += 1;
    const res = state.toolResults.get(member.block.id) || state.toolLive.get(member.block.id);
    if (!res || res.partial) { if (state.streaming) running += 1; else aborted += 1; continue; }
    if (res.isError) failed += 1;
    done += 1;
  }
  const tail = members[members.length - 1];
  const thinkingLive = Boolean(tail?.live && tail.block.type === "thinking");
  let icon, stateText, tone;
  if (failed) {
    icon = running || thinkingLive ? '<span class="spin"></span>' : ICON("alert");
    stateText = failed + " 个失败" + (running && tools ? ` · ${done}/${tools}` : "");
    tone = "err";
  } else if (options.active || running || thinkingLive) {
    icon = '<span class="spin"></span>';
    stateText = tools ? `进行中 ${done}/${tools}` : "思考中";
    tone = "run";
  } else if (aborted) {
    icon = ICON("stop"); stateText = "已停止"; tone = "stop";
  } else {
    icon = ICON("check"); stateText = "已完成"; tone = "ok";
  }
  return { title: members.length + " 个步骤", stateText, icon, tone };
}

function procMemberHtml({ block, live }) {
  if (block.type === "thinking") return thinkHtml(block.thinking || block.text || "", live);
  const call = live ? { id: block.id, name: block.name, arguments: parseArgs(block) } : block;
  return toolCardHtml(call, state.toolResults.get(call.id) || state.toolLive.get(call.id));
}

function procHtml(segment, options = {}) {
  const open = state.procOpen.get(segment.key) || false;
  const stats = procStats(segment.members, { active: options.active });
  const body = open ? segment.members.map(procMemberHtml).join("") : "";
  return `<div class="proc${open ? " open" : ""}" data-proc-key="${escapeHtml(segment.key)}">` +
    `<button class="proc-head" type="button" data-proc-toggle aria-expanded="${open ? "true" : "false"}">` +
    `<span class="proc-ico ${stats.tone}">${stats.icon}</span><span class="proc-title">${escapeHtml(stats.title)}</span>` +
    `<span class="proc-state ${stats.tone}">${escapeHtml(stats.stateText)}</span><span class="chev">${ICON("right")}</span></button>` +
    `<div class="proc-body"${open ? "" : " hidden"}>${body}</div></div>`;
}

function otherHtml(segment) {
  const m = segment.message;
  if (m.role === "toolResult") {
    return toolCardHtml({ id: m.toolCallId || "orphan-" + segment.index, name: m.toolName || "tool", arguments: {} },
      { content: m.content, isError: m.isError, durationMs: m.durationMs });
  }
  return `<div class="markdown">${renderMarkdown(textOf(m))}</div>`;
}

function findProcSegment(key) {
  const m = /^t(\d+):g(\d+)$/.exec(String(key || ""));
  if (!m) return null;
  const { turns } = indexMessages(), index = Number(m[1]), turn = turns[index];
  if (!turn) return null;
  const liveBlocks = state.live && index === turns.length - 1 ? (state.live.blocks || state.live.content) : null;
  return turnSegments(turn, liveBlocks).find((s) => s.type === "proc" && s.ordinal === Number(m[2])) || null;
}

/* ------------------------------------------------------------------ */
/* fork & turn rendering                                               */
/* ------------------------------------------------------------------ */

function forkEntryMap() {
  const thread = indexMessages();
  const forks = state.forkMessages || [];
  if (thread.forkMap && thread.forks === forks) return thread.forkMap;
  const map = new Map();
  thread.forks = forks;
  thread.forkMap = map;
  if (!forks.length) return map;
  const { users } = thread;
  if (users.length === forks.length) {
    for (let i = 0; i < users.length; i += 1) map.set(users[i].message, forks[i].entryId);
    return map;
  }
  const forkTexts = forks.map((f) => String(f.text || "").trim());
  let cursor = 0;
  for (const { message: m } of users) {
    const text = textOf(m).trim();
    const head = text.slice(0, 24);
    let hit = -1;
    for (let i = cursor; i < forks.length; i += 1) {
      const target = forkTexts[i];
      if ((!text && !target) || (text && target && (target === text || target.startsWith(head) || text.startsWith(target.slice(0, 24))))) {
        hit = i; break;
      }
    }
    if (hit >= 0) { map.set(m, forks[hit].entryId); cursor = hit + 1; }
  }
  return map;
}

function isTurnLocked() {
  if (state.streaming || state.forkBusy || state.compacting) return true;
  const p = state.task?.phase;
  return p === PHASE.WAITING || p === PHASE.THINKING || p === PHASE.WRITING || p === PHASE.TOOL || p === PHASE.RETRYING || p === PHASE.WORKING;
}

const TURN_LOCK_TITLE = "当前对话还在进行或等待确认，结束后再试。这样不会中断现在的任务";

function forkButton(act, entryId, label, title, icon, locked) {
  const disabled = locked || !entryId;
  const tip = locked ? TURN_LOCK_TITLE : title;
  return `<button class="action" type="button" data-fork-action data-act="${act}" data-entry-id="${escapeHtml(entryId || "")}"${disabled ? " disabled" : ""} title="${escapeHtml(tip)}" aria-label="${escapeHtml(label)}">${ICON(icon)}${label}</button>`;
}

function setForkButtonsBusy(busy) {
  const locked = busy || isTurnLocked();
  for (const b of document.querySelectorAll("[data-fork-action]")) {
    b.disabled = locked || !b.getAttribute("data-entry-id");
  }
  for (const b of document.querySelectorAll("[data-branch-leaf]")) {
    b.disabled = locked || !b.getAttribute("data-branch-leaf");
  }
}

function attachmentHtml(files, key) {
  const open = state.attachOpen.get(key) === true;
  const rows = files.map((f) => `<div class="attach-file-row"><span class="attach-file-label">附件</span><a class="attach-file-name ws-file" href="${escapeHtml(fileApiUrl(f.path, "download"))}" data-ws-file="${escapeHtml(f.path)}">${escapeHtml(f.name)}</a></div>`).join("");
  const paths = escapeHtml(files.map((f) => f.path + (f.note ? `（${f.note}）` : "")).join("\n"));
  return `<div class="attach-block${open ? " open" : ""}" data-attach-key="${escapeHtml(key)}">${rows}` +
    `<button class="attach-file-toggle" type="button" data-attach-toggle aria-expanded="${open ? "true" : "false"}"><span class="attach-file-hint">${open ? "收起路径" : "路径"}</span></button>` +
    `<pre class="attach-file-paths"${open ? "" : " hidden"}>${paths}</pre></div>`;
}

function branchSwitchHtml(info, locked) {
  if (!info || !Array.isArray(info.leaves) || info.leaves.length < 2) return "";
  const total = info.leaves.length, idx = clamp(Number(info.index) || 1, 1, total);
  const prev = info.leaves[idx - 2] || "", next = info.leaves[idx] || "";
  return `<span class="branch-switch" role="group" aria-label="切换这条提问的历史版本">` +
    `<button class="branch-step" type="button" data-branch-leaf="${escapeHtml(prev)}"${prev && !locked ? "" : " disabled"} title="上一个版本" aria-label="上一个版本">‹</button>` +
    `<span class="branch-count">${idx} / ${total}</span>` +
    `<button class="branch-step" type="button" data-branch-leaf="${escapeHtml(next)}"${next && !locked ? "" : " disabled"} title="下一个版本" aria-label="下一个版本">›</button></span>`;
}

function userNode(message, index, ctx = {}) {
  const node = document.createElement("div");
  node.className = "msg user";
  if (typeof index === "number") node.dataset.userIndex = String(index);
  const images = imageBlocks(message), text = textOf(message), skill = parseSkillBlock(text);
  const skillKey = typeof index === "number" ? String(index) : "";
  const skillOpen = Boolean(skill) && state.skillOpen.get(skillKey) === true;
  const skillAtt = skill?.userMessage ? parseAttachmentBlock(skill.userMessage) : null;
  const att = skill ? null : parseAttachmentBlock(text);
  let bubble = '<div class="bubble">';
  if (images.length) {
    bubble += '<div class="images">' + images.map((i) => {
      const thumb = safeSessionImgUrl(i.thumbUrl) || safeSessionImgUrl(i.url);
      if (thumb) {
        const full = safeSessionImgUrl(i.url) || thumb;
        return `<img src="${escapeHtml(scopedUrl(thumb))}" data-full-src="${escapeHtml(full)}" alt="图片" loading="lazy" decoding="async">`;
      }
      return `<img src="data:${escapeHtml(i.mimeType || "image/png")};base64,${escapeHtml(i.data || "")}" alt="图片">`;
    }).join("") + "</div>";
  }
  if (skill) {
    bubble += `<div class="skill-invoke${skillOpen ? " open" : ""}" data-skill-key="${escapeHtml(skillKey)}">` +
      `<button class="skill-head" type="button" data-skill-toggle aria-expanded="${skillOpen ? "true" : "false"}"><span class="skill-label">skill</span>` +
      `<span class="skill-name">${escapeHtml(skill.name)}</span><span class="skill-hint">${skillOpen ? "收起" : "展开"}</span></button>` +
      `<pre class="skill-body"${skillOpen ? "" : " hidden"}>${escapeHtml(skill.content)}</pre></div>`;
    if (skillAtt) {
      bubble += attachmentHtml(skillAtt.files, skillKey) + (skillAtt.text ? `<div class="skill-user-text">${escapeHtml(skillAtt.text)}</div>` : "");
    } else if (skill.userMessage) bubble += `<div class="skill-user-text">${escapeHtml(skill.userMessage)}</div>`;
  } else if (att) {
    bubble += attachmentHtml(att.files, skillKey) + (att.text ? `<div class="attach-user-text">${escapeHtml(att.text)}</div>` : "");
  } else if (text) bubble += escapeHtml(text);
  bubble += "</div>";
  const locked = ctx.locked ?? isTurnLocked();
  let foot = `<button class="action" type="button" data-act="copy-user" aria-label="复制内容">${ICON("copy")}复制内容</button>` +
    `<button class="action" type="button" data-act="copy-user-full" aria-label="复制完整请求" title="包含机器提示词、绝对路径和 Skill 正文，仅供排障">${ICON("copy")}复制完整请求</button>`;
  if (ctx.forkEntryId) {
    foot += forkButton("edit-user", ctx.forkEntryId, "编辑内容", "把这条请求放回输入框。只有发送时才会从这里继续，原来的回答还在。取消则不会改动对话", "edit", locked);
    foot += forkButton("branch-user", ctx.forkEntryId, "创建分支", "从这条请求之前另开一个独立会话，并把这条请求的文字和图片放入输入框，不会自动发送。原来的对话还在", "branch", locked);
  }
  node.innerHTML = `${bubble}<div class="msg-foot">${foot}</div>`;
  node.__copyText = text;
  return node;
}

function turnContext(turn, opts = {}) {
  const userEntryId = turn.user ? forkEntryMap().get(turn.user.message) || null : null;
  const locked = isTurnLocked();
  const streaming = Boolean(opts.streaming);
  return {
    user: { forkEntryId: userEntryId, locked },
    branch: userEntryId ? (state.branchMap[userEntryId] || null) : null,
    locked, regenEntryId: userEntryId,
    canClone: !streaming && !locked && indexMessages().lastAssistantTurn === turn,
    liveBlocks: opts.liveBlocks || null,
    streaming, processRunning: Boolean(opts.processRunning), refresh: Boolean(opts.refresh),
    skipUser: Boolean(opts.skipUser),
  };
}

function buildTurnChunks(turn, ctx) {
  const segments = turnSegments(turn, ctx.liveBlocks);
  const replyImages = turn.replyImages ??= collectTurnImages(turn);
  const lastSeg = segments[segments.length - 1];
  const activeProc = ctx.processRunning && lastSeg?.type === "proc" ? lastSeg.key : null;
  const chunks = [];
  let buf = [];
  for (const s of segments) {
    if (s.type === "other") { if (buf.length) chunks.push({ segments: buf }); buf = []; chunks.push({ other: s }); }
    else buf.push(s);
  }
  if (buf.length) chunks.push({ segments: buf });
  let footAt = -1, imageAt = -1;
  let hasText = false;
  chunks.forEach((ch, pos) => {
    if (ch.segments) {
      footAt = pos;
      if (ch.segments.some((s) => s.type === "text" && String(s.block.text || "").trim())) { imageAt = pos; hasText = true; }
    }
  });
  if (imageAt < 0 && !ctx.streaming && chunks.length) imageAt = chunks.length - 1;
  return { chunks, replyImages, activeProc, footAt, imageAt, hasText };
}

function chunkFootInfo(ctx, hasText) {
  const branchHtml = ctx.branch && !ctx.streaming ? branchSwitchHtml(ctx.branch, ctx.locked) : "";
  let html = branchHtml + (hasText ? `<button class="action" type="button" data-act="copy-bot" aria-label="复制内容">${ICON("copy")}复制内容</button>` : "");
  if (ctx.regenEntryId && !ctx.streaming) {
    html += forkButton("retry-bot", ctx.regenEntryId, "重新生成", "在同一会话里按原来的请求重新生成。原来的回答还在。重新生成会重新执行任务；已修改文件不会自动回滚", "refresh", ctx.locked);
  }
  if (ctx.canClone && ctx.regenEntryId) {
    html += forkButton("clone-bot", ctx.regenEntryId, "创建分支", "复制当前完整对话（含最后回复）到一个新的独立会话。输入框是空的，不会自动发送。原来的对话还在", "branch", ctx.locked);
  }
  return { html, cls: "msg-foot" + (branchHtml ? " has-branch" : "") };
}

function turnNodes(turn, ctx) {
  const nodes = [];
  if (turn.user && !ctx.skipUser) {
    const node = userNode(turn.user.message, turn.user.index, ctx.user);
    node.setAttribute("data-turn", String(turn.index));
    if (ctx.refresh) node.classList.add("refresh");
    nodes.push(node);
  }
  const { chunks, replyImages, activeProc, footAt, imageAt, hasText } = buildTurnChunks(turn, ctx);
  const foot = chunkFootInfo(ctx, hasText);
  const replyImgHtml = replyImages.length ? imagesHtml(replyImages) : "";
  chunks.forEach((chunk, pos) => {
    const node = document.createElement("div");
    node.className = "msg assistant" + (ctx.refresh ? " refresh" : "");
    node.setAttribute("data-turn", String(turn.index));
    let bodyHtml = "";
    if (chunk.other) bodyHtml = otherHtml(chunk.other);
    else {
      const last = pos === chunks.length - 1;
      chunk.segments.forEach((seg, si) => {
        if (seg.type === "proc") bodyHtml += procHtml(seg, { active: last && seg.key === activeProc });
        else if (seg.type === "text" && (seg.live || String(seg.block.text || "").trim())) {
          const caret = ctx.streaming && last && si === chunk.segments.length - 1;
          bodyHtml += `<div class="markdown${caret ? " is-streaming" : ""}" data-md-key="md:${si}">${renderMarkdown(seg.block.text || "")}</div>`;
        }
      });
    }
    if (replyImgHtml && pos === imageAt) bodyHtml += replyImgHtml;
    if (pos === footAt && foot.html) bodyHtml += `<div class="${foot.cls}">${foot.html}</div>`;
    node.innerHTML = `<div class="body">${bodyHtml}</div>`;
    nodes.push(node);
  });
  return nodes;
}

function cssEscapeAttr(value) {
  const s = String(value ?? "");
  return typeof CSS !== "undefined" && typeof CSS.escape === "function"
    ? CSS.escape(s)
    : s.replace(/["\\\n\r\f]/g, (ch) => "\\" + ch.charCodeAt(0).toString(16) + " ");
}

function captureFocus() {
  const a = document.activeElement;
  if (!a || !el.messages.contains(a)) return null;
  const tool = a.closest("[data-tool-id]");
  if (tool) return { type: "tool", id: tool.getAttribute("data-tool-id") || "" };
  const grp = a.closest("[data-proc-key]");
  return grp ? { type: "proc", id: grp.getAttribute("data-proc-key") || "" } : null;
}

function restoreFocus(token) {
  if (!token) return;
  try {
    const sel = typeof token === "string" ? token
      : token.type === "tool" ? `[data-tool-id="${cssEscapeAttr(token.id)}"] [data-tool-toggle]`
      : token.type === "proc" ? `[data-proc-key="${cssEscapeAttr(token.id)}"] [data-proc-toggle]` : "";
    if (sel) el.messages.querySelector(sel)?.focus();
  } catch { /* ignore */ }
}

function syncProcNode(prev, next) {
  const pIco = prev.querySelector(".proc-ico"), nIco = next.querySelector(".proc-ico");
  if (pIco && nIco) {
    if (!(pIco.querySelector(".spin") && nIco.querySelector(".spin"))) pIco.innerHTML = nIco.innerHTML;
    pIco.className = nIco.className;
  }
  const pT = prev.querySelector(".proc-title"), nT = next.querySelector(".proc-title");
  if (pT && nT && pT.textContent !== nT.textContent) pT.textContent = nT.textContent;
  const pS = prev.querySelector(".proc-state"), nS = next.querySelector(".proc-state");
  if (pS && nS) { if (pS.textContent !== nS.textContent) pS.textContent = nS.textContent; pS.className = nS.className; }
  const open = next.classList.contains("open");
  prev.classList.toggle("open", open);
  prev.querySelector(".proc-head")?.setAttribute("aria-expanded", open ? "true" : "false");
  const pB = prev.querySelector(".proc-body"), nB = next.querySelector(".proc-body");
  if (pB && nB) {
    pB.hidden = nB.hidden;
    if (open && pB.innerHTML !== nB.innerHTML) pB.innerHTML = nB.innerHTML;
    if (!open) pB.innerHTML = "";
  }
}

function directChildByClass(node, cls) {
  for (const ch of node.childNodes) if (ch.nodeType === 1 && ch.classList.contains(cls)) return ch;
  return null;
}

/** O(1)-prefix in-place chunk patcher: keeps both `.proc` spinners and `.markdown` prefix DOM untouched. */
function patchAssistantChunk(prevNode, chunk, opts) {
  const wantCls = "msg assistant" + (opts.refresh ? " refresh" : "");
  if (prevNode.className !== wantCls) prevNode.className = wantCls;
  const body = directChildByClass(prevNode, "body");
  if (!body) return false;

  const desired = [];
  if (chunk.other) {
    desired.push({ kind: "other", html: otherHtml(chunk.other) });
  } else {
    chunk.segments.forEach((seg, si) => {
      if (seg.type === "proc") desired.push({ kind: "proc", key: seg.key, html: procHtml(seg, { active: opts.isLast && seg.key === opts.activeProc }) });
      else if (seg.type === "text" && (seg.live || String(seg.block.text || "").trim())) {
        desired.push({ kind: "md", key: "md:" + si, text: seg.block.text || "", caret: Boolean(opts.caret) && si === chunk.segments.length - 1 });
      }
    });
  }
  if (opts.replyImgHtml) desired.push({ kind: "imgs", html: opts.replyImgHtml });
  if (opts.foot?.html) desired.push({ kind: "foot", cls: opts.foot.cls, html: opts.foot.html });

  const prevProcs = new Map(), prevMds = new Map();
  const prevVideos = directChildByClass(body, "reply-videos");
  let prevImgs = null, prevFoot = null, mdFallbackIdx = 0;
  for (const ch of body.childNodes) {
    if (ch.nodeType !== 1) continue;
    if (ch === prevVideos) continue;
    if (ch.hasAttribute("data-proc-key")) prevProcs.set(ch.getAttribute("data-proc-key"), ch);
    else if (ch.classList.contains("markdown")) prevMds.set(ch.getAttribute("data-md-key") || ("md:" + mdFallbackIdx++), ch);
    else if (ch.classList.contains("tool-images")) prevImgs = ch;
    else if (ch.classList.contains("msg-foot")) prevFoot = ch;
  }

  const wantedProcs = new Set(), wantedMds = new Set();
  let wantImgs = false, wantFoot = false;
  for (const d of desired) {
    if (d.kind === "proc") wantedProcs.add(d.key);
    else if (d.kind === "md") wantedMds.add(d.key);
    else if (d.kind === "imgs") wantImgs = true;
    else if (d.kind === "foot") wantFoot = true;
  }

  for (const ch of Array.from(body.childNodes)) {
    if (ch.nodeType === 1) {
      if (ch === prevVideos) continue;
      if (ch.hasAttribute("data-proc-key") && wantedProcs.has(ch.getAttribute("data-proc-key"))) continue;
      if (ch.classList.contains("markdown") && wantedMds.has(ch.getAttribute("data-md-key") || "")) continue;
      if (ch === prevImgs && wantImgs && prevImgs.__rawHtml === opts.replyImgHtml) continue;
      if (ch === prevFoot && wantFoot) continue;
    }
    body.removeChild(ch);
  }

  const parseEl = (html) => { const t = document.createElement("div"); t.innerHTML = html; return t.firstElementChild; };
  let cursor = body.childNodes[0] || null;
  for (const d of desired) {
    if (d.kind === "proc") {
      const prev = prevProcs.get(d.key);
      const nextEl = parseEl(d.html);
      if (prev && prev.parentNode === body) {
        if (prev !== cursor) body.insertBefore(prev, cursor);
        if (nextEl) syncProcNode(prev, nextEl);
        cursor = prev.nextSibling;
      } else if (nextEl) body.insertBefore(nextEl, cursor);
    } else if (d.kind === "md") {
      let md = prevMds.get(d.key);
      if (md && md.parentNode === body) {
        if (md !== cursor) body.insertBefore(md, cursor);
        md.classList.toggle("is-streaming", d.caret);
        patchMarkdownEl(md, d.text, document);
        cursor = md.nextSibling;
      } else {
        md = document.createElement("div");
        md.className = "markdown" + (d.caret ? " is-streaming" : "");
        md.setAttribute("data-md-key", d.key);
        patchMarkdownEl(md, d.text, document);
        body.insertBefore(md, cursor);
      }
    } else if (d.kind === "imgs") {
      if (prevImgs && prevImgs.parentNode === body && prevImgs.__rawHtml === d.html) {
        if (prevImgs !== cursor) body.insertBefore(prevImgs, cursor);
        cursor = prevImgs.nextSibling;
      } else {
        const elImg = parseEl(d.html);
        if (elImg) { elImg.__rawHtml = d.html; body.insertBefore(elImg, cursor); }
      }
    } else if (d.kind === "foot") {
      if (prevVideos && prevVideos.parentNode === body) {
        if (prevVideos !== cursor) body.insertBefore(prevVideos, cursor);
        cursor = prevVideos.nextSibling;
      }
      if (prevFoot && prevFoot.parentNode === body) {
        if (prevFoot !== cursor) body.insertBefore(prevFoot, cursor);
        if (prevFoot.className !== d.cls) prevFoot.className = d.cls;
        if (prevFoot.__footHtml !== d.html) { prevFoot.innerHTML = d.html; prevFoot.__footHtml = d.html; }
        cursor = prevFoot.nextSibling;
      } else {
        const ft = document.createElement("div");
        ft.className = d.cls;
        ft.innerHTML = d.html;
        ft.__footHtml = d.html;
        body.insertBefore(ft, cursor);
      }
    } else {
      const otherEl = parseEl(d.html);
      if (otherEl) body.insertBefore(otherEl, cursor);
    }
  }
  if (!opts.foot?.html && prevVideos && prevVideos.parentNode === body && prevVideos !== body.lastElementChild) body.appendChild(prevVideos);
  if (!opts.caret) void hydrateAssistantVideos(prevNode);
  return true;
}

function refreshCurrentTurn() {
  const { turns } = indexMessages();
  const turn = turns[turns.length - 1] || (state.live ? { index: 0, user: null, parts: [] } : null);
  if (!turn) return;
  const focus = captureFocus();

  const old = state.lastTurnNodes || [];
  const oldFirst = old[0];
  const sameTurn = Boolean(oldFirst) && oldFirst.getAttribute("data-turn") === String(turn.index);
  const keepUser = sameTurn && turn.user && oldFirst.classList.contains("user") ? oldFirst : null;
  const liveBlocks = state.live?.blocks || state.live?.content || null;

  const ctx = turnContext(turn, {
    liveBlocks,
    streaming: Boolean(liveBlocks),
    refresh: true,
    processRunning: Boolean(state.streaming),
    skipUser: Boolean(keepUser),
  });

  if (sameTurn && oldFirst.parentNode) {
    const oldAssistants = old.filter((n) => n !== keepUser && n.classList.contains("assistant"));
    const { chunks, replyImages, activeProc, footAt, imageAt, hasText } = buildTurnChunks(turn, ctx);
    const foot = chunkFootInfo(ctx, hasText);
    const replyImgHtml = replyImages.length ? imagesHtml(replyImages) : "";
    const nextNodes = [];
    if (keepUser) nextNodes.push(keepUser);
    else if (turn.user) {
      const u = userNode(turn.user.message, turn.user.index, ctx.user);
      u.setAttribute("data-turn", String(turn.index));
      u.classList.add("refresh");
      nextNodes.push(u);
    }

    chunks.forEach((chunk, pos) => {
      const isLast = pos === chunks.length - 1;
      const patchOpts = {
        refresh: true,
        isLast,
        activeProc,
        caret: ctx.streaming && isLast,
        replyImgHtml: pos === imageAt ? replyImgHtml : "",
        foot: pos === footAt ? foot : null,
      };
      const prev = oldAssistants[pos];
      if (prev && patchAssistantChunk(prev, chunk, patchOpts)) { nextNodes.push(prev); return; }
      const fresh = document.createElement("div");
      fresh.className = "msg assistant refresh";
      fresh.setAttribute("data-turn", String(turn.index));
      fresh.innerHTML = '<div class="body"></div>';
      patchAssistantChunk(fresh, chunk, patchOpts);
      if (prev) { prev.parentNode?.insertBefore(fresh, prev); prev.remove(); }
      nextNodes.push(fresh);
    });
    for (let i = chunks.length; i < oldAssistants.length; i += 1) oldAssistants[i].remove();

    const lastOld = old[old.length - 1];
    const after = lastOld?.nextSibling;
    const anchor = after?.parentNode ? after : null;
    for (const node of nextNodes) {
      if (node.parentNode) continue;
      if (node.classList.contains("user") && oldFirst.parentNode) oldFirst.parentNode.insertBefore(node, oldFirst);
      else if (anchor?.parentNode) anchor.parentNode.insertBefore(node, anchor);
      else el.messages.appendChild(node);
    }
    state.lastTurnNodes = nextNodes;
  } else {
    const nodes = turnNodes(turn, ctx);
    appendToThread(nodes);
    state.lastTurnNodes = nodes;
    for (const n of nodes) if (n.classList.contains("assistant")) void hydrateAssistantVideos(n);
  }
  el.empty.hidden = state.messages.length > 0 || state.streaming;
  restoreFocus(focus);
}

const buildTurnSummary = () => { const files = [...state.turnFiles.keys()]; return files.length ? { files } : null; };

function turnFileDir(file) {
  const norm = String(file || "").replace(/\\/g, "/");
  const slash = norm.lastIndexOf("/"), dir = slash >= 0 ? norm.slice(0, slash) : "";
  const ws = String(state.workspace || "").replace(/\\/g, "/").replace(/\/+$/, "");
  if (ws && (dir === ws || dir.startsWith(ws + "/"))) return dir.slice(ws.length).replace(/^\/+/, "") || basename(ws) || ".";
  return dir;
}

function renderTurnOutcome() {
  const view = describeTask(state.task);
  if (state.streaming || !state.task?.settledKind || !view.summary) return;
  const node = document.createElement("div");
  node.className = "turn-status is-" + view.tone;
  node.setAttribute("role", "status");
  node.setAttribute("aria-live", view.settledFresh ? view.live : "off");
  node.setAttribute("aria-atomic", "true");
  node.textContent = view.summary;
  if (state.turnRate?.value >= 1) {
    const rate = document.createElement("span");
    rate.className = "turn-rate"; rate.setAttribute("aria-hidden", "true");
    rate.textContent = Math.round(state.turnRate.value) + " tok/s";
    node.appendChild(rate);
  }
  el.messages.appendChild(node);
}

function renderTurnSummary() {
  renderTurnOutcome();
  const files = state.turnSummary?.files;
  if (!files?.length) return;
  const node = document.createElement("div");
  node.className = "turn-summary";
  const open = state.turnSummaryOpen;
  node.innerHTML = `<button type="button" class="turn-pill${open ? " open" : ""}" aria-expanded="${open}"><span>${files.length} 个文件已更改</span><span class="turn-chev">${ICON("down")}</span></button>` +
    `<div class="turn-card"${open ? "" : " hidden"}><div class="turn-list">${files.map((f) =>
      `<div class="turn-file"><button type="button" class="turn-file-btn" title="预览或下载" data-ws-file="${escapeHtml(f)}"><span class="turn-file-name">${escapeHtml(basename(f) || f)}</span><span class="turn-file-dir">${escapeHtml(turnFileDir(f))}</span></button></div>`
    ).join("")}</div></div>`;
  const pill = node.querySelector(".turn-pill"), card = node.querySelector(".turn-card");
  pill.addEventListener("click", () => {
    state.turnSummaryOpen = !state.turnSummaryOpen;
    card.hidden = !state.turnSummaryOpen;
    pill.classList.toggle("open", state.turnSummaryOpen);
    pill.setAttribute("aria-expanded", String(state.turnSummaryOpen));
    if (state.turnSummaryOpen) scrollBottom(true);
  });
  el.messages.appendChild(node);
}

// 上次的末轮可能还要撤下「创建分支」。更早的消息只有在分支信息变化时才需重画。
function firstTurnToRender(thread, forks) {
  const prev = thread.rendered;
  if (!prev || isTurnLocked() || state.live) return 0;
  for (let i = 0; i < prev.last; i++) {
    const user = thread.turns[i].user?.message;
    const id = forks.get(user);
    if (id !== prev.forks.get(user)) return i;
    if (id && state.branchMap[id] !== prev.branches[id] &&
        JSON.stringify(state.branchMap[id]) !== JSON.stringify(prev.branches[id])) return i;
  }
  return prev.last;
}

function renderThread() {
  const thread = indexMessages(), forks = forkEntryMap();
  const { turns } = thread;
  const start = firstTurnToRender(thread, forks);
  if (start > 0) {
    while (el.messages.lastElementChild) {
      const node = el.messages.lastElementChild;
      if (node.hasAttribute("data-turn") && Number(node.getAttribute("data-turn")) < start) break;
      node.remove();
    }
    setForkButtonsBusy(false);
  } else el.messages.innerHTML = "";
  const liveBlocksAll = state.live ? (state.live.blocks || state.live.content || null) : null;
  let lastNodes = [];
  for (let pos = start; pos < turns.length; pos += 1) {
    const isLast = pos === turns.length - 1;
    const liveBlocks = isLast ? liveBlocksAll : null;
    const nodes = turnNodes(turns[pos], turnContext(turns[pos], {
      liveBlocks, streaming: Boolean(liveBlocks), processRunning: state.streaming && isLast,
    }));
    for (const n of nodes) {
      el.messages.appendChild(n);
      if (n.classList.contains("assistant")) void hydrateAssistantVideos(n);
    }
    lastNodes = nodes;
  }
  thread.rendered = !isTurnLocked() && turns.length ? { last: turns.length - 1, forks, branches: state.branchMap } : null;
  state.lastTurnNodes = lastNodes;
  el.empty.hidden = state.messages.length > 0 || state.streaming;
  renderTurnSummary();
  for (const node of state.optimistic) appendToThread([node], { beforeOptimistic: false });
  updateWorking();
  if (!start) renderRail();
  scrollBottom(true);
}

const updateRailVisibility = () => el.rail.classList.toggle("tight", el.thread.clientWidth < 860);

function renderRail() {
  const { users } = indexMessages();
  if (!users.length) { el.rail.hidden = true; el.railTicks.innerHTML = ""; el.railTip.hidden = true; return; }
  el.rail.hidden = false; el.railTip.hidden = true; state.railActive = null;
  el.railTicks.innerHTML = users.map(({ index }) => `<button class="rail-tick" type="button" data-index="${index}" aria-label="跳转到这条消息"></button>`).join("");
  requestAnimationFrame(() => {
    const n = users.length, h = el.railTicks.clientHeight || 0;
    el.railTicks.style.gap = Math.round(n > 1 ? clamp((h - n * 2) / (n - 1), 3, 10) : 8) + "px";
    updateRailVisibility();
  });
}

function showRailTip(tick, message) {
  const raw = textOf(message || {}).replace(/\s+/g, " ").trim();
  el.railTip.textContent = raw ? (raw.length > 120 ? raw.slice(0, 120) + "…" : raw) : "（图片消息）";
  el.railTip.hidden = false;
  const tR = tick.getBoundingClientRect(), rR = el.rail.getBoundingClientRect();
  const maxTop = Math.max(8, rR.height - el.railTip.offsetHeight - 8);
  el.railTip.style.top = Math.round(clamp(tR.top - rR.top + tR.height / 2 - el.railTip.offsetHeight / 2, 8, maxTop)) + "px";
}

function scrollToUserMessage(index) {
  const node = el.messages.querySelector(`[data-user-index="${index}"]`);
  if (!node) return;
  el.thread.scrollTo({ top: el.thread.scrollTop + node.getBoundingClientRect().top - el.thread.getBoundingClientRect().top - 18, behavior: "smooth" });
}

function resetRail() {
  state.railActive = null;
  for (const item of el.railTicks.children) { item.style.transform = ""; item.classList.remove("hot"); }
  el.railTip.hidden = true;
}

function activateRailTick(tick) {
  state.railActive = tick;
  const ticks = [...el.railTicks.children], hovered = ticks.indexOf(tick);
  ticks.forEach((item, i) => {
    const d = Math.abs(i - hovered);
    item.style.transform = d === 0 ? "scaleX(2.6)" : d === 1 ? "scaleX(2)" : d === 2 ? "scaleX(1.5)" : "";
    item.classList.toggle("hot", d === 0);
  });
  showRailTip(tick, state.messages[Number(tick.dataset.index)]);
}

function bindRail() {
  let cachedMidYs = null;
  const measureTicks = () => { cachedMidYs = [...el.railTicks.children].map((t) => { const r = t.getBoundingClientRect(); return { t, y: r.top + r.height / 2 }; }); };
  el.railTicks.addEventListener("pointerenter", measureTicks);
  el.railTicks.addEventListener("pointermove", (e) => {
    if (!cachedMidYs || cachedMidYs.length !== el.railTicks.children.length) measureTicks();
    if (!cachedMidYs.length) return;
    let best = null, bestD = Infinity;
    for (const item of cachedMidYs) { const d = Math.abs(e.clientY - item.y); if (d < bestD) { bestD = d; best = item.t; } }
    if (!best || bestD > 18) return resetRail();
    if (best !== state.railActive) activateRailTick(best);
  });
  el.railTicks.addEventListener("pointerleave", () => { cachedMidYs = null; resetRail(); });
  el.railTicks.addEventListener("click", (e) => {
    e.preventDefault();
    const tick = state.railActive || e.target.closest(".rail-tick");
    if (tick) scrollToUserMessage(Number(tick.dataset.index));
  });
}

/* ------------------------------------------------------------------ */
/* live streaming & rate                                               */
/* ------------------------------------------------------------------ */

let liveFrame = 0;
function parseArgs(b) {
  if (b.arguments && typeof b.arguments === "object") return b.arguments;
  const p = b.argsJson ? parseJson(b.argsJson) : null;
  return p && typeof p === "object" ? p : {};
}
function scheduleLive() {
  if (liveFrame) return;
  liveFrame = requestAnimationFrame(() => {
    liveFrame = 0;
    if (!state.live && !state.toolLive.size) return;
    const near = scrollNearBottom();
    refreshCurrentTurn();
    updateWorking();
    if (near) scrollBottom(true);
  });
}
const dropStream = () => { state.live = null; };

const RATE_WINDOW_MS = 2000;
const RATE_TICK_MS = 400;

function estimateTokens(text) {
  if (!text) return 0;
  let cjk = 0, other = 0;
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i);
    if ((c >= 0x2e80 && c <= 0x9fff) || (c >= 0xac00 && c <= 0xd7af) || (c >= 0xf900 && c <= 0xfaff) || (c >= 0xff00 && c <= 0xffef)) cjk += 1;
    else other += 1;
  }
  return cjk + Math.ceil(other / 4);
}

function startLiveRate() {
  if (state.replaying) return;
  state.liveRate = { startedAt: Date.now(), samples: [], sHead: 0, real: 0, realSamples: [], rHead: 0, final: null };
  if (!state.rateTimer) state.rateTimer = setInterval(() => { if (state.streaming) updateWorking(); }, RATE_TICK_MS);
}
function ensureLiveRate() {
  if (!state.streaming || state.liveRate || state.replaying) return;
  if (!state.turnStartedAt) state.turnStartedAt = Date.now();
  startLiveRate();
}
function stopLiveRate() {
  if (state.rateTimer) { clearInterval(state.rateTimer); state.rateTimer = 0; }
  state.liveRate = null;
}

function accumulateLiveRate(update, usage) {
  const rate = state.liveRate;
  if (!rate || !update || state.replaying) return;
  const now = Date.now(), cutoff = now - RATE_WINDOW_MS;
  if (update.type === "text_delta" || update.type === "thinking_delta" || update.type === "toolcall_delta") {
    const tokens = estimateTokens(update.delta || "");
    if (tokens) { rate.samples.push({ t: now, tokens }); state.turnEstTokens += tokens; }
  }
  while (rate.sHead < rate.samples.length && rate.samples[rate.sHead].t < cutoff) rate.sHead += 1;
  if (rate.sHead > 64) { rate.samples = rate.samples.slice(rate.sHead); rate.sHead = 0; }
  const rep = usage ? Number(usage.output) : 0;
  if (rep > rate.real) { rate.realSamples.push({ t: now, tokens: rep - rate.real }); rate.real = rep; }
  while (rate.rHead < rate.realSamples.length && rate.realSamples[rate.rHead].t < cutoff) rate.rHead += 1;
  if (rate.rHead > 64) { rate.realSamples = rate.realSamples.slice(rate.rHead); rate.rHead = 0; }
}

function finishLiveRate(message) {
  if (!message || state.replaying) return;
  const out = message.usage ? Number(message.usage.output) : 0;
  if (out > 0) state.turnTokens += out;
  const rate = state.liveRate;
  if (!rate) return;
  const sec = (Date.now() - rate.startedAt) / 1000;
  if (out > 0 && sec > 0) rate.final = out / sec;
}

function liveTokenRate() {
  const rate = state.liveRate;
  if (!rate) return null;
  if (rate.final) return rate.final;
  const now = Date.now(), cutoff = now - RATE_WINDOW_MS, sec = Math.max(Math.min(RATE_WINDOW_MS, now - rate.startedAt), 1) / 1000;
  const sum = (list, head) => { let t = 0; for (let i = head; i < list.length; i += 1) if (list[i].t >= cutoff) t += list[i].tokens; return t; };
  const tokens = sum(rate.realSamples, rate.rHead) || sum(rate.samples, rate.sHead);
  return tokens ? tokens / sec : null;
}

function appendToThread(nodes, options = {}) {
  const working = el.messages.querySelector(".working");
  let anchor = working?.parentNode === el.messages ? working : null;
  if (options.beforeOptimistic !== false) {
    const pending = state.optimistic.find((n) => n.parentNode === el.messages);
    if (pending) anchor = pending;
  }
  for (const n of nodes) anchor ? el.messages.insertBefore(n, anchor) : el.messages.appendChild(n);
}

function updateWorking() {
  const view = describeTask(state.task);
  const showBar = view.showSpinner || view.waiting || view.phase === "disconnected" || view.phase === "unknown";
  let node = el.messages.querySelector(".working");
  if (!showBar) { node?.remove(); return; }
  if (!node) {
    node = document.createElement("div");
    node.className = "working"; node.setAttribute("role", "status");
    node.innerHTML = '<span class="dots" aria-hidden="true"><i></i><i></i><i></i></span><span class="working-label"></span><span class="working-rate" aria-hidden="true" hidden></span>';
    el.messages.appendChild(node);
    scrollBottom();
  }
  const reconnecting = view.phase === "disconnected" && state.task.connection === "reconnecting";
  const down = view.phase === "disconnected" && state.task.connection === "down";
  node.classList.toggle("no-spin", !view.showSpinner && !reconnecting);
  node.classList.remove("is-busy", "is-wait", "is-error", "is-warn", "is-done", "is-stop", "is-idle", "is-reconnecting");
  node.classList.add(reconnecting ? "is-reconnecting" : "is-" + (view.tone || "idle"));
  node.setAttribute("aria-live", view.live || "polite");
  node.setAttribute("aria-atomic", "true");
  const labelNode = node.querySelector(".working-label");
  const label = reconnecting ? "正在重新连接…" : (view.label || state.activity || "正在处理你的请求");
  if (labelNode && labelNode.textContent !== label) labelNode.textContent = label;
  let retryBtn = node.querySelector(".working-retry");
  if (down) {
    if (!retryBtn) {
      retryBtn = document.createElement("button");
      retryBtn.type = "button";
      retryBtn.className = "working-retry";
      retryBtn.textContent = "立即重试";
      retryBtn.addEventListener("click", () => { void retryStreamNow(); });
      const rateNode = node.querySelector(".working-rate");
      if (rateNode) node.insertBefore(retryBtn, rateNode); else node.appendChild(retryBtn);
    }
  } else if (retryBtn) retryBtn.remove();
  const rateNode = node.querySelector(".working-rate");
  if (rateNode) {
    const rate = state.streaming ? liveTokenRate() : null;
    rateNode.hidden = !(rate >= 1);
    rateNode.textContent = rate >= 1 ? Math.round(rate) + " tok/s" : "";
  }
  if (el.messages.lastElementChild !== node) el.messages.appendChild(node);
}

function addNotice(text) {
  const node = document.createElement("div");
  node.className = "notice";
  node.innerHTML = `${ICON("refresh")}<span>${escapeHtml(text)}</span>`;
  appendToThread([node]); scrollBottom();
  return node;
}

/* ------------------------------------------------------------------ */
/* drafts & session lifecycle                                          */
/* ------------------------------------------------------------------ */

const DRAFT_KEY = "piwebui.drafts";
const DRAFT_TMP_KEY = "__new__";
const DRAFT_LIMIT = 40;
let draftTimer = 0, draftsCacheRaw = null, draftsCacheObj = null;

function readDrafts() {
  try {
    const raw = localStorage.getItem(DRAFT_KEY);
    if (raw === draftsCacheRaw && draftsCacheObj) return draftsCacheObj;
    const data = raw ? JSON.parse(raw) : null;
    draftsCacheRaw = raw;
    draftsCacheObj = data && typeof data === "object" && !Array.isArray(data) ? data : {};
    return draftsCacheObj;
  } catch { return {}; }
}

function writeDrafts(map) {
  try {
    const raw = JSON.stringify(map);
    localStorage.setItem(DRAFT_KEY, raw);
    draftsCacheRaw = raw;
    draftsCacheObj = map;
  } catch { /* ignore */ }
}

// 空白会话在第一条消息写入前没有可重新打开的文件，按工作区保存输入。
const attachmentDrafts = new Map();
const draftKeyFor = (file, workspace = state.workspace) => file || (workspace ? DRAFT_TMP_KEY + ":" + workspace : DRAFT_TMP_KEY);
function currentDraftFile() {
  if ((state.workspaceGroups || state.workspaceLocked) && !state.messages.length && !state.sessions.some((s) => s.file === state.file)) return null;
  return state.file;
}
function draftTextFor(file, map = null) {
  const e = (map || readDrafts())[draftKeyFor(file)];
  return e && typeof e.text === "string" ? e.text : "";
}

function saveDraftNow() {
  if (state.pendingEdit) return;
  const key = draftKeyFor(currentDraftFile()), text = el.input ? el.input.value : "";
  const map = { ...readDrafts() };
  if (text) map[key] = { text, at: Date.now() };
  else delete map[key];
  const keys = Object.keys(map).sort((a, b) => (Number(map[a].at) || 0) - (Number(map[b].at) || 0));
  while (keys.length > DRAFT_LIMIT) delete map[keys.shift()];
  writeDrafts(map);
}

function scheduleDraftSave() { if (!draftTimer) draftTimer = setTimeout(() => { draftTimer = 0; saveDraftNow(); }, 350); }
function flushDraftSave() { if (draftTimer) { clearTimeout(draftTimer); draftTimer = 0; } saveDraftNow(); }
function clearDraftFor(file, workspace = state.workspace) {
  const key = draftKeyFor(file, workspace), map = { ...readDrafts() };
  if (!(key in map)) return;
  delete map[key]; writeDrafts(map);
}
function restoreDraftFor(file) { if (el.input) el.input.value = draftTextFor(file); autosize(); updateSendState(); }

window.addEventListener("pagehide", () => {
  state.lastHiddenAt = Date.now(); flushDraftSave();
  store.set(PWA_LAST_ACTIVE_KEY, String(Date.now()));
});
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") {
    state.lastHiddenAt = Date.now(); flushDraftSave();
    store.set(PWA_LAST_ACTIVE_KEY, String(Date.now()));
  } else resumeConnectionsIfNeeded();
});
window.addEventListener("pageshow", (event) => { if (event.persisted) resumeConnectionsIfNeeded(); });
window.addEventListener("online", () => resumeConnectionsIfNeeded());

function applySnapshot(snapshot, seq = nextSessionsSeq()) {
  const workspaceChanged = Boolean(snapshot.workspace && snapshot.workspace !== state.workspace);
  const switched = workspaceChanged || state.key !== snapshot.key;
  const sameSession = !switched && state.file === (snapshot.sessionFile || null);
  if (switched) {
    state.wakingPromise = null;
    if (state.key || state.file || el.input?.value) flushDraftSave();
    if (state.attachments.length && !state.pendingEdit) attachmentDrafts.set(draftKeyFor(currentDraftFile()), state.attachments);
    if (state.slash) closeSlash();
  }
  if (workspaceChanged) {
    state.sessionsLimit = 80;
    state.sessionsAppliedSeq = seq;
    if (!state.workspaceGroups) {
      state.runtime.clear();
      state.sessions = [];
      if (state.filter) setSessionSearchOpen(false);
    }
    if (!state.workspaceLocked) rememberWorkspace(snapshot.workspace);
  }
  if (snapshot.workspace) { state.needsWorkspace = false; state.workspaceError = ""; }
  const file = snapshot.sessionFile || null;
  Object.assign(state, {
    key: snapshot.key, file, dormant: Boolean(snapshot.dormant),
    branchMap: snapshot.branchMap && typeof snapshot.branchMap === "object" ? snapshot.branchMap : {},
    workspace: snapshot.workspace || state.workspace,
    messages: (snapshot.messages || []).filter((m) => m.role !== "system"),
    forkMessages: snapshot.forkMessages || [], models: snapshot.models || [],
    commands: snapshot.commands || [], thinkingLevels: snapshot.thinkingLevels || ["off"],
    stats: snapshot.stats || {}, model: snapshot.state?.model || null,
    thinkingLevel: snapshot.state?.thinkingLevel || "off",
    streaming: Boolean(snapshot.state?.isStreaming), compacting: Boolean(snapshot.state?.isCompacting),
  });
  const snapName = snapshot.state?.sessionName || "", known = file ? state.sessionNames.get(file) : null;
  const stale = sameSession && seq < state.sessionsAppliedSeq;
  if (known && (known.seq > seq || !snapName)) state.sessionName = known.name;
  else if (!stale) state.sessionName = snapName;
  if (switched) { stopLiveRate(); Object.assign(state, { live: null, activity: "", turnRate: null, turnStartedAt: 0, turnTokens: 0, turnEstTokens: 0 }); }
  if (!state.streaming) { state.live = null; stopLiveRate(); } else ensureLiveRate();
  if (switched || !state.streaming) clearQueued();
  if (switched && state.streaming && snapshot.queue) applyQueueUpdate(snapshot.queue);
  if (switched || !state.streaming) for (const m of [state.toolResults, state.toolLive, state.toolOpen, state.procOpen, state.skillOpen, state.attachOpen]) m.clear();
  if (switched) {
    clearOptimistic();
    const draftFile = currentDraftFile(), draftKey = draftKeyFor(draftFile);
    state.attachments = attachmentDrafts.get(draftKey) || [];
    attachmentDrafts.delete(draftKey);
    renderAttachments();
    state.pendingEdit = null; renderPendingEditHint(); restoreDraftFor(draftFile);
    Object.assign(state, { ctxWarnDismissedFor: "", ctxPercent: null, turnFiles: new Map(), turnSummary: null, turnSummaryOpen: false });
    dispatchTask({ type: "__session", key: snapshot.key });
  }
  dispatchTask({ type: "__connection", status: "open" });
  dispatchTask({ type: "__hydrate", snapshot });
  syncTurnFilesFromTask();
  if (file && !stale && snapName) rememberSessionName(file, state.sessionName, seq);
  if (!state.workspaceGroups && Array.isArray(snapshot.sessions) && seq >= state.sessionsAppliedSeq) {
    state.sessionsAppliedSeq = seq;
    state.sessions = workspaceChanged ? applySessionList(snapshot.sessions) : mergeSessionList(snapshot.sessions);
    state.sessionGroups = snapshot.sessionGroups;
    if (workspaceChanged) restoreGroupView();
    if (typeof snapshot.hasMore === "boolean" && (!snapshot.limit || snapshot.limit >= state.sessionsLimit)) state.sessionsHasMore = snapshot.hasMore;
  }
  const last = { workspace: state.workspace, file: state.file };
  writeSessionFlag(TAB_KEY, JSON.stringify(last));
  store.setJson(state.workspaceLocked ? "piwebui.last:" + state.workspace : "piwebui.last", last);
  if (workspaceChanged) {
    applyTemplates({});
    void loadTemplates();
    if (state.workspaceLocked || !state.statusEs) connectSessionEvents();
  }
  updateWorkspace(); updateWorkspaceGate(); renderThread(); renderSessions(); updateChips(); updateStats(); updateSendState();
  if (state.workspaceGroups && switched) void refreshSessions();
  syncConnectionHint("已连接");
  for (const r of snapshot.pendingUi || []) showUiDialog(r);
}

function applySnapshotAndStream(data, seq) {
  if (!data?.snapshot) return;
  const prevKey = state.key;
  applySnapshot(data.snapshot, seq);
  if (data.snapshot.key !== prevKey) connectStream();
}

async function loadSessionSnapshot(path, body, workspace) {
  if (state.forkBusy) throw new Error("正在切换会话分支，请稍后再试");
  const epoch = ++state.sessionEpoch, seq = nextSessionsSeq();
  state.opening = epoch;
  updateSendState();
  try {
    const snapshot = await api(path, body, { workspace });
    if (epoch !== state.sessionEpoch) return false;
    applySnapshot(snapshot, seq);
    if (state.dormant) {
      if (state.es) { state.es.close(); state.es = null; }
      state.replaying = false;
    } else connectStream();
    markSeen(true);
    return true;
  } finally {
    if (state.opening === epoch) { state.opening = 0; updateSendState(); }
  }
}

function openSession(file, { lazy = true, workspace = sessionWorkspace(file) } = {}) {
  return loadSessionSnapshot("/api/session/open", { file, lazy: Boolean(lazy) }, workspace);
}

async function ensureLiveSession() {
  if (!state.dormant || !state.file) return true;
  if (state.wakingPromise) return state.wakingPromise;
  const targetFile = state.file, epoch = state.sessionEpoch, typed = el.input?.value || "";
  const attachments = state.attachments.slice(), pendingEdit = state.pendingEdit;
  const run = (async () => {
    try {
      const seq = nextSessionsSeq();
      const snapshot = await api("/api/session/open", { file: targetFile });
      if (epoch !== state.sessionEpoch || state.file !== targetFile) return false;
      applySnapshot(snapshot, seq);
      if (el.input) el.input.value = typed;
      state.attachments = attachments; renderAttachments(); autosize(); updateSendState();
      state.pendingEdit = pendingEdit; renderPendingEditHint();
      if (state.dormant) { toast("会话还没唤醒，请重新打开后再试", "error"); return false; }
      connectStream(); markSeen(true);
      return true;
    } catch (e) { if (epoch === state.sessionEpoch) toast("唤醒会话失败：" + e.message, "error"); return false; }
  })();
  state.wakingPromise = run;
  try { return await run; } finally { if (state.wakingPromise === run) state.wakingPromise = null; }
}

async function newSession(options = {}) {
  if (state.needsWorkspace && !options.workspace) return openWorkspacePicker();
  const workspace = options.workspace || state.workspace;
  const groupId = options.groupId ?? defaultFolder(workspace);
  if (!await loadSessionSnapshot("/api/session/new", groupId ? { groupId } : {}, workspace)) return false;
  const epoch = state.sessionEpoch;
  if (!useSidebarDrawer()) el.input.focus();
  await applySavedDefaults();
  return epoch === state.sessionEpoch;
}

function connectStream(options = {}) {
  if (state.es) { state.es.close(); state.es = null; }
  if (!options.keepGrace && state.streamGraceTimer) { clearTimeout(state.streamGraceTimer); state.streamGraceTimer = 0; }
  if (state.streamRetryTimer) { clearTimeout(state.streamRetryTimer); state.streamRetryTimer = 0; }
  state.streamNeedsResume = false;
  const resumeSince = options.resyncOnHello ? (Number(state.lastSeq) || 0) : 0;
  if (!options.resyncOnHello) state.lastSeq = 0;
  let helloed = false;
  state.replaying = true; dispatchTask({ type: "__replay", on: true });
  const source = new EventSource(scopedUrl("/api/events?key=" + encodeURIComponent(state.key) + (state.file ? "&file=" + encodeURIComponent(state.file) : "") + (resumeSince > 0 ? "&since=" + encodeURIComponent(String(resumeSince)) : "")));
  state.es = source;
  source.addEventListener("hello", (event) => {
    if (state.es !== source) return;
    const helloData = parseJson(event.data || "{}") || {};
    state.lastSeq = Number(helloData.seq || 0);
    if (state.streamGraceTimer) { clearTimeout(state.streamGraceTimer); state.streamGraceTimer = 0; }
    if (state.streamRetryTimer) { clearTimeout(state.streamRetryTimer); state.streamRetryTimer = 0; }
    state.streamRetryCount = 0;
    state.streamNeedsResume = false;
    state.replaying = false;
    dispatchTask({ type: "__replay", on: false });
    dispatchTask({ type: "__connection", status: "open" });
    ensureLiveRate(); syncConnectionHint("已连接"); updateWorking();
    const shouldResync = Boolean(options.resyncOnHello) || helloed;
    helloed = true;
    if (shouldResync && helloData.missed !== false) resync();
  });
  source.addEventListener("pi", (event) => {
    if (state.es !== source) return;
    const record = parseJson(event.data);
    if (!record) return;
    const seq = Number(event.lastEventId || 0);
    if (seq) state.lastSeq = Math.max(state.lastSeq, seq);
    handleEvent(record);
  });
  source.onerror = () => {
    if (state.es !== source) return;
    if (document.visibilityState === "hidden") {
      source.close(); state.es = null;
      state.streamNeedsResume = true;
      if (state.streamGraceTimer) { clearTimeout(state.streamGraceTimer); state.streamGraceTimer = 0; }
      if (state.streamRetryTimer) { clearTimeout(state.streamRetryTimer); state.streamRetryTimer = 0; }
      return;
    }
    state.replaying = true;
    if (!state.streamGraceTimer && state.task.connection === "open") {
      state.streamGraceTimer = setTimeout(() => {
        state.streamGraceTimer = 0;
        if (state.es && state.es.readyState === EventSource.OPEN) return;
        if (document.visibilityState === "hidden") return;
        dispatchTask({ type: "__connection", status: "reconnecting" });
        syncConnectionHint(); updateWorking();
      }, 2500);
    }
    source.close();
    if (state.es === source) state.es = null;
    scheduleStreamRetry();
  };
}

const STREAM_RETRY_DELAYS = [1000, 2000, 4000, 8000, 10000];

function scheduleStreamRetry() {
  if (state.streamRetryTimer) return;
  const delay = STREAM_RETRY_DELAYS[Math.min(state.streamRetryCount, STREAM_RETRY_DELAYS.length - 1)];
  state.streamRetryTimer = setTimeout(async () => {
    state.streamRetryTimer = 0;
    if (document.visibilityState === "hidden") { state.streamNeedsResume = true; return; }
    if (state.authModalOpen || !state.key || state.dormant) return;
    state.streamRetryCount += 1;
    if (state.streamRetryCount >= 2) {
      let authOk = false;
      try {
        const res = await fetch("/api/auth/status");
        if (res.ok) {
          const auth = await res.json().catch(() => null);
          if (auth) {
            if (auth.enabled && !auth.authenticated) {
              closeEventStreams();
              openAuthModal({ disabled: Boolean(auth.disabled), onAuthenticated: () => { writeSessionFlag(PWA_ALIVE_KEY, "1"); location.reload(); } });
              return;
            }
            authOk = true;
          }
        }
      } catch { /* ignore */ }
      if (authOk && !state.file && state.messages.length === 0 && !state.streaming) {
        try { await newSession(); return; } catch { /* fall through to regular retry */ }
      }
    }
    if (state.authModalOpen || !state.key || state.dormant) return;
    if (document.visibilityState === "hidden") { state.streamNeedsResume = true; return; }
    if (state.streamRetryCount >= 3) {
      dispatchTask({ type: "__connection", status: "down" });
      syncConnectionHint("后端未连接"); updateWorking();
    }
    connectStream({ keepGrace: true, resyncOnHello: true });
  }, delay);
}

async function retryStreamNow() {
  if (state.streamRetryTimer) { clearTimeout(state.streamRetryTimer); state.streamRetryTimer = 0; }
  if (state.streamGraceTimer) { clearTimeout(state.streamGraceTimer); state.streamGraceTimer = 0; }
  state.streamRetryCount = 0;
  state.streamNeedsResume = false;
  if (state.bootFailed && !state.key) {
    state.bootFailed = false;
    return loadAppAfterAuth();
  }
  if (state.key && !state.dormant) {
    dispatchTask({ type: "__connection", status: "reconnecting" });
    syncConnectionHint(); updateWorking();
    connectStream({ resyncOnHello: true });
    return;
  }
  if (!state.key && state.file) {
    try { await openSession(state.file, { lazy: false }); } catch (e) { toast("重新打开会话失败：" + e.message, "error"); }
  }
}

async function resumeConnectionsIfNeeded() {
  if (state.authModalOpen || state.needsWorkspace) return;
  if (state.bootFailed && !state.key) {
    state.bootFailed = false;
    void loadAppAfterAuth();
    return;
  }
  const hiddenAt = state.lastHiddenAt || (Number(store.get(PWA_LAST_ACTIVE_KEY, "0")) || 0);
  const awayMs = hiddenAt > 0 ? Date.now() - hiddenAt : 0;
  if (isStandalonePwa() && awayMs >= PWA_STALE_MS && !state.pwaResetting && !state.streaming && !state.task?.waiting && (state.file || state.messages.length > 0)) {
    state.lastHiddenAt = 0;
    store.set(PWA_LAST_ACTIVE_KEY, String(Date.now()));
    if (!state.statusEs || state.statusEs.readyState === EventSource.CLOSED || state.statusNeedsResume) connectSessionEvents();
    state.pwaResetting = true;
    let opened = false;
    try {
      flushDraftSave();
      await newSession();
      opened = true;
    } catch { /* fall through to regular reconnect */ }
    finally { state.pwaResetting = false; }
    if (opened) return;
  } else {
    store.set(PWA_LAST_ACTIVE_KEY, String(Date.now()));
  }
  if (!state.statusEs || state.statusEs.readyState === EventSource.CLOSED || state.statusNeedsResume) {
    connectSessionEvents();
  }
  if (state.key && !state.dormant) {
    if (!state.es || state.es.readyState !== EventSource.OPEN || state.streamNeedsResume || awayMs >= 10000) {
      connectStream({ resyncOnHello: true });
    }
  }
  state.lastHiddenAt = 0;
}

const STATUS_RETRY_DELAYS = [2000, 4000, 8000, 15000];

function resetStatusRetry() {
  state.statusRetryCount = 0;
  state.statusNeedsResume = false;
  if (state.statusRetryTimer) { clearTimeout(state.statusRetryTimer); state.statusRetryTimer = 0; }
}

function scheduleStatusRetry() {
  if (state.statusRetryTimer) return;
  const delay = STATUS_RETRY_DELAYS[Math.min(state.statusRetryCount, STATUS_RETRY_DELAYS.length - 1)];
  state.statusRetryTimer = setTimeout(() => {
    state.statusRetryTimer = 0;
    if (document.visibilityState === "hidden") { state.statusNeedsResume = true; return; }
    if (state.authModalOpen) return;
    state.statusRetryCount += 1;
    if (state.workspaceLocked) void refreshSessions();
    connectSessionEvents();
  }, delay);
}

function connectSessionEvents() {
  if (state.statusRetryTimer) { clearTimeout(state.statusRetryTimer); state.statusRetryTimer = 0; }
  if (state.statusEs) { state.statusEs.close(); state.statusEs = null; }
  state.statusNeedsResume = false;
  const source = new EventSource(state.workspaceLocked ? scopedUrl("/api/session-events") : "/api/session-events");
  state.statusEs = source;
  source.onopen = () => { if (state.statusEs !== source) return; resetStatusRetry(); };
  source.addEventListener("pi", (event) => {
    if (state.statusEs !== source) return;
    const record = parseJson(event.data);
    if (record?.type === "task_result") handleEvent(record);
  });
  source.addEventListener("status", (event) => {
    if (state.statusEs !== source) return;
    resetStatusRetry();
    state.runtime = new Map(Object.entries((parseJson(event.data || "{}") || {}).statuses || {}));
    renderSessions();
    if (!state.statusRefreshTimer) state.statusRefreshTimer = setTimeout(() => { state.statusRefreshTimer = 0; refreshSessions(); }, 600);
  });
  source.onerror = () => {
    if (state.statusEs !== source) return;
    if (document.visibilityState === "hidden") {
      if (state.statusRetryTimer) { clearTimeout(state.statusRetryTimer); state.statusRetryTimer = 0; }
      source.close(); state.statusEs = null;
      state.statusNeedsResume = true;
      return;
    }
    source.close();
    if (state.statusEs === source) state.statusEs = null;
    if (state.authModalOpen) return;
    scheduleStatusRetry();
  };
}

const isViewing = () => document.visibilityState === "visible" && document.hasFocus();

async function markSeen(force = false) {
  if (!state.key || (!force && !isViewing())) return;
  const id = state.key.replace(/^s:/, "");
  try { await api("/api/session/seen", { key: state.key }); } catch { return; }
  const rt = state.runtime.get(id);
  if (rt?.unread || rt?.errored) { rt.unread = false; rt.errored = false; renderSessions(); }
}

let resyncPending = null;

async function resync() {
  if (!state.key) return;
  const expectedKey = state.key, epoch = state.sessionEpoch, seq = nextSessionsSeq();
  if (resyncPending && resyncPending.key === expectedKey && resyncPending.epoch === epoch) return resyncPending.promise;
  const body = { key: expectedKey };
  if (state.file) body.file = state.file;
  const pending = { key: expectedKey, epoch, promise: null };
  resyncPending = pending;
  pending.promise = (async () => {
    try {
      const snap = await api("/api/session/snapshot", body);
      if (state.key === expectedKey && state.sessionEpoch === epoch) applySnapshot(snap, seq);
    } catch { /* ignore */ }
    finally { if (resyncPending === pending) resyncPending = null; }
  })();
  return pending.promise;
}

async function refreshForkMessages() {
  if (!state.key) return;
  const { key, sessionEpoch, messages } = state;
  const data = await api("/api/fork-messages", { key }).catch(() => null);
  if (state.key !== key || state.sessionEpoch !== sessionEpoch || state.messages !== messages || state.streaming) return;
  if (data) {
    state.forkMessages = data.forkMessages || [];
    if (data.branchMap && typeof data.branchMap === "object") state.branchMap = data.branchMap;
  }
  renderThread();
}

function branchApiError(error, data) {
  const p = data || error?.data || null;
  if (p?.navigated && p.error) return "已经回到这条请求之前，但发送失败：" + p.error;
  const msg = error?.message ? String(error.message) : "操作失败";
  if (/\b404\b/.test(msg) || p?.code === "tree_command_missing") return msg.includes("重启") ? msg : "导航接口不可用。需要先重启 easy-pi-webui 服务，再刷新页面。";
  return "操作失败：" + msg;
}

function fillComposer(text, images) {
  for (const item of state.attachments) item?.abort?.abort();
  state.attachments = [];
  for (const img of images || []) {
    if (!img?.data) continue;
    const mime = img.mimeType || img.mime || "image/png";
    state.attachments.push({ kind: "image", data: img.data, mime, url: `data:${mime};base64,${img.data}`, name: "图片" });
  }
  el.input.value = text || "";
  renderAttachments(); autosize(); updateSendState(); el.input.focus();
}

function renderPendingEditHint() {
  if (!el.pendingEditBar) return;
  el.pendingEditBar.hidden = !state.pendingEdit;
  if (el.pendingEditText) el.pendingEditText.textContent = state.pendingEdit ? "原文已放回输入框。发送后会从这里继续，原来的回答还在。取消则不会改动对话。" : "";
}

function clearPendingEdit(clearComposer) {
  state.pendingEdit = null;
  if (clearComposer) fillComposer(draftTextFor(state.file) || "", []);
  renderPendingEditHint();
}

async function withForkLock(fn, { wake = true } = {}) {
  state.forkBusy = true; setForkButtonsBusy(true);
  try {
    if (wake && !(await ensureLiveSession())) return;
    await fn();
  } finally { state.forkBusy = false; setForkButtonsBusy(false); }
}

async function startEdit(entryId) {
  if (state.forkBusy || !state.file || !state.key) return toast(state.file ? "正在处理上一次操作" : "当前会话还没有保存，无法编辑", "error");
  if (isTurnLocked()) return toast(TURN_LOCK_TITLE, "error");
  await withForkLock(async () => {
    try {
      const data = await api("/api/session/branch", { key: state.key, file: state.file, mode: "preview", entryId, from: "user" });
      const prompt = data.prompt || {};
      state.pendingEdit = { entryId: data.entryId || entryId, file: state.file, key: state.key };
      fillComposer(visiblePromptText(prompt.text || ""), prompt.images || []);
      renderPendingEditHint();
      toast("原文已放回输入框。不发送就不会改动当前对话");
    } catch (e) { toast(branchApiError(e), "error"); }
  }, { wake: false });
}

async function commitPendingEdit() {
  const pending = state.pendingEdit;
  if (!pending) return;
  if (state.forkBusy) return toast("正在处理上一次操作", "error");
  if (isTurnLocked()) return toast(TURN_LOCK_TITLE, "error");
  await withForkLock(async () => {
    if (state.attachments.some((i) => i.kind === "file" && i.status !== "ready")) return toast("还有文件正在上传或失败，请处理后再发送", "error");
    const text = el.input.value.trim();
    const images = state.attachments.filter((i) => i && i.kind !== "file" && i.data).map((i) => ({ mimeType: i.mime || "image/png", data: i.data }));
    const message = appendAttachmentContext(text, state.attachments.filter((i) => i.kind === "file" && i.storedPath));
    if (!message && !images.length) return toast("没有可发送的内容", "error");
    const prevText = el.input.value, prevAtts = state.attachments.slice();
    const outgoing = message || (images.length ? "请看这张图片。" : text);
    const reqBody = { key: pending.key || state.key, file: pending.file || state.file, mode: "edit-send", entryId: pending.entryId, from: "user", message: outgoing, images };
    if (requestTooLarge(reqBody)) return toast(requestTooLargeMessage(reqBody), "error");
    el.input.value = ""; autosize(); state.attachments = []; renderAttachments(); updateSendState(); closeSlash();
    const optimistic = addOptimisticUser(outgoing, images.map((i) => ({ type: "image", data: i.data, mimeType: i.mimeType })));
    const seq = nextSessionsSeq();
    try {
      const data = await api("/api/session/branch", reqBody);
      state.pendingEdit = null; renderPendingEditHint();
      applySnapshotAndStream(data, seq);
      if (data.ok === false || data.sent === false) {
        removeOptimistic(optimistic); fillComposer(prevText, images); saveDraftNow();
        return toast(branchApiError(null, data), "error");
      }
      clearDraftFor(state.file); clearDraftFor(pending.file);
      toast("已从这条请求继续，原来的回答还在");
    } catch (e) {
      removeOptimistic(optimistic);
      const d = e?.data;
      applySnapshotAndStream(d, seq);
      if (d?.navigated) { state.pendingEdit = null; renderPendingEditHint(); fillComposer(prevText, images); saveDraftNow(); }
      else { el.input.value = prevText; state.attachments = prevAtts; renderAttachments(); autosize(); updateSendState(); renderPendingEditHint(); saveDraftNow(); }
      toast(branchApiError(e, d), "error");
    }
  });
}

function confirmRetry(entryId) {
  if (isTurnLocked()) return toast(TURN_LOCK_TITLE, "error");
  openModal({
    title: "重新生成",
    body: "<p>会保留现在的对话和原来的回答，在同一个会话里按原来的请求再生成一遍。</p><p>重新生成会重新执行任务；已修改文件不会自动回滚。</p>",
    actions: [{ label: "取消" }, { label: "重新生成", kind: "primary", onClick: () => runSessionBranch("retry", entryId, "assistant") }],
  });
}

async function runSessionBranch(mode, entryId, from) {
  if (state.forkBusy || !state.file) return toast(state.file ? "正在处理上一次操作" : "当前会话还没有保存，无法继续", "error");
  if (isTurnLocked()) return toast(TURN_LOCK_TITLE, "error");
  await withForkLock(async () => {
    const seq = nextSessionsSeq();
    try {
      const data = await api("/api/session/branch", { key: state.key, file: state.file, mode, entryId, from });
      state.forkBusy = false;
      applySnapshotAndStream(data, seq);
      if (mode === "retry") {
        if (data.ok === false || data.sent === false) { if (data.prompt) fillComposer(data.prompt.text || "", data.prompt.images || []); return toast(branchApiError(null, data), "error"); }
        return toast("已在同一会话重新生成。原来的回答还在，文件改动不会自动回滚");
      }
      state.pendingEdit = null; renderPendingEditHint();
      if (mode === "clone") { fillComposer("", []); return toast("已创建分支，复制了当前完整对话。原来的会话还在。输入框是空的，不会自动执行"); }
      fillComposer(visiblePromptText(data.draft || ""), data.images || []);
      toast("已创建分支。原来的会话还在。输入框里是你写的内容和图片，改完再发送，不会自动执行");
    } catch (e) { applySnapshotAndStream(e?.data, seq); toast(branchApiError(e, e?.data), "error"); }
  });
}

async function switchBranch(leafId) {
  if (!state.key || !leafId || state.forkBusy) return;
  if (state.pendingEdit) return toast("先取消编辑，再切换版本", "error");
  if (isTurnLocked()) return toast("当前对话还在进行或等待确认，结束后再切换版本", "error");
  await withForkLock(async () => {
    const seq = nextSessionsSeq();
    try {
      const data = await api("/api/session/branch", { key: state.key, file: state.file, mode: "switch", targetLeafId: leafId });
      Object.assign(state, { turnFiles: new Map(), turnSummary: null, turnSummaryOpen: false, forkBusy: false });
      applySnapshotAndStream(data, seq);
      toast("已切到这条提问的另一版");
    } catch (e) { toast(branchApiError(e, e?.data), "error"); }
  });
}

function handleForkAction(act, button) {
  const id = button?.getAttribute("data-entry-id");
  if (act === "edit-user") void startEdit(id);
  else if (act === "retry-bot") confirmRetry(id);
  else if (act === "branch-user") void runSessionBranch("fork", id, "user");
  else if (act === "clone-bot") void runSessionBranch("clone", id, "assistant");
}

/* ------------------------------------------------------------------ */
/* notifications, sound, SW, stats                                     */
/* ------------------------------------------------------------------ */

/*
 * 任务通知交互、提示音与样式改编自 codex-webui。
 * MIT License
 *
 * Copyright (c) 2026 lezi-fun
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */
const NOTIFY_KEY = "piwebui.notify";
const SOUND_KEY = "piwebui.sound";
const BANNER_KEY = "piwebui.taskBanner";
const nativeNotifications = Boolean(window.Notification?.easyPiShell || window.__easyPiNotify);
const AudioEngine = window.AudioContext || window.webkitAudioContext;
const notificationPermissionState = () => {
  try {
    const permission = window.Notification?.permission;
    return ["granted", "denied", "default"].includes(permission) ? permission : "unsupported";
  } catch { return "unsupported"; }
};
const notifyEnabled = () => notificationPermissionState() === "granted" && store.get(NOTIFY_KEY) !== "0";

let audioCtx;
async function unlockSound() {
  if (!audioCtx || audioCtx.state === "closed") audioCtx = new AudioEngine();
  if (audioCtx.state !== "running") await audioCtx.resume();
}

function playTaskSound(failed) {
  if (audioCtx?.state !== "running") return;
  const start = audioCtx.currentTime, notes = failed ? [523, 392] : [659, 880];
  notes.forEach((frequency, index) => {
    const time = start + index * 0.13;
    const osc = audioCtx.createOscillator(), gain = audioCtx.createGain();
    osc.frequency.value = frequency;
    gain.gain.setValueAtTime(0, time);
    gain.gain.linearRampToValueAtTime(0.085, time + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.38);
    osc.connect(gain).connect(audioCtx.destination);
    osc.start(time);
    osc.stop(time + 0.4);
  });
}

function syncTaskNotifySettings() {
  const permission = notificationPermissionState();
  const secure = nativeNotifications || window.isSecureContext;
  const supported = secure && permission !== "unsupported" && typeof window.Notification?.requestPermission === "function";
  el.notifyBanner.checked = store.get(BANNER_KEY) !== "0";
  el.notifySound.disabled = el.previewSound.disabled = !AudioEngine;
  el.notifySound.checked = Boolean(AudioEngine) && store.get(SOUND_KEY) === "always";
  if (!AudioEngine) $("notifySoundHint").textContent = "此浏览器不支持提示音";
  if (!el.notifySound.checked && audioCtx && el.notificationOptions.hidden) {
    void audioCtx.close().catch(() => {});
    audioCtx = null;
  }
  el.notifySystem.disabled = !supported || permission === "denied";
  el.notifySystem.checked = !el.notifySystem.disabled && notifyEnabled();
  $("notifySystemHint").textContent = !secure ? "需要通过 HTTPS 或本机地址访问"
    : !supported ? "此浏览器不支持系统通知"
    : permission === "denied" && nativeNotifications ? "请在 Mac 系统设置的「通知」中允许 Easy-Pi 发送通知"
    : permission === "denied" ? "请在浏览器的网站设置中允许通知"
    : nativeNotifications ? "切换到其他窗口时在 Mac 上提醒" : "切换到其他窗口或标签页时提醒";
  const enabled = el.notifyBanner.checked || el.notifySound.checked || el.notifySystem.checked;
  el.taskNotifications.dataset.enabled = String(enabled);
  el.notifyValue.textContent = enabled ? "已开启" : "已关闭";
  if (!el.notifyBanner.checked) clearTaskBanners();
}

function saveNotificationSetting(key, value) {
  try { localStorage.setItem(key, value); }
  catch { el.notifyStatus.textContent = "无法保存设置，请检查浏览器存储权限。"; }
  syncTaskNotifySettings();
}

async function setNotifyPref(on) {
  el.notifyStatus.textContent = "";
  if (on && notificationPermissionState() === "default") {
    el.notifySystem.disabled = true;
    try { await Notification.requestPermission(); } catch { /* 权限状态以系统为准 */ }
  }
  if (on && notificationPermissionState() !== "granted") {
    el.notifyStatus.textContent = nativeNotifications ? "未获得 Mac 通知权限。" : "未获得浏览器通知权限。";
    on = false;
  }
  saveNotificationSetting(NOTIFY_KEY, on ? "1" : "0");
}

function initTaskNotifications() {
  bindToolPicker(el.notificationPicker, el.taskNotifications, el.notificationOptions);
  const audioError = () => { el.notifyStatus.textContent = "无法播放提示音，请检查浏览器的声音权限。"; };
  el.previewSound.addEventListener("click", async () => {
    el.notifyStatus.textContent = "";
    try { await unlockSound(); playTaskSound(false); } catch { audioError(); }
  });
  el.notifyBanner.addEventListener("change", () => {
    el.notifyStatus.textContent = "";
    saveNotificationSetting(BANNER_KEY, el.notifyBanner.checked ? "1" : "0");
  });
  el.notifySound.addEventListener("change", () => {
    el.notifyStatus.textContent = "";
    if (el.notifySound.checked) void unlockSound().catch(audioError);
    saveNotificationSetting(SOUND_KEY, el.notifySound.checked ? "always" : "off");
  });
  el.notifySystem.addEventListener("change", () => void setNotifyPref(el.notifySystem.checked));
  const enableAudio = () => {
    if (el.notifySound.checked && audioCtx?.state !== "running") void unlockSound().catch(audioError);
  };
  document.addEventListener("pointerup", enableAudio, true);
  document.addEventListener("keydown", enableAudio, true);
  window.addEventListener("storage", ({ key }) => {
    if (!key || [NOTIFY_KEY, SOUND_KEY, BANNER_KEY].includes(key)) syncTaskNotifySettings();
  });
  window.addEventListener("easy-pi-shell-permission", syncTaskNotifySettings);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) syncTaskNotifySettings();
    for (const banner of taskBanners.values()) banner.schedule();
  });
  syncTaskNotifySettings();
}

async function visitTask({ sessionId, file, workspace }) {
  if (state.authModalOpen || !sessionId) return;
  state.lastHiddenAt = 0;
  store.set(PWA_LAST_ACTIVE_KEY, String(Date.now()));
  closeMenu();
  if (!el.searchPanel.hidden) setSessionSearchOpen(false);
  if (el.app.classList.contains("sidebar-open")) closeMobileSidebar();
  const key = "s:" + sessionId;
  const sameWorkspace = !workspace || !state.workspace || workspace === state.workspace;
  if (state.key === key && sameWorkspace && (!file || !state.file || file === state.file)) {
    if (state.pwaResetting) state.sessionEpoch += 1;
    scrollBottom(true);
    return markSeen();
  }
  const target = file || sessionFileForKey(key);
  if (!target) return toast("找不到这条会话", "error");
  try { await openSession(target, { workspace: workspace || sessionWorkspace(target) }); }
  catch (err) { toast("打开会话失败：" + err.message, "error"); }
}

// 隐藏时先保留横幅，回到页面后再开始计时。移除横幅时也取消对应的计时器。
const taskBanners = new Map();
function clearTaskBanners() {
  for (const banner of taskBanners.values()) banner.remove();
}

function showTaskBanner(target, label, title, failed) {
  const list = el.taskBanners, row = document.createElement("div");
  row.className = "task-banner" + (failed ? " failed" : "");
  row.innerHTML = `<button type="button" class="task-banner-open">
      ${ICON(failed ? "alert" : "check")}<span><strong></strong><small></small></span>
    </button><button type="button" class="task-banner-close" aria-label="关闭通知">${ICON("x")}</button>`;
  row.querySelector("strong").textContent = label;
  row.querySelector("small").textContent = title;
  let timer, hovered = false, focused = false;
  const remove = () => { clearTimeout(timer); taskBanners.delete(row); row.remove(); };
  const schedule = () => {
    clearTimeout(timer);
    if (!document.hidden && !hovered && !focused) timer = setTimeout(remove, 7000);
  };
  const open = row.querySelector(".task-banner-open");
  open.title = label + "\n" + title;
  open.addEventListener("click", () => { remove(); void visitTask(target); });
  row.querySelector(".task-banner-close").addEventListener("click", remove);
  row.addEventListener("pointerenter", () => { hovered = true; schedule(); });
  row.addEventListener("pointerleave", () => { hovered = false; schedule(); });
  row.addEventListener("focusin", () => { focused = true; schedule(); });
  row.addEventListener("focusout", () => { focused = false; schedule(); });
  list.insertBefore(row, list.firstElementChild);
  taskBanners.set(row, { remove, schedule });
  if (list.children.length > 3) taskBanners.get(list.lastElementChild).remove();
  schedule();
}

// 优先让正在看的标签页处理。两条事件连接和其他窗口使用相同的任务编号。
const recentTurns = new Set();
function claimTurn(id) {
  if (recentTurns.has(id)) return false;
  recentTurns.add(id);
  if (recentTurns.size > 32) recentTurns.delete(recentTurns.values().next().value);
  const key = "piwebui.notifiedTurns", saved = store.json(key);
  const recent = Array.isArray(saved) ? saved : [];
  if (recent.includes(id)) return false;
  store.setJson(key, [...recent.slice(-31), id]);
  return true;
}

async function showSystemNotification(target, label, title, id, fallback) {
  const options = { body: title, tag: "pi-turn-" + id, silent: true };
  try {
    const notice = new Notification(label, options);
    notice.onclick = () => { notice.close(); window.focus(); void visitTask(target); };
    notice.onerror = fallback;
  } catch {
    // 部分手机浏览器只能由 Service Worker 发系统通知。
    try {
      const reg = await navigator.serviceWorker?.getRegistration();
      if (!reg?.showNotification) return fallback();
      await reg.showNotification(label, { ...options, data: target });
    } catch { fallback(); }
  }
}

function notifyTaskCompleted({ sessionId, turnId, status, workspace, file, name }) {
  if (!sessionId || !turnId || !["completed", "failed"].includes(status) || state.authModalOpen) return;
  const id = sessionId + ":" + turnId;
  if (el.taskNotifications.dataset.enabled !== "true" || recentTurns.has(id)) return;
  const current = state.key === "s:" + sessionId;
  const session = state.sessions.find((s) => s.id === sessionId);
  const target = { sessionId, workspace: workspace || session?.cwd || state.workspace, file: file || sessionFileForKey("s:" + sessionId) };
  const failed = status === "failed";
  const label = (failed ? "任务失败" : "任务完成") + " · " + (target.workspace ? workspaceLabel(target.workspace) : "无项目");
  // 标题未生成时，只有页内横幅可以用首条消息作预览。
  const named = (name || (current && state.sessionName) || session?.name || "").trim();
  const preview = (named || session?.title || (current && sessionTitle()) || "新对话").replace(/\s+/g, " ").trim().slice(0, 110);
  const banner = () => {
    if (el.notifyBanner.checked && !state.authModalOpen) showTaskBanner(target, label, preview, failed);
  };
  function deliver() {
    if (state.authModalOpen || el.taskNotifications.dataset.enabled !== "true" || !claimTurn(id)) return;
    if (el.notifySound.checked) {
      try { playTaskSound(failed); } catch { /* 仍可显示通知 */ }
    }
    if (el.notifySystem.checked && !isViewing()) void showSystemNotification(target, label, named || "新对话", id, banner);
    else banner();
  }
  const delay = document.hidden ? 300 : document.hasFocus() ? 0 : 100;
  setTimeout(() => {
    if (navigator.locks) void navigator.locks.request("piwebui.notifications", deliver).catch(deliver);
    else void deliver();
  }, delay);
}

function registerServiceWorker() {
  if (!navigator.serviceWorker?.register) return;
  navigator.serviceWorker.addEventListener("message", ({ data }) => {
    if (data?.type !== "visit-task" || !data.target?.sessionId) return;
    if (!state.workspace || state.authModalOpen) state.pendingTaskVisit = data.target;
    else void visitTask(data.target);
  });
  if (location.protocol === "https:" || location.hostname === "127.0.0.1" || location.hostname === "localhost") {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  }
}

let statsTimer;
async function refreshStats() {
  clearTimeout(statsTimer);
  if (!state.key) return;
  const expectedKey = state.key, epoch = state.sessionEpoch;
  try {
    const stats = await api("/api/stats", { key: expectedKey });
    if (state.key !== expectedKey || state.sessionEpoch !== epoch) return;
    state.stats = stats; updateStats();
  } catch { /* ignore */ }
}

async function refreshSessions() {
  if (state.statusRefreshTimer) { clearTimeout(state.statusRefreshTimer); state.statusRefreshTimer = 0; }
  const seq = nextSessionsSeq();
  try {
    const request = { limit: state.sessionsLimit, include: state.file ? [state.file] : [] };
    if (state.workspaceGroups) Object.assign(request, { scope: "all", expanded: [...state.fullGroups] });
    const data = await api("/api/sessions", request);
    if (seq < state.sessionsAppliedSeq || (data.workspace && data.workspace !== state.workspace)) return;
    state.sessionsAppliedSeq = seq;
    state.sessions = applySessionList(data.sessions || []);
    if (state.workspaceGroups && Array.isArray(data.workspaceGroups)) state.workspaceGroups = data.workspaceGroups;
    state.sessionGroups = state.workspaceGroups ? null : data.sessionGroups;
    state.sessionsHasMore = Boolean(data.hasMore);
    if (state.file && !state.sessionNames.has(state.file)) {
      const active = state.sessions.find((s) => s.file === state.file);
      if (active) { state.sessionName = active.name || ""; updateHeader(); }
    }
    renderSessions();
    return true;
  } catch { return false; }
}

/* ------------------------------------------------------------------ */
/* pi event stream                                                     */
/* ------------------------------------------------------------------ */

function handleEvent(event) {
  if (event.type === "task_result") return notifyTaskCompleted(event);
  dispatchTask(event);
  switch (event.type) {
    case "agent_start":
      Object.assign(state, {
        streaming: true, activity: "正在处理你的请求", liveRate: null, turnRate: null,
        turnStartedAt: Date.now(), turnTokens: 0, turnEstTokens: 0,
        turnFiles: new Map(), turnSummary: null, turnSummaryOpen: false,
      });
      updateSendState(); updateWorking(); renderSessions(); updateHeader(); setForkButtonsBusy(false);
      break;
    case "message_start":
      if (event.message?.role === "assistant") { state.live = { blocks: [] }; startLiveRate(); }
      break;
    case "message_update":
      accumulateLiveRate(event.assistantMessageEvent, event.usage);
      applyLiveUpdate(event.assistantMessageEvent);
      break;
    case "message_end":
      if (event.message?.role === "assistant") finishLiveRate(event.message);
      finishMessage(event.message);
      break;
    case "tool_execution_start":
      state.toolLive.set(event.toolCallId, { partial: true, content: [], toolName: event.toolName, startedAt: Date.now() });
      if ((event.toolName === "edit" || event.toolName === "write") && event.args?.path) state.turnFiles.set(event.args.path, event.toolName);
      state.activity = describeTask(state.task).label || "正在使用工具";
      updateToolDom(); updateWorking();
      break;
    case "tool_execution_update":
      state.toolLive.set(event.toolCallId, { partial: true, content: event.partialResult?.content || [] });
      scheduleLive();
      break;
    case "tool_execution_end":
      state.toolLive.delete(event.toolCallId);
      state.toolResults.set(event.toolCallId, { content: event.result?.content || [], isError: event.isError, durationMs: event.durationMs, done: true });
      state.activity = describeTask(state.task).label || "正在处理你的请求";
      updateToolDom(); updateWorking();
      break;
    case "agent_settled": {
      state.streaming = false; state.activity = "";
      const sec = state.turnStartedAt ? (Date.now() - state.turnStartedAt) / 1000 : 0;
      const tok = state.turnTokens > 0 ? state.turnTokens : state.turnEstTokens;
      state.turnRate = tok > 0 && sec > 0 ? { value: tok / sec } : null;
      stopLiveRate(); clearQueued(); dropStream();
      updateSendState(); updateWorking(); updateHeader(); collapseTools();
      syncTurnFilesFromTask();
      renderSessions(); markSeen(); refreshStats(); refreshSessions(); refreshForkMessages();
      break;
    }
    case "queue_update": applyQueueUpdate(event); break;
    case "compaction_start":
      state.compacting = true; updateCtxWarning(); setForkButtonsBusy(false);
      addNotice(event.reason === "manual" ? "正在压缩上下文…" : "上下文接近上限，正在自动压缩…");
      break;
    case "compaction_end":
      state.compacting = false; updateCtxWarning(); setForkButtonsBusy(false);
      addNotice(event.aborted ? "压缩已取消" : event.errorMessage ? "压缩失败：" + event.errorMessage : "上下文已压缩");
      break;
    case "auto_retry_start": addNotice(`请求失败，正在重试（${event.attempt}/${event.maxAttempts}）`); break;
    case "auto_retry_end": if (!event.success) addNotice("重试失败：" + (event.finalError || "未知错误")); break;
    case "session_info_changed":
      state.sessionName = rememberSessionName(state.file, event.name || "");
      updateHeader(); renderSessions(); refreshSessions();
      break;
    case "thinking_level_changed": state.thinkingLevel = event.level; updateChips(); break;
    case "extension_ui_request": handleUiRequest(event); break;
    case "bridge_exit":
      state.streaming = false; stopLiveRate(); dropStream(); refreshCurrentTurn();
      updateSendState(); updateWorking(); updateHeader();
      if (!event.intentional) { syncConnectionHint("pi 进程已退出"); toast("pi 进程已退出，重新打开会话即可恢复", "error"); }
      break;
  }
}

function applyLiveUpdate(u) {
  if (!u) return;
  if (!state.live) { if (!state.streaming) return; state.live = { blocks: [] }; }
  const blocks = state.live.blocks, i = typeof u.contentIndex === "number" ? u.contentIndex : 0;
  if (u.type === "text_start") blocks[i] = { type: "text", text: "" };
  else if (u.type === "text_delta") { if (!blocks[i]) blocks[i] = { type: "text", text: "" }; blocks[i].text += u.delta || ""; }
  else if (u.type === "text_end") { if (!blocks[i]) blocks[i] = { type: "text", text: "" }; blocks[i].text = u.content || blocks[i].text || ""; }
  else if (u.type === "thinking_start") blocks[i] = { type: "thinking", thinking: "" };
  else if (u.type === "thinking_delta") { if (!blocks[i]) blocks[i] = { type: "thinking", thinking: "" }; blocks[i].thinking += u.delta || ""; }
  else if (u.type === "thinking_end") { if (!blocks[i]) blocks[i] = { type: "thinking", thinking: "" }; blocks[i].thinking = u.content || blocks[i].thinking || ""; }
  else if (u.type === "toolcall_start") { blocks[i] = { type: "toolCall", id: u.id, name: u.toolName, argsJson: "", arguments: null }; state.activity = describeTask(state.task).label || "正在使用工具"; }
  else if (u.type === "toolcall_delta") { if (blocks[i]) blocks[i].argsJson = (blocks[i].argsJson || "") + (u.delta || ""); }
  else if (u.type === "toolcall_end" && blocks[i] && u.toolCall) {
    blocks[i].id = u.toolCall.id || blocks[i].id; blocks[i].name = u.toolCall.name || blocks[i].name; blocks[i].arguments = u.toolCall.arguments || {};
  }
  scheduleLive();
}

function finishMessage(message) {
  if (!message) return;
  if (message.role === "assistant") {
    state.live = null; state.messages.push(message); refreshCurrentTurn(); el.empty.hidden = true;
    if (!contentBlocks(message).some((b) => b?.type === "toolCall")) collapseTools();
    scrollBottom();
    // 正常结束时紧接着会收到 agent_settled，由它立即刷新。长任务中途仍更新用量。
    clearTimeout(statsTimer);
    const { key, sessionEpoch } = state;
    statsTimer = setTimeout(() => {
      if (state.key === key && state.sessionEpoch === sessionEpoch) refreshStats();
    }, 150);
  } else if (message.role === "user") {
    const settled = settleOptimisticUser(message);
    if (!settled && !state.replaying) consumeQueued(textOf(message));
    state.messages.push(message);
    if (el.regenerateTitleBtn.hidden) updateHeader();
    const { turns } = indexMessages(), turn = turns[turns.length - 1];
    const nodes = turn ? turnNodes(turn, turnContext(turn)) : [];
    appendToThread(nodes); state.lastTurnNodes = nodes; el.empty.hidden = true; renderRail(); scrollBottom();
  } else if (message.role === "toolResult") {
    state.messages.push(message);
    refreshCurrentTurn(); scrollBottom();
  }
}

function collapseTools() {
  for (const c of el.messages.querySelectorAll(".tool")) { c.classList.remove("open"); const b = c.querySelector(".tool-body"); if (b) b.hidden = true; }
  state.toolOpen.clear();
  for (const c of el.messages.querySelectorAll("details.think[open]")) c.removeAttribute("open");
  state.openThink = false;
}
function updateToolDom() { refreshCurrentTurn(); scrollBottom(); }

/* ------------------------------------------------------------------ */
/* composer, optimistic bubbles & queue                                */
/* ------------------------------------------------------------------ */

const maxInputHeight = () => clamp(Math.round((window.visualViewport ? window.visualViewport.height : window.innerHeight) * 0.36), 96, 220);
function autosize() { el.input.style.height = "auto"; el.input.style.height = Math.min(el.input.scrollHeight, maxInputHeight()) + "px"; }
const sameStringList = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

function removeOptimistic(node) { const i = state.optimistic.indexOf(node); if (i !== -1) state.optimistic.splice(i, 1); node?.remove(); }
function clearOptimistic() { for (const n of state.optimistic) n.remove(); state.optimistic = []; }

function addOptimisticUser(text, images) {
  const node = userNode({ role: "user", content: (images || []).concat(text ? [{ type: "text", text }] : []) });
  node.__optimisticText = text || "";
  node.__optimisticImages = (images || []).map((i) => i.data || "");
  state.optimistic.push(node);
  appendToThread([node], { beforeOptimistic: false });
  el.empty.hidden = true; scrollBottom(true);
  return node;
}

function settleOptimisticUser(message) {
  if (!state.optimistic.length) return false;
  const text = textOf(message), data = imageBlocks(message).map((b) => b.data || "");
  let idx = state.optimistic.findIndex((n) => n.__optimisticText === text && sameStringList(n.__optimisticImages, data));
  if (idx === -1) idx = state.optimistic.findIndex((n) => n.__optimisticText === text);
  if (idx === -1) return false;
  const [node] = state.optimistic.splice(idx, 1);
  node?.remove();
  return Boolean(node);
}

const queueText = (v) => typeof v === "string" ? v : (typeof v?.text === "string" ? v.text : "");

function queueSummary(raw) {
  const clip = (t) => t.length > 160 ? t.slice(0, 160) + "…" : t;
  const vis = visiblePromptText(raw).replace(/\s+/g, " ").trim();
  if (vis) return clip(vis);
  const att = parseAttachmentBlock(raw);
  if (att?.files.length) return clip(att.files.map((f) => f.name).join("、"));
  const skill = parseSkillBlock(raw);
  return skill ? clip("Skill：" + skill.name) : "（无文字内容）";
}

function queueItems() {
  return [
    ...state.queued.followUp.map((raw) => ({ raw, kind: "followUp" })),
    ...state.queued.local.map((i) => ({ raw: i.raw, kind: "followUp", pending: i.pending })),
  ];
}

function queueItemHtml(item, idx) {
  const s = escapeHtml(queueSummary(item.raw)), dis = state.queueBusy ? " disabled" : "";
  return `<div class="queue-item is-${item.kind}" role="listitem" data-queue-index="${idx}"><span class="queue-kind">下一轮</span>` +
    `<span class="queue-text" title="${s}">${s}</span><span class="queue-acts">` +
    `<button class="queue-act insert" type="button" data-act="insert-queued" data-queue-index="${idx}" aria-label="插入当前任务" title="插入当前任务：不再等下一轮，直接交给正在运行的任务"${dis}>${ICON("bolt")}插入任务</button>` +
    `<button class="queue-act cancel" type="button" data-act="cancel-queued" data-queue-index="${idx}" aria-label="取消排队" title="取消排队：退回输入框，暂不发送"${dis}>${ICON("x")}取消</button></span></div>`;
}

function syncQueueOffset() {
  const q = el.queueRail && !el.queueRail.hidden ? el.queueRail.offsetHeight + 10 : 0;
  const w = el.ctxWarnBar && !el.ctxWarnBar.hidden ? el.ctxWarnBar.offsetHeight + 10 : 0;
  document.documentElement?.style?.setProperty("--queue-offset", (q + w) + "px");
}

function renderQueue() {
  const items = queueItems();
  state.queue = items.length;
  if (el.queueRail) el.queueRail.hidden = !items.length;
  if (el.queuePill) el.queuePill.hidden = !items.length;
  if (el.queueCount) el.queueCount.textContent = String(items.length);
  if (el.queueList) el.queueList.innerHTML = items.length ? items.map(queueItemHtml).join("") : "";
  syncQueueOffset();
}

function clearQueued() { state.queued.steering = []; state.queued.followUp = []; state.queued.local = []; state.queued.images = []; renderQueue(); }

function addLocalQueued(raw, images) {
  const item = { raw, images: (images || []).slice(), pending: null };
  state.queued.local.push(item);
  if (item.images.length) state.queued.images.push({ raw, images: item.images });
  renderQueue();
  return item;
}

function removeLocalQueued(item) {
  const i = state.queued.local.indexOf(item);
  if (i !== -1) state.queued.local.splice(i, 1);
  if (item?.images?.length) dropQueuedImages(item.raw);
  renderQueue();
}

function removeLocalByRaw(raw) {
  const i = state.queued.local.findIndex((x) => x.raw === raw);
  if (i === -1) return false;
  state.queued.local.splice(i, 1);
  return true;
}
function takeQueuedImages(raw) {
  const i = state.queued.images.findIndex((e) => e.raw === raw);
  return i === -1 ? [] : (state.queued.images.splice(i, 1)[0].images || []);
}
function dropQueuedImages(raw) { const i = state.queued.images.findIndex((e) => e.raw === raw); if (i !== -1) state.queued.images.splice(i, 1); }

function applyQueueUpdate(event) {
  if (state.queueBusy) { state.pendingQueueEvent = event; return; }
  const steering = (Array.isArray(event.steering) ? event.steering : []).map(queueText).filter(Boolean);
  const followUp = (Array.isArray(event.followUp) ? event.followUp : []).map(queueText).filter(Boolean);
  const pending = followUp.slice();
  state.queued.local = state.queued.local.filter((it) => { const idx = pending.indexOf(it.raw); if (idx === -1) return true; pending.splice(idx, 1); return false; });
  state.queued.steering = steering; state.queued.followUp = followUp;
  const present = new Set([...steering, ...followUp, ...state.queued.local.map((it) => it.raw)]);
  state.queued.images = state.queued.images.filter((e) => present.has(e.raw));
  renderQueue();
}

function consumeQueued(raw) {
  if (!raw) return;
  let changed = false;
  for (const k of ["steering", "followUp"]) { const i = state.queued[k].indexOf(raw); if (i !== -1) { state.queued[k].splice(i, 1); changed = true; break; } }
  if (removeLocalByRaw(raw)) changed = true;
  dropQueuedImages(raw);
  if (changed) renderQueue();
}

function removeQueuedOccurrence(queues, raw) {
  for (const k of ["steering", "followUp"]) { const i = queues[k].indexOf(raw); if (i !== -1) { queues[k].splice(i, 1); return true; } }
  return false;
}

function sendQueuedRaw(raw, behavior, images) {
  const body = { key: state.key, message: raw, behavior }, list = images || takeQueuedImages(raw);
  if (state.file) body.file = state.file;
  if (list?.length) body.images = list;
  return api("/api/chat", body);
}

function collectQueuedImages(data, raws) {
  const buckets = new Map();
  for (const raw of raws || []) {
    if (typeof raw !== "string") continue;
    const local = takeQueuedImages(raw), srv = data?.images?.[raw];
    const imgs = local?.length ? local : (srv?.length ? srv : []);
    if (!buckets.has(raw)) buckets.set(raw, []);
    buckets.get(raw).push(imgs);
  }
  return { take: (raw) => { const l = buckets.get(raw); return l?.length ? l.shift() : []; } };
}

function restoreQueuedToComposer(raw, images) {
  const text = visiblePromptText(raw);
  if (text) { const cur = el.input.value; el.input.value = cur.trim() ? cur.replace(/\s+$/, "") + "\n" + text : text; }
  for (const img of images || []) {
    if (!img?.data || state.attachments.some((i) => i.kind !== "file" && i.data === img.data)) continue;
    const mime = img.mimeType || img.mime || "image/png";
    state.attachments.push({ kind: "image", data: img.data, mime, url: `data:${mime};base64,${img.data}`, name: "图片" });
  }
  renderAttachments(); autosize(); updateSendState(); el.input.focus();
}

async function resendQueued(queues, images) {
  const failed = [];
  for (const [behavior, list] of [["steer", queues.steering], ["followUp", queues.followUp]]) {
    for (const raw of list) {
      const imgs = images.take(raw);
      try { await sendQueuedRaw(raw, behavior, imgs); } catch (error) { failed.push({ raw, images: imgs, error }); }
    }
  }
  return failed;
}

async function mutateQueuedItem(item, isInsert) {
  if (!item || !state.key || state.queueBusy) return;
  if (item.pending) { try { await item.pending; } catch { return; } }
  if (!queueItems().some((e) => e.raw === item.raw)) return;
  state.queueBusy = true; state.pendingQueueEvent = null; renderQueue();
  try {
    const res = await api("/api/command", { key: state.key, command: { type: "clear_queue" } });
    if (res?.success === false) throw new Error(res.error || "清空排队失败");
    const data = res?.data || {};
    const queues = { steering: Array.isArray(data.steering) ? data.steering.slice() : [], followUp: Array.isArray(data.followUp) ? data.followUp.slice() : [] };
    const removed = removeQueuedOccurrence(queues, item.raw);
    const images = collectQueuedImages(data, removed ? [item.raw, ...queues.steering, ...queues.followUp] : [...queues.steering, ...queues.followUp]);
    state.queued.steering = queues.steering; state.queued.followUp = queues.followUp;
    removeLocalByRaw(item.raw); renderQueue();
    if (!removed) {
      for (const e of await resendQueued(queues, images)) restoreQueuedToComposer(e.raw, e.images || []);
      return;
    }
    const chosenImages = images.take(item.raw), failed = [];
    if (isInsert) {
      try { await sendQueuedRaw(item.raw, "steer", chosenImages); } catch (error) { failed.push({ raw: item.raw, images: chosenImages, error }); }
    }
    failed.push(...(await resendQueued(queues, images)));
    for (const e of failed) restoreQueuedToComposer(e.raw, e.images || []);
    if (isInsert) {
      if (!failed.some((e) => e.raw === item.raw)) addOptimisticUser(item.raw, chosenImages);
      toast(failed.length ? `插入未全部完成，${failed.length} 条已放回输入框` : "已插入当前任务", failed.length ? "error" : "");
    } else {
      restoreQueuedToComposer(item.raw, chosenImages);
      toast(failed.length ? `取消未全部完成，${failed.length} 条已放回输入框` : "已取消排队，内容已放回输入框", failed.length ? "error" : "");
    }
  } catch (e) { toast((isInsert ? "插入失败：" : "取消排队失败：") + e.message, "error"); }
  finally {
    state.queueBusy = false;
    const pendingEv = state.pendingQueueEvent; state.pendingQueueEvent = null;
    if (pendingEv) applyQueueUpdate(pendingEv); else renderQueue();
  }
}
const insertQueuedItem = (item) => mutateQueuedItem(item, true);
const cancelQueuedItem = (item) => mutateQueuedItem(item, false);

async function sendMessage() {
  if (state.needsWorkspace) return openWorkspacePicker();
  if (state.opening || state.switching) return toast("正在切换会话，请稍后再发送");
  if (!(await ensureLiveSession())) return;
  if (state.pendingEdit) return commitPendingEdit();
  const typedText = el.input.value, text = typedText.trim();
  if (!text && !state.attachments.length) return;
  const startedFromNew = !state.key;
  if (!state.key) { try { if (!await newSession()) return; } catch (e) { return toast("创建会话失败：" + e.message, "error"); } }
  const restoreTyped = () => { if (startedFromNew && !el.input.value && typedText) { el.input.value = typedText; autosize(); updateSendState(); } };
  const pending = state.attachments.slice();
  if (pending.some((i) => i.kind === "file" && i.status !== "ready")) { restoreTyped(); return toast("还有文件正在上传或失败，请处理后再发送", "error"); }
  const images = pending.filter((i) => i.kind !== "file").map((i) => ({ type: "image", data: i.data, mimeType: i.mime }));
  const outgoing = appendAttachmentContext(text, pending.filter((i) => i.kind === "file" && i.storedPath)) || (images.length ? "请看这张图片。" : text);
  const body = { key: state.key, message: outgoing };
  if (state.file) body.file = state.file;
  if (images.length) body.images = images;
  if (state.streaming) body.behavior = "followUp";
  if (requestTooLarge(body)) { restoreTyped(); return toast(requestTooLargeMessage(body), "error"); }

  const sendWorkspace = state.workspace, sendDraft = currentDraftFile();
  const sendKey = state.key, sendEpoch = state.sessionEpoch, prevAtts = state.attachments.slice();
  el.input.value = ""; autosize(); state.attachments = []; renderAttachments(); updateSendState(); closeSlash();
  const imgCopies = images.map((i) => ({ type: "image", data: i.data, mimeType: i.mimeType }));
  const queued = state.streaming ? addLocalQueued(outgoing, imgCopies) : null;
  const optimistic = queued ? null : addOptimisticUser(outgoing, imgCopies);
  try {
    const req = api("/api/chat", body);
    if (queued) queued.pending = req;
    const data = await req;
    clearDraftFor(sendDraft, sendWorkspace);
    if (startedFromNew && sendDraft) clearDraftFor(null, sendWorkspace);
    if (queued && data?.disposition && data.disposition !== "queued" && state.sessionEpoch === sendEpoch) removeLocalQueued(queued);
  } catch (e) {
    if (state.sessionEpoch === sendEpoch && state.key === sendKey) {
      if (queued) removeLocalQueued(queued);
      if (optimistic) removeOptimistic(optimistic);
      el.input.value = typedText; state.attachments = prevAtts; renderAttachments(); autosize(); updateSendState(); saveDraftNow();
      if (startedFromNew && sendDraft) clearDraftFor(null, sendWorkspace);
    }
    toast("发送失败：" + e.message, "error");
  }
}

async function abortRun() {
  if (!state.key || state.stopping) return;
  const targetKey = state.key, epoch = state.sessionEpoch;
  const body = { key: targetKey };
  if (state.file) body.file = state.file;
  state.stopping = true;
  try {
    await api("/api/abort", body);
    if (state.key !== targetKey || state.sessionEpoch !== epoch) return;
    toast("已请求停止"); dispatchTask({ type: "__ui_resolved" });
    const seq = nextSessionsSeq();
    try {
      const snap = await api("/api/session/snapshot", { key: targetKey });
      if (state.key === targetKey && state.sessionEpoch === epoch) applySnapshot(snap, seq);
    } catch { /* ignore */ }
  } catch (e) { toast("停止失败：" + e.message, "error"); }
  finally { state.stopping = false; }
}

function safeAttachImgUrl(raw) {
  const url = String(raw || "").trim();
  return /^data:image\/[a-z0-9.+-]+;base64,[a-z0-9+/=\s]*$/i.test(url) || /^(blob:|https?:\/\/)/i.test(url) ? url : "";
}

function renderAttachments() {
  if (!state.attachments.length) { el.attachRow.hidden = true; el.attachRow.innerHTML = ""; updateSendState(); return; }
  el.attachRow.hidden = false;
  el.attachRow.innerHTML = state.attachments.map((item, idx) => {
    if (item.kind === "file") {
      const status = item.status === "uploading" ? "上传中…" : item.status === "error" ? (item.error || "上传失败") : formatSize(item.size);
      const cls = "attach-thumb attach-file" + (item.status === "error" ? " is-error" : item.status === "uploading" ? " is-uploading" : "");
      return `<div class="${cls}">${ICON("paperclip")}<div class="attach-meta"><span class="attach-name">${escapeHtml(item.name || "文件")}</span><span class="attach-size">${escapeHtml(status)}</span></div><button type="button" data-remove="${idx}">${ICON("x")}</button></div>`;
    }
    return `<div class="attach-thumb"><img src="${escapeHtml(safeAttachImgUrl(item.url))}" alt=""><button type="button" data-remove="${idx}">${ICON("x")}</button></div>`;
  }).join("");
  updateSendState();
}

function addFiles(files) {
  if (state.needsWorkspace) { toast("请先选择工作目录再添加文件", "error"); return openWorkspacePicker(); }
  const list = Array.from(files || []).filter(Boolean);
  if (!list.length) return;
  const room = 6 - state.attachments.length;
  if (room <= 0) return toast("一次最多添加 6 个附件", "error");
  if (list.length > room) toast("一次最多添加 6 个附件，已忽略多出的文件", "error");
  const attachments = state.attachments;
  for (const file of list.slice(0, room)) {
    if (isInlineImageFile(file)) {
      if (file.size > 8 * 1024 * 1024) { toast("图片过大（上限 8MB）：" + file.name, "error"); continue; }
      const slot = { kind: "image", name: file.name || "image", mime: file.type || "image/png", data: "", url: "" };
      state.attachments.push(slot);
      const reader = new FileReader();
      reader.onload = () => {
        if (!attachments.includes(slot)) return;
        const url = String(reader.result || ""), comma = url.indexOf(",");
        slot.data = comma >= 0 ? url.slice(comma + 1) : url; slot.url = url;
        if (state.attachments.includes(slot)) renderAttachments();
      };
      reader.onerror = () => { const i = attachments.indexOf(slot); if (i >= 0) attachments.splice(i, 1); renderAttachments(); };
      reader.readAsDataURL(file);
      continue;
    }
    if (file.size > 20 * 1024 * 1024) { toast("文件过大（上限 20MB）：" + file.name, "error"); continue; }
    const item = { kind: "file", name: file.name || "file", size: file.size, status: "uploading", error: "", storedPath: "", note: "", abort: null };
    state.attachments.push(item); renderAttachments(); uploadWorkspaceFile(file, item);
  }
}

async function uploadWorkspaceFile(file, item) {
  const ctrl = new AbortController();
  item.abort = ctrl;
  try {
    const res = await fetch(scopedUrl("/api/upload"), { method: "POST", headers: { "content-type": "application/octet-stream", "x-filename": encodeURIComponent(file.name || "file") }, body: file, signal: ctrl.signal });
    const data = await res.json().catch(() => ({}));
    if (item.abort !== ctrl) return;
    if (!res.ok) throw new Error(data.error || "上传失败");
    Object.assign(item, { status: "ready", storedPath: data.path, size: data.size ?? file.size, note: data.note || "", name: data.name || item.name });
  } catch (e) {
    if (e.name === "AbortError" || item.abort !== ctrl) return;
    item.status = "error"; item.error = e.message || "上传失败";
    toast(`上传失败：${item.name} — ${item.error}`, "error");
  } finally { if (item.abort === ctrl) item.abort = null; renderAttachments(); }
}

/* ------------------------------------------------------------------ */
/* slash, menus, modals & dialogs                                      */
/* ------------------------------------------------------------------ */

function closeSlash() { state.slash = null; closeMenu(); }

function updateSlash() {
  const m = el.input.value.match(/^\/([^\s]*)$/);
  if (!m) { if (state.slash) closeSlash(); return; }
  const q = m[1].toLowerCase();
  const cmds = state.commands.filter((c) => !c.name.startsWith("builtin:") && c.name !== "easy-pi-webui-tree" && !c.name.startsWith("easy-pi-webui-tree:") && (!q || c.name.toLowerCase().includes(q) || (c.description || "").toLowerCase().includes(q))).slice(0, 9);
  const tpls = (state.templates || []).filter((i) => !q || String(i.title || "").toLowerCase().includes(q) || String(i.prompt || "").toLowerCase().includes(q)).slice(0, 4);
  const menu = [
    ...tpls.map((i) => ({ label: i.title, sub: String(i.prompt || "").slice(0, 60), badge: "常用", onClick: () => applyTemplatePrompt(i.prompt) })),
    ...cmds.map((c) => ({ label: "/" + c.name, sub: c.description || "", badge: c.source === "skill" ? "技能" : c.source === "prompt" ? "模板" : "扩展", onClick: () => { el.input.value = "/" + c.name + " "; autosize(); closeSlash(); el.input.focus(); updateSendState(); } })),
  ].slice(0, 9);
  if (!menu.length) { if (state.slash) closeSlash(); return; }
  openMenu(el.composer, menu, { align: "left", preferUp: true });
  state.slash = { index: 0 };
  state.menu.querySelector(".menu-item")?.classList.add("active");
}

function moveSlash(delta) {
  if (!state.slash) return;
  const btns = [...state.menu.querySelectorAll(".menu-item")];
  if (!btns.length) return;
  state.slash.index = (state.slash.index + delta + btns.length) % btns.length;
  btns.forEach((b, i) => b.classList.toggle("active", i === state.slash.index));
  btns[state.slash.index].scrollIntoView({ block: "nearest" });
}
function chooseSlash() {
  if (!state.slash) return false;
  state.menu.querySelectorAll(".menu-item")[state.slash.index]?.click();
  return true;
}

function closeMenu() {
  if (state.menuAnchor === el.sidebarTools) {
    state.menu.scrollTop = 0;
    setToolPicker(null);
    state.menu.hidden = true;
  } else {
    state.menu?.remove();
  }
  if (state.menuAnchor?.getAttribute("aria-haspopup") === "menu") state.menuAnchor.setAttribute("aria-expanded", "false");
  el.menuLayer.hidden = true; el.menuLayer.onclick = null;
  state.menu = null; state.menuAnchor = null; state.slash = null;
}

function showMenu(anchor, menu) {
  state.menu = menu;
  state.menuAnchor = anchor;
  if (anchor?.getAttribute("aria-haspopup") === "menu") anchor.setAttribute("aria-expanded", "true");
  el.menuLayer.hidden = false;
  menu.hidden = false;
}

function openMenu(anchor, items, options = {}) {
  closeMenu();
  const menu = document.createElement("div");
  menu.className = "menu" + (options.className ? " " + options.className : "");
  if (options.html) menu.innerHTML = options.html;
  if (items.length) {
    const list = menu.querySelector(".menu-list") || menu;
    for (const item of items) {
      if (!item) continue;
      if (item.sep) { const d = document.createElement("div"); d.className = "menu-sep"; list.appendChild(d); continue; }
      if (item.labelOnly) {
        const d = document.createElement("div"); d.className = "menu-label";
        if (item.icon) d.innerHTML = `<span class="mi-ico">${ICON(item.icon)}</span><span class="menu-label-text">${escapeHtml(item.label)}</span>`;
        else d.textContent = item.label;
        list.appendChild(d); continue;
      }
      if (item.info) {
        const d = document.createElement("div"); d.className = "menu-info";
        d.innerHTML = `<span>${escapeHtml(item.info[0])}</span><b>${escapeHtml(item.info[1])}</b>`;
        list.appendChild(d); continue;
      }
      const btn = document.createElement("button");
      btn.type = "button"; btn.className = "menu-item" + (item.active ? " active" : "") + (item.danger ? " danger" : "");
      if (options.radio) {
        btn.setAttribute("role", "menuitemradio");
        btn.setAttribute("aria-checked", String(Boolean(item.active)));
      }
      btn.innerHTML = (item.img ? `<span class="mi-ico">${modelIconHtml(item.img)}</span>` : item.icon ? `<span class="mi-ico">${ICON(item.icon)}</span>` : "") +
        `<span class="grow"><span class="mi-label">${escapeHtml(item.label)}</span>${item.sub ? `<span class="sub">${escapeHtml(item.sub)}</span>` : ""}</span>` +
        (item.badge ? `<span class="badge">${escapeHtml(item.badge)}</span>` : "") +
        (item.active ? `<span class="check">${ICON("check")}</span>` : "");
      btn.addEventListener("click", () => {
        closeMenu();
        if (options.radio) anchor.focus();
        item.onClick?.();
      });
      list.appendChild(btn);
    }
  }
  el.menuLayer.appendChild(menu);
  showMenu(anchor, menu);

  const rect = anchor.getBoundingClientRect();
  if (options.matchAnchorWidth) menu.style.width = Math.round(rect.width) + "px";
  const vv = window.visualViewport, vpL = vv ? vv.offsetLeft : 0, vpT = vv ? vv.offsetTop : 0;
  const vpW = vv ? vv.width : window.innerWidth, vpH = vv ? vv.height : window.innerHeight;
  const rs = typeof getComputedStyle === "function" ? getComputedStyle(document.documentElement) : null;
  const inset = (n) => { const v = rs ? parseFloat(rs.getPropertyValue(n)) : 0; return Number.isFinite(v) ? Math.max(0, v) : 0; };
  const minT = vpT + inset("--sat") + 8, maxB = vpT + vpH - inset("--sab") - 8, availH = Math.max(140, Math.floor(maxB - minT));
  const down = Math.max(0, Math.floor(maxB - (rect.bottom + 6))), up = Math.max(0, Math.floor(rect.top - 6 - minT)), rawH = menu.offsetHeight;
  const preferUp = options.preferUp || (rawH > down && up > down), space = preferUp ? up : down;
  if (rawH > space && space >= 140) menu.style.maxHeight = space + "px";
  else if (rawH > availH) menu.style.maxHeight = availH + "px";
  const w = menu.offsetWidth, h = menu.offsetHeight;
  const sL = inset("--sal"), sR = inset("--sar");
  menu.style.left = Math.round(clamp(options.align === "right" ? rect.right - w : rect.left, vpL + sL + 8, Math.max(vpL + sL + 8, vpL + vpW - w - sR - 8))) + "px";
  menu.style.top = Math.round(clamp(preferUp ? rect.top - h - 6 : rect.bottom + 6, minT, Math.max(minT, maxB - h))) + "px";
  el.menuLayer.onclick = (e) => { if (e.target === el.menuLayer) closeMenu(); };
  return menu;
}

async function openModelMenu(anchor, thinking = false) {
  const options = { align: "left", preferUp: true, className: "model-menu", radio: true };
  // 休眠会话的档位可能来自其他模型，进入二级菜单时再向当前会话确认。
  if (state.dormant && (thinking || !state.models?.length)) {
    const loading = openMenu(anchor, [{ label: thinking ? "正在读取思考强度…" : "正在读取可用模型…", labelOnly: true }], options);
    const ready = await ensureLiveSession();
    if (!el.menuLayer.contains(loading)) return;
    if (!ready) return closeMenu();
  }
  const canThink = state.model?.reasoning;
  const showLevels = thinking && canThink;
  const title = showLevels ? "思考强度" : "选择模型";
  const header = showLevels
    ? `<button type="button" class="menu-item model-menu-back" role="menuitem" aria-label="返回模型列表"><span class="mi-ico">${ICON("right")}</span>思考强度</button>`
    : `<div class="menu-label">${title}</div>`;
  const footer = !showLevels && canThink
    ? `<div class="menu-sep"></div><button type="button" class="menu-item model-menu-next" role="menuitem">
        <span class="grow">思考强度</span><span class="sub">${escapeHtml(thinkingLabel(state.thinkingLevel || "off"))}</span>
        <span class="mi-ico">${ICON("right")}</span></button>`
    : "";
  const levels = state.thinkingLevels?.length ? state.thinkingLevels : ["off"];
  const items = showLevels ? levels.map((level) => ({
    label: thinkingLabel(level), active: state.thinkingLevel === level, onClick: () => selectThink(level),
  })) : (state.models || []).map((m) => ({
    label: m.name || m.id, img: modelIcon(m), icon: "spark",
    sub: `${m.provider ? m.provider + " · " : ""}${m.id} · ${fmtTokens(m.contextWindow)} ctx`,
    active: state.model?.id === m.id && state.model?.provider === m.provider, onClick: () => selectModel(m),
  }));
  if (!items.length) items.push({ label: "没有可用模型", labelOnly: true });
  const menu = openMenu(anchor, items, { ...options, html: header + '<div class="menu-list"></div>' + footer });
  menu.setAttribute("role", "menu");
  menu.setAttribute("aria-label", title);
  const next = menu.querySelector(".model-menu-next"), back = menu.querySelector(".model-menu-back");
  next?.addEventListener("click", () => openModelMenu(anchor, true));
  back?.addEventListener("click", () => openModelMenu(anchor));
  const buttons = [...menu.querySelectorAll(".menu-item")];
  const current = menu.querySelector(".menu-item.active") || menu.querySelector(".menu-list .menu-item") || buttons[0];
  current?.focus();
  menu.addEventListener("keydown", (e) => {
    if (e.key === "Tab" || e.key === "Escape") {
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); }
      closeMenu(); anchor.focus(); return;
    }
    if (e.key === "ArrowLeft" && back) { e.preventDefault(); return back.click(); }
    if (e.key === "ArrowRight" && e.target === next) { e.preventDefault(); return next.click(); }
    if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
    e.preventDefault();
    const step = e.key === "ArrowDown" ? 1 : -1;
    buttons[(buttons.indexOf(e.target) + step + buttons.length) % buttons.length].focus();
  });
}

const MODEL_PREF_KEY = "piwebui.model", THINK_PREF_KEY = "piwebui.thinkingLevel";
const readModelPref = () => { const p = store.json(MODEL_PREF_KEY); return p?.provider && p?.id ? p : null; };
const writeModelPref = (m) => { if (m?.provider && m?.id) store.setJson(MODEL_PREF_KEY, { provider: m.provider, id: m.id }); };

async function refreshModelSettings() {
  const { key, model, sessionEpoch } = state;
  try {
    const snapshot = await api("/api/session/snapshot", { key, modelOnly: true });
    if (state.key !== key || state.model !== model || state.sessionEpoch !== sessionEpoch) return;
    state.thinkingLevels = snapshot.thinkingLevels || ["off"];
    // 切换模型后，pi 可能会把原来的强度调整到新模型支持的档位。
    state.thinkingLevel = snapshot.state?.thinkingLevel || "off";
    state.stats = snapshot.stats || {};
    updateStats();
  } catch { /* 保留上次读取的设置 */ }
}

async function applySavedDefaults() {
  const { key } = state;
  if (!key) return;
  const pref = readModelPref();
  const w = pref && state.models.find((m) => m.provider === pref.provider && m.id === pref.id);
  if (w && !(state.model?.provider === w.provider && state.model?.id === w.id)) {
    try {
      const r = await api("/api/command", { key, command: { type: "set_model", provider: w.provider, modelId: w.id } });
      if (state.key !== key) return;
      if (r.success !== false) { state.model = r.data?.id ? r.data : w; await refreshModelSettings(); }
    } catch { /* keep default */ }
  }
  if (state.key !== key) return;
  const lvl = store.get(THINK_PREF_KEY);
  if (lvl && lvl !== state.thinkingLevel && (state.thinkingLevels || []).includes(lvl)) {
    try {
      const r = await api("/api/command", { key, command: { type: "set_thinking_level", level: lvl } });
      if (state.key === key && r.success !== false) state.thinkingLevel = lvl;
    } catch { /* keep default */ }
  }
  updateChips();
}

async function selectModel(model) {
  if (!state.key || !(await ensureLiveSession())) return;
  const { key } = state;
  try {
    const r = await api("/api/command", { key, command: { type: "set_model", provider: model.provider, modelId: model.id } });
    if (state.key !== key) return;
    if (r.success === false) return toast("切换模型失败：" + (r.error || "pi 拒绝了该模型"), "error");
    state.model = r.data?.id ? r.data : model; writeModelPref(state.model);
    await refreshModelSettings();
    if (state.key !== key) return;
    updateChips();
    toast("已切换到 " + (state.model.name || state.model.id));
  } catch (e) { toast("切换模型失败：" + e.message, "error"); }
}

function openContextMenu(anchor) {
  const stats = state.stats || {}, u = stats.contextUsage || {};
  const pct = u.percent == null ? "—" : Math.round(Number(u.percent)) + "%";
  openMenu(anchor, [
    { label: "会话统计", labelOnly: true },
    { info: ["上下文占用", pct] }, { info: ["已用", `${fmtTokens(u.tokens)} / ${fmtTokens(u.contextWindow)}`] },
    { info: ["用户消息", stats.userMessages || 0] }, { info: ["助手消息", stats.assistantMessages || 0] },
    { info: ["工具调用", stats.toolCalls || 0] }, { sep: true },
    { label: "压缩上下文", icon: "refresh", onClick: () => compactSession() },
  ], { align: "left", preferUp: true });
}

async function selectThink(level) {
  if (!state.key || !(await ensureLiveSession())) return;
  const { key } = state;
  try {
    const r = await api("/api/command", { key, command: { type: "set_thinking_level", level } });
    if (state.key !== key) return;
    if (r.success === false) return toast("切换思考强度失败：" + (r.error || "pi 拒绝了这个级别"), "error");
    state.thinkingLevel = level; store.set(THINK_PREF_KEY, level); updateChips();
  } catch (e) { toast("切换思考强度失败：" + e.message, "error"); }
}

async function copySessionId(key) {
  try { await copyText(String(key || "").replace(/^s:/, "")); toast("会话 ID 已复制"); } catch { toast("复制失败", "error"); }
}

function filenameFromDisposition(h) {
  const v = String(h || ""), star = v.match(/filename\*=UTF-8''([^;]+)/i);
  if (star) try { return decodeURIComponent(star[1]); } catch { /* ignore */ }
  const plain = v.match(/filename="([^"]+)"/i);
  return plain ? plain[1] : "";
}

async function exportSession(file, format) {
  if (!file) return toast("当前没有可导出的会话", "error");
  try {
    const res = await fetch(scopedUrl(`/api/session/export?file=${encodeURIComponent(file)}&format=${encodeURIComponent(format || "md")}`, sessionWorkspace(file)));
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || "HTTP " + res.status);
    const url = URL.createObjectURL(await res.blob());
    const a = document.createElement("a");
    a.href = url; a.download = filenameFromDisposition(res.headers.get("content-disposition")) || (format === "html" ? "会话.html" : "会话.md");
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast(format === "html" ? "已导出网页" : "已导出 Markdown");
  } catch (e) { toast("导出失败：" + e.message, "error"); }
}

function locateSearchHit(hit) {
  const needle = String(hit?.quote || hit?.snippet || "").replace(/[…]/g, "").trim().slice(0, 48);
  if (!needle) return;
  const find = () => {
    for (const n of el.messages.querySelectorAll(".msg")) {
      if (n.textContent?.includes(needle)) { n.classList.add("search-flash"); n.scrollIntoView({ block: "center" }); return true; }
    }
    return false;
  };
  requestAnimationFrame(() => { if (!find()) setTimeout(find, 80); });
}

function bindSessionDrag() {
  const list = el.sessionList;
  let drag, target, change, hold, preview, scrollTimer;
  const begin = (row) => {
    drag = {
      workspace: state.workspace,
      file: row.getAttribute("data-file"),
      groupId: row.getAttribute("data-toggle-group"),
    };
    list.classList.add("moving-session");
  };
  const dropChange = (group) => {
    const data = state.sessionGroups;
    if (!group || !list.contains(group) || drag.workspace !== state.workspace || state.filter.trim() || !data || data.error) return null;
    const id = group.getAttribute("data-drop-group");
    const to = data.groups.findIndex((g) => g.id === id);
    if (to < 0) return null;
    if (drag.file) return data.byFile[drag.file] === id ? null : { action: "move", id, file: drag.file };
    const from = data.groups.findIndex((g) => g.id === drag.groupId);
    if (from < 0 || from === to || id === defaultFolder() || drag.groupId === defaultFolder()) return null;
    // 拖到目标组的位置，向上拖插在它前面，向下拖插在它后面。
    return { action: "reorder", id: drag.groupId, targetId: id, position: from < to ? "after" : "before" };
  };
  const clearTarget = () => {
    target?.classList.remove("drop-target", "drop-before", "drop-after");
    target = change = null;
  };
  const highlight = (node) => {
    const group = node?.closest("[data-drop-group]");
    const next = dropChange(group);
    if (next && group === target && next.position === change.position) return target;
    clearTarget();
    if (!next) return null;
    target = group;
    change = next;
    target.classList.add(next.position ? "drop-" + next.position : "drop-target");
    return target;
  };
  const finish = (drop = false) => {
    if (!drag) return;
    const pending = change;
    clearInterval(scrollTimer);
    preview?.remove();
    clearTarget();
    list.classList.remove("moving-session");
    drag = preview = null;
    renderSessions();
    if (drop && pending) void saveSessionGroup(pending);
  };

  list.addEventListener("dragstart", (e) => {
    const row = e.target.closest('[draggable="true"]');
    if (!row || !e.dataTransfer) return;
    begin(row);
    // 会话路径只留在当前页面，拖到外部时不传出。
    e.dataTransfer.setData("application/x-easy-pi-session", "move");
    e.dataTransfer.effectAllowed = "move";
  });
  list.addEventListener("dragover", (e) => {
    if (!drag || !highlight(e.target)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
  });
  list.addEventListener("dragleave", (e) => {
    if (target && !target.contains(e.relatedTarget)) clearTarget();
  });
  list.addEventListener("drop", (e) => {
    if (!drag) return;
    e.preventDefault();
    highlight(e.target);
    finish(true);
  });
  list.addEventListener("dragend", () => finish());

  // 手机长按后才接管手势，直接滑动仍可滚动列表或收起侧栏。
  const cancelHold = () => {
    if (!hold) return;
    clearTimeout(hold.timer);
    hold.row.draggable = true;
    hold = null;
  };
  const pointAt = ({ clientX: x, clientY: y }) => {
    preview.style.left = clamp(x, 90, window.innerWidth - 90) + "px";
    preview.style.top = (y < 64 ? y + 48 : y - 48) + "px";
    if (!hold.moved) return;
    highlight(document.elementFromPoint(x, y));
    clearInterval(scrollTimer);
    const box = list.getBoundingClientRect();
    if (x < box.left || x > box.right || y < box.top || y > box.bottom) return;
    const step = y < box.top + 36 ? -8 : y > box.bottom - 36 ? 8 : 0;
    if (step) scrollTimer = setInterval(() => {
      list.scrollTop += step;
      highlight(document.elementFromPoint(x, y));
    }, 20);
  };
  const cancel = () => { cancelHold(); finish(); };
  list.addEventListener("touchstart", (e) => {
    cancel();
    if (e.touches.length !== 1) return;
    const row = e.target.closest('[draggable="true"]');
    if (!row) return;
    row.draggable = false;
    const start = e.touches[0];
    hold = { row, start, timer: setTimeout(() => {
      if (!list.contains(row)) return cancelHold();
      begin(row);
      preview = document.createElement("div");
      preview.className = "session-drag-preview";
      preview.textContent = row.querySelector(drag.file ? ".t" : ".group-name").textContent;
      document.body.appendChild(preview);
      pointAt(start);
    }, 360) };
  }, { passive: true });
  list.addEventListener("touchmove", (e) => {
    if (!hold) return;
    if (e.touches.length !== 1) return cancel();
    const t = e.touches[0];
    const moved = Math.hypot(t.clientX - hold.start.clientX, t.clientY - hold.start.clientY) >= 6;
    if (!preview) {
      if (moved) cancelHold();
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    if (moved) hold.moved = true;
    pointAt(t);
  }, { passive: false });
  list.addEventListener("contextmenu", (e) => { if (hold) e.preventDefault(); });
  list.addEventListener("touchend", (e) => {
    const moved = hold?.moved;
    cancelHold();
    if (!preview) return;
    e.preventDefault();
    const t = e.changedTouches[0];
    if (moved) highlight(document.elementFromPoint(t.clientX, t.clientY));
    finish(!!moved);
  }, { passive: false });
  list.addEventListener("touchcancel", cancel);
  window.addEventListener("blur", cancel);
}

async function saveSessionGroup(change, modal) {
  const workspace = state.workspace;
  const submit = modal?.card.querySelector(".btn.primary, .btn.danger");
  if (submit) submit.disabled = true;
  try {
    const { id } = await api("/api/session-groups", { workspace, ...change });
    if (workspace !== state.workspace) return;
    if (modal && el.modalLayer.contains(modal.card)) modal.close();
    if (change.action === "create" || change.action === "move") state.collapsedGroups.delete(id);
    if (change.action === "delete") {
      if (id === defaultFolder()) store.set("piwebui.defaultFolder:" + workspace, "");
      state.collapsedGroups.delete(id);
      state.fullGroups.delete(id);
    }
    saveGroupView();
    await refreshSessions();
    if (workspace !== state.workspace) return;
    if (id && ["create", "move", "reorder"].includes(change.action)) {
      el.sessionList.querySelector(`[data-toggle-group="${cssEscapeAttr(id)}"]`)?.scrollIntoView({ block: "nearest" });
    }
    if (change.action === "reorder") return;
    if (change.file) {
      const s = sessionByFile(change.file);
      const note = s?.archived ? "，取消归档后显示" : s?.pinned ? "，取消置顶后显示" : "";
      toast(id ? "已移至文件夹" + note : "已移出文件夹");
    } else toast({ create: "已新建文件夹", rename: "已重命名文件夹", delete: "已删除文件夹，会话已保留" }[change.action]);
  } catch (e) {
    const error = modal?.card.querySelector(".group-error");
    if (error && el.modalLayer.contains(modal.card)) error.textContent = e.message;
    else toast(e.message, "error");
    if (e.status === 409) void refreshSessions();
  } finally {
    if (submit) submit.disabled = false;
  }
}

function editSessionGroup(group = null, file) {
  const modal = openModal({
    title: group ? "重命名文件夹" : file ? "新建文件夹并移入会话" : "新建文件夹",
    body: `<input class="field" aria-label="文件夹名称" placeholder="文件夹名称" maxlength="40" autocomplete="off" value="${escapeHtml(group?.name || "")}"><div class="group-error" role="alert"></div>`,
    actions: [{ label: "取消" }, { label: group ? "保存" : "创建", kind: "primary", onClick: () => {
      const name = input.value.trim();
      if (!name) { modal.card.querySelector(".group-error").textContent = "请输入文件夹名称"; input.focus(); return false; }
      if (name === group?.name) return;
      void saveSessionGroup(group ? { action: "rename", id: group.id, name } : { action: "create", name, file }, modal);
      return false;
    } }],
  });
  const input = modal.card.querySelector(".field");
  input.focus(); input.select();
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); modal.card.querySelector(".btn.primary").click(); }
  });
}

function openGroupMenu(anchor, id) {
  const group = state.sessionGroups?.groups.find((g) => g.id === id);
  if (!group) return;
  const preferred = defaultFolder();
  const movable = state.sessionGroups.groups.filter((g) => g.id !== preferred);
  const index = movable.indexOf(group);
  const move = (target, position) => saveSessionGroup({ action: "reorder", id, targetId: target.id, position });
  openMenu(anchor, [
    state.workspaceLocked && { label: id === defaultFolder() ? "取消本机默认" : "设为本机默认", icon: "star", onClick: () => {
      const next = id === defaultFolder() ? "" : id;
      store.set("piwebui.defaultFolder:" + state.workspace, next);
      if (next) { state.collapsedGroups.delete(next); saveGroupView(); }
      renderSessions();
      toast(next ? "本机在这个工作区新建的会话将放入「" + group.name + "」" : "已取消本机默认文件夹");
    } },
    { label: "重命名", icon: "edit", onClick: () => editSessionGroup(group) },
    index > 0 && { label: "上移", icon: "arrow-up", onClick: () => move(movable[index - 1], "before") },
    index >= 0 && index < movable.length - 1 && { label: "下移", icon: "arrow-down", onClick: () => move(movable[index + 1], "after") },
    { sep: true },
    { label: "删除文件夹", icon: "trash", danger: true, onClick: () => {
      const modal = openModal({
        title: "删除文件夹",
        body: `<p>删除「${escapeHtml(group.name)}」后，所有会话都会保留。置顶和归档状态不变。</p><div class="group-error" role="alert"></div>`,
        actions: [{ label: "取消" }, { label: "删除文件夹", kind: "danger", onClick: () => {
          void saveSessionGroup({ action: "delete", id }, modal);
          return false;
        } }],
      });
    } },
  ], { align: "right", className: "sidebar-menu" }).querySelector(".menu-item")?.focus();
}

function openMoveMenu(anchor, file) {
  const { groups, byFile } = state.sessionGroups;
  if (!groups.length) return editSessionGroup(null, file);
  const current = byFile[file];
  openMenu(anchor, [
    { label: "移至文件夹", labelOnly: true },
    ...groups.map((g) => ({
      label: g.name, icon: "folder-open", active: g.id === current,
      onClick: () => { if (g.id !== current) void saveSessionGroup({ action: "move", id: g.id, file }); },
    })),
    { sep: true },
    { label: "新建文件夹并移入", icon: "folder-plus", onClick: () => editSessionGroup(null, file) },
    current && { label: "移出文件夹", icon: "x", onClick: () => saveSessionGroup({ action: "move", id: null, file }) },
  ], { align: "left", className: "sidebar-menu group-menu" }).querySelector(".menu-item")?.focus();
}

function openSessionMenu(anchor, file) {
  const s = sessionByFile(file);
  if (!s) return;
  const groups = state.sessionGroups;
  openMenu(anchor, [
    { label: s.pinned ? "取消置顶" : "置顶", icon: "pin", onClick: () => setSessionFlag("/api/pin", { file, pinned: !s.pinned }, s.pinned ? "已取消置顶" : "已置顶") },
    { label: "修改会话名", icon: "edit", onClick: () => renameSession(s) },
    groups && !groups.error && { label: "移至文件夹", icon: "folder-open", sub: groups.groups.find((g) => g.id === groups.byFile[file])?.name, onClick: () => openMoveMenu(anchor, file) },
    { label: s.archived ? "取消归档" : "归档", icon: "archive", onClick: () => setSessionFlag("/api/archive", { file, archived: !s.archived }, s.archived ? "已取消归档" : "已归档") },
    { sep: true },
    { label: "复制会话 ID", icon: "copy", onClick: () => copySessionId("s:" + s.id) },
    { label: "导出为 Markdown", icon: "file", onClick: () => exportSession(file, "md") },
    { label: "导出为网页（可离线打开）", icon: "file", onClick: () => exportSession(file, "html") },
    { sep: true },
    { label: "删除", icon: "trash", danger: true, onClick: () => deleteSession(file) },
  ], { align: "left", className: "sidebar-menu" });
}

async function setSessionFlag(endpoint, body, msg) {
  if (!body.file) return;
  try {
    await api(endpoint, body, { workspace: sessionWorkspace(body.file) });
    const hit = state.search.results?.find((item) => item.file === body.file);
    if (hit) {
      Object.assign(hit, body);
      if (body.archived) hit.pinned = false;
      if (body.pinned) hit.archived = false;
    }
    toast(msg);
    await refreshSessions();
    return true;
  } catch (e) { toast("操作失败：" + e.message, "error"); return false; }
}

function deleteSession(file) {
  const s = sessionByFile(file);
  openModal({
    title: "删除会话",
    body: `<p>「${escapeHtml(s ? s.name || s.title : "这个会话")}」的会话文件会被永久删除，无法恢复。</p>`,
    actions: [
      { label: "取消" },
      { label: "删除", kind: "danger", onClick: async () => {
        try {
          await api("/api/session/delete", { file }, { workspace: sessionWorkspace(file) });
          if (state.search.results) state.search.results = state.search.results.filter((item) => item.file !== file);
          toast("会话已删除");
          if (state.file === file) await newSession();
          else await refreshSessions();
        } catch (e) { toast("删除失败：" + e.message, "error"); }
      } },
    ],
  });
}

/* ------------------------------------------------------------------ */
/* inline reply videos                                                 */
/* ------------------------------------------------------------------ */

const REPLY_VIDEO_LIMIT = 6;
const REPLY_VIDEO_CANDIDATE_LIMIT = 16;
const VIDEO_META_CACHE_TTL_MS = 5000;
const videoMetaCache = new Map();
const videoMetaInFlight = new Map();

function extractAssistantVideoPaths(msgNode) {
  const out = [], seen = new Set();
  const add = (raw) => {
    const p = String(raw || "").trim();
    if (!p || seen.has(p) || !isVideoFilePath(p)) return;
    seen.add(p);
    out.push(p);
  };
  for (const md of msgNode.querySelectorAll(".markdown:not(.is-streaming)")) {
    for (const a of md.querySelectorAll("a.ws-file[data-ws-file]")) {
      const p = a.getAttribute("data-ws-file") || "";
      if (isVideoFilePath(p)) add(p);
    }
    for (const code of md.querySelectorAll("code")) {
      if (code.closest("pre") || code.closest("a")) continue;
      let t = String(code.textContent || "").trim();
      if (!t || /[\r\n]/.test(t)) continue;
      if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) t = t.slice(1, -1).trim();
      if (!t || /^(?:https?:|mailto:|data:|javascript:|vbscript:|blob:)/i.test(t)) continue;
      if (/^\/?(?:api|js|icons)(?:\/|$)/i.test(t)) continue;
      let filePath = t;
      if (/^(?:file|sandbox):/i.test(t)) {
        filePath = resolveMarkdownFileHref(t);
        if (!filePath) continue;
      }
      if (!isVideoFilePath(filePath)) continue;
      if (!/[\\/]/.test(filePath) && /\s/.test(filePath)) continue;
      add(filePath);
    }
    const walker = document.createTreeWalker(md, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node.parentElement?.closest("pre, code, a, script, style, .reply-videos")) continue;
      const text = node.nodeValue || "";
      if (!text) continue;
      const re = /[^\s"'`<>()\[\]{}（）【】「」『』《》“”‘’，。；：、！？,]+\.(?:mp4|webm|mov|m4v|ogv)(?![A-Za-z0-9_])/gi;
      for (let m; (m = re.exec(text));) {
        const raw = m[0], before = text.slice(0, m.index);
        if (/^https?:\/\//i.test(raw) || /https?:\/\/\S*$/i.test(before)) continue;
        if (/(?:^|\/)api(?:\/|$)/i.test(raw)) continue;
        if (!/[\\/]/.test(raw) && /:/.test(raw)) continue;
        if (/^(?:file|sandbox):/i.test(raw)) {
          const decoded = resolveMarkdownFileHref(raw);
          if (decoded) add(decoded);
          continue;
        }
        add(raw);
        if (!/^(?:\/|\.\/|\.\.\/|[A-Za-z]:[\\/])/.test(raw)) {
          const colon = raw.indexOf(":");
          if (colon > 0 && !/^[A-Za-z]:$/.test(raw.slice(0, colon + 1))) add(raw.slice(colon + 1));
          let idx = -1;
          for (const mark of ["../", "./", "/"]) {
            const i = raw.indexOf(mark);
            if (i > 0 && (idx < 0 || i < idx)) idx = i;
          }
          if (idx > 0) add(raw.slice(idx));
        }
      }
    }
  }
  return out.slice(0, REPLY_VIDEO_CANDIDATE_LIMIT);
}

function fetchVideoMeta(path) {
  const key = `${state.workspace || ""}\0${path}`;
  const now = Date.now();
  const cached = videoMetaCache.get(key);
  if (cached && now - cached.at < VIDEO_META_CACHE_TTL_MS) return cached.promise;
  if (videoMetaInFlight.has(key)) return videoMetaInFlight.get(key);
  const promise = (async () => {
    try {
      const res = await fetch(fileApiUrl(path, "meta"));
      const data = await res.json().catch(() => ({}));
      if (res.ok && data?.preview === "video") return { ok: true, meta: data };
      return { ok: false };
    } catch {
      return { ok: false };
    }
  })();
  videoMetaInFlight.set(key, promise);
  promise.finally(() => { if (videoMetaInFlight.get(key) === promise) videoMetaInFlight.delete(key); });
  videoMetaCache.set(key, { at: now, promise });
  if (videoMetaCache.size > 200) videoMetaCache.delete(videoMetaCache.keys().next().value);
  return promise;
}

function buildReplyVideoCard(path, meta) {
  const target = String(meta?.path || path || "");
  const name = String(meta?.name || basename(target) || target);
  const sizeText = meta?.size != null ? formatSize(meta.size) : "";
  return `<div class="reply-video-card" data-video-path="${escapeHtml(target)}">` +
    `<div class="reply-video-head">` +
      `<div class="reply-video-title"><span class="reply-video-name" title="${escapeHtml(target)}">${escapeHtml(name)}</span>${sizeText ? `<span class="reply-video-size">${escapeHtml(sizeText)}</span>` : ""}</div>` +
      `<div class="reply-video-actions">` +
        `<button type="button" class="reply-video-btn" data-video-expand data-ws-file="${escapeHtml(target)}" title="放大播放">${ICON("expand")}放大</button>` +
        `<a class="reply-video-btn" href="${escapeHtml(fileApiUrl(target, "download"))}" download="${escapeHtml(name)}">${ICON("download")}下载</a>` +
      `</div>` +
    `</div>` +
    `<div class="reply-video-stage">` +
      `<button type="button" class="reply-video-poster" data-video-play aria-label="点击加载并播放 ${escapeHtml(name)}">` +
        `<img class="reply-video-poster-img" src="${escapeHtml(videoPosterUrl(target, meta))}" alt="${escapeHtml(name)}" decoding="async">` +
        `<span class="reply-video-poster-overlay">` +
          `<span class="reply-video-play-circle">${ICON("play")}</span>` +
          `<span class="reply-video-poster-hint">点击加载并播放</span>` +
        `</span>` +
      `</button>` +
    `</div>` +
  `</div>`;
}

function mountInlineVideo(btn) {
  const card = btn.closest(".reply-video-card");
  const stage = card?.querySelector(".reply-video-stage");
  const path = card?.getAttribute("data-video-path") || "";
  if (!stage || !path) return;
  stage.innerHTML = `<video class="reply-video-el" controls autoplay playsinline preload="metadata" src="${escapeHtml(fileApiUrl(path, "preview"))}"></video>`;
  const video = stage.querySelector("video");
  if (!video) return;
  video.addEventListener("error", () => {
    stage.innerHTML = '<p class="reply-video-err">当前浏览器无法直接解码此格式，请点击右上角「下载」用本机播放器观看。</p>';
  });
  try { const p = video.play(); if (p?.catch) p.catch(() => {}); } catch { /* ignore */ }
}

async function hydrateAssistantVideos(msgNode) {
  if (!msgNode?.classList?.contains("assistant")) return;
  if (msgNode.querySelector(".markdown.is-streaming")) return;
  for (const link of msgNode.querySelectorAll("a.ws-file[data-ws-file]")) {
    link.href = fileApiUrl(link.getAttribute("data-ws-file"), "download");
  }
  const paths = extractAssistantVideoPaths(msgNode);
  const sig = paths.join("\0");
  if (msgNode.__videoSig === sig) return;
  msgNode.__videoSig = sig;
  const seq = (msgNode.__videoSeq = (msgNode.__videoSeq || 0) + 1);
  const getBody = () => directChildByClass(msgNode, "body");
  if (!paths.length) {
    const emptyBody = getBody();
    const emptyBox = emptyBody && directChildByClass(emptyBody, "reply-videos");
    if (emptyBox) emptyBox.remove();
    return;
  }
  const results = await Promise.all(paths.map((p) => fetchVideoMeta(p)));
  if (!msgNode.isConnected || msgNode.__videoSeq !== seq) return;
  const valid = [], seen = new Set();
  for (const r of results) {
    if (!r?.ok) continue;
    const p = r.meta?.path || "";
    if (!p || seen.has(p)) continue;
    seen.add(p);
    valid.push({ path: p, meta: r.meta });
  }
  if (valid.length > REPLY_VIDEO_LIMIT) valid.length = REPLY_VIDEO_LIMIT;
  const body = getBody();
  if (!body) return;
  if (!valid.length) {
    const emptyBox = directChildByClass(body, "reply-videos");
    if (emptyBox) emptyBox.remove();
    return;
  }
  const pathsSig = valid.map((v) => `${v.path}\t${v.meta?.mtimeMs || 0}\t${v.meta?.size || 0}`).join("\0");
  let box = directChildByClass(body, "reply-videos");
  if (box && box.__renderedPaths === pathsSig) return;
  const wasNear = scrollNearBottom();
  if (!box) {
    box = document.createElement("div");
    box.className = "reply-videos";
  }
  box.__renderedPaths = pathsSig;
  box.innerHTML = valid.map((v) => buildReplyVideoCard(v.path, v.meta)).join("");
  for (const img of box.querySelectorAll(".reply-video-poster-img")) {
    const markLoaded = () => img.closest(".reply-video-poster")?.classList.add("has-poster");
    const markError = () => img.remove();
    img.addEventListener("load", markLoaded);
    img.addEventListener("error", markError);
    if (img.complete) {
      if (img.naturalWidth > 0) markLoaded();
      else markError();
    }
  }
  const foot = directChildByClass(body, "msg-foot");
  if (foot) body.insertBefore(box, foot);
  else body.appendChild(box);
  if (wasNear) scrollBottom(true);
}

async function openWorkspaceFile(path) {
  if (!path) return;
  const epoch = state.sessionEpoch;
  let meta, modalVideo = null;
  try {
    const res = await fetch(fileApiUrl(path, "meta"));
    meta = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(meta.error || "无法打开文件");
  } catch (e) { return toast("打不开这个文件：" + e.message, "error"); }
  if (epoch !== state.sessionEpoch) return;
  const dlHref = fileApiUrl(path, "download"), isWeb = /\.(html?|svg)$/i.test(meta.name || basename(path));
  let body = meta.note && !isWeb ? `<p class="file-preview-note">${escapeHtml(meta.note)}</p>` : "", webText = null;
  if (meta.preview === "image") {
    body += `<img src="${escapeHtml(fileApiUrl(path, "preview"))}" alt="${escapeHtml(meta.name || "")}">`;
  } else if (meta.preview === "video") {
    body += `<div class="file-preview-video-wrap"><video class="file-preview-video" controls playsinline preload="metadata" poster="${escapeHtml(videoPosterUrl(path, meta))}" src="${escapeHtml(fileApiUrl(path, "preview"))}"></video></div><p class="file-preview-note file-preview-video-error" hidden>当前浏览器无法解码该视频格式（常见于 ProRes 或部分 HEVC / WebM），请点击下方「下载」用本机播放器观看。</p>`;
  } else if (meta.preview === "text") {
    try {
      const res = await fetch(fileApiUrl(path, "preview")), d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error || "预览失败");
      if (d.note && d.note !== meta.note) body += `<p class="file-preview-note">${escapeHtml(d.note)}</p>`;
      if (d.preview === "text") {
        if (isWeb) {
          webText = d.text || "";
          body += '<p class="file-preview-note">沙箱预览：页面里的脚本被隔离，读不到本界面的数据。</p><div class="file-preview-tabs"><button type="button" class="btn primary" data-view="page">网页预览</button><button type="button" class="btn" data-view="source">源码</button></div><div class="file-preview-page"></div><div class="file-preview-source" hidden></div>';
        } else body += `<pre>${escapeHtml(d.text || "")}</pre>`;
      } else if (d.note) body += `<p class="file-preview-note">${escapeHtml(d.note)}</p>`;
    } catch (e) { return toast("预览失败：" + e.message, "error"); }
  } else if (!meta.note) body += '<p class="file-preview-note">此格式不在本界面预览，请下载后用本机应用打开。</p>';

  if (epoch !== state.sessionEpoch) return;
  const handle = openModal({
    title: (meta.name || basename(path)) + (meta.size != null ? " · " + formatSize(meta.size) : ""),
    body: `<div class="file-preview">${body}</div>`,
    actions: [
      { label: "下载", kind: "primary", onClick: () => { const a = document.createElement("a"); a.href = dlHref; a.download = meta.name || ""; document.body.appendChild(a); a.click(); a.remove(); return false; } },
      { label: "关闭" },
    ],
    onClose: () => {
      if (!modalVideo) return;
      try { modalVideo.pause(); modalVideo.removeAttribute("src"); modalVideo.load(); } catch { /* ignore */ }
      modalVideo = null;
    },
  });
  if (meta.preview === "video") {
    handle.card.classList.add("modal-wide");
    modalVideo = handle.card.querySelector(".file-preview-video");
    modalVideo?.addEventListener("error", () => {
      const err = handle.card.querySelector(".file-preview-video-error");
      if (err) err.hidden = false;
    });
  }
  if (webText !== null) {
    handle.card.classList.add("modal-wide");
    const pageBox = handle.card.querySelector(".file-preview-page"), srcBox = handle.card.querySelector(".file-preview-source");
    const iframe = document.createElement("iframe");
    iframe.className = "file-preview-frame"; iframe.setAttribute("sandbox", "allow-scripts"); iframe.srcdoc = webText;
    pageBox.appendChild(iframe); srcBox.innerHTML = `<pre>${escapeHtml(webText)}</pre>`;
    const btns = handle.card.querySelectorAll(".file-preview-tabs [data-view]");
    for (const b of btns) b.addEventListener("click", () => {
      const v = b.getAttribute("data-view");
      pageBox.hidden = v !== "page"; srcBox.hidden = v !== "source";
      for (const x of btns) x.classList.toggle("primary", x.getAttribute("data-view") === v);
    });
  }
}

function openModal(options) {
  el.modalLayer.hidden = false; el.modalLayer.innerHTML = "";
  const locked = Boolean(options.locked), card = document.createElement("div");
  card.className = "modal" + (options.className ? " " + options.className : "");
  card.innerHTML = `<div class="modal-head"><h3>${escapeHtml(options.title || "")}</h3>${locked ? "" : `<button class="icon-btn" type="button" data-close>${ICON("x")}</button>`}</div><div class="modal-body">${options.body || ""}</div><div class="modal-foot"></div>`;
  const close = () => { el.modalLayer.hidden = true; el.modalLayer.innerHTML = ""; el.modalLayer.onclick = null; options.onClose?.(); };
  const foot = card.querySelector(".modal-foot");
  for (const act of options.actions || []) {
    const b = document.createElement("button"); b.type = "button"; b.className = "btn " + (act.kind || ""); b.textContent = act.label;
    b.addEventListener("click", () => { if (act.onClick?.(card) !== false) close(); });
    foot.appendChild(b);
  }
  el.modalLayer.appendChild(card);
  el.modalLayer.onclick = locked ? null : (e) => { if (e.target === el.modalLayer) close(); };
  card.querySelector("[data-close]")?.addEventListener("click", close);
  return { card, close };
}

function closeEventStreams() {
  if (state.es) { state.es.close(); state.es = null; }
  if (state.statusEs) { state.statusEs.close(); state.statusEs = null; }
  if (state.streamGraceTimer) { clearTimeout(state.streamGraceTimer); state.streamGraceTimer = 0; }
  if (state.streamRetryTimer) { clearTimeout(state.streamRetryTimer); state.streamRetryTimer = 0; }
  if (state.statusRetryTimer) { clearTimeout(state.statusRetryTimer); state.statusRetryTimer = 0; }
  state.streamNeedsResume = false;
  state.statusNeedsResume = false;
  state.streamRetryCount = 0;
  state.statusRetryCount = 0;
}

function openAuthModal({ onAuthenticated, disabled = false, team = state.workspaceLocked } = {}) {
  if (state.authModalOpen) return;
  clearTaskBanners();
  closeMenu();
  state.authModalOpen = true;
  let submitting = false;
  const passwordLabel = team ? "团队密码" : "访问密码";
  if (team) document.title = "团队空间 · Easy Pi";
  const hint = disabled
    ? "管理员已暂停团队登录，请联系管理员。"
    : team ? "请输入管理员提供的团队密码，进入团队空间。" : "此服务已启用访问密码保护，请输入密码后继续。";
  const modal = openModal({
    title: team ? "团队登录" : "输入访问密码", className: "modal-auth", locked: true,
    body: `<p class="auth-hint">${hint}</p><input class="field" id="authPasswordInput" type="password" autocomplete="current-password" placeholder="${passwordLabel}"><div class="auth-error" id="authError" hidden></div>`,
    actions: [{ label: "登录", kind: "primary", onClick: () => { void submit(); return false; } }],
    onClose: () => { state.authModalOpen = false; },
  });
  const input = modal.card.querySelector("#authPasswordInput"), errBox = modal.card.querySelector("#authError"), btn = modal.card.querySelector(".btn.primary");
  async function submit() {
    if (submitting) return;
    if (!input.value) { errBox.textContent = "请输入" + passwordLabel; errBox.hidden = false; input.focus(); return; }
    submitting = true; errBox.hidden = true; btn.disabled = true; btn.textContent = "登录中…";
    try {
      await api("/api/auth/login", { password: input.value }, { skipAuthPrompt: true });
      modal.close(); onAuthenticated?.();
    } catch (e) { errBox.textContent = e.message || "登录失败"; errBox.hidden = false; input.focus(); input.select(); }
    finally { submitting = false; if (document.body.contains(btn)) { btn.disabled = false; btn.textContent = "登录"; } }
  }
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); void submit(); } });
  input.focus();
}

async function regenerateTitle() {
  const { key, file, workspace } = state;
  if (!key || state.regeneratingTitles.has(key)) return;
  state.regeneratingTitles.add(key);
  updateHeader();
  try {
    const { name } = await api("/api/session/regenerate-title", { key });
    if (state.workspace !== workspace) return;
    const value = rememberSessionName(file, name);
    if (state.key === key) {
      state.sessionName = value;
      toast("已重新生成标题");
    }
    renderSessions();
    refreshSessions();
  } catch (e) {
    if (state.key === key) toast("重新生成标题失败：" + e.message, "error");
  } finally {
    state.regeneratingTitles.delete(key);
    if (state.key === key) updateHeader();
  }
}

function renameSession(session) {
  const current = !session || "s:" + session.id === state.key;
  const key = current ? state.key : "s:" + session.id;
  const initial = current ? (state.sessionName || sessionTitle()) : (session.name || session.title || "");
  const modal = openModal({
    title: "修改会话名", body: `<input class="field" id="renameInput" value="${escapeHtml(initial)}">`,
    actions: [{ label: "取消" }, { label: "保存", kind: "primary", onClick: (c) => saveName(c.querySelector("#renameInput").value.trim(), key, current) }],
  });
  const input = modal.card.querySelector("#renameInput");
  if (input) {
    input.focus(); input.select();
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); const v = input.value.trim(); modal.close(); saveName(v, key, current); } });
  }
}

async function saveName(name, key, current) {
  if (!key) return;
  if (!name) return toast("名字不能为空", "error");
  const wasCurrent = Boolean(current) && state.key === key, file = wasCurrent ? state.file : sessionFileForKey(key);
  if (wasCurrent && state.dormant && !(await ensureLiveSession())) return;
  try {
    await api("/api/rename", { key, name }, { workspace: sessionWorkspace(file) });
    const value = rememberSessionName(file, name);
    if (wasCurrent && state.key === key) { state.sessionName = value; updateHeader(); }
    renderSessions(); refreshSessions(); toast("已重命名");
  } catch (e) {
    const m = String(e?.message || "");
    toast(m.includes("unknown session") ? "这个会话已不在运行，打开它之后才能改名" : "重命名失败：" + m, "error");
  }
}

async function compactSession() {
  if (!state.key || !(await ensureLiveSession())) return;
  toast("正在压缩上下文…");
  try {
    const r = await api("/api/command", { key: state.key, command: { type: "compact" } });
    if (r.success === false) return toast("压缩失败：" + (r.error || "未知错误"), "error");
    toast("上下文已压缩"); refreshStats();
  } catch (e) { toast("压缩失败：" + e.message, "error"); }
}

function handleUiRequest(req) {
  if (!req?.method) return;
  if (req.method === "notify") return toast(req.message || "", req.notifyType === "error" ? "error" : "");
  if (req.method === "setTitle") { document.title = req.title || "Easy-Pi WebUI"; return; }
  if (req.method === "set_editor_text") { el.input.value = req.text || ""; autosize(); updateSendState(); return; }
  if (req.method === "setStatus") { if (req.statusText && state.task.connection === "open") setStatus(req.statusText); return; }
  if (["confirm", "select", "input", "editor"].includes(req.method)) showUiDialog(req);
}

const respondUi = (id, payload) => { if (state.key) api("/api/ui", { key: state.key, id, payload }).catch((e) => toast("响应失败：" + e.message, "error")); };

function showUiDialog(req) {
  const id = req.id;
  let dialog = null, responded = false, timer = 0;
  const send = (payload) => {
    if (responded) return;
    responded = true; if (timer) clearTimeout(timer);
    dispatchTask({ type: "__ui_resolved", id, cancelled: Boolean(payload?.cancelled) });
    respondUi(id, payload); updateWorking();
  };
  const finish = (payload) => { send(payload); dialog?.close(); };
  const dismiss = () => send({ cancelled: true });
  if (req.timeout) timer = setTimeout(() => dialog?.close(), req.timeout + 300);

  if (req.method === "confirm") {
    dialog = openModal({ title: req.title || "确认", body: `<p>${escapeHtml(req.message || "")}</p>`, actions: [{ label: "拒绝", onClick: () => finish({ confirmed: false }) }, { label: "允许", kind: "primary", onClick: () => finish({ confirmed: true }) }], onClose: dismiss });
  } else if (req.method === "select") {
    dialog = openModal({ title: req.title || "请选择", body: '<div class="options"></div>', actions: [{ label: "取消", onClick: () => finish({ cancelled: true }) }], onClose: dismiss });
    const box = dialog.card.querySelector(".options");
    for (const opt of Array.isArray(req.options) ? req.options : []) {
      const b = document.createElement("button"); b.type = "button"; b.textContent = opt;
      b.addEventListener("click", () => finish({ value: opt })); box.appendChild(b);
    }
  } else if (req.method === "input" || req.method === "editor") {
    const isEd = req.method === "editor";
    dialog = openModal({
      title: req.title || (isEd ? "编辑" : "输入"),
      body: isEd ? '<textarea class="field" id="uiEditor"></textarea>' : `<input class="field" id="uiInput" placeholder="${escapeHtml(req.placeholder || "")}">`,
      actions: [{ label: "取消", onClick: () => finish({ cancelled: true }) }, { label: isEd ? "保存" : "确定", kind: "primary", onClick: (c) => finish({ value: c.querySelector(isEd ? "#uiEditor" : "#uiInput").value }) }],
      onClose: dismiss,
    });
    const field = dialog.card.querySelector(isEd ? "#uiEditor" : "#uiInput");
    if (isEd) field.value = req.prefill || "";
    else field.addEventListener("keydown", (e) => { if (e.key === "Enter") finish({ value: field.value }); });
    field.focus();
  }
}

/* ------------------------------------------------------------------ */
/* theme, skin, settings, sidebar, templates                           */
/* ------------------------------------------------------------------ */

const systemTheme = window.matchMedia("(prefers-color-scheme: dark)");
const THEMES = [
  { id: "system", label: "跟随系统", icon: "monitor" },
  { id: "light", label: "浅色", icon: "sun" },
  { id: "dark", label: "深色", icon: "moon" },
];
const themePreference = (m) => (m === "light" || m === "system" ? m : "dark");
const resolvedTheme = (m) => (m === "system" ? (systemTheme.matches ? "dark" : "light") : m === "light" ? "light" : "dark");

const SKINS = [
  { id: "codex", label: "简约灰阶", light: "#ffffff", dark: "#181818" },
  { id: "classic", label: "单色反差", light: "#ffffff", dark: "#000000" },
  { id: "paper", label: "赭红纸本", light: "#f3efe6", dark: "#191410" },
  { id: "cyber", label: "赛博终端", light: "#f8f9fc", dark: "#090a12" },
  { id: "sea-salt", label: "蓝调海盐", light: "#e6eef2", dark: "#0e171c" },
  { id: "aurora", label: "极光玻璃", light: "#eef4fb", dark: "#07101f" },
  { id: "mint", label: "薄荷陶瓷", light: "#eef3ee", dark: "#0f1713" },
];
const SKIN_ALIASES = { "mint-clay": "mint" };
const DEFAULT_SKIN_ID = "codex";
const resolveSkinId = (id) => { const r = SKIN_ALIASES[id] || id; return SKINS.some((s) => s.id === r) ? r : DEFAULT_SKIN_ID; };
const currentSkin = () => resolveSkinId(store.get("piwebui.skin"));

function syncThemeColor() {
  const meta = document.querySelector('meta[name="theme-color"]');
  if (!meta) return;
  const theme = document.documentElement.dataset.theme === "light" ? "light" : "dark";
  const skin = SKINS.find((s) => s.id === resolveSkinId(document.documentElement.dataset.skin || currentSkin())) || SKINS.find((s) => s.id === DEFAULT_SKIN_ID);
  meta.setAttribute("content", theme === "light" ? skin.light : skin.dark);
}

function applyTheme(mode) {
  const next = themePreference(mode);
  document.documentElement.dataset.theme = resolvedTheme(next);
  document.documentElement.dataset.mode = next;
  store.set("piwebui.theme", next);
  settingsMenu?.theme.select(next);
  syncThemeColor();
}

function applySkin(id) {
  const skin = resolveSkinId(id);
  document.documentElement.dataset.skin = skin;
  store.set("piwebui.skin", skin);
  settingsMenu?.skin.select(skin);
  syncThemeColor();
}

function openArchiveModal() {
  const modal = openModal({
    title: "已归档", className: "archive-modal",
    body: '<div class="archive-list"></div>', actions: [{ label: "关闭" }],
  });
  const list = modal.card.querySelector(".archive-list");
  function paint() {
    list.innerHTML = state.sessions.filter((s) => s.archived).map((s) => {
      const file = escapeHtml(s.file), label = escapeHtml(s.name || s.title || "未命名会话");
      return `<div class="archive-row"><button class="archive-open" type="button" data-archive-open="${file}" title="${label}"><b>${label}</b>${workspaceCaption(s.cwd)}</button>` +
        `<span class="archive-time">${escapeHtml(relativeTime(s.updatedAt))}</span><button class="tpl-op" type="button" data-archive-restore="${file}" aria-label="取消归档 · ${label}">取消归档</button></div>`;
    }).join("") || '<p class="tpl-empty">还没有归档的会话</p>';
  }
  paint();
  list.addEventListener("click", async (event) => {
    const open = event.target.closest("[data-archive-open]");
    if (open) {
      modal.close();
      try {
        await openSession(open.getAttribute("data-archive-open"));
        if (useSidebarDrawer()) closeMobileSidebar();
      } catch (e) { toast("打开会话失败：" + e.message, "error"); }
      return;
    }
    const restore = event.target.closest("[data-archive-restore]");
    if (!restore) return;
    restore.disabled = true;
    const file = restore.getAttribute("data-archive-restore");
    if (await setSessionFlag("/api/archive", { file, archived: false }, "已取消归档")) paint();
    restore.disabled = false;
  });
}

let openTool = null, toolTimer = 0;

function setToolPicker(next) {
  clearTimeout(toolTimer);
  if (openTool === next) return;
  const previous = openTool;
  openTool = next;
  for (const tool of [previous, next]) {
    if (!tool) continue;
    const expanded = tool === next;
    tool.panel.hidden = !expanded;
    tool.trigger.setAttribute("aria-expanded", String(expanded));
    if (tool.panel === el.notificationOptions) {
      if (expanded) el.notifyStatus.textContent = "";
      syncTaskNotifySettings();
    }
  }
}

function closeToolPicker() {
  const trigger = openTool.trigger;
  setToolPicker(null);
  trigger.focus();
}

function bindToolPicker(picker, trigger, panel) {
  const tool = { trigger, panel };
  const inline = () => typeof getComputedStyle === "function" && getComputedStyle(panel).position === "static";
  const enter = () => {
    setToolPicker(tool);
    (panel.querySelector(".active") || panel.querySelector("input") || panel.querySelector("button"))?.focus();
  };
  picker.addEventListener("pointerenter", (e) => {
    if (e.pointerType !== "mouse" || inline()) return;
    clearTimeout(toolTimer);
    // 鼠标斜着移向子菜单时，允许短暂经过相邻选项。
    if (openTool && openTool !== tool) toolTimer = setTimeout(() => setToolPicker(tool), 150);
    else setToolPicker(tool);
  });
  picker.addEventListener("pointerleave", (e) => {
    if (e.pointerType !== "mouse" || inline()) return;
    clearTimeout(toolTimer);
    if (!panel.querySelector(":focus-visible")) toolTimer = setTimeout(() => setToolPicker(null), 180);
  });
  trigger.addEventListener("click", (e) => {
    if (e.detail === 0) return enter();
    setToolPicker(openTool === tool && (inline() || e.pointerType === "touch") ? null : tool);
  });
  picker.addEventListener("keydown", (e) => {
    if (e.key === "ArrowRight" && e.target === trigger) { e.preventDefault(); enter(); }
    if (e.key === "ArrowLeft" && openTool === tool) { e.preventDefault(); closeToolPicker(); }
  });
  picker.addEventListener("focusout", (e) => {
    if (!inline() && openTool === tool && e.relatedTarget && !picker.contains(e.relatedTarget)) setToolPicker(null);
  });
}

function appearancePicker(id, label, options, apply) {
  const picker = document.createElement("div");
  picker.className = "tool-picker";
  const trigger = document.createElement("button");
  trigger.type = "button"; trigger.className = "menu-item";
  trigger.setAttribute("aria-controls", id);
  trigger.setAttribute("aria-expanded", "false");
  trigger.setAttribute("aria-haspopup", "menu");
  trigger.innerHTML = `<span class="mi-ico"></span><span class="grow">${label}</span>` +
    '<span class="tool-value"></span><svg class="tool-caret" aria-hidden="true"><use href="#i-right"/></svg>';
  const panel = document.createElement("div");
  panel.id = id; panel.className = "menu tool-options"; panel.hidden = true;
  panel.setAttribute("role", "menu"); panel.setAttribute("aria-label", label);
  const buttons = options.map((option) => {
    const button = document.createElement("button");
    button.type = "button"; button.className = "menu-item";
    button.setAttribute("role", "menuitemradio");
    button.innerHTML = `<span class="grow">${option.label}</span><span class="check">${ICON("check")}</span>`;
    button.addEventListener("click", () => { closeMenu(); apply(option.id); el.sidebarTools.focus(); });
    panel.appendChild(button);
    return button;
  });
  picker.appendChild(trigger); picker.appendChild(panel);
  bindToolPicker(picker, trigger, panel);
  let selected;
  function select(current) {
    if (selected === current) return;
    selected = current;
    const choice = options.find((option) => option.id === current);
    trigger.querySelector(".mi-ico").innerHTML = ICON(choice.icon || "shirt");
    trigger.querySelector(".tool-value").textContent = choice.label;
    buttons.forEach((button, index) => {
      const active = options[index] === choice;
      button.classList.toggle("active", active);
      button.setAttribute("aria-checked", String(active));
    });
  }
  return { picker, trigger, select };
}

// 和通知开关一起常驻菜单层，避免每次点击都创建按钮、绑定事件并测量整张菜单。
function createSettingsMenu() {
  const menu = document.createElement("div");
  menu.id = "settingsMenu"; menu.className = "menu settings-menu"; menu.hidden = true;
  menu.setAttribute("role", "menu");
  menu.setAttribute("aria-label", "工具与设置");
  function action(label, icon, run) {
    const button = document.createElement("button");
    button.type = "button"; button.className = "menu-item";
    button.innerHTML = (icon ? `<span class="mi-ico">${ICON(icon)}</span>` : "") + `<span class="grow">${label}</span>`;
    button.addEventListener("click", () => { closeMenu(); run(); });
    return button;
  }
  const archive = action("已归档", "archive", openArchiveModal);
  const team = action("团队管理", "globe", openGuestWorkspacesModal);
  const theme = appearancePicker("themeOptions", "外观", THEMES, applyTheme);
  const skin = appearancePicker("skinOptions", "皮肤", SKINS, applySkin);
  theme.select(themePreference(document.documentElement.dataset.mode));
  skin.select(currentSkin());
  const versionSeparator = document.createElement("div");
  versionSeparator.className = "menu-sep";
  const version = document.createElement("span");
  const copyVersion = action("Pi", null, () => {
    el.sidebarTools.focus({ preventScroll: true });
    return copyPiVersion();
  });
  copyVersion.title = "复制版本号";
  copyVersion.classList.add("tool-version");
  copyVersion.appendChild(version);
  const entries = [archive, team, el.taskNotifications, theme.trigger, skin.trigger, copyVersion];
  for (const entry of entries) entry.setAttribute("role", "menuitem");
  for (const row of [archive, team, el.notificationPicker, theme.picker, skin.picker, versionSeparator, copyVersion]) menu.appendChild(row);
  el.menuLayer.appendChild(menu);
  el.notificationPicker.hidden = false;
  menu.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const panel = e.target.closest(".tool-options");
    const buttons = panel ? [...panel.querySelectorAll("button, input")].filter((b) => !b.disabled) : entries.filter((b) => !b.hidden);
    if (!buttons.length) return;
    e.preventDefault();
    const step = e.key === "ArrowDown" ? 1 : -1;
    buttons[(buttons.indexOf(e.target) + step + buttons.length) % buttons.length].focus();
  });
  menu.addEventListener("focusout", (e) => {
    if (e.relatedTarget && !menu.contains(e.relatedTarget) && e.relatedTarget !== el.sidebarTools) closeMenu();
  });
  function updateAccess() {
    archive.hidden = !state.workspaceGroups;
    team.hidden = !state.guestWorkspacesEnabled;
    version.textContent = currentPiVersion();
    copyVersion.hidden = versionSeparator.hidden = !version.textContent;
  }
  return { menu, entries, theme, skin, updateAccess };
}

let settingsMenu;
function openSettingsMenu(focus = false) {
  if (state.menuAnchor === el.sidebarTools) return closeMenu();
  if (!sidebarVisible()) toggleSidebar();
  const { left, top } = el.sidebarTools.getBoundingClientRect();
  const viewportTop = window.visualViewport?.offsetTop || 0;
  const bottom = window.innerHeight - top + 6;
  closeMenu();
  const { menu, entries, updateAccess } = settingsMenu;
  updateAccess();
  menu.style.left = Math.max(8, Math.round(left)) + "px";
  menu.style.bottom = Math.round(bottom) + "px";
  menu.style.maxHeight = `calc(${Math.round(top - viewportTop - 14)}px - var(--sat))`;
  showMenu(el.sidebarTools, menu);
  if (focus) entries.find((entry) => !entry.hidden)?.focus();
}

// 和 styles.css 的抽屉条件保持一致，Mac 最窄的 760px 窗口仍用桌面布局。
const useSidebarDrawer = () => window.innerWidth <= 720 ||
  (window.innerWidth <= 900 && !window.matchMedia("(pointer: fine)").matches);
const sidebarVisible = () => useSidebarDrawer() ? el.app.classList.contains("sidebar-open") : !el.app.classList.contains("sidebar-hidden");
const prefersReducedSidebarMotion = () => Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
let sidebarToggleTimer = 0, cancelSidebarSettle = null;

function syncSidebarAvailability() {
  if (!el.sidebar) return;
  if (sidebarVisible()) el.sidebar.removeAttribute("inert"); else el.sidebar.setAttribute("inert", "");
}
function finishSidebarToggle() {
  cancelSidebarSettle?.();
  if (sidebarToggleTimer) { clearTimeout(sidebarToggleTimer); sidebarToggleTimer = 0; }
  el.app.classList.remove("sidebar-animating");
  syncSidebarAvailability();
}
function beginSidebarToggle() {
  cancelSidebarSettle?.();
  if (prefersReducedSidebarMotion()) return finishSidebarToggle();
  el.app.classList.add("sidebar-animating");
  if (sidebarToggleTimer) clearTimeout(sidebarToggleTimer);
  sidebarToggleTimer = setTimeout(finishSidebarToggle, 240);
}
function syncNavToggle() {
  const open = sidebarVisible(), label = open ? "收起左侧栏" : "展开左侧栏";
  el.menuBtn.title = label; el.menuBtn.setAttribute("aria-label", label);
  el.menuBtn.setAttribute("aria-expanded", String(open));
  // Mac 壳接管前先把按钮放到窗口控制键右侧，避免页面载入时跳动。
  const controls = el.menuBtn.parentElement;
  const target = open ? (isMacShell ? el.sidebar : el.brand.parentElement) : el.title.closest(".topbar");
  const focused = document.activeElement;
  const move = controls && target && controls.parentElement !== target && !window.__easyPiShellLayout;
  if (move) {
    if (open) target.appendChild(controls);
    else target.prepend(controls);
  }
  if (!open && !el.searchPanel.hidden) setSessionSearchOpen(false);
  syncSidebarAvailability();
  if (move && controls.contains(focused)) focused.focus({ preventScroll: true });
}
function closeMobileSidebar() { el.app.classList.remove("sidebar-open"); beginSidebarToggle(); syncNavToggle(); }

function toggleSidebar() {
  if (state.menuAnchor === el.sidebarTools) closeMenu();
  if (useSidebarDrawer()) {
    if (!el.app.classList.contains("sidebar-open") && document.activeElement === el.input) el.input.blur();
    el.app.classList.toggle("sidebar-open");
  } else {
    el.app.classList.toggle("sidebar-hidden");
    store.set("piwebui.sidebar", el.app.classList.contains("sidebar-hidden") ? "hidden" : "shown");
  }
  beginSidebarToggle(); syncNavToggle(); requestAnimationFrame(updateRailVisibility);
}

function initSidebarResizer() {
  const setWidth = (value) => el.app.style.setProperty("--sidebar-preferred", Math.round(clamp(value, 220, 480)) + "px");
  const saved = Number(store.get("piwebui.sidebarWidth", "0"));
  if (saved >= 220 && saved <= 520) setWidth(saved);
  let dragging = false, startX = 0, startW = 0;
  const onMove = (e) => {
    if (!dragging) return;
    setWidth(startW + e.clientX - startX);
  };
  const stop = () => {
    if (!dragging) return;
    dragging = false; document.body.classList.remove("resizing");
    store.set("piwebui.sidebarWidth", Math.round(el.sidebar.getBoundingClientRect().width));
    window.removeEventListener("pointermove", onMove); window.removeEventListener("pointerup", stop); renderRail();
  };
  el.resizer.addEventListener("pointerdown", (e) => {
    if (useSidebarDrawer()) return;
    e.preventDefault(); dragging = true; startX = e.clientX; startW = el.sidebar.getBoundingClientRect().width;
    document.body.classList.add("resizing"); window.addEventListener("pointermove", onMove); window.addEventListener("pointerup", stop);
  });
  el.resizer.addEventListener("dblclick", () => { el.app.style.removeProperty("--sidebar-preferred"); store.set("piwebui.sidebarWidth", "0"); renderRail(); });
}

function applyTemplates(data) {
  state.templates = Array.isArray(data.templates) ? data.templates : [];
  if (!el.suggestions) return;
  el.suggestions.innerHTML = state.templates.slice(0, 8).map((i) =>
    `<button type="button" data-suggest="${escapeHtml(i.prompt || "")}" title="${escapeHtml(i.prompt || "")}">${escapeHtml(i.title || i.prompt || "常用任务")}</button>`
  ).join("") + '<button type="button" class="suggest-manage" data-manage-templates>管理常用</button>';
}

async function loadTemplates(manage = false) {
  const workspace = state.workspace;
  try {
    const d = await api("/api/templates");
    if (workspace !== state.workspace) return;
    applyTemplates(d);
    if (manage) openTemplateManager();
  } catch (e) { if (manage) toast("读取常用任务失败：" + e.message, "error"); }
}

function applyTemplatePrompt(prompt) {
  el.input.value = String(prompt || ""); autosize(); updateSendState(); scheduleDraftSave(); closeSlash(); el.input.focus();
}

async function submitTemplate(body, modal) {
  const workspace = state.workspace;
  try {
    const d = await api("/api/templates", body);
    if (workspace !== state.workspace) return;
    applyTemplates(d);
    modal?.close();
    toast(body.action === "delete" ? "已删除" : body.action === "reset" ? "已恢复默认" : "已保存");
    openTemplateManager();
  } catch (e) { toast("保存常用任务失败：" + e.message, "error"); }
}

function openTemplateManager() {
  const rows = state.templates.map((i, idx) =>
    `<div class="tpl-row"><div class="tpl-main"><b>${escapeHtml(i.title)}</b><span class="tpl-scope">${i.scope === "global" ? "全部项目" : "仅当前项目"}</span><p>${escapeHtml(String(i.prompt || "").slice(0, 120))}</p></div>` +
    `<button type="button" class="tpl-op" data-tpl-edit="${idx}">编辑</button><button type="button" class="tpl-op danger" data-tpl-del="${idx}">删除</button></div>`
  ).join("");
  const modal = openModal({
    title: "管理常用任务", actions: [{ label: "关闭" }],
    body: `<div class="tpl-manage"><div class="tpl-list">${rows || '<p class="tpl-empty">还没有自定义常用任务。</p>'}</div><div class="tpl-form"><input class="field" id="tplTitle" maxlength="60" placeholder="短标题，例如：检查最近的改动"><textarea class="field" id="tplPrompt" maxlength="4000" placeholder="点选后填入输入框的完整内容（不会自动发送）"></textarea><div class="tpl-scope-pick"><label><input type="radio" name="tplScope" value="workspace" checked> 仅当前项目</label><label><input type="radio" name="tplScope" value="global"> 全部项目</label></div><div class="tpl-actions"><button type="button" class="btn" data-tpl-reset>恢复默认</button><button type="button" class="btn primary" data-tpl-save>保存这条</button></div></div></div>`,
  });
  const card = modal.card;
  let editing = null;
  card.addEventListener("click", (e) => {
    const ed = e.target.closest("[data-tpl-edit]");
    if (ed) {
      const item = state.templates[Number(ed.getAttribute("data-tpl-edit"))];
      if (!item) return;
      editing = { id: item.id, scope: item.scope === "global" ? "global" : "workspace" };
      card.querySelector("#tplTitle").value = item.title; card.querySelector("#tplPrompt").value = item.prompt;
      for (const r of card.querySelectorAll('input[name="tplScope"]')) r.checked = r.value === editing.scope;
      card.querySelector("[data-tpl-save]").textContent = "保存修改";
      return;
    }
    const del = e.target.closest("[data-tpl-del]");
    if (del) {
      const item = state.templates[Number(del.getAttribute("data-tpl-del"))];
      if (item) submitTemplate({ action: "delete", id: item.id, scope: item.scope === "global" ? "global" : "workspace" }, modal);
      return;
    }
    if (e.target.closest("[data-tpl-save]")) {
      const sc = [...card.querySelectorAll('input[name="tplScope"]')].find((n) => n.checked);
      const payload = { action: "save", title: card.querySelector("#tplTitle").value.trim(), prompt: card.querySelector("#tplPrompt").value, scope: sc ? sc.value : "workspace" };
      if (editing) payload.id = editing.id;
      return submitTemplate(payload, modal);
    }
    if (e.target.closest("[data-tpl-reset]")) {
      if (typeof window.confirm === "function" && !window.confirm("清空所有自定义常用任务，恢复默认的 4 条？")) return;
      submitTemplate({ action: "reset" }, modal);
    }
  });
}

function guestAccessStatusLabel(access) {
  if (access.disabled) return "团队登录已暂停";
  return access.configured ? "团队密码已设置" : "沿用启动密码";
}

function guestWorkspaceRowsHtml(data) {
  if (data.error) return `<p class="auth-error">${escapeHtml(data.error)}</p>`;
  return (data.items || []).map((item) => {
    const path = escapeHtml(item.path), name = escapeHtml(item.name || basename(item.path) || item.path);
    const isDefault = item.valid && item.path === data.defaultWorkspace;
    const badge = !item.valid ? ` <span class="tpl-scope guest-bad" title="${escapeHtml(item.error || "")}">目录不可用</span>`
      : isDefault ? ' <span class="tpl-scope">默认</span>' : "";
    return `<div class="tpl-row team-workspace"><div class="tpl-main"><b>${name}</b>${badge}<p class="guest-ws-path">${path}</p></div><div class="team-controls">` +
      (item.valid && !isDefault ? `<button type="button" class="tpl-op" data-team-action="default" data-path="${path}">设为默认</button>` : "") +
      `<button type="button" class="tpl-op" data-team-action="rename" data-path="${path}">改名</button>` +
      `<button type="button" class="tpl-op danger" data-team-action="remove" data-path="${path}">移除</button></div></div>`;
  }).join("") || '<p class="tpl-empty">还没有分配团队工作区。</p>';
}

function editTeamWorkspace(item, action) {
  const remove = action === "remove";
  const modal = openModal({
    title: remove ? "移除团队工作区" : action === "add" ? "添加团队工作区" : "工作区显示名称",
    body: (remove ? `<p>移除「${escapeHtml(item.name)}」后，团队成员将无法再从这里进入。文件和会话都会保留。</p>`
      : `<label class="guest-field">团队成员看到的名称<input type="text" class="field" maxlength="80" value="${escapeHtml(item.name)}" autocomplete="off"></label>`) +
      `<p class="guest-ws-path">${escapeHtml(item.path)}</p><div class="group-error" role="alert"></div>`,
    actions: [{ label: "返回", onClick: () => { modal.close(); void openGuestWorkspacesModal(); return false; } },
      { label: remove ? "移除" : "保存", kind: remove ? "danger" : "primary", onClick: () => { void save(); return false; } }],
  });
  const input = modal.card.querySelector(".field"), button = modal.card.querySelector(remove ? ".btn.danger" : ".btn.primary");
  async function save() {
    if (button.disabled) return;
    button.disabled = true;
    try {
      const name = input?.value.trim();
      if (!remove && !name) throw new Error("请输入工作区名称");
      const result = await api("/api/guest-workspaces", { action, path: item.path, name });
      toast(result.alreadyExists ? "该目录已在团队空间中" : remove ? "已移除团队工作区" : "已保存团队工作区");
      if (modal.card.isConnected) { modal.close(); void openGuestWorkspacesModal(); }
    } catch (e) {
      modal.card.querySelector(".group-error").textContent = e.message;
      button.disabled = false;
    }
  }
  input?.focus(); input?.select();
  input?.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); void save(); } });
}

async function openGuestSettingsModal(back) {
  let initial;
  try { initial = await api("/api/guest-settings"); } catch (e) { return toast("读取团队密码设置失败：" + e.message, "error"); }

  function show(access) {
    const disabled = Boolean(access?.disabled);
    const configured = Boolean(access?.configured);
    const port = Number.isInteger(access?.port) && access.port > 0 ? access.port : null;
    const title = port ? "团队密码与地址" : "团队密码";
    const statusHtml = disabled
      ? "<p>团队登录已暂停。保存新密码后可恢复登录。</p>"
      : configured ? "<p>团队密码已设置。更换密码后，所有成员都需要重新登录。</p>"
        : "<p>当前沿用团队服务的启动密码。设置新密码会使旧登录失效。</p>";
    const addressHtml = port
      ? '<div class="guest-address"><input class="field" id="guestAddressInput" readonly aria-label="团队地址" autocomplete="off" spellcheck="false"><button type="button" class="btn" id="guestAddressCopy">复制地址</button></div>'
      : "";
    let busy = false;
    const actions = [];
    if (!disabled) {
      actions.push({ label: "暂停登录", kind: "danger", onClick: () => { void disableAccess(); return false; } });
    }
    actions.push({ label: "返回", onClick: () => { modal.close(); back?.(); return false; } });
    actions.push({ label: disabled ? "设置密码并恢复登录" : "更换密码", kind: "primary", onClick: () => { void submit(); return false; } });

    const modal = openModal({
      title,
      className: "guest-settings",
      body: statusHtml + addressHtml +
        '<p class="guest-hint">团队密码独立于管理员密码。更换密码或暂停登录都会保留聊天记录。设置密码不会自动开启团队服务。</p>' +
        `<label class="guest-field">${disabled ? "团队密码" : "新团队密码"}<input type="password" class="field" id="guestPassFirst" placeholder="1 至 128 个字符" autocomplete="new-password"></label>` +
        '<label class="guest-field">再次输入团队密码<input type="password" class="field" id="guestPassSecond" autocomplete="new-password"></label>' +
        '<div class="auth-error" id="guestSettingsError" hidden></div>',
      actions,
    });

    const first = modal.card.querySelector("#guestPassFirst");
    const second = modal.card.querySelector("#guestPassSecond");
    const errBox = modal.card.querySelector("#guestSettingsError");
    const saveBtn = modal.card.querySelector(".btn.primary");
    const disableBtn = modal.card.querySelector(".btn.danger");
    const addressInput = modal.card.querySelector("#guestAddressInput");
    const copyBtn = modal.card.querySelector("#guestAddressCopy");

    const showErr = (msg) => {
      if (!errBox) return;
      errBox.textContent = msg || "";
      errBox.hidden = !msg;
    };

    if (addressInput && port) {
      try {
        const u = new URL("/", location.origin);
        u.port = String(port);
        addressInput.value = u.href;
      } catch { addressInput.value = ""; }
      addressInput.addEventListener("click", () => addressInput.select());
      addressInput.addEventListener("keydown", (e) => { if (e.key === "Enter") e.preventDefault(); });
      copyBtn?.addEventListener("click", async () => {
        addressInput.focus();
        addressInput.select();
        try {
          await copyText(addressInput.value);
          copyBtn.textContent = "已复制";
        } catch {
          showErr("浏览器无法复制，请手动复制已选中的地址。");
        }
      });
    }

    async function submit() {
      if (busy) return;
      showErr("");
      const password = first.value;
      const length = Array.from(password).length;
      if (!password.trim() || length < 1 || length > 128) {
        showErr("请设置 1 至 128 个字符的团队密码，不能全为空格。");
        first.focus();
        return;
      }
      if (password !== second.value) {
        showErr("两次输入的团队密码不一致，请重新核对。");
        second.focus();
        return;
      }
      busy = true;
      const prevLabel = saveBtn.textContent;
      saveBtn.disabled = true;
      saveBtn.textContent = "保存中…";
      if (disableBtn) disableBtn.disabled = true;
      try {
        const res = await api("/api/guest-settings", { action: "save", password });
        first.value = "";
        second.value = "";
        if (modal.card.isConnected) show(res);
        toast(disabled ? "已恢复团队登录" : "已更换团队密码");
      } catch (err) {
        showErr(err.message || "保存团队密码失败");
        if (modal.card.isConnected) {
          saveBtn.disabled = false;
          saveBtn.textContent = prevLabel;
          if (disableBtn) disableBtn.disabled = false;
        }
      } finally {
        busy = false;
      }
    }

    async function disableAccess() {
      if (busy) return;
      if (typeof window.confirm === "function" && !window.confirm("暂停后会中断团队正在进行的任务，保留会话和已写入的文件。确认暂停所有成员的登录？")) return;
      showErr("");
      busy = true;
      saveBtn.disabled = true;
      if (disableBtn) disableBtn.disabled = true;
      first.value = "";
      second.value = "";
      try {
        const res = await api("/api/guest-settings", { action: "disable" });
        if (modal.card.isConnected) show(res);
        toast("已暂停团队登录");
      } catch (err) {
        showErr(err.message || "暂停团队登录失败");
        if (modal.card.isConnected) {
          saveBtn.disabled = false;
          if (disableBtn) disableBtn.disabled = false;
        }
      } finally {
        busy = false;
      }
    }

    first.addEventListener("keydown", (e) => {
      if (e.key !== "Enter") return;
      e.preventDefault();
      if (!second.value) second.focus();
      else void submit();
    });
    second.addEventListener("keydown", (e) => {
      if (e.key !== "Enter") return;
      e.preventDefault();
      void submit();
    });
  }

  show(initial);
}

function bindGuestService(card) {
  const status = card.querySelector("[data-service-status]");
  const toggle = card.querySelector("[data-service-toggle]");
  const confirmPanel = card.querySelector("[data-service-confirm]");
  const warning = confirmPanel.querySelector("[data-service-warning]");
  const cancel = confirmPanel.querySelector("[data-service-cancel]");
  const accept = confirmPanel.querySelector("[data-service-accept]");
  const error = card.querySelector("[data-service-error]");
  let serviceState;
  const labels = {
    running: "团队访问已开启", stopped: "团队访问已关闭", failed: "团队服务启动失败",
    starting: "正在开启团队访问…", stopping: "正在关闭团队访问…", unavailable: "团队服务状态未知",
  };

  function render(service, message = "") {
    serviceState = service.state;
    const running = service.state === "running";
    const pending = service.state === "starting" || service.state === "stopping";
    const unavailable = service.state === "unavailable";
    status.textContent = running && !service.online ? "团队服务运行中" : labels[service.state];
    status.classList.toggle("online", Boolean(service.online));
    toggle.textContent = unavailable ? "刷新状态" : running ? "关闭访问" : pending ? "切换中…" : "开启访问";
    toggle.className = "btn" + (running ? " danger" : unavailable ? "" : " primary");
    toggle.disabled = pending;
    const warning = service.locked ? "团队登录已暂停，请设置密码后恢复登录。" : "团队入口尚未就绪，请检查端口。";
    error.textContent = message || service.message || (running && !service.online ? warning : "");
    if (pending) setTimeout(() => { if (el.modalLayer.contains(card)) void update(); }, 1000);
  }

  // 内嵌网页可能不显示系统确认框，在团队管理中直接确认。
  function showConfirmation(open) {
    toggle.parentNode.hidden = open;
    confirmPanel.hidden = !open;
    if (open) cancel.focus();
  }

  function cancelChange() {
    showConfirmation(false);
    toggle.focus();
  }

  toggle.addEventListener("click", () => {
    if (toggle.disabled || !confirmPanel.hidden) return;
    if (serviceState === "unavailable") return void update();
    const running = serviceState === "running";
    warning.textContent = running
      ? "关闭团队访问？所有团队成员将断开连接，正在运行的任务和待发队列会中断。团队密码、工作区和会话记录会保留。"
      : "开启团队访问？成员可以使用你的 Pi 配置和额度，读写文件并执行命令。请只向可信成员开放。";
    accept.textContent = running ? "确认关闭" : "确认开启";
    accept.className = running ? "btn danger" : "btn primary";
    showConfirmation(true);
  });
  cancel.addEventListener("click", cancelChange);
  card.addEventListener("keydown", (e) => {
    if (confirmPanel.hidden || e.key !== "Escape" || e.isComposing) return;
    e.preventDefault();
    e.stopPropagation();
    cancelChange();
  });
  accept.addEventListener("click", () => {
    if (confirmPanel.hidden || toggle.disabled || !el.modalLayer.contains(card)) return;
    showConfirmation(false);
    void update(serviceState === "running" ? "stop" : "start");
  });

  async function update(action, message) {
    toggle.disabled = true;
    if (action) toggle.textContent = action === "start" ? "开启中…" : "关闭中…";
    status.classList.remove("online");
    error.textContent = message || "";
    status.textContent = action === "start" ? labels.starting : action === "stop" ? labels.stopping : "正在读取团队服务状态…";
    try {
      const result = await api("/api/guest-service", action ? { action } : undefined);
      if (el.modalLayer.contains(card)) render(result, message);
    } catch (err) {
      if (!el.modalLayer.contains(card)) return;
      if (action) return update(undefined, err.message);
      render({ state: "unavailable" }, message || err.message);
    }
  }
  void update();
}

async function openGuestWorkspacesModal() {
  let data;
  try { data = await api("/api/guest-workspaces"); } catch (e) { return toast("读取团队工作区失败：" + e.message, "error"); }
  const access = data.guestAccess;
  const accessHtml = access
    ? `<div class="guest-access"><div class="guest-status"><strong data-service-status role="status">正在读取团队服务状态…</strong><span>${guestAccessStatusLabel(access)}</span></div>` +
      `<div class="guest-actions"><button type="button" class="btn" id="guestSettingsBtn">${access.port ? "密码与地址" : "团队密码"}</button>` +
      '<button type="button" class="btn" data-service-toggle disabled>开启访问</button></div>' +
      '<div class="guest-confirm" data-service-confirm hidden role="group" aria-labelledby="guestServiceWarning">' +
      '<p id="guestServiceWarning" data-service-warning></p><div class="guest-actions">' +
      '<button type="button" class="btn" data-service-cancel>取消</button><button type="button" class="btn" data-service-accept></button>' +
      '</div></div></div><div class="guest-service-error" data-service-error role="alert"></div>'
    : "";
  const modal = openModal({
    title: "团队管理", className: "team-manage",
    body: `<div class="tpl-manage">${accessHtml}<p class="guest-hint">团队成员共享同一工作区的会话，也能读写文件和执行命令。请只向可信成员开放。新标签页默认进入指定工作区。</p><div class="tpl-list" id="guestWsList">${guestWorkspaceRowsHtml(data)}</div></div>`,
    actions: [
      { label: "关闭" },
      ...(!data.error ? [{ label: "添加工作区", kind: "primary", onClick: () => {
        modal.close();
        let path;
        openWorkspaceBrowser(state.workspace || "", {
          title: "选择团队工作区", confirmLabel: "下一步",
          onSelect: (p) => { path = p; },
          onAfterSelect: () => editTeamWorkspace({ path, name: basename(path) || path }, "add"),
          onCancel: () => void openGuestWorkspacesModal(),
        });
        return false;
      } }] : []),
    ],
  });
  if (access) bindGuestService(modal.card);
  modal.card.querySelector("#guestSettingsBtn")?.addEventListener("click", () => {
    modal.close();
    void openGuestSettingsModal(() => void openGuestWorkspacesModal());
  });
  modal.card.addEventListener("click", async (e) => {
    const btn = e.target.closest("[data-team-action]");
    if (!btn) return;
    const action = btn.getAttribute("data-team-action"), path = btn.getAttribute("data-path");
    const item = data.items.find((i) => i.path === path);
    if (!item) return;
    if (action !== "default") { modal.close(); return editTeamWorkspace(item, action); }
    btn.disabled = true;
    try {
      data = await api("/api/guest-workspaces", { action, path });
      modal.card.querySelector("#guestWsList").innerHTML = guestWorkspaceRowsHtml(data);
      toast("已设为默认工作区 · " + item.name);
    } catch (err) { toast("设置默认工作区失败：" + err.message, "error"); btn.disabled = false; }
  });
}

/* ------------------------------------------------------------------ */
/* events, visualViewport, swipe & boot                                */
/* ------------------------------------------------------------------ */

function bindEvents() {
  initTaskNotifications();
  settingsMenu = createSettingsMenu();
  window.addEventListener("storage", ({ key }) => {
    if (state.workspaceGroups && key === PROJECT_VIEW_KEY) state.collapsedGroups = savedPaths(PROJECT_VIEW_KEY);
    if ((state.workspaceGroups && [PROJECT_VIEW_KEY, REMOVED_KEY].includes(key)) ||
        (state.workspaceLocked && key === "piwebui.defaultFolder:" + state.workspace)) renderSessions();
  });
  const startNewChat = () => {
    if (useSidebarDrawer() && document.activeElement === el.input) el.input.blur();
    if (useSidebarDrawer() && el.app.classList.contains("sidebar-open")) closeMobileSidebar();
    newSession().catch((e) => toast("新建失败：" + e.message, "error"));
  };
  el.newChat.addEventListener("click", startNewChat);
  el.newFolder.addEventListener("click", () => editSessionGroup());
  el.piVersionBadge.addEventListener("click", copyPiVersion);
  el.mobileNewChatBtn?.addEventListener("click", startNewChat);
  el.regenerateTitleBtn.addEventListener("click", regenerateTitle);
  el.brand.addEventListener("click", (e) => { e.preventDefault(); startNewChat(); });

  bindSessionDrag();
  el.sessionList.addEventListener("click", async (e) => {
    const create = e.target.closest("[data-project-new], [data-group-new]");
    if (create) {
      const workspace = create.getAttribute("data-project-new");
      const groupId = create.getAttribute("data-group-new");
      state.collapsedGroups.delete(groupId || workspace);
      saveGroupView();
      try {
        await newSession({ workspace, groupId });
        if (useSidebarDrawer()) closeMobileSidebar();
      } catch (err) { toast("新建失败：" + err.message, "error"); }
      return;
    }
    const remove = e.target.closest("[data-project-remove]");
    if (remove) return removeWorkspace(remove.getAttribute("data-project-remove"));
    const loadMore = e.target.closest("[data-load-more]");
    if (loadMore) {
      loadMore.disabled = true; state.sessionsLimit = Math.min(1000, state.sessionsLimit + 80);
      return void refreshSessions().finally(() => { if (document.body.contains(loadMore)) loadMore.disabled = false; });
    }
    const groupMenu = e.target.closest("[data-group-menu]");
    if (groupMenu) return openGroupMenu(groupMenu, groupMenu.getAttribute("data-group-menu"));
    const more = e.target.closest("[data-group-more]");
    if (more) {
      const id = more.getAttribute("data-group-more");
      const shrinking = state.fullGroups.delete(id);
      if (!shrinking) state.fullGroups.add(id);
      saveGroupView();
      if (!shrinking && state.workspaceGroups) {
        more.disabled = true;
        if (await refreshSessions() === false) {
          state.fullGroups.delete(id);
          toast("读取更早的会话失败，请重试", "error");
        }
        more.disabled = false;
      }
      renderSessions();
      const button = el.sessionList.querySelector(`[data-group-more="${cssEscapeAttr(id)}"]`);
      button?.focus({ preventScroll: true });
      if (shrinking) button?.closest(".group-items")?.scrollIntoView({ block: "nearest" });
      return;
    }
    const toggle = e.target.closest("[data-toggle-group]");
    if (toggle) {
      const id = toggle.getAttribute("data-toggle-group");
      if (!state.collapsedGroups.delete(id)) state.collapsedGroups.add(id);
      saveGroupView();
      renderSessions();
      el.sessionList.querySelector(`[data-toggle-group="${cssEscapeAttr(id)}"]`)?.focus({ preventScroll: true });
      return;
    }
    const pin = e.target.closest("[data-pin-file]");
    if (pin) { e.stopPropagation(); const f = pin.getAttribute("data-pin-file"), s = sessionByFile(f); return void setSessionFlag("/api/pin", { file: f, pinned: !s?.pinned }, s?.pinned ? "已取消置顶" : "已置顶"); }
    const arc = e.target.closest("[data-archive-file]");
    if (arc) { e.stopPropagation(); return void setSessionFlag("/api/archive", { file: arc.getAttribute("data-archive-file"), archived: true }, "已归档"); }
    const menu = e.target.closest("[data-menu-file]");
    if (menu) { e.stopPropagation(); return openSessionMenu(menu, menu.getAttribute("data-menu-file")); }
    const btn = e.target.closest("[data-file]");
    if (!btn) return;
    const file = btn.getAttribute("data-file");
    openSession(file).then((opened) => {
      if (!opened) return;
      const hit = (state.search?.results || []).find((i) => i.file === file);
      if (hit) locateSearchHit(hit);
      if (useSidebarDrawer()) closeMobileSidebar();
    }).catch((err) => toast("打开会话失败：" + err.message, "error"));
  });

  setSessionSearchOpen(false);
  el.searchBtn.addEventListener("click", () => setSessionSearchOpen(el.searchPanel.hidden));
  el.searchClose.addEventListener("click", () => setSessionSearchOpen(false, true));
  el.search.addEventListener("input", updateSessionSearch);
  el.search.addEventListener("compositionend", updateSessionSearch);
  el.search.addEventListener("keydown", (e) => {
    if (e.isComposing || (e.key !== "Enter" && e.key !== "ArrowDown")) return;
    const first = el.sessionList.querySelector(".search-hit .session-item");
    if (!first) return;
    e.preventDefault();
    if (e.key === "Enter") first.click(); else first.focus();
  });
  document.addEventListener("click", (e) => {
    if (el.searchPanel.hidden) return;
    const path = e.composedPath();
    if ([el.searchBtn, el.searchPanel, el.menuLayer, el.modalLayer].some((node) => path.includes(node))) return;
    if (state.filter.trim() && path.includes(el.sessionList)) return;
    setSessionSearchOpen(false);
  });
  el.menuBtn.addEventListener("click", toggleSidebar);
  el.scrim.addEventListener("click", closeMobileSidebar);
  el.sidebarTools.addEventListener("click", (e) => openSettingsMenu(!e.detail));
  for (const chip of [el.workspaceChip, el.projectChip]) {
    chip.addEventListener("click", () => (state.needsWorkspace ? openWorkspacePicker() : openWorkspaceMenu()));
  }
  el.emptyPickBtn.addEventListener("click", openWorkspacePicker);
  el.modelChip.addEventListener("click", () => {
    if (state.menuAnchor === el.modelChip) return closeMenu();
    openModelMenu(el.modelChip);
  });
  el.ctxChip.addEventListener("click", () => openContextMenu(el.ctxChip));
  el.tokChip.addEventListener("click", () => openTokenMenu(el.tokChip));
  el.ctxWarnCompact?.addEventListener("click", () => { if (el.ctxWarnBar) el.ctxWarnBar.hidden = true; syncQueueOffset(); compactSession(); });
  el.ctxWarnDismiss?.addEventListener("click", () => { state.ctxWarnDismissedFor = state.key || ""; updateCtxWarning(); });
  el.attachBtn.addEventListener("click", () => el.fileInput.click());
  el.fileInput.addEventListener("change", () => { addFiles(el.fileInput.files || []); el.fileInput.value = ""; });
  el.input.addEventListener("input", () => { autosize(); updateSendState(); updateSlash(); scheduleDraftSave(); });
  el.input.addEventListener("keydown", (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === "Enter" && !e.shiftKey) {
      if (state.slash && chooseSlash()) { e.preventDefault(); return; }
      if (window.matchMedia?.("(pointer: coarse)").matches) return;
      e.preventDefault();
      if (state.streaming || !el.sendBtn.disabled) sendMessage();
    }
    if (state.slash && e.key === "ArrowDown") { e.preventDefault(); moveSlash(1); }
    if (state.slash && e.key === "ArrowUp") { e.preventDefault(); moveSlash(-1); }
    if (state.slash && e.key === "Tab") { e.preventDefault(); chooseSlash(); }
    if (e.key === "Escape" && state.slash) { e.preventDefault(); e.stopPropagation(); closeSlash(); }
  });
  el.sendBtn.addEventListener("click", () => (el.sendBtn.classList.contains("is-stop") ? abortRun() : sendMessage()));
  el.queueList.addEventListener("click", (e) => {
    const b = e.target.closest("[data-act]");
    if (!b || state.queueBusy) return;
    const item = queueItems()[Number(b.getAttribute("data-queue-index"))];
    if (!item) return;
    if (b.getAttribute("data-act") === "insert-queued") insertQueuedItem(item);
    else if (b.getAttribute("data-act") === "cancel-queued") cancelQueuedItem(item);
  });
  renderQueue();
  el.suggestions.addEventListener("click", (e) => {
    if (e.target.closest("[data-manage-templates]")) return loadTemplates(true);
    const b = e.target.closest("[data-suggest]");
    if (b) { el.input.value = b.getAttribute("data-suggest"); autosize(); updateSendState(); el.input.focus(); }
  });
  el.thread.addEventListener("scroll", () => { el.toBottom.hidden = scrollNearBottom(); });
  el.toBottom.addEventListener("click", () => scrollBottom(true));

  el.messages.addEventListener("click", (e) => {
    const playBtn = e.target.closest?.("[data-video-play]");
    if (playBtn && el.messages.contains(playBtn)) { e.preventDefault(); mountInlineVideo(playBtn); return; }
    const wsLink = e.target.closest?.("[data-ws-file]");
    if (wsLink && el.messages.contains(wsLink)) {
      e.preventDefault();
      if (wsLink.hasAttribute("data-video-expand")) {
        const video = wsLink.closest(".reply-video-card")?.querySelector("video");
        if (video) { try { video.pause(); } catch { /* ignore */ } }
      }
      return openWorkspaceFile(wsLink.getAttribute("data-ws-file"));
    }
    const step = e.target.closest?.("[data-branch-leaf]");
    if (step) { const leaf = step.getAttribute("data-branch-leaf"); if (leaf && !step.disabled) { e.preventDefault(); switchBranch(leaf); } return; }
    const img = e.target.closest(".bubble .images img, .tool-images img, .markdown img");
    if (img && !img.closest("a")) {
      const alt = (img.getAttribute("alt") || "").trim();
      const fullUrl = safeSessionImgUrl(img.getAttribute("data-full-src"));
      const fullSrc = fullUrl ? scopedUrl(fullUrl) : img.src;
      openModal({ title: alt || "图片预览", body: `<div class="image-preview"><img src="${escapeHtml(fullSrc)}" alt="${escapeHtml(alt || "图片预览")}"></div>` }).card.classList.add("modal-image");
      return;
    }
    const procToggle = e.target.closest("[data-proc-toggle]");
    if (procToggle) {
      const grp = procToggle.closest(".proc");
      if (!grp) return;
      const key = grp.getAttribute("data-proc-key"), open = !(state.procOpen.get(key) || false);
      open ? state.procOpen.set(key, true) : state.procOpen.delete(key);
      grp.classList.toggle("open", open); procToggle.setAttribute("aria-expanded", String(open));
      const body = grp.querySelector(".proc-body");
      if (body) { if (open && !body.innerHTML) { const seg = findProcSegment(key); if (seg) body.innerHTML = seg.members.map(procMemberHtml).join(""); } body.hidden = !open; }
      return;
    }
    const toolToggle = e.target.closest("[data-tool-toggle]");
    if (toolToggle) {
      const card = toolToggle.closest(".tool"), body = card.querySelector(".tool-body"), open = body.hidden;
      body.hidden = !open; card.classList.toggle("open", open); state.toolOpen.set(card.getAttribute("data-tool-id"), open); return;
    }
    for (const [sel, boxSel, bodySel, hintSel, attr, map, openTxt, closedTxt] of [
      ["[data-attach-toggle]", ".attach-block", ".attach-file-paths", ".attach-file-hint", "data-attach-key", state.attachOpen, "收起路径", "路径"],
      ["[data-skill-toggle]", ".skill-invoke", ".skill-body", ".skill-hint", "data-skill-key", state.skillOpen, "收起", "展开"],
    ]) {
      const btn = e.target.closest(sel);
      if (btn) {
        const box = btn.closest(boxSel), body = box.querySelector(bodySel), open = body.hidden;
        body.hidden = !open; box.classList.toggle("open", open); btn.setAttribute("aria-expanded", String(open));
        const hint = btn.querySelector(hintSel); if (hint) hint.textContent = open ? openTxt : closedTxt;
        const key = box.getAttribute(attr); if (key) open ? map.set(key, true) : map.delete(key);
        return;
      }
    }
    const copy = e.target.closest("[data-copy]");
    if (copy) {
      const pre = copy.closest(".code")?.querySelector("pre");
      if (pre) copyText(pre.textContent || "").then(() => { copy.textContent = "已复制"; setTimeout(() => { copy.textContent = "复制"; }, 1400); }, () => toast("复制失败", "error"));
      return;
    }
    const action = e.target.closest("[data-act]");
    if (!action) return;
    const act = action.getAttribute("data-act");
    if (["edit-user", "retry-bot", "branch-user", "clone-bot"].includes(act)) return handleForkAction(act, action);
    const node = action.closest(".msg");
    if (!node) return;
    let text = "";
    if (act === "copy-user-full") text = typeof node.__copyText === "string" ? node.__copyText : "";
    else if (node.classList.contains("user")) text = userVisibleText(node);
    else {
      const bubble = node.querySelector(".bubble");
      if (bubble) text = bubble.innerText;
      else {
        const parts = [];
        for (const ch of node.querySelectorAll(".body > .markdown")) {
          const clone = ch.cloneNode?.(true);
          if (clone?.querySelectorAll) { for (const h of clone.querySelectorAll(".code-head")) h.remove(); parts.push(clone.innerText || clone.textContent || ""); }
          else parts.push(ch.innerText || ch.textContent || "");
        }
        text = parts.join("\n").trim();
      }
    }
    if (!text) return;
    const copyPlain = () => copyText(text).then(() => toast("已复制"), () => toast("复制失败", "error"));
    const html = (node.classList.contains("user") || act === "copy-user-full") ? "" : assistantCopyHtml(node);
    if (html && typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
      navigator.clipboard.write([new ClipboardItem({ "text/html": new Blob([html], { type: "text/html" }), "text/plain": new Blob([text], { type: "text/plain" }) })]).then(() => toast("已复制"), copyPlain);
    } else copyPlain();
  });

  el.messages.addEventListener("toggle", (e) => { if (e.target.classList?.contains("think")) state.openThink = e.target.open; }, true);
  el.composer.addEventListener("dragover", (e) => {
    if (el.sessionList.classList.contains("moving-session")) return;
    e.preventDefault(); el.composer.classList.add("dragover");
  });
  el.composer.addEventListener("dragleave", () => el.composer.classList.remove("dragover"));
  el.composer.addEventListener("drop", (e) => { e.preventDefault(); el.composer.classList.remove("dragover"); if (e.dataTransfer?.files) addFiles(e.dataTransfer.files); });
  for (const ev of ["dragover", "drop"]) document.addEventListener(ev, (e) => { if (e.dataTransfer && [...e.dataTransfer.types].includes("Files")) e.preventDefault(); });
  document.addEventListener("paste", (e) => {
    if (document.activeElement !== el.input) return;
    const files = (e.clipboardData ? [...e.clipboardData.items] : []).map((i) => i.getAsFile()).filter(Boolean);
    if (files.length) { e.preventDefault(); addFiles(files); }
  });
  el.pendingEditCancel?.addEventListener("click", () => { clearPendingEdit(true); toast("已取消编辑，当前对话没有改动"); });
  el.attachRow.addEventListener("click", (e) => {
    const b = e.target.closest("[data-remove]");
    if (!b) return;
    const idx = Number(b.getAttribute("data-remove"));
    state.attachments[idx]?.abort?.abort(); state.attachments.splice(idx, 1); renderAttachments();
  });
  document.addEventListener("pointerdown", (e) => {
    if (el.menuLayer.hidden || e.target.closest?.(".menu") || state.menuAnchor?.contains(e.target)) return;
    closeMenu();
  }, true);
  document.addEventListener("keydown", (e) => {
    if (!el.modalLayer.hidden) { if (e.key === "Escape") el.modalLayer.querySelector("[data-close]")?.click(); return; }
    const meta = e.metaKey || e.ctrlKey, k = e.key.toLowerCase();
    if (meta && (k === "n" || k === "k") && !e.shiftKey && !e.altKey) {
      e.preventDefault();
      if (!el.searchPanel.hidden) setSessionSearchOpen(false);
      return void newSession().catch(() => {});
    }
    if (meta && k === "b") { e.preventDefault(); return toggleSidebar(); }
    if (meta && k === "f") { e.preventDefault(); return setSessionSearchOpen(true); }
    if (meta && e.key === ",") { e.preventDefault(); return openSettingsMenu(true); }
    if (e.key === "Escape" && !e.isComposing) {
      if (state.menuAnchor === el.sidebarTools) {
        e.preventDefault();
        if (openTool) return closeToolPicker();
        closeMenu();
        return el.sidebarTools.focus();
      }
      if (!el.menuLayer.hidden) return closeMenu();
      if (!el.searchPanel.hidden) { e.preventDefault(); return setSessionSearchOpen(false, true); }
      if (state.streaming) { e.preventDefault(); abortRun(); }
    }
  });
  window.addEventListener("beforeunload", () => state.es?.close());
  window.addEventListener("resize", () => { finishSidebarToggle(); syncNavToggle(); renderRail(); autosize(); });

  if (window.visualViewport) {
    const root = document.documentElement;
    const portraitFloor = (w) => {
      if (!window.matchMedia?.("(pointer: coarse)").matches || w > 520 || !window.screen) return 0;
      const s = Math.min(Number(window.screen.width || 0), Number(window.screen.height || 0));
      const l = Math.max(Number(window.screen.width || 0), Number(window.screen.height || 0));
      return s > 0 && s <= 520 && l > s ? Math.round(l * 0.84) : 0;
    };
    let baseW = Math.round(window.innerWidth || 0), baseH = Math.max(window.innerHeight || 0, window.visualViewport.height || 0, portraitFloor(baseW)), vvTimers = [];
    const clearVv = () => { for (const id of vvTimers) clearTimeout(id); vvTimers = []; };
    const syncVV = () => {
      const vv = window.visualViewport, curW = Math.round(window.innerWidth || 0);
      if (Math.abs(curW - baseW) > 40) { baseW = curW; baseH = Math.max(window.innerHeight || 0, vv?.height || 0, portraitFloor(curW)); }
      const zoomed = Boolean(vv && Number.isFinite(vv.scale) && vv.scale > 1.05);
      if (useSidebarDrawer() && vv && Number.isFinite(vv.height) && vv.height > 0 && !zoomed) {
        const vh = Math.round(vv.height), vt = Math.max(0, Math.round(vv.offsetTop || 0)), ae = document.activeElement, tag = ae?.tagName;
        const focused = ae === el.input || ae === el.search || Boolean(el.modalLayer && !el.modalLayer.hidden && (tag === "INPUT" || tag === "TEXTAREA"));
        const fl = portraitFloor(curW);
        baseH = !focused && Math.abs((window.innerHeight || 0) - vh) <= 12 ? Math.max(window.innerHeight || 0, vh, fl) : Math.max(baseH, window.innerHeight || 0, focused ? 0 : vh, fl);
        const drop = baseH - vh, kbOpen = drop > 100 || (focused && drop > 40);
        root.style.setProperty("--vvh", vh + "px"); root.style.setProperty("--vv-top", vt + "px");
        root.classList?.toggle("kb-open", kbOpen);
        if (!kbOpen && (vt > 0 || window.scrollY > 0) && typeof window.scrollTo === "function") window.scrollTo(0, 0);
      } else { root.style.removeProperty("--vvh"); root.style.removeProperty("--vv-top"); root.classList?.remove("kb-open"); }
      autosize();
      if (useSidebarDrawer() && document.activeElement === el.input && scrollNearBottom()) scrollBottom(true);
    };
    window.visualViewport.addEventListener("resize", syncVV);
    window.visualViewport.addEventListener("scroll", syncVV);
    window.addEventListener("orientationchange", () => setTimeout(syncVV, 120));
    for (const f of [el.input, el.search]) {
      if (!f) continue;
      f.addEventListener("focus", () => { clearVv(); syncVV(); vvTimers = [80, 320, 520].map((ms) => setTimeout(syncVV, ms)); });
      f.addEventListener("blur", () => { clearVv(); syncVV(); vvTimers = [100, 280].map((ms) => setTimeout(syncVV, ms)); });
    }
    syncVV();
  }
  window.addEventListener("focus", () => { syncTaskNotifySettings(); markSeen(); });
  document.addEventListener("visibilitychange", () => { if (isViewing()) markSeen(); });
  bindRail();
  bindSidebarSwipe();
}

let sidebarSwipeBound = false;
function bindSidebarSwipe() {
  if (sidebarSwipeBound || !el.app || !el.sidebar || !el.scrim) return;
  sidebarSwipeBound = true;
  const EDGE_ZONE = 48, SETTLE_EASE = "cubic-bezier(0.22, 1, 0.36, 1)";
  const now = () => (typeof performance !== "undefined" && performance.now ? performance.now() : Date.now());
  let tracking = false, dragging = false, settling = false, wasOpen = false, inEdge = false, caughtMidFlight = false;
  let startX = 0, startY = 0, dragOriginX = 0, startP = 0, drawerW = 300, progress = 0, rafId = 0, settleTimer = 0, settleEnd = null;
  const samples = [];

  const clearInline = () => {
    el.app.classList.remove("sidebar-preparing", "sidebar-dragging", "sidebar-settling");
    el.sidebar.style.transition = ""; el.sidebar.style.transform = ""; el.scrim.style.transition = ""; el.scrim.style.opacity = "";
  };
  const stopSettle = (keep = false) => {
    if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
    if (settleTimer) { clearTimeout(settleTimer); settleTimer = 0; }
    if (settleEnd) { el.sidebar.removeEventListener("transitionend", settleEnd); settleEnd = null; }
    settling = false; if (!keep) clearInline();
  };
  cancelSidebarSettle = () => stopSettle(false);

  const readTx = (w) => {
    try {
      const tf = window.getComputedStyle?.(el.sidebar)?.transform;
      if (!tf || tf === "none") return el.app.classList.contains("sidebar-open") ? 0 : -w;
      if (typeof DOMMatrixReadOnly === "function") { const m = new DOMMatrixReadOnly(tf); if (Number.isFinite(m.m41)) return m.m41; }
      const m = tf.match(/^matrix(?:3d)?\(([^)]+)\)$/);
      if (m) { const parts = m[1].split(","), tx = Number(parts[parts.length === 16 ? 12 : 4]); if (Number.isFinite(tx)) return tx; }
    } catch { /* ignore */ }
    return el.app.classList.contains("sidebar-open") ? 0 : -w;
  };
  const isBlocked = (target, closing) => {
    for (let n = target?.nodeType === 1 ? target : target?.parentElement; n && n !== el.app; n = n.parentElement) {
      if (n.tagName === "INPUT" || n.tagName === "TEXTAREA" || n.tagName === "SELECT" || n.isContentEditable) return true;
      if (!closing && n.scrollWidth > n.clientWidth + 2) {
        try { const ox = window.getComputedStyle(n).overflowX; if (ox === "auto" || ox === "scroll") return true; } catch { /* ignore */ }
      }
    }
    if (!closing) { try { const sel = window.getSelection?.(); if (sel && !sel.isCollapsed && String(sel).length > 0) return true; } catch { /* ignore */ } }
    return false;
  };
  const paint = (p) => { el.sidebar.style.transform = `translate3d(${((p - 1) * drawerW).toFixed(2)}px, 0, 0)`; el.scrim.style.opacity = p.toFixed(3); };
  const recSample = (x, t) => { samples.push({ x, t }); while (samples.length > 2 && t - samples[0].t > 100) samples.shift(); if (samples.length > 8) samples.shift(); };
  const velocity = (tEnd) => {
    if (samples.length < 2) return 0;
    const last = samples[samples.length - 1];
    if (tEnd - last.t > 90) return 0;
    let first = samples[0];
    for (let i = samples.length - 2; i >= 0; i -= 1) { first = samples[i]; if (last.t - first.t >= 45) break; }
    const dt = last.t - first.t;
    return dt < 4 ? 0 : clamp((last.x - first.x) / dt, -3.5, 3.5);
  };
  const settleTo = (open, vx) => {
    if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
    const remPx = Math.abs((open ? 1 : 0) - progress) * drawerW;
    el.app.classList.remove("sidebar-preparing", "sidebar-dragging");
    el.app.classList.toggle("sidebar-open", open); syncNavToggle();
    if (remPx < 1 || prefersReducedSidebarMotion()) { stopSettle(false); return void requestAnimationFrame(updateRailVisibility); }
    paint(progress); void el.sidebar.offsetWidth;
    const dur = clamp(Math.round((remPx / Math.max(0.45, Math.abs(vx))) * 0.55 + 90), 140, 290);
    settling = true; el.app.classList.add("sidebar-settling");
    el.sidebar.style.transition = `transform ${dur}ms ${SETTLE_EASE}`; el.scrim.style.transition = `opacity ${dur}ms ${SETTLE_EASE}`;
    el.sidebar.style.transform = open ? "translate3d(0, 0, 0)" : "translate3d(-102%, 0, 0)"; el.scrim.style.opacity = open ? "1" : "0";
    const done = () => { if (!settling) return; stopSettle(false); requestAnimationFrame(updateRailVisibility); };
    settleEnd = (e) => { if (e.target === el.sidebar && e.propertyName === "transform") done(); };
    el.sidebar.addEventListener("transitionend", settleEnd); settleTimer = setTimeout(done, dur + 60);
  };
  const abortTracking = () => {
    tracking = false;
    if (caughtMidFlight) { caughtMidFlight = false; settleTo(wasOpen, 0); }
    else el.app.classList.remove("sidebar-preparing");
  };
  const finishDrag = (cancelled) => {
    if (!tracking) return;
    tracking = false;
    if (!dragging) return abortTracking();
    dragging = false; caughtMidFlight = false;
    if (cancelled) return settleTo(wasOpen, 0);
    const vx = velocity(now());
    const open = vx > 0.32 ? true : vx < -0.32 ? false : (wasOpen ? progress + (vx * 120) / drawerW >= 0.6 : progress + (vx * 120) / drawerW >= 0.32);
    settleTo(open, vx);
  };

  el.app.addEventListener("touchstart", (e) => {
    if (!useSidebarDrawer() || e.touches?.length !== 1 || !el.modalLayer?.hidden || !el.menuLayer?.hidden) return;
    const t = e.touches[0];
    drawerW = Math.max(200, Math.round(el.sidebar.getBoundingClientRect().width || 300));
    wasOpen = el.app.classList.contains("sidebar-open");
    caughtMidFlight = settling || el.app.classList.contains("sidebar-animating");
    if (caughtMidFlight) {
      startP = clamp(1 + readTx(drawerW) / drawerW, 0, 1); stopSettle(true);
      if (sidebarToggleTimer) { clearTimeout(sidebarToggleTimer); sidebarToggleTimer = 0; }
      el.app.classList.remove("sidebar-animating"); el.sidebar.style.transition = ""; el.scrim.style.transition = "";
      paint(startP); el.app.classList.add("sidebar-preparing");
    } else startP = wasOpen ? 1 : 0;
    inEdge = t.clientX <= EDGE_ZONE;
    if (!wasOpen && !caughtMidFlight && !inEdge && isBlocked(e.target, false)) return;
    if (wasOpen && isBlocked(e.target, true)) { if (caughtMidFlight) { caughtMidFlight = false; settleTo(wasOpen, 0); } return; }
    tracking = true; dragging = false; startX = t.clientX; startY = t.clientY; dragOriginX = startX; progress = startP;
    samples.length = 0; recSample(startX, now());
    if (!wasOpen && inEdge && !caughtMidFlight) el.app.classList.add("sidebar-preparing");
  }, { passive: true });

  el.app.addEventListener("touchmove", (e) => {
    if (!tracking) return;
    if (!useSidebarDrawer()) { tracking = false; dragging = false; caughtMidFlight = false; stopSettle(false); return; }
    if (e.touches?.length !== 1) return dragging ? finishDrag(true) : abortTracking();
    const t = e.touches[0], dx = t.clientX - startX, dy = t.clientY - startY;
    recSample(t.clientX, now());
    if (!dragging) {
      const slop = wasOpen || inEdge || caughtMidFlight ? 6 : 12;
      if (Math.abs(dx) < slop && Math.abs(dy) < slop) return;
      const vert = wasOpen || inEdge || caughtMidFlight ? Math.abs(dy) >= Math.abs(dx) * 1.15 : Math.abs(dx) < Math.abs(dy) * 1.45;
      const wrong = !caughtMidFlight && ((!wasOpen && dx <= 0) || (wasOpen && dx >= 0));
      if (vert || wrong) return abortTracking();
      dragging = true; dragOriginX = t.clientX;
      if (!wasOpen && document.activeElement === el.input) el.input.blur();
      el.app.classList.remove("sidebar-preparing"); el.app.classList.add("sidebar-dragging");
    }
    progress = clamp(startP + (t.clientX - dragOriginX) / drawerW, 0, 1);
    if (!rafId) rafId = requestAnimationFrame(() => { rafId = 0; if (dragging) paint(progress); });
    if (e.cancelable) e.preventDefault();
  }, { passive: false });
  el.app.addEventListener("touchend", () => finishDrag(false), { passive: true });
  el.app.addEventListener("touchcancel", () => finishDrag(true), { passive: true });
}

function bindAutoHideScrollbar(node, events, checkOverflow) {
  if (!node || node.__scrollBound) return;
  node.__scrollBound = true;
  let timer = 0;
  const show = () => {
    if (checkOverflow && node.scrollHeight - node.clientHeight < 2) return;
    node.classList.add("is-scrolling");
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => { node.classList.remove("is-scrolling"); timer = 0; }, 1000);
  };
  for (const name of events) node.addEventListener(name, show, { passive: true });
}

let padRaf = 0;
function syncSessionPad() {
  const scroller = el.sessionList;
  if (!scroller?.style) return;
  scroller.style.setProperty("--session-pad", "0px", "important");
  scroller.style.setProperty("--session-pad-neg", "0px", "important");
  // 搜索时「新对话」已隐藏，改用可见的搜索框对齐右边缘。
  const anchor = el.sidebarActions.hidden ? el.searchPanel : el.sidebarActions;
  const item = scroller.querySelector(".session-item, .session-group-head");
  if (!item || anchor.hidden) return;
  const a = item.getBoundingClientRect(), b = anchor.getBoundingClientRect();
  if (!a.width || !b.width || !Number.isFinite(a.right) || !Number.isFinite(b.right)) return;
  const delta = Math.round(a.right - b.right);
  scroller.style.setProperty("--session-pad", Math.max(0, delta) + "px", "important");
  scroller.style.setProperty("--session-pad-neg", Math.max(0, -delta) + "px", "important");
}
const scheduleSessionPad = () => { if (!padRaf) padRaf = requestAnimationFrame(() => { padRaf = 0; syncSessionPad(); }); };

const BOOTSTRAP_RETRY_DELAYS = [800, 1600];

async function fetchBootstrap(inc, workspace) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await api("/api/bootstrap" + inc, undefined, { skipAuthPrompt: true, workspace });
    } catch (e) {
      const retryable = !e?.status || e.status >= 500;
      if (!retryable || attempt >= BOOTSTRAP_RETRY_DELAYS.length) throw e;
      await new Promise((resolve) => setTimeout(resolve, BOOTSTRAP_RETRY_DELAYS[attempt]));
    }
  }
}

async function loadAppAfterAuth() {
  const tab = parseJson(readSessionFlag(TAB_KEY));
  let last = tab || store.json("piwebui.last");
  try {
    const inc = "?scope=all" + (last?.file ? "&include=" + encodeURIComponent(last.file) : "");
    const boot = await fetchBootstrap(inc, last?.workspace || "");
    if (boot.workspaceLocked && tab?.workspace !== boot.workspace) {
      last = store.json("piwebui.last:" + boot.workspace) || (!last?.workspace ? last : null);
    }
    if (last?.workspace && last.workspace !== boot.workspace) last = null;
    const projects = !boot.workspaceLocked && Array.isArray(boot.workspaceGroups) ? boot.workspaceGroups : null;
    state.bootFailed = false;
    Object.assign(state, {
      workspace: boot.workspace || "", needsWorkspace: Boolean(boot.needsWorkspace), workspaceError: boot.workspaceError || "",
      workspaceLocked: Boolean(boot.workspaceLocked), workspaceGroups: projects,
      teamWorkspaces: boot.teamWorkspaces || [], defaultWorkspace: boot.defaultWorkspace || "",
      accessRoots: Array.isArray(boot.accessRoots) ? boot.accessRoots : null,
      allowedWorkspaces: Array.isArray(boot.allowedWorkspaces) ? boot.allowedWorkspaces : [],
      guestWorkspacesEnabled: !boot.workspaceLocked && Boolean(boot.guestWorkspacesEnabled),
      canNativePick: Boolean(boot.canNativePick),
      piVersion: boot.piVersion || "", sessions: applySessionList(boot.sessions || []), sessionsHasMore: Boolean(boot.hasMore),
      sessionGroups: projects ? null : boot.sessionGroups,
    });
    restoreGroupView();
    if (state.workspace && !state.workspaceLocked) rememberWorkspace(state.workspace);
    updateWorkspace(); updateWorkspaceGate(); renderSessions(); updateHeader();
    if (state.workspaceError) toast(state.workspaceError, "error");
    if (state.needsWorkspace) { renderThread(); return openWorkspacePicker(); }
    connectSessionEvents(); loadTemplates();
    const wasAlive = readSessionFlag(PWA_ALIVE_KEY) === "1";
    const lastActiveAt = Number(store.get(PWA_LAST_ACTIVE_KEY, "0")) || 0;
    const stale = lastActiveAt > 0 && (Date.now() - lastActiveAt) >= PWA_STALE_MS;
    writeSessionFlag(PWA_ALIVE_KEY, "1");
    store.set(PWA_LAST_ACTIVE_KEY, String(Date.now()));
    const existing = last?.file ? state.sessions.find((s) => s.file === last.file && (!s.cwd || s.cwd === state.workspace)) : null;
    if (state.pendingTaskVisit) {
      const target = state.pendingTaskVisit;
      state.pendingTaskVisit = null;
      await visitTask(target);
    } else if (isStandalonePwa() && (!wasAlive || stale)) await newSession();
    else if (existing) await openSession(existing.file, { lazy: false }); else await newSession();
  } catch (e) {
    if (e?.status === 401 && e?.data?.code === "auth_required") {
      closeEventStreams(); syncConnectionHint("等待登录");
      return openAuthModal({ team: Boolean(e?.data?.team), disabled: Boolean(e?.data?.disabled), onAuthenticated: () => void loadAppAfterAuth() });
    }
    state.bootFailed = true;
    dispatchTask({ type: "__connection", status: "down" }); syncConnectionHint("后端未连接"); updateWorking();
    toast("无法连接后端：" + e.message, "error");
  }
}

// 已安装的旧壳在页面加载完成后按「新对话」左沿定位窗口控制键。读到该测量值时，
// 用品牌行左沿校正一次，让旧壳也能直接使用新版侧栏。
function alignMacWindowControls() {
  const root = document.documentElement;
  const observer = new MutationObserver(() => {
    const inset = root.style.getPropertyValue("--easy-pi-shell-left");
    if (!inset) return;
    observer.disconnect();
    const contentLeft = el.brand.getBoundingClientRect().left - el.sidebar.getBoundingClientRect().left;
    if (contentLeft > 0 && contentLeft !== parseFloat(inset)) {
      window.webkit.messageHandlers.shellLayout.postMessage({ contentLeft });
    }
  });
  observer.observe(root, { attributes: true, attributeFilter: ["style"] });
}

async function boot() {
  if (isMacShell) alignMacWindowControls();
  bindEvents(); registerServiceWorker(); initSidebarResizer();
  const theme = store.get("piwebui.theme", "system");
  if (store.get("piwebui.sidebar") === "hidden" && !useSidebarDrawer()) el.app.classList.add("sidebar-hidden");
  applyTheme(theme === "light" || theme === "system" ? theme : "dark");
  applySkin(store.get("piwebui.skin") || DEFAULT_SKIN_ID);
  systemTheme.addEventListener("change", () => { if (document.documentElement.dataset.mode === "system") applyTheme("system"); });
  syncNavToggle(); autosize(); updateSendState();
  bindAutoHideScrollbar(el.sessionList, ["scroll"], false);
  bindAutoHideScrollbar(el.thread, ["scroll", "wheel", "touchmove"], true);
  syncSessionPad();
  if (el.sessionList && window.MutationObserver) new MutationObserver(scheduleSessionPad).observe(el.sessionList, { childList: true });
  window.addEventListener("resize", scheduleSessionPad);
  await loadAppAfterAuth();
}

boot();
