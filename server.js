import { createServer } from "node:http";
import { createReadStream, unlinkSync } from "node:fs";
import { execFile, execFileSync } from "node:child_process";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildEnv } from "./lib/pi-bridge.js";
import { isSessionFile, listSessionPage, sessionsDir, sessionRoot } from "./lib/sessions.js";
import { exportSessionFile, searchWorkspaceSessions } from "./lib/history.js";
import { reservedTreeCommand } from "./lib/tree-nav.js";
import { serveStatic } from "./lib/static.js";
import {
  FileAccessError,
  classifyFile,
  cleanupUnreferencedUploads,
  fileHeaders,
  imageMediaType,
  isTrustedOrigin,
  parseFilenameHeader,
  previewPayload,
  readRawBody,
  resolveWorkspaceFile,
  saveUpload,
} from "./lib/files.js";
import {
  listDirectories,
  readArchive,
  readFlags,
  readPinned,
  readSettings,
  resolveWorkspace,
  saveWorkspaceSetting,
  writeArchive,
  writePinned,
} from "./lib/config.js";
import { createAuth } from "./lib/auth.js";
import { createBridgePool } from "./lib/bridge-pool.js";
import { createAutoTitle } from "./lib/auto-title.js";
import { createBranchService } from "./lib/branch-service.js";
import { buildDormantSnapshot } from "./lib/dormant.js";
import { deleteTemplate, listTemplates, resetTemplates, saveTemplate } from "./lib/templates.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = join(HERE, "public");

const flags = readFlags(process.argv.slice(2));
const PORT = Number(flags.port || process.env.PORT || process.env.PI_WEBUI_PORT || 30142);
const HOST = flags.host || process.env.HOST || "127.0.0.1";
const auth = createAuth({
  password: flags.password || process.env.PI_PASSWORD || "",
  ttlHours: process.env.PI_PASSWORD_TTL_HOURS,
});

function log(...args) {
  console.log("[easy-pi-webui]", ...args);
}

// 优先级：--workspace > PI_WORKSPACE > 本机保存 > 未选择（不再用 process.cwd() 兜底）。
// 显式覆盖只在当次生效，不回写配置；页面主动切换才保存。
let workspace = null;
let startupError = "";
{
  const settings = readSettings();
  const override = flags.workspace || process.env.PI_WORKSPACE || "";
  if (override) {
    const source = flags.workspace ? "--workspace" : "PI_WORKSPACE";
    const checked = resolveWorkspace(override);
    if (checked.path) workspace = checked.path;
    else startupError = source + " 指定的工作目录无效：" + checked.error;
  } else if (settings.error) {
    startupError = "本机配置读取失败：" + settings.error + "；请在页面重新选择工作目录";
  } else if (settings.data && settings.data.workspace) {
    const checked = resolveWorkspace(settings.data.workspace);
    if (checked.path) workspace = checked.path;
    else startupError = "保存的工作目录已失效：" + checked.error + "；请在页面重新选择工作目录";
  }
  if (startupError) log("ERROR:", startupError);
}

let piVersion = null;
let sessionCache = { at: 0, page: null, signature: "" };
// Sessions the page asked to keep visible even when they are older than the
// sidebar page size (the current / last opened one). Bounded on purpose.
const sessionExtras = new Set();
const MAX_SESSION_EXTRAS = 5;
const SESSION_PAGE_SIZE = 80;
const SESSION_PAGE_MAX = 1000;

function piVersionString() {
  if (piVersion) return piVersion;
  try {
    piVersion = execFileSync(process.env.PI_BIN || "pi", ["--version"], {
      encoding: "utf8",
      timeout: 8000,
      // 图形界面启动的 app 拿不到终端里的 PATH，裸跑 "pi" 会 ENOENT，
      // 侧栏就一直显示 unknown；和 PiBridge 一样补上常见安装位置。
      env: buildEnv(),
    }).trim();
  } catch {
    // 不缓存失败：后来装上 pi / 修好 PATH 时，下一次请求就能拿到真实版本。
    return "unknown";
  }
  return piVersion;
}

