import { createServer } from "node:http";
import { createReadStream, realpathSync, statSync, unlinkSync } from "node:fs";
import { execFile } from "node:child_process";
import { basename, dirname, extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { buildEnv } from "./lib/pi-bridge.js";
import { isSessionFile, listSessionPage, sessionsDir, sessionRoot } from "./lib/sessions.js";
import { readSessionGroups, updateSessionGroups } from "./lib/session-groups.js";
import { exportSessionFile, searchWorkspaceSessions } from "./lib/history.js";
import { reservedTreeCommand, samePath } from "./lib/tree-nav.js";
import {
  FileAccessError, classifyFile, cleanupUnreferencedUploads, ensureVideoPoster, fileHeaders,
  imageMediaType, isTrustedOrigin, parseFilenameHeader, previewPayload,
  readRawBody, resolveSessionImage, resolveWorkspaceFile, saveUpload, videoMediaType,
} from "./lib/files.js";
import {
  accessRoots, configureAccessRoots, expandHomePath, listDirectories, readArchive, readFlags, readPinned, readSettings,
  readWorkspaceAllowlist, resolveWorkspace, saveWorkspaceSetting, writeArchive, writePinned,
  writeWorkspaceAllowlist,
} from "./lib/config.js";
import { AUTH_COOKIE_NAME, createAuth } from "./lib/auth.js";
import { createGuestAccessManager, createGuestRuntimeAuth } from "./lib/guest-access.js";
import { createBridgePool, piEvent } from "./lib/bridge-pool.js";
import { createAutoTitle } from "./lib/auto-title.js";
import { createBranchService } from "./lib/branch-service.js";
import { buildDormantSnapshot } from "./lib/dormant.js";
import { deleteTemplate, listTemplates, resetTemplates, saveTemplate } from "./lib/templates.js";

const PUBLIC_DIR = join(dirname(fileURLToPath(import.meta.url)), "public");
const REAL_PUBLIC_DIR = realpathSync(PUBLIC_DIR);
const MIME = {
  ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8", ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
  ".gif": "image/gif", ".webp": "image/webp", ".ico": "image/x-icon",
  ".woff2": "font/woff2", ".woff": "font/woff", ".txt": "text/plain; charset=utf-8", ".map": "application/json; charset=utf-8",
};

const SAFE_WITHOUT_WORKSPACE = new Set([
  "/api/auth/status", "/api/auth/login", "/api/auth/logout", "/api/bootstrap",
  "/api/sessions", "/api/session-events", "/api/workspace", "/api/workspace/pick",
  "/api/workspace/list", "/api/templates", "/api/workspace/allowed", "/api/guest-workspaces",
  "/api/guest-settings", "/api/session-image",
]);

const COMMAND_FIELDS = {
  get_state: [], get_messages: [], get_session_stats: [], get_available_models: [],
  get_available_thinking_levels: [], get_commands: [], compact: [], clear_queue: [],
  set_model: ["provider", "modelId"], set_thinking_level: ["level"], set_session_name: ["name"],
  steer: ["message", "images"], follow_up: ["message", "images"],
};

const flags = readFlags(process.argv.slice(2));
const PORT = Number(flags.port || process.env.PORT || process.env.PI_WEBUI_PORT || 30142);
const HOST = flags.host || process.env.HOST || "127.0.0.1";
const auth = createAuth({ password: flags.password || process.env.PI_PASSWORD || "", ttlHours: process.env.PI_PASSWORD_TTL_HOURS, cookieName: process.env.PI_AUTH_COOKIE_NAME || AUTH_COOKIE_NAME });
const ALLOWED_WORKSPACES_FILE = expandHomePath(process.env.PI_ALLOWED_WORKSPACES_FILE || "");
const WORKSPACE_LOCKED = Boolean(ALLOWED_WORKSPACES_FILE);
const GUEST_WORKSPACES_FILE = !WORKSPACE_LOCKED ? expandHomePath(process.env.PI_GUEST_WORKSPACES_FILE || "") : "";
const GUEST_ACCESS_FILE = expandHomePath(process.env.PI_GUEST_ACCESS_FILE || "")
  || (WORKSPACE_LOCKED ? join(dirname(ALLOWED_WORKSPACES_FILE), "guest-access.json")
    : GUEST_WORKSPACES_FILE ? join(dirname(GUEST_WORKSPACES_FILE), "guest-access.json") : "");
const GUEST_PORT = !WORKSPACE_LOCKED ? Number(process.env.PI_GUEST_PORT || 0) : 0;
const guestAccessManager = !WORKSPACE_LOCKED && GUEST_ACCESS_FILE
  ? createGuestAccessManager({ file: GUEST_ACCESS_FILE, ownerAuth: auth, guestPort: GUEST_PORT })
  : null;
const log = (...args) => console.log("[easy-pi-webui]", ...args);

let workspace = null;
let startupError = "";
{
  const settings = readSettings();
  configureAccessRoots(settings);
  const override = flags.workspace || process.env.PI_WORKSPACE || "";
  if (override) {
    const checked = resolveWorkspace(override);
    if (checked.path) workspace = checked.path;
    else startupError = (flags.workspace ? "--workspace" : "PI_WORKSPACE") + " 指定的工作目录无效：" + checked.error;
  } else if (settings.error) {
    startupError = "本机配置读取失败：" + settings.error + "；请在页面重新选择工作目录";
  } else if (settings.data?.workspace) {
    const checked = resolveWorkspace(settings.data.workspace);
    if (checked.path) workspace = checked.path;
    else startupError = "保存的工作目录已失效：" + checked.error + "；请在页面重新选择工作目录";
  }
  if (startupError) log("ERROR:", startupError);
}

let piVersion = null;
let piVersionInFlight = null;
let sessionCache = { at: 0, page: null, signature: "" };
const sessionExtras = new Set();
const MAX_SESSION_EXTRAS = 5;
const SESSION_PAGE_SIZE = 80;
const SESSION_PAGE_MAX = 1000;

function piVersionString() {
  if (piVersion) return Promise.resolve(piVersion);
  if (piVersionInFlight) return piVersionInFlight;
  piVersionInFlight = new Promise((done) => {
    execFile(process.env.PI_BIN || "pi", ["--version"], { encoding: "utf8", timeout: 8000, env: buildEnv() }, (err, stdout) => {
      piVersionInFlight = null;
      const v = !err ? String(stdout || "").trim() : "";
      if (v) { piVersion = v; done(v); } else done("unknown");
    });
  });
  return piVersionInFlight;
}

function rememberSessionExtras(files) {
  for (const file of files || []) {
    if (typeof file !== "string" || !file.endsWith(".jsonl")) continue;
    try {
      const target = resolve(file);
      sessionExtras.delete(target);
      sessionExtras.add(target);
    } catch { /* ignore */ }
  }
  while (sessionExtras.size > MAX_SESSION_EXTRAS) sessionExtras.delete(sessionExtras.values().next().value);
}

let uploadCleanupTimer = 0;
function scheduleUploadCleanup(reason) {
  if (uploadCleanupTimer) return;
  uploadCleanupTimer = setTimeout(() => { uploadCleanupTimer = 0; runUploadCleanup(reason); }, 1500);
  uploadCleanupTimer.unref?.();
}

function runUploadCleanup(reason) {
  try {
    const r = cleanupUnreferencedUploads({ sessionRoots: [sessionRoot()] });
    if (r.deleted.length) log(`uploads cleanup (${reason}): removed ${r.deleted.length} file(s), ${r.freedBytes} bytes`);
    else if (r.aborted) log(`uploads cleanup (${reason}) skipped: ${r.aborted}`);
    return r;
  } catch (error) {
    log(`uploads cleanup (${reason}) failed:`, error.message);
    return { checked: 0, deleted: [], freedBytes: 0, aborted: "error" };
  }
}

function sessionPageLimit(raw) {
  const v = Number(raw);
  return Number.isFinite(v) && v > 0 ? Math.min(SESSION_PAGE_MAX, Math.max(SESSION_PAGE_SIZE, Math.floor(v))) : SESSION_PAGE_SIZE;
}

function getSessions({ limit = SESSION_PAGE_SIZE, include = [] } = {}) {
  if (!workspace) return { sessions: [], total: 0, hasMore: false, limit };
  rememberSessionExtras(include);
  const now = Date.now();
  const signature = limit + "|" + [...sessionExtras].sort().join("\n");
  if (sessionCache.page && now - sessionCache.at < 2500 && sessionCache.signature === signature) return sessionCache.page;
  const archive = readArchive();
  const pinned = readPinned();
  const sessionGroups = readSessionGroups(workspace);
  // 各组的「展开全部」也要能显示普通分页范围外的会话。
  const page = listSessionPage(workspace, {
    limit, include: [...sessionExtras, ...Object.keys(sessionGroups.byFile), ...Object.keys(pinned), ...Object.keys(archive)],
  });
  page.sessionGroups = sessionGroups;
  page.limit = limit;
  page.sessions = page.sessions.map((s) => ({ ...s, archived: Boolean(archive[s.file]), pinned: Boolean(pinned[s.file]) }));
  sessionCache = { at: now, page, signature };
  return page;
}

const sessionPageFromUrl = (url) => getSessions({
  limit: sessionPageLimit(url?.searchParams.get("limit")),
  include: url ? url.searchParams.getAll("include") : [],
});
const invalidateSessions = () => { sessionCache.at = 0; };

function syncLockedWorkspace() {
  if (!WORKSPACE_LOCKED) return [];
  const allowed = readWorkspaceAllowlist(ALLOWED_WORKSPACES_FILE).validPaths;
  const isAllowed = (target) => Boolean(target) && allowed.some((item) => samePath(item, target));
  let next = workspace;
  if (!isAllowed(next)) {
    const saved = readSettings().data?.workspace;
    const savedMatch = saved && allowed.find((item) => samePath(item, saved));
    if (savedMatch) next = savedMatch;
    else if (allowed.length > 0) next = allowed[0];
    else {
      next = null;
      startupError = "管理员暂未配置可用工作目录，请联系管理员添加。";
    }
  }
  if (next !== workspace) {
    workspace = next;
    invalidateSessions();
    sessionExtras.clear();
    pool.clearDormant();
    if (workspace && startupError) startupError = "";
  }
  return allowed;
}

function json(res, status, payload, extraHeaders) {
  const raw = Buffer.from(JSON.stringify(payload), "utf8");
  const acceptEncoding = String(res.req?.headers?.["accept-encoding"] || "");
  const useGzip = /gzip/i.test(acceptEncoding) && raw.length >= 2048;
  const body = useGzip ? gzipSync(raw, { level: 6 }) : raw;
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": body.length,
    "cache-control": "no-store",
    ...(useGzip ? { "content-encoding": "gzip", "vary": "Accept-Encoding" } : {}),
    ...(extraHeaders || {}),
  });
  res.end(body);
}

const sendFileError = (res, err) =>
  err instanceof FileAccessError
    ? json(res, err.status, { error: err.message, code: err.code })
    : json(res, 400, { error: err.message || String(err) });

function streamFile(req, res, filePath, headers, size) {
  const base = { ...headers, "accept-ranges": "bytes" };
  const rangeHeader = req.headers?.range;
  if (typeof rangeHeader === "string" && /^bytes=/i.test(rangeHeader) && !rangeHeader.includes(",")) {
    const fail = () => {
      res.writeHead(416, { ...base, "content-range": "bytes */" + size, "content-length": 0 });
      res.end();
    };
    const m = rangeHeader.match(/^bytes=(\d*)-(\d*)$/i);
    if (!m || (!m[1] && !m[2]) || size === 0) return fail();
    let start, end;
    if (!m[1]) {
      const suffix = Number(m[2]);
      if (!Number.isSafeInteger(suffix) || suffix <= 0) return fail();
      start = Math.max(0, size - suffix);
      end = size - 1;
    } else {
      start = Number(m[1]);
      const rawEnd = m[2] ? Number(m[2]) : size - 1;
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(rawEnd)) return fail();
      end = m[2] ? Math.min(rawEnd, size - 1) : size - 1;
      if (start >= size || start > end) return fail();
    }
    res.writeHead(206, {
      ...base,
      "content-range": "bytes " + start + "-" + end + "/" + size,
      "content-length": end - start + 1,
    });
    if (req.method === "HEAD") { res.end(); return; }
    const stream = createReadStream(filePath, { start, end });
    res.on("close", () => { if (!res.writableEnded) stream.destroy(); });
    stream.on("error", () => {
      if (!res.headersSent) res.writeHead(404).end("Not found");
      else res.destroy();
    });
    stream.pipe(res);
    return;
  }
  res.writeHead(200, { ...base, "content-length": size });
  if (req.method === "HEAD" || size === 0) { res.end(); return; }
  const stream = createReadStream(filePath);
  res.on("close", () => { if (!res.writableEnded) stream.destroy(); });
  stream.on("error", () => {
    if (!res.headersSent) res.writeHead(404).end("Not found");
    else res.destroy();
  });
  stream.pipe(res);
}