function rememberSessionExtras(files) {
  for (const file of files || []) {
    if (typeof file !== "string" || !file.endsWith(".jsonl")) continue;
    let target;
    try {
      target = resolve(file);
    } catch {
      continue;
    }
    sessionExtras.delete(target);
    sessionExtras.add(target);
  }
  while (sessionExtras.size > MAX_SESSION_EXTRAS) {
    sessionExtras.delete(sessionExtras.values().next().value);
  }
}

let uploadCleanupTimer = 0;

function scheduleUploadCleanup(reason) {
  if (uploadCleanupTimer) return;
  uploadCleanupTimer = setTimeout(() => {
    uploadCleanupTimer = 0;
    runUploadCleanup(reason);
  }, 1500);
  uploadCleanupTimer.unref?.();
}

function runUploadCleanup(reason) {
  try {
    const result = cleanupUnreferencedUploads({ sessionRoots: [sessionRoot()] });
    if (result.deleted.length) {
      log("uploads cleanup (" + reason + "): removed " + result.deleted.length + " file(s), " + result.freedBytes + " bytes");
    } else if (result.aborted) {
      log("uploads cleanup (" + reason + ") skipped: " + result.aborted);
    }
    return result;
  } catch (error) {
    log("uploads cleanup (" + reason + ") failed:", error.message);
    return { checked: 0, deleted: [], freedBytes: 0, aborted: "error" };
  }
}

function sessionPageLimit(raw) {
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) return SESSION_PAGE_SIZE;
  return Math.min(SESSION_PAGE_MAX, Math.max(SESSION_PAGE_SIZE, Math.floor(value)));
}

function sessionPageFromUrl(url) {
  const include = url ? url.searchParams.getAll("include") : [];
  const limit = sessionPageLimit(url ? url.searchParams.get("limit") : null);
  return getSessions({ limit, include });
}

function getSessions({ limit = SESSION_PAGE_SIZE, include = [] } = {}) {
  if (!workspace) return { sessions: [], total: 0, hasMore: false, limit };
  rememberSessionExtras(include);
  const now = Date.now();
  const signature = limit + "|" + Array.from(sessionExtras).sort().join("\n");
  if (sessionCache.page && now - sessionCache.at < 2500 && sessionCache.signature === signature) {
    return sessionCache.page;
  }
  const archive = readArchive();
  const pinned = readPinned();
  const page = listSessionPage(workspace, { limit, include: [...sessionExtras] });
  page.limit = limit;
  page.sessions = page.sessions.map((session) => ({
    ...session,
    archived: Boolean(archive[session.file]),
    pinned: Boolean(pinned[session.file]),
  }));
  sessionCache = { at: now, page, signature };
  return page;
}

function invalidateSessions() {
  sessionCache.at = 0;
}

function json(res, status, payload, extraHeaders) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-store",
    ...(extraHeaders || {}),
  });
  res.end(body);
}

function readBody(req, limit = 32 * 1024 * 1024) {
  return new Promise((resolvePromise, rejectPromise) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > limit) {
        rejectPromise(new Error("request body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (!chunks.length) return resolvePromise({});
      try {
        resolvePromise(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        rejectPromise(new Error("invalid JSON body"));
      }
    });
    req.on("error", rejectPromise);
  });
}

const pool = createBridgePool({
  getWorkspace: () => workspace,
  getSessions,
  invalidateSessions,
  log,
});

const autoTitle = createAutoTitle({
  pool,
  getWorkspace: () => workspace,
  isShuttingDown: () => pool.isShuttingDown(),
  invalidateSessions,
  log,
});
pool.setAutoNamer(autoTitle.maybeAutoName);

const branchService = createBranchService({
  pool,
  getWorkspace: () => workspace,
  invalidateSessions,
  log,
  json,
});

// 未选择工作区时只允许「看状态 / 选目录 / 鉴权」，其余 session 入口一律拒绝，
// 保证不会在未选择态 spawn pi 或发起模型请求。
const SAFE_WITHOUT_WORKSPACE = new Set([
  "/api/auth/status",
  "/api/auth/login",
  "/api/auth/logout",
  "/api/bootstrap",
  "/api/sessions",
  "/api/session-events",
  "/api/workspace",
  "/api/workspace/pick",
  "/api/workspace/list",
  "/api/templates",
]);