function serveStatic(req, res) {
  if (req.method !== "GET" && req.method !== "HEAD") return false;
  let pathname;
  try { pathname = decodeURIComponent(new URL(req.url, "http://localhost").pathname); } catch { return false; }
  if (pathname === "/") pathname = "/index.html";
  const full = normalize(join(PUBLIC_DIR, pathname));
  if (full !== PUBLIC_DIR && !full.startsWith(PUBLIC_DIR + sep)) {
    res.writeHead(403).end("forbidden");
    return true;
  }
  let realFull, stat;
  try {
    realFull = realpathSync(full);
    if (realFull !== REAL_PUBLIC_DIR && !realFull.startsWith(REAL_PUBLIC_DIR + sep)) {
      res.writeHead(403).end("forbidden");
      return true;
    }
    stat = statSync(realFull);
  } catch { return false; }
  if (!stat.isFile()) return false;
  streamFile(req, res, realFull, {
    "content-type": MIME[extname(realFull).toLowerCase()] || "application/octet-stream",
    "cache-control": "no-store",
  }, stat.size);
  return true;
}

function openSSE(req, res, clientSet, initChunks, isAllowed) {
  res.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-store, no-transform",
    connection: "keep-alive",
    "x-accel-buffering": "no",
  });
  res.write("retry: 2000\n\n");
  for (const chunk of initChunks) res.write(chunk);
  clientSet.add(res);
  const ping = setInterval(() => {
    if (isAllowed && !isAllowed()) { try { res.end(); } catch { /* ignore */ } return; }
    try { res.write(": ping\n\n"); } catch { /* ignore */ }
  }, 15000);
  ping.unref?.();
  req.on("close", () => { clearInterval(ping); clientSet.delete(res); });
}

function readBody(req, limit = 32 * 1024 * 1024) {
  return new Promise((done, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > limit) { reject(new Error("request body too large")); req.destroy(); return; }
      chunks.push(c);
    });
    req.on("end", () => {
      if (!chunks.length) return done({});
      try { done(JSON.parse(Buffer.concat(chunks).toString("utf8"))); } catch { reject(new Error("invalid JSON body")); }
    });
    req.on("error", reject);
  });
}

function rejectUnsafePost(req, res, pathname) {
  if (!isTrustedOrigin(req)) { json(res, 403, { error: "untrusted origin", code: "origin" }); return true; }
  if (pathname === "/api/upload") return false;
  const len = Number(req.headers["content-length"]);
  if (!((Number.isFinite(len) && len > 0) || req.headers["transfer-encoding"])) return false;
  const type = String(req.headers["content-type"] || "").split(";")[0].trim().toLowerCase();
  if (type !== "application/json") { json(res, 415, { error: "unsupported content type", code: "content_type" }); return true; }
  return false;
}

const pool = createBridgePool({
  getWorkspace: () => workspace, getSessions, invalidateSessions, log,
  canNotify: (cwd) => !WORKSPACE_LOCKED || readWorkspaceAllowlist(ALLOWED_WORKSPACES_FILE).validPaths.some((path) => samePath(path, cwd)),
});
const autoTitle = createAutoTitle({ pool, getWorkspace: () => workspace, isShuttingDown: () => pool.isShuttingDown(), invalidateSessions, log });
pool.setAutoNamer(autoTitle.maybeAutoName);
const branchService = createBranchService({ pool, getWorkspace: () => workspace, invalidateSessions, log, json });
if (WORKSPACE_LOCKED) syncLockedWorkspace();

function disconnectGuestClients() {
  for (const res of pool.statusClients) try { res.end(); } catch { /* ignore */ }
  pool.statusClients.clear();
  for (const [key, b] of [...pool.bridges]) {
    for (const res of b.clients) try { res.end(); } catch { /* ignore */ }
    b.clients.clear();
    pool.bridgeDispose(key);
  }
}

const guestRuntimeAuth = WORKSPACE_LOCKED && GUEST_ACCESS_FILE
  ? createGuestRuntimeAuth({
    file: GUEST_ACCESS_FILE,
    fallbackAuth: auth,
    ttlHours: process.env.PI_PASSWORD_TTL_HOURS,
    cookieName: process.env.PI_AUTH_COOKIE_NAME || AUTH_COOKIE_NAME,
    onChange: (mode) => {
      log("guest access updated:", mode);
      disconnectGuestClients();
    },
    log,
  })
  : null;

const isRequestAuthenticated = (req) => (guestRuntimeAuth ? guestRuntimeAuth.isAuthenticated(req) : auth.isAuthenticated(req));
const isAuthEnabled = () => (guestRuntimeAuth ? guestRuntimeAuth.isEnabled() : auth.enabled);

async function handleSessionExport(req, res, url) {
  if (req.headers.origin && !isTrustedOrigin(req)) return json(res, 403, { error: "untrusted origin", code: "origin" });
  if (!workspace) return json(res, 400, { error: "请先选择工作目录" });
  const file = url.searchParams.get("file") || "";
  const format = url.searchParams.get("format") || "md";
  try {
    let streaming = false;
    for (const b of pool.bridges.values()) if (b.sessionFile && samePath(b.sessionFile, file) && b.streaming) { streaming = true; break; }
    const exported = await exportSessionFile(file, workspace, { format, streaming });
    const payload = Buffer.from(exported.body, "utf8");
    res.writeHead(200, { ...exported.headers, "content-length": payload.length });
    res.end(payload);
  } catch (error) {
    return sendFileError(res, error);
  }
}

async function handleFileRequest(req, res, url) {
  const mode = url.searchParams.get("mode") || "meta";
  if (!["meta", "preview", "download", "poster"].includes(mode)) return json(res, 400, { error: "unsupported mode" });
  let info;
  try { info = resolveWorkspaceFile(workspace, url.searchParams.get("path") || ""); } catch (e) { return sendFileError(res, e); }
  const classify = classifyFile(info.path);
  const display = info.relativePath || info.path;
  const name = basename(display);
  if (mode === "meta") {
    return json(res, 200, { name, path: info.path, relativePath: display, size: info.stat.size, mtimeMs: Math.trunc(info.stat.mtimeMs), preview: classify.preview, note: classify.note, office: classify.office });
  }
  if (mode === "poster") {
    if (classify.preview !== "video") {
      res.writeHead(404, { "cache-control": "no-store" });
      res.end();
      return;
    }
    const poster = await ensureVideoPoster(info.path, info.stat);
    if (!poster.ok) {
      res.writeHead(404, { "cache-control": "no-store" });
      res.end();
      return;
    }
    const headers = {
      ...fileHeaders({ mode: "preview", filename: name + ".jpg", mediaType: "image/jpeg" }),
      "cache-control": "private, max-age=300",
    };
    return streamFile(req, res, poster.path, headers, poster.size);
  }
  if (mode === "preview") {
    try {
      const payload = previewPayload(info.path, classify);
      if (payload.preview === "image") {
        return streamFile(req, res, info.path, fileHeaders({ mode: "preview", filename: name, mediaType: imageMediaType(info.path) }), info.stat.size);
      }
      if (payload.preview === "video") {
        return streamFile(req, res, info.path, fileHeaders({ mode: "preview", filename: name, mediaType: videoMediaType(info.path) }), info.stat.size);
      }
      return json(res, 200, { name, path: info.path, relativePath: display, size: info.stat.size, preview: payload.preview, text: payload.text || "", note: payload.note });
    } catch (e) { return sendFileError(res, e); }
  }
  return streamFile(req, res, info.path, fileHeaders({ mode: "download", filename: name }), info.stat.size);
}