function archiveMap() {
  return readArchive();
}

function pinMap() {
  return readPinned();
}

async function handleSessionSearch(req, res, body) {
  if (!workspace) return json(res, 400, { error: "请先选择工作目录" });
  try {
    const result = await searchWorkspaceSessions(workspace, body && body.q, {
      archive: archiveMap(),
      pinned: pinMap(),
    });
    return json(res, 200, result);
  } catch (error) {
    if (error instanceof FileAccessError) {
      return json(res, error.status, { error: error.message, code: error.code });
    }
    return json(res, 400, { error: error.message || "search failed" });
  }
}

function isFileStreaming(file) {
  const target = resolve(file);
  for (const bridge of pool.bridges.values()) {
    if (bridge.sessionFile && resolve(bridge.sessionFile) === target && bridge.streaming) return true;
  }
  return false;
}

async function handleSessionExport(req, res, url, body) {
  if (req.headers.origin && !isTrustedOrigin(req)) {
    return json(res, 403, { error: "untrusted origin", code: "origin" });
  }
  if (!workspace) return json(res, 400, { error: "请先选择工作目录" });
  const file = (body && body.file) || (url && url.searchParams.get("file")) || "";
  const format = (body && body.format) || (url && url.searchParams.get("format")) || "md";
  try {
    const exported = await exportSessionFile(file, workspace, {
      format,
      streaming: isFileStreaming(file),
    });
    const payload = Buffer.from(exported.body, "utf8");
    res.writeHead(200, {
      ...exported.headers,
      "content-length": payload.length,
    });
    res.end(payload);
    return undefined;
  } catch (error) {
    return sendFileError(res, error);
  }
}

function sendFileError(res, error) {
  if (error instanceof FileAccessError) {
    return json(res, error.status, { error: error.message, code: error.code });
  }
  return json(res, 400, { error: error.message || String(error) });
}

async function handleFileRequest(req, res, url) {
  const rawPath = url.searchParams.get("path") || "";
  const mode = url.searchParams.get("mode") || "meta";
  if (!["meta", "preview", "download"].includes(mode)) {
    return json(res, 400, { error: "unsupported mode" });
  }
  let info;
  try {
    info = resolveWorkspaceFile(workspace, rawPath);
  } catch (error) {
    return sendFileError(res, error);
  }
  const classify = classifyFile(info.path);
  const display = info.relativePath || info.path;
  if (mode === "meta") {
    return json(res, 200, {
      name: basename(display),
      path: info.path,
      relativePath: display,
      size: info.stat.size,
      preview: classify.preview,
      note: classify.note,
      office: classify.office,
    });
  }
  if (mode === "preview") {
    try {
      const payload = previewPayload(info.path, classify);
      if (payload.preview === "image") {
        const type = imageMediaType(info.path);
        const headers = fileHeaders({ mode: "preview", filename: basename(display), mediaType: type });
        res.writeHead(200, { ...headers, "content-length": info.stat.size });
        if (req.method === "HEAD") return res.end();
        createReadStream(info.path).pipe(res);
        return undefined;
      }
      return json(res, 200, {
        name: basename(display),
        path: info.path,
        relativePath: display,
        size: info.stat.size,
        preview: payload.preview,
        text: payload.text || "",
        note: payload.note,
      });
    } catch (error) {
      return sendFileError(res, error);
    }
  }
  // download: always attachment + octet-stream for untrusted; fileHeaders handles it
  const headers = fileHeaders({ mode: "download", filename: basename(display) });
  res.writeHead(200, { ...headers, "content-length": info.stat.size });
  if (req.method === "HEAD") return res.end();
  createReadStream(info.path).pipe(res);
  return undefined;
}

/**
 * 所有 POST /api/* 的统一关口：同源才收；带 body 时只收 JSON。
 * 浏览器跨站「简单请求」会带 text/plain、application/x-www-form-urlencoded、
 * multipart/form-data，这类请求不触发预检，所以必须在入口直接拒掉，不能靠 CORS。
 * 本地 curl 不带 Origin、请求体为空时都不受影响。
 */