function toggleSessionFlag(res, file, on, isArchive) {
  if (!isSessionFile(file, workspace)) return json(res, 400, { error: "invalid session file" });
  const target = resolve(file);
  const [readSelf, writeSelf, readOther, writeOther, key] = isArchive
    ? [readArchive, writeArchive, readPinned, writePinned, "archived"]
    : [readPinned, writePinned, readArchive, writeArchive, "pinned"];
  const selfMap = readSelf();
  if (on) {
    selfMap[target] = new Date().toISOString();
    const otherMap = readOther();
    if (otherMap[target]) {
      delete otherMap[target];
      if (!writeOther(otherMap)) return json(res, 500, { error: "保存失败" });
    }
  } else {
    delete selfMap[target];
  }
  if (!writeSelf(selfMap)) return json(res, 500, { error: "保存失败" });
  invalidateSessions();
  return json(res, 200, { [key]: Boolean(on) });
}

async function handleApi(req, res, url) {
  const path = url.pathname;
  if (pool.isShuttingDown()) return json(res, 503, { error: "服务正在退出" });

  if (req.method === "GET" && path === "/api/auth/status") {
    if (guestRuntimeAuth) return json(res, 200, guestRuntimeAuth.status(req));
    return json(res, 200, { enabled: auth.enabled, authenticated: auth.isAuthenticated(req) });
  }
  if (req.method === "POST" && path === "/api/auth/login") {
    if (rejectUnsafePost(req, res, path)) return;
    if (!guestRuntimeAuth && !auth.enabled) return json(res, 200, { ok: true, enabled: false });
    if (guestRuntimeAuth) {
      const body = await readBody(req, 16 * 1024);
      const r = await guestRuntimeAuth.login(req, typeof body.password === "string" ? body.password : "");
      return json(res, r.status, r.body, r.headers);
    }
    const limit = auth.beginAttempt(req);
    if (limit.blocked) {
      return json(res, 429, { error: `尝试次数过多，请 ${limit.retryAfterSec} 秒后再试`, code: "rate_limited" }, { "retry-after": String(limit.retryAfterSec) });
    }
    const body = await readBody(req, 16 * 1024);
    if (!auth.verifyPassword(typeof body.password === "string" ? body.password : "")) {
      return json(res, 401, { error: "密码错误", code: "bad_password" });
    }
    auth.clearFailures(req);
    return json(res, 200, { ok: true, enabled: true }, { "set-cookie": auth.loginCookie(req) });
  }
  if (req.method === "POST" && path === "/api/auth/logout") {
    if (rejectUnsafePost(req, res, path)) return;
    const cookie = guestRuntimeAuth ? guestRuntimeAuth.logoutCookie(req) : auth.logoutCookie(req);
    return json(res, 200, { ok: true }, { "set-cookie": cookie });
  }
  if (!isRequestAuthenticated(req)) {
    const disabled = Boolean(guestRuntimeAuth?.isDisabled());
    return json(res, 401, {
      error: disabled ? "主人尚未启用访客访问" : "请先输入访问密码",
      code: "auth_required",
      ...(disabled ? { disabled: true } : {}),
    });
  }
  const allowedWorkspaces = WORKSPACE_LOCKED ? syncLockedWorkspace() : [];
  if (!workspace && !SAFE_WITHOUT_WORKSPACE.has(path)) return json(res, 400, { error: "请先选择工作目录" });

  if ((req.method === "GET" || req.method === "HEAD") && path === "/api/session-image") {
    const id = url.searchParams.get("id") || "";
    const variant = url.searchParams.get("variant") === "full" ? "full" : "thumb";
    const img = await resolveSessionImage(id, variant);
    if (!img.ok) {
      res.writeHead(img.status || 404, { "cache-control": "no-store" });
      res.end();
      return;
    }
    return streamFile(req, res, img.path, {
      ...fileHeaders({ mode: "preview", filename: img.filename, mediaType: img.mediaType }),
      "cache-control": "private, max-age=86400, immutable",
    }, img.size);
  }

  if (req.method === "GET") {
    if (path === "/api/workspace/allowed") {
      return json(res, 200, { locked: WORKSPACE_LOCKED, workspace, workspaces: WORKSPACE_LOCKED ? allowedWorkspaces : null });
    }
    if (path === "/api/guest-workspaces") {
      if (!GUEST_WORKSPACES_FILE) return json(res, 404, { error: "未启用访客目录管理" });
      return json(res, 200, {
        ...readWorkspaceAllowlist(GUEST_WORKSPACES_FILE),
        guestAccess: guestAccessManager ? guestAccessManager.status() : null,
      });
    }
    if (path === "/api/guest-settings") {
      if (!guestAccessManager) return json(res, 404, { error: "未启用访客密码管理" });
      return json(res, 200, guestAccessManager.status());
    }
    if (path === "/api/bootstrap") {
      return json(res, 200, {
        workspace, needsWorkspace: !workspace, workspaceError: startupError || null,
        workspaceLocked: WORKSPACE_LOCKED, allowedWorkspaces: WORKSPACE_LOCKED ? allowedWorkspaces : null,
        guestWorkspacesEnabled: Boolean(GUEST_WORKSPACES_FILE),
        guestAccessEnabled: Boolean(guestAccessManager),
        sessionsDir: workspace ? sessionsDir(workspace) : null, sessionRoot: sessionRoot(),
        accessRoots: WORKSPACE_LOCKED ? null : accessRoots,
        platform: process.platform, canNativePick: !WORKSPACE_LOCKED && accessRoots === null && process.platform === "darwin",
        authEnabled: isAuthEnabled(), piVersion: workspace ? await piVersionString() : null,
        ...sessionPageFromUrl(url),
      });
    }
    if (path === "/api/workspace/list") {
      if (WORKSPACE_LOCKED) return json(res, 403, { error: "当前入口仅限使用管理员分配的工作目录", code: "workspace_locked" });
      const h = url.searchParams.get("hidden") || "";
      const listed = listDirectories(url.searchParams.get("path") || "", { fallbackDir: workspace || "", includeHidden: h === "1" || h === "true" });
      return json(res, listed.error ? listed.status || 400 : 200, listed.error ? { error: listed.error } : listed);
    }
    if (path === "/api/sessions") return json(res, 200, sessionPageFromUrl(url));
    if (path === "/api/session/export") return handleSessionExport(req, res, url);
    if (path === "/api/templates") return json(res, 200, listTemplates(workspace));
    if (path === "/api/session-events") {
      return openSSE(req, res, pool.statusClients, ["event: status\ndata: " + JSON.stringify({ statuses: pool.statusSnapshot() }) + "\n\n"], () => isRequestAuthenticated(req));
    }
    if (path === "/api/events") {
      const file = url.searchParams.get("file") || "";
      const bridge = await pool.ensureBridge(url.searchParams.get("key") || "", { file });
      const since = Number(url.searchParams.get("since") || req.headers["last-event-id"] || 0);
      const replay = bridge.eventsSince(since);
      const missed = replay === null;
      const chunks = replay?.map(piEvent) || [];
      chunks.push("event: hello\ndata: " + JSON.stringify({ seq: bridge.seq, missed }) + "\n\n");
      return openSSE(req, res, bridge.clients, chunks, () => isRequestAuthenticated(req));
    }
    if (path === "/api/file") return handleFileRequest(req, res, url);
    return json(res, 404, { error: "not found" });
  }
  if (req.method === "HEAD" && path === "/api/file") return handleFileRequest(req, res, url);
  if (req.method !== "POST") return json(res, 404, { error: "not found" });
  if (rejectUnsafePost(req, res, path)) return;

  if (path === "/api/upload") {
    try {
      return json(res, 200, saveUpload(parseFilenameHeader(req.headers["x-filename"]), await readRawBody(req)));
    } catch (error) { return sendFileError(res, error); }
  }

  const body = await readBody(req);

  if (path === "/api/sessions") {
    const page = getSessions({ limit: sessionPageLimit(body?.limit), include: Array.isArray(body?.include) ? body.include : [] });
    return json(res, 200, { workspace, ...page });
  }
  if (path === "/api/uploads/cleanup") {
    const r = runUploadCleanup("manual");
    return json(res, 200, { ...r, ok: !r.aborted });
  }
  if (path === "/api/templates") {
    const fn = { save: saveTemplate, delete: deleteTemplate, reset: resetTemplates }[String(body?.action || "")];
    if (!fn) return json(res, 400, { error: "不支持的模板操作", code: "bad_action" });
    try { return json(res, 200, fn(workspace, body)); }
    catch (e) { return json(res, e.status || 400, { error: e.message || "模板操作失败", code: e.code || "template_failed" }); }
  }
  if (path === "/api/sessions/search") {
    try { return json(res, 200, await searchWorkspaceSessions(workspace, body?.q, { archive: readArchive(), pinned: readPinned() })); }
    catch (e) { return sendFileError(res, e); }
  }
  if (path === "/api/session/branch") return branchService.handleSessionBranch(res, body);

  if (path === "/api/session/seen") {
    const item = pool.sessionRuntime.get(String(body.key || "").replace(/^s:/, ""));
    if (item) { item.seenAt = Date.now(); item.errored = false; pool.broadcastStatus(); }
    return json(res, 200, { ok: true });
  }
  if (path === "/api/guest-settings") {
    if (!guestAccessManager) return json(res, 404, { error: "未启用访客密码管理" });
    try {
      return json(res, 200, await guestAccessManager.settings(body));
    } catch (err) {
      const status = Number.isInteger(err?.statusCode) ? err.statusCode : 500;
      return json(res, status, { error: err?.message || "更新访客密码失败", ...(err?.code ? { code: err.code } : {}) });
    }
  }
  if (path === "/api/guest-workspaces") {
    if (!GUEST_WORKSPACES_FILE) return json(res, 404, { error: "未启用访客目录管理" });
    const guestAccess = guestAccessManager ? guestAccessManager.status() : null;
    const action = String(body?.action || "");
    if (action === "add") {
      const checked = resolveWorkspace(body?.path);
      if (!checked.path) return json(res, checked.status || 400, { error: checked.error || "目录无法访问" });
      const current = readWorkspaceAllowlist(GUEST_WORKSPACES_FILE);
      const paths = current.items.map((item) => item.path);
      if (paths.some((p) => p === checked.path || samePath(p, checked.path))) {
        return json(res, 200, { ...readWorkspaceAllowlist(GUEST_WORKSPACES_FILE), guestAccess, alreadyExists: true });
      }
      paths.push(checked.path);
      const saved = writeWorkspaceAllowlist(GUEST_WORKSPACES_FILE, paths);
      if (!saved.ok) return json(res, 500, { error: saved.error || "保存访客目录失败" });
      return json(res, 200, { ...readWorkspaceAllowlist(GUEST_WORKSPACES_FILE), guestAccess, added: checked.path });
    }
    if (action === "remove") {
      const target = String(body?.path || "").trim();
      const current = readWorkspaceAllowlist(GUEST_WORKSPACES_FILE);
      const paths = current.items.map((item) => item.path).filter((p) => p !== target && !(target && samePath(p, target)));
      const saved = writeWorkspaceAllowlist(GUEST_WORKSPACES_FILE, paths);
      if (!saved.ok) return json(res, 500, { error: saved.error || "保存访客目录失败" });
      return json(res, 200, { ...readWorkspaceAllowlist(GUEST_WORKSPACES_FILE), guestAccess });
    }
    return json(res, 400, { error: "不支持的操作" });
  }
  if (path === "/api/workspace") {
    const checked = resolveWorkspace(body.path);
    if (!checked.path) return json(res, checked.status || 400, { error: checked.error });
    if (WORKSPACE_LOCKED && !allowedWorkspaces.some((item) => samePath(item, checked.path))) {
      return json(res, 403, { error: "该目录不在允许的工作目录列表中", code: "workspace_not_allowed" });
    }
    const save = saveWorkspaceSetting(checked.path);
    workspace = checked.path;
    startupError = "";
    invalidateSessions();
    sessionExtras.clear();
    pool.clearDormant();
    log("workspace switched", workspace, save.ok ? "(saved)" : "(not saved)");
    if (!save.ok) log("ERROR: 工作区设置保存失败：", save.error);
    return json(res, 200, {
      workspace, needsWorkspace: false, saved: save.ok, saveError: save.ok ? null : save.error,
      workspaceLocked: WORKSPACE_LOCKED, allowedWorkspaces: WORKSPACE_LOCKED ? allowedWorkspaces : null,
      sessionsDir: sessionsDir(workspace), ...sessionPageFromUrl(url), piVersion: await piVersionString(),
    });
  }
  if (path === "/api/workspace/pick") {
    if (WORKSPACE_LOCKED) return json(res, 403, { error: "当前入口仅限使用管理员分配的工作目录", code: "workspace_locked" });
    if (accessRoots !== null) return json(res, 403, { error: "请使用网页目录浏览器选择允许的目录" });
    if (process.platform !== "darwin") return json(res, 501, { error: "当前系统暂不支持打开系统目录选择框" });
    try {
      const picked = await new Promise((ok, fail) => execFile(
        "/usr/bin/osascript", ["-e", 'POSIX path of (choose folder with prompt "选择 pi 的工作目录")'],
        { timeout: 180000, maxBuffer: 1024 * 1024 },
        (err, stdout, stderr) => err ? fail(Object.assign(err, { stderr })) : ok(String(stdout || "").trim()),
      ));
      return json(res, 200, { path: picked.replace(/\/+$/, "") || "/" });
    } catch (e) {
      const t = String(e.stderr || e.message || "");
      if (e.killed) return json(res, 500, { error: "选择超时，请重试" });
      if (t.includes("-128") || /cancel/i.test(t)) return json(res, 200, { cancelled: true });
      return json(res, 500, { error: "无法打开系统选择框：" + t.trim() });
    }
  }
  if (path === "/api/archive") return toggleSessionFlag(res, body.file, body.archived, true);
  if (path === "/api/pin") return toggleSessionFlag(res, body.file, body.pinned, false);
  if (path === "/api/session-groups") {
    if (body?.workspace !== workspace) return json(res, 409, { error: "工作区已切换，请刷新页面后再操作" });
    try {
      const result = updateSessionGroups(workspace, body);
      invalidateSessions();
      pool.broadcastStatus();
      return json(res, 200, result);
    } catch (e) { return json(res, e.status || 500, { error: e.status ? e.message : "分组保存失败" }); }
  }

  if (path === "/api/session/delete") {
    if (!isSessionFile(body.file, workspace)) return json(res, 400, { error: "invalid session file" });
    const target = resolve(body.file), targetWorkspace = workspace;
    for (const [rd, wr] of [[readArchive, writeArchive], [readPinned, writePinned]]) {
      const m = rd();
      if (m[target]) { delete m[target]; wr(m); }
    }
    pool.forgetDormantFile(target);
    const doomed = [];
    for (const [k, b] of pool.bridges) if (b.sessionFile && samePath(b.sessionFile, target)) doomed.push(k);
    for (const k of doomed) { pool.sessionRuntime.delete(k.replace(/^s:/, "")); pool.bridgeDispose(k, { rememberDormant: false }); }
    if (doomed.length) { pool.broadcastStatus(); await new Promise((r) => setTimeout(r, 300)); }
    try { unlinkSync(target); } catch (e) { if (e.code !== "ENOENT") return json(res, 500, { error: "删除失败：" + e.message }); }
    try { updateSessionGroups(targetWorkspace, { action: "move", id: null, file: target }); }
    catch { log("清理已删除会话的分组记录失败"); }
    invalidateSessions();
    log("deleted session", target);
    scheduleUploadCleanup("session delete");
    return json(res, 200, { deleted: true });
  }
  if (path === "/api/session/new") return json(res, 200, await pool.snapshot(await pool.openBridge(null)));
  if (path === "/api/session/open") {
    if (!isSessionFile(body.file, workspace)) return json(res, 400, { error: "invalid session file" });
    const file = resolve(body.file);
    if (body.lazy === true) {
      const existing = pool.findLiveByFile(file);
      if (existing) { pool.forgetDormantFile(file); return json(res, 200, { ...(await pool.snapshot(existing)), dormant: false }); }
      const dormant = buildDormantSnapshot({ file, workspace, catalog: pool.catalogSnapshot() });
      pool.rememberDormant(dormant.key, file);
      return json(res, 200, { ...dormant, ...getSessions() });
    }
    const bridge = await pool.openBridge(file);
    pool.forgetDormantFile(file);
    return json(res, 200, { ...(await pool.snapshot(bridge)), dormant: false });
  }
  if (path === "/api/session/snapshot") {
    const bridge = await pool.ensureBridge(body.key, { file: body.file });
    return json(res, 200, await pool.snapshot(bridge, { modelOnly: body.modelOnly === true }));
  }
  if (path === "/api/fork-messages") {
    const bridge = await pool.ensureBridge(body.key, { file: body.file });
    const r = await pool.command(bridge, { type: "get_fork_messages" });
    return json(res, 200, await pool.forkAndBranch(bridge, r.data?.messages || []));
  }
  if (path === "/api/chat") {
    const bridge = await pool.ensureBridge(body.key, { file: body.file });
    const message = String(body.message || "");
    if (!message.trim() && !(body.images || []).length) return json(res, 400, { error: "empty message" });
    if (reservedTreeCommand(message)) {
      return json(res, 400, { error: "这是内部导航命令，请使用「编辑」或「重新生成」，不要当作普通消息发送。", code: "reserved_command" });
    }
    const payload = { type: "prompt", message };
    if (body.images?.length) payload.images = body.images;
    else if (body.behavior) { const cached = pool.peekQueuedImages(bridge, message); if (cached?.length) payload.images = cached; }
    if (body.behavior) payload.streamingBehavior = body.behavior;
    const started = await bridge.send(payload);
    if (!started.success) return json(res, 400, { error: started.error || "prompt rejected" });
    if (body.behavior && body.images?.length) pool.rememberQueuedImages(bridge, message, body.images);
    return json(res, 200, { disposition: started.data?.disposition || "started" });
  }
  if (path === "/api/command") {
    const bridge = await pool.ensureBridge(body.key, { file: body.file });
    const name = String(body.command?.type || body.type || "");
    const allowed = COMMAND_FIELDS[name];
    if (!allowed) return json(res, 400, { error: "command not allowed: " + name });
    const src = body.command && typeof body.command === "object" ? body.command : body;
    if ((name === "steer" || name === "follow_up") && reservedTreeCommand(src.message)) {
      return json(res, 400, { error: "这是内部导航命令，请使用「编辑」或「重新生成」，不要当作普通消息发送。", code: "reserved_command" });
    }
    const cmd = { type: name };
    for (const f of allowed) if (src[f] !== undefined) cmd[f] = src[f];
    const response = await bridge.send(cmd, name === "compact" ? 180000 : 60000);
    if (name === "clear_queue" && response.success && response.data) {
      const images = {};
      for (const text of [...(response.data.steering || []), ...(response.data.followUp || [])]) {
        const stored = pool.peekQueuedImages(bridge, text);
        if (stored?.length) images[text] = stored;
      }
      response.data.images = images;
    }
    return json(res, 200, { success: response.success, data: response.data || null, error: response.error || null });
  }
  if (path === "/api/abort") {
    const bridge = await pool.ensureBridge(body.key, { file: body.file });
    const r = await bridge.send({ type: "abort" }, 180000);
    if (!r.success) return json(res, 400, { error: r.error || "abort failed" });
    bridge.streaming = false;
    bridge.pendingUi.clear();
    pool.setRunning(bridge, false, true, false);
    return json(res, 200, { success: true, error: null });
  }
  if (path === "/api/ui") {
    const bridge = pool.bridgeFor(body.key);
    const id = String(body.id || "");
    bridge.pendingUi.delete(id);
    const r = await bridge.respondUi(id, body.payload || {});
    return json(res, 200, { success: r.success });
  }
  if (path === "/api/session/regenerate-title") {
    const bridge = await pool.ensureBridge(body.key);
    if (bridge.key !== body.key) return json(res, 409, { error: "会话已切换，请重新打开后再试" });
    const name = await autoTitle.regenerateTitle(bridge);
    return json(res, 200, { name });
  }
  if (path === "/api/rename") {
    const bridge = await pool.ensureBridge(body.key, { file: body.file });
    const r = await bridge.send({ type: "set_session_name", name: String(body.name || "").slice(0, 120) });
    invalidateSessions();
    if (!r.success) return json(res, 400, { error: r.error || "rename failed" });
    return json(res, 200, { success: true });
  }
  if (path === "/api/stats") {
    const bridge = await pool.ensureBridge(body.key, { file: body.file });
    return json(res, 200, (await pool.command(bridge, { type: "get_session_stats" })).data || {});
  }
  return json(res, 404, { error: "not found" });
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://" + (req.headers.host || "localhost"));
    if (url.pathname.startsWith("/api/")) return await handleApi(req, res, url);
    if (serveStatic(req, res)) return;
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
  if (workspace) piVersionString().then((v) => log("pi", v));
});

pool.startSweeper();
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(sig, () => {
    guestRuntimeAuth?.close();
    pool.shutdown({ signal: sig, server, titleJobs: autoTitle.titleJobs });
  });
}