function rejectUnsafePost(req, res, pathname) {
  if (!isTrustedOrigin(req)) {
    json(res, 403, { error: "untrusted origin", code: "origin" });
    return true;
  }
  if (pathname === "/api/upload") return false;
  const length = Number(req.headers["content-length"]);
  const hasBody = (Number.isFinite(length) && length > 0) || Boolean(req.headers["transfer-encoding"]);
  if (!hasBody) return false;
  const type = String(req.headers["content-type"] || "").split(";")[0].trim().toLowerCase();
  if (type !== "application/json") {
    json(res, 415, { error: "unsupported content type", code: "content_type" });
    return true;
  }
  return false;
}

const ALLOWED_COMMANDS = new Set([
  "get_state",
  "get_messages",
  "get_session_stats",
  "get_available_models",
  "get_available_thinking_levels",
  "get_commands",
  "set_model",
  "set_thinking_level",
  "set_session_name",
  "compact",
  "clear_queue",
  "steer",
  "follow_up",
]);

function routeCommand(name, payload) {
  const allowed = {
    "set_model": ["provider", "modelId"],
    "set_thinking_level": ["level"],
    "set_session_name": ["name"],
    "compact": [],
    "abort": [],
    "clear_queue": [],
    "steer": ["message", "images"],
    "follow_up": ["message", "images"],
  }[name];
  if (!allowed) throw new Error("unsupported command");
  const out = { type: name };
  for (const field of allowed) {
    if (payload[field] !== undefined) out[field] = payload[field];
  }
  return out;
}

async function handleApi(req, res, url) {
  const path = url.pathname;

  if (pool.isShuttingDown()) return json(res, 503, { error: "服务正在退出" });

  if (req.method === "GET" && path === "/api/auth/status") {
    return json(res, 200, {
      enabled: auth.enabled,
      authenticated: auth.isAuthenticated(req),
    });
  }

  if (req.method === "POST" && path === "/api/auth/login") {
    if (rejectUnsafePost(req, res, path)) return undefined;
    if (!auth.enabled) return json(res, 200, { ok: true, enabled: false });
    const limit = auth.checkRateLimit(req);
    if (limit.blocked) {
      return json(
        res,
        429,
        { error: "尝试次数过多，请 " + limit.retryAfterSec + " 秒后再试", code: "rate_limited" },
        { "retry-after": String(limit.retryAfterSec) },
      );
    }
    const body = await readBody(req, 16 * 1024);
    const password = typeof body.password === "string" ? body.password : "";
    if (!auth.verifyPassword(password)) {
      auth.recordFailure(req);
      return json(res, 401, { error: "密码错误", code: "bad_password" });
    }
    auth.clearFailures(req);
    return json(res, 200, { ok: true, enabled: true }, { "set-cookie": auth.loginCookie(req) });
  }

  if (req.method === "POST" && path === "/api/auth/logout") {
    if (rejectUnsafePost(req, res, path)) return undefined;
    return json(res, 200, { ok: true }, { "set-cookie": auth.logoutCookie(req) });
  }

  if (!auth.isAuthenticated(req)) {
    return json(res, 401, { error: "请先输入访问密码", code: "auth_required" });
  }

  if (!workspace && !SAFE_WITHOUT_WORKSPACE.has(path)) {
    return json(res, 400, { error: "请先选择工作目录" });
  }

  if (req.method === "GET" && path === "/api/bootstrap") {
    return json(res, 200, {
      workspace,
      needsWorkspace: !workspace,
      workspaceError: startupError || null,
      sessionsDir: workspace ? sessionsDir(workspace) : null,
      sessionRoot: sessionRoot(),
      platform: process.platform,
      canNativePick: process.platform === "darwin",
      authEnabled: auth.enabled,
      // 未选择时不调用 pi --version，避免起任何 pi 子进程。
      piVersion: workspace ? piVersionString() : null,
      ...sessionPageFromUrl(url),
    });
  }

  if (req.method === "GET" && path === "/api/workspace/list") {
    const rawPath = url.searchParams.get("path") || "";
    const rawHidden = url.searchParams.get("hidden") || "";
    const includeHidden = rawHidden === "1" || rawHidden === "true";
    const listed = listDirectories(rawPath, { fallbackDir: workspace || "", includeHidden });
    if (listed.error) return json(res, 400, { error: listed.error });
    return json(res, 200, listed);
  }

  if (req.method === "GET" && path === "/api/sessions") {
    return json(res, 200, sessionPageFromUrl(url));
  }

  if (req.method === "GET" && path === "/api/session/export") {
    return handleSessionExport(req, res, url);
  }

  if (req.method === "GET" && path === "/api/templates") {
    return json(res, 200, listTemplates(workspace));
  }

  if (req.method === "GET" && path === "/api/session-events") {
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-store, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    });
    res.write("retry: 2000\n\n");
    res.write("event: status\ndata: " + JSON.stringify({ statuses: pool.statusSnapshot() }) + "\n\n");
    pool.statusClients.add(res);
    const ping = setInterval(() => {
      try {
        res.write(": ping\n\n");
      } catch {
        /* ignore */
      }
    }, 15000);
    ping.unref?.();
    req.on("close", () => {
      clearInterval(ping);
      pool.statusClients.delete(res);
    });
    return undefined;
  }

  if (req.method === "GET" && path === "/api/events") {
    // 休眠会话被要求连事件流时，先唤醒真实进程（前端正常情况下只在活会话上连）。
    const bridge = await pool.ensureBridge(url.searchParams.get("key") || "");
    const since = Number(url.searchParams.get("since") || req.headers["last-event-id"] || 0);
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-store, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    });
    res.write("retry: 2000\n\n");

    if (since > 0) {
      for (const item of bridge.eventsSince(since)) {
        res.write("id: " + item.seq + "\nevent: pi\ndata: " + JSON.stringify(item.record) + "\n\n");
      }
    }

    res.write("event: hello\ndata: " + JSON.stringify({ seq: bridge.seq }) + "\n\n");
    bridge.clients.add(res);

    const ping = setInterval(() => {
      try {
        res.write(": ping\n\n");
      } catch {
        /* ignore */
      }
    }, 15000);
    ping.unref?.();

    req.on("close", () => {
      clearInterval(ping);
      bridge.clients.delete(res);
    });
    return undefined;
  }

  if ((req.method === "GET" || req.method === "HEAD") && path === "/api/file") {
    return handleFileRequest(req, res, url);
  }

  if (req.method !== "POST") return json(res, 404, { error: "not found" });

  if (rejectUnsafePost(req, res, path)) return undefined;

  if (path === "/api/upload") {
    const filename = parseFilenameHeader(req.headers["x-filename"]);
    let raw;
    try {
      raw = await readRawBody(req);
    } catch (error) {
      return sendFileError(res, error);
    }
    try {
      const saved = saveUpload(filename, raw);
      return json(res, 200, saved);
    } catch (error) {
      return sendFileError(res, error);
    }
  }

  const body = await readBody(req);

  if (path === "/api/sessions") {
    const include = Array.isArray(body && body.include) ? body.include : [];
    return json(res, 200, getSessions({ limit: sessionPageLimit(body && body.limit), include }));
  }

  if (path === "/api/uploads/cleanup") {
    const result = runUploadCleanup("manual");
    return json(res, 200, { ...result, ok: !result.aborted });
  }

  if (path === "/api/templates") {
    const action = String((body && body.action) || "");
    try {
      if (action === "save") return json(res, 200, saveTemplate(workspace, body));
      if (action === "delete") return json(res, 200, deleteTemplate(workspace, body));
      if (action === "reset") return json(res, 200, resetTemplates(workspace, body));
      return json(res, 400, { error: "不支持的模板操作", code: "bad_action" });
    } catch (error) {
      return json(res, error.status || 400, { error: error.message || "模板操作失败", code: error.code || "template_failed" });
    }
  }

  if (path === "/api/sessions/search") {
    return handleSessionSearch(req, res, body);
  }

  if (path === "/api/session/export") {
    return handleSessionExport(req, res, url, body);
  }

  if (path === "/api/session/branch") {
    return branchService.handleSessionBranch(req, res, body);
  }

  if (path === "/api/session/seen") {
    const id = String(body.key || "").replace(/^s:/, "");
    const item = pool.sessionRuntime.get(id);
    if (item) {
      item.seenAt = Date.now();
      item.errored = false;
      pool.broadcastStatus();
    }
    return json(res, 200, { ok: true });
  }

  if (path === "/api/workspace") {
    const checked = resolveWorkspace(body.path);
    if (!checked.path) return json(res, 400, { error: checked.error });

    // 页面主动切换才持久化；CLI/环境覆盖只在当次生效，不回写配置。
    const save = saveWorkspaceSetting(checked.path);
    workspace = checked.path;
    startupError = "";
    invalidateSessions();
    // 旧工作区的“保底保留”会话不属于新目录，清掉。
    sessionExtras.clear();
    // 只读打开的旧工作区会话也不能带到新目录。
    pool.clearDormant();
    log("workspace switched", workspace, save.ok ? "(saved)" : "(not saved)");
    // 明确反馈「工作区已切换，但保存失败」，且不记录配置正文。
    if (!save.ok) log("ERROR: 工作区设置保存失败：", save.error);
    return json(res, 200, {
      workspace,
      needsWorkspace: false,
      saved: save.ok,
      saveError: save.ok ? null : save.error,
      sessionsDir: sessionsDir(workspace),
      ...sessionPageFromUrl(url),
      piVersion: piVersionString(),
    });
  }

  if (path === "/api/workspace/pick") {
    if (process.platform !== "darwin") {
      return json(res, 501, { error: "当前系统暂不支持打开系统目录选择框" });
    }
    try {
      const picked = await new Promise((resolvePick, rejectPick) => {
        execFile(
          "/usr/bin/osascript",
          ["-e", 'POSIX path of (choose folder with prompt "选择 pi 的工作目录")'],
          { timeout: 180000, maxBuffer: 1024 * 1024 },
          (error, stdout, stderr) => {
            if (error) {
              rejectPick(Object.assign(error, { stderr }));
              return;
            }
            resolvePick(String(stdout || "").trim());
          },
        );
      });
      const chosen = picked.replace(/\/+$/, "") || "/";
      if (!chosen) return json(res, 200, { cancelled: true });
      return json(res, 200, { path: chosen });
    } catch (error) {
      const text = String(error.stderr || error.message || "");
      if (error.killed) return json(res, 500, { error: "选择超时，请重试" });
      if (text.includes("-128") || /cancel/i.test(text)) return json(res, 200, { cancelled: true });
      return json(res, 500, { error: "无法打开系统选择框：" + text.trim() });
    }
  }

  if (path === "/api/archive") {
    if (!isSessionFile(body.file, workspace)) return json(res, 400, { error: "invalid session file" });
    const target = resolve(body.file);
    const archive = readArchive();
    if (body.archived) {
      archive[target] = new Date().toISOString();
      // 归档的会话不再占置顶位。
      const pinned = readPinned();
      if (pinned[target]) {
        delete pinned[target];
        writePinned(pinned);
      }
    } else {
      delete archive[target];
    }
    writeArchive(archive);
    invalidateSessions();
    return json(res, 200, { archived: Boolean(body.archived) });
  }

  if (path === "/api/pin") {
    if (!isSessionFile(body.file, workspace)) return json(res, 400, { error: "invalid session file" });
    const target = resolve(body.file);
    const pinned = readPinned();
    if (body.pinned) pinned[target] = new Date().toISOString();
    else delete pinned[target];
    writePinned(pinned);
    invalidateSessions();
    return json(res, 200, { pinned: Boolean(body.pinned) });
  }

  if (path === "/api/session/delete") {
    if (!isSessionFile(body.file, workspace)) return json(res, 400, { error: "invalid session file" });
    const target = resolve(body.file);
    const archive = readArchive();
    if (archive[target]) {
      delete archive[target];
      writeArchive(archive);
    }
    const pinned = readPinned();
    if (pinned[target]) {
      delete pinned[target];
      writePinned(pinned);
    }
    pool.forgetDormantFile(target);
    const doomed = [];
    for (const [key, bridge] of pool.bridges) {
      if (bridge.sessionFile === target) doomed.push(key);
    }
    for (const key of doomed) {
      pool.sessionRuntime.delete(key.replace(/^s:/, ""));
      pool.bridgeDispose(key);
    }
    if (doomed.length) {
      pool.broadcastStatus();
      await new Promise((done) => setTimeout(done, 300));
    }
    try {
      unlinkSync(target);
    } catch (error) {
      if (error.code !== "ENOENT") {
        return json(res, 500, { error: "删除失败：" + error.message });
      }
    }
    invalidateSessions();
    log("deleted session", target);
    // 删掉的会话可能带着附件引用，稍后清一次没人引用的上传文件。
    scheduleUploadCleanup("session delete");
    return json(res, 200, { deleted: true });
  }

  if (path === "/api/session/new") {
    const bridge = await pool.openBridge(null);
    return json(res, 200, await pool.snapshot(bridge));
  }

  if (path === "/api/session/open") {
    if (!isSessionFile(body.file, workspace)) return json(res, 400, { error: "invalid session file" });
    const file = resolve(body.file);
    // lazy：已经有活进程就复用；否则只读磁盘生成快照，不 spawn pi。
    if (body.lazy === true) {
      const existing = pool.findLiveByFile(file);
      if (existing) {
        pool.forgetDormantFile(file);
        return json(res, 200, { ...(await pool.snapshot(existing)), dormant: false });
      }
      const dormant = buildDormantSnapshot({ file, workspace, catalog: pool.catalogSnapshot() });
      pool.rememberDormant(dormant.key, file);
      return json(res, 200, { ...dormant, ...getSessions() });
    }
    const bridge = await pool.openBridge(file);
    pool.forgetDormantFile(file);
    return json(res, 200, { ...(await pool.snapshot(bridge)), dormant: false });
  }

  if (path === "/api/session/snapshot") {
    const bridge = await pool.ensureBridge(body.key);
    return json(res, 200, await pool.snapshot(bridge));
  }

  // ------------------------------------------------------------------
  // fork 语义实测结论（2026-11-11，pi 1.5.0，隔离 session-dir 的一次性 RPC 会话）：
  // 1. get_fork_messages 只返回「当前分支」的用户消息 [{entryId, text}]，按时间顺序；
  //    fork 之后再取，列表会缩短为新分支上的用户消息（不是全部历史）。
  // 2. fork {entryId} 一定会新建会话文件并换掉 sessionId / sessionFile（实测磁盘多出一个
  //    .jsonl），get_messages 变成「该消息之前」的历史，被 fork 的那条及其回答都不在里面；
  //    返回的 data.text 就是被移除的那条用户消息原文，可直接回填输入框。
  // 3. data.cancelled === false；扩展可通过 session_before_fork 取消（本次没造出该场景），
  //    按 cancelled === true 处理；无效 entryId 返回 success:false / "Invalid entry ID for forking"。
  // 4. 带图片的用户消息：get_fork_messages.text 和 fork 返回的 text 都只剩文字，图片会丢，
  //    所以前端对带图消息禁用编辑 / 重新生成。
  // 结论按实测写，实现不按猜测；实验会话用完即删，没有动用户已有会话。
  // ------------------------------------------------------------------
  if (path === "/api/fork") {
    return branchService.handleFork(req, res, body);
  }

  // 每轮结束后前端要拿到最新的 entryId 和历史版本映射，
  // 又不值得为此拉整份快照，单独给一个轻量入口。
  if (path === "/api/fork-messages") {
    const bridge = await pool.ensureBridge(body.key);
    const response = await pool.command(bridge, { type: "get_fork_messages" });
    const { forkMessages, branchMap } = await pool.forkAndBranch(bridge, response.data?.messages || []);
    return json(res, 200, { forkMessages, branchMap });
  }

  if (path === "/api/chat") {
    const bridge = await pool.ensureBridge(body.key);
    const message = String(body.message || "");
    if (!message.trim() && !(body.images || []).length) {
      return json(res, 400, { error: "empty message" });
    }
    if (reservedTreeCommand(message)) {
      return json(res, 400, {
        error: "这是内部导航命令，请使用「编辑」或「重新生成」，不要当作普通消息发送。",
        code: "reserved_command",
      });
    }
    const payload = { type: "prompt", message };
    if (body.images?.length) {
      payload.images = body.images;
    } else if (body.behavior && bridge.queuedImages.has(message)) {
      // 重新排队时前端可能已经丢了图片（刷新过页面 / 缓存被取走），用暂存补回来。
      payload.images = bridge.queuedImages.get(message);
    }
    if (body.behavior) payload.streamingBehavior = body.behavior;
    const started = await bridge.send(payload);
    if (!started.success) return json(res, 400, { error: started.error || "prompt rejected" });
    if (body.behavior && body.images?.length) pool.rememberQueuedImages(bridge, message, body.images);
    return json(res, 200, { disposition: started.data?.disposition || "started" });
  }

  if (path === "/api/command") {
    const bridge = await pool.ensureBridge(body.key);
    const name = String(body.command?.type || "");
    if (!ALLOWED_COMMANDS.has(name)) {
      return json(res, 400, { error: "command not allowed: " + name });
    }
    const response = await bridge.send(routeCommand(name, body.command), name === "compact" ? 180000 : 60000);
    // clear_queue 只返回文本；把暂存的图片一并带回去，前端重排 / 退回输入框才不丢图。
    if (name === "clear_queue" && response.success && response.data) {
      const texts = [...(response.data.steering || []), ...(response.data.followUp || [])];
      const images = {};
      for (const text of texts) {
        const stored = bridge.queuedImages && bridge.queuedImages.get(text);
        if (stored && stored.length) images[text] = stored;
      }
      response.data.images = images;
    }
    return json(res, 200, { success: response.success, data: response.data || null, error: response.error || null });
  }

  if (path === "/api/abort") {
    const bridge = await pool.ensureBridge(body.key);
    const response = await bridge.send({ type: "abort" }, 180000);
    if (!response.success) {
      return json(res, 400, { error: response.error || "abort failed" });
    }
    // 本地幂等收敛：abort 已生效就先放开运行态，不等 agent_settled / agent_end。
    // 后续真正的 agent_settled 再执行一遍无副作用；清掉失效的确认弹窗记录，
    // 否则它会一直被算成「会话忙」。
    bridge.streaming = false;
    bridge.pendingUi.clear();
    pool.setRunning(bridge, false, true, false);
    return json(res, 200, { success: true, error: null });
  }

  if (path === "/api/ui") {
    const bridge = pool.bridgeFor(body.key);
    const id = String(body.id || "");
    bridge.pendingUi.delete(id);
    const response = await bridge.respondUi(id, body.payload || {});
    return json(res, 200, { success: response.success });
  }

  if (path === "/api/rename") {
    const bridge = await pool.ensureBridge(body.key);
    const name = String(body.name || "").slice(0, 120);
    const response = await bridge.send({ type: "set_session_name", name });
    invalidateSessions();
    if (!response.success) return json(res, 400, { error: response.error || "rename failed" });
    return json(res, 200, { success: true });
  }

  if (path === "/api/stats") {
    const bridge = await pool.ensureBridge(body.key);
    const response = await pool.command(bridge, { type: "get_session_stats" });
    return json(res, 200, response.data || {});
  }

  return json(res, 404, { error: "not found" });
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://" + (req.headers.host || "localhost"));
    if (url.pathname.startsWith("/api/")) {
      await handleApi(req, res, url);
      return;
    }
    if (serveStatic(PUBLIC_DIR, req, res)) return;
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" }).end("Not found");
  } catch (error) {
    if (!res.headersSent) json(res, 400, { error: String(error.message || error) });
    else res.end();
  }
});

server.listen(PORT, HOST, () => {
  log("listening on http://" + HOST + ":" + PORT);
  log("workspace", workspace || "(未选择，等待页面选择)");
  if (auth.enabled) log("auth", "password protection enabled");
  if (workspace) log("pi", piVersionString());
});

pool.startSweeper();

function shutdown(signal) {
  return pool.shutdown({ signal, server, titleJobs: autoTitle.titleJobs });
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGHUP", () => shutdown("SIGHUP"));
