/** 会话索引与标题提取：按 (ino, size, mtimeMs) 缓存完整元数据，O(L) 分块读行。 */
import { readdirSync, statSync, openSync, readSync, closeSync, lstatSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve, basename, dirname, isAbsolute } from "node:path";
import { canonicalizePath, isInsideRoot } from "./files.js";
import { resolveWorkspace } from "./config.js";

const MAX_HEAD_BYTES = 4 * 1024 * 1024;
const MAX_HEAD_LINES = 16;
const TAIL_BYTES = 128 * 1024;
const NAME_SCAN_CHUNK = 64 * 1024;
const MAX_NAME_LINE_BYTES = 4 * 1024 * 1024;
const META_CACHE_LIMIT = 4096;
const DIR_CACHE_LIMIT = 64;
const SESSION_INFO_MARKER = Buffer.from('"session_info"', "utf8");

// Keyed by file path -> { ino, size, mtimeMs, meta, scanned, name }
const metaCache = new Map();
// Keyed by dir path -> { mtimeMs, names: string[] }
const dirCache = new Map();

export const sessionRoot = () => resolve(process.env.PI_SESSION_DIR || join(homedir(), ".pi", "agent", "sessions"));

export function workspaceSlug(cwd) {
  return "--" + resolve(cwd).replace(/^\/+/, "").replace(/[\\/:]/g, "-") + "--";
}

export const sessionsDir = (cwd) => join(sessionRoot(), workspaceSlug(cwd));

function parseEntry(line) {
  const trimmed = line.trim();
  if (!trimmed) return null;
  try { return JSON.parse(trimmed); } catch { return null; }
}

export function messageText(message) {
  const content = message?.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content.filter((b) => b?.type === "text" && typeof b.text === "string").map((b) => b.text).join(" ");
  }
  return "";
}

function cleanTitle(text) {
  const flat = String(text || "").replace(/\[Image:[^\]]*\]/gi, " ").replace(/\r/g, " ").replace(/\s+/g, " ").trim();
  return flat.length > 80 ? flat.slice(0, 80) + "…" : flat;
}

function scanHead(file) {
  const result = { header: null, name: "", title: "" };
  let fd;
  try {
    fd = openSync(file, "r");
    const chunk = Buffer.allocUnsafe(64 * 1024);
    const chunks = [];
    let pendingBytes = 0;
    let bytes = 0;
    let lines = 0;

    const handleLine = (buf) => {
      const entry = parseEntry(buf.toString("utf8"));
      if (!entry) return;
      if (entry.type === "session") result.header = entry;
      else if (entry.type === "session_info" && typeof entry.name === "string") result.name = entry.name;
      else if (!result.title && entry.type === "message" && entry.message?.role === "user") {
        result.title = cleanTitle(messageText(entry.message));
      }
    };

    while (bytes < MAX_HEAD_BYTES && lines < MAX_HEAD_LINES) {
      const read = readSync(fd, chunk, 0, chunk.length, null);
      if (!read) break;
      bytes += read;
      const piece = Buffer.from(chunk.subarray(0, read));
      let start = 0;
      let nl;
      while (lines < MAX_HEAD_LINES && (nl = piece.indexOf(10, start)) !== -1) {
        const part = piece.subarray(start, nl);
        const lineBuf = chunks.length ? (chunks.push(part), Buffer.concat(chunks)) : part;
        chunks.length = 0;
        pendingBytes = 0;
        start = nl + 1;
        lines += 1;
        handleLine(lineBuf);
        if (result.title && result.name) return result;
      }
      if (start < piece.length && lines < MAX_HEAD_LINES) {
        const tail = start === 0 ? piece : piece.subarray(start);
        chunks.push(tail);
        pendingBytes += tail.length;
        if (pendingBytes > MAX_HEAD_BYTES) { chunks.length = 0; pendingBytes = 0; }
      }
    }
    if (lines < MAX_HEAD_LINES && chunks.length) handleLine(chunks.length === 1 ? chunks[0] : Buffer.concat(chunks));
  } catch { /* ignore */ } finally {
    if (fd !== undefined) closeSync(fd);
  }
  return result;
}

function sessionInfoName(buf) {
  if (buf.indexOf(SESSION_INFO_MARKER) === -1) return null;
  const entry = parseEntry(buf.toString("utf8"));
  return entry?.type === "session_info" && typeof entry.name === "string" ? entry.name : null;
}

function scanTailName(file, size) {
  if (!size) return { found: false, complete: true, name: "", scanned: 0 };
  let fd;
  try {
    const start = Math.max(0, size - TAIL_BYTES);
    const buf = Buffer.allocUnsafe(size - start);
    fd = openSync(file, "r");
    const got = readSync(fd, buf, 0, buf.length, start);
    const view = buf.subarray(0, got);
    const complete = start === 0;
    if (view.indexOf(SESSION_INFO_MARKER) === -1) return { found: false, complete, name: "", scanned: complete ? size : 0 };
    let pos = start > 0 ? view.indexOf(10) + 1 : 0;
    if (start > 0 && pos === 0) return { found: false, complete: false, name: "", scanned: 0 };
    let name = "";
    let found = false;
    while (pos <= view.length) {
      const nl = view.indexOf(10, pos);
      const end = nl === -1 ? view.length : nl;
      const foundName = sessionInfoName(view.subarray(pos, end));
      if (foundName !== null) { name = foundName; found = true; }
      if (nl === -1) break;
      pos = nl + 1;
    }
    const lastBreak = view.lastIndexOf(10);
    return { found, complete, name, scanned: lastBreak === -1 ? 0 : start + lastBreak + 1 };
  } catch { return { found: false, complete: false, name: "", scanned: 0 }; } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function scanNameRange(file, start, end, initialName) {
  let name = initialName;
  let carryChunks = [];
  let carryLen = 0;
  let fd;
  try {
    fd = openSync(file, "r");
    const chunk = Buffer.allocUnsafe(NAME_SCAN_CHUNK);
    let position = start;
    while (position < end) {
      const read = readSync(fd, chunk, 0, Math.min(chunk.length, end - position), position);
      if (!read) break;
      position += read;
      const piece = Buffer.from(chunk.subarray(0, read));
      if (carryLen + read > MAX_NAME_LINE_BYTES && piece.indexOf(10) === -1) {
        carryChunks.length = 0;
        carryLen = 0;
        continue;
      }
      let pos = 0;
      let nl;
      while ((nl = piece.indexOf(10, pos)) !== -1) {
        const part = piece.subarray(pos, nl);
        const lineBuf = carryChunks.length ? (carryChunks.push(part), Buffer.concat(carryChunks)) : part;
        carryChunks.length = 0;
        carryLen = 0;
        const found = sessionInfoName(lineBuf);
        if (found !== null) name = found;
        pos = nl + 1;
      }
      if (pos < piece.length) {
        const tail = pos === 0 ? piece : piece.subarray(pos);
        carryChunks.push(tail);
        carryLen += tail.length;
        if (carryLen > MAX_NAME_LINE_BYTES) { carryChunks.length = 0; carryLen = 0; }
      }
    }
    if (carryLen) {
      const found = sessionInfoName(carryChunks.length === 1 ? carryChunks[0] : Buffer.concat(carryChunks));
      if (found !== null) name = found;
    }
    return { name, scanned: position - carryLen };
  } catch { return { name: initialName, scanned: start }; } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function setCachedMeta(file, entry) {
  metaCache.delete(file);
  metaCache.set(file, entry);
  if (metaCache.size > META_CACHE_LIMIT) metaCache.delete(metaCache.keys().next().value);
}

function readMeta(file, existingStat = null) {
  let stat = existingStat;
  if (!stat) {
    try { stat = statSync(file); } catch { return null; }
  }
  const cached = metaCache.get(file);
  if (cached && cached.ino === stat.ino && cached.size === stat.size && cached.mtimeMs === stat.mtimeMs) {
    return cached.meta;
  }

  const head = scanHead(file);
  const sameAppend = Boolean(
    cached && cached.ino === stat.ino && stat.size > cached.size &&
    cached.head?.header?.id === head.header?.id &&
    cached.head?.header?.timestamp === head.header?.timestamp &&
    cached.head?.title === head.title,
  );

  let name;
  let scanned;
  const tail = scanTailName(file, stat.size);
  if (tail.found || tail.complete) {
    name = tail.name;
    scanned = tail.scanned;
  } else if (sameAppend && stat.size >= cached.scanned) {
    const res = scanNameRange(file, cached.scanned, stat.size, cached.name);
    name = res.name;
    scanned = res.scanned;
  } else {
    const res = scanNameRange(file, 0, stat.size, "");
    name = res.name;
    scanned = res.scanned;
  }

  const meta = !head.header && !head.title && !name ? null : {
    file,
    id: head.header?.id || basename(file).replace(/\.jsonl$/, ""),
    cwd: head.header?.cwd || null,
    createdAt: head.header?.timestamp || stat.birthtime.toISOString(),
    updatedAt: stat.mtime.toISOString(),
    name: name || "",
    title: head.title || (name ? cleanTitle(name) : "新会话"),
    parentSession: head.header?.parentSession || null,
  };
  setCachedMeta(file, { ino: stat.ino, size: stat.size, mtimeMs: stat.mtimeMs, head, name, scanned, meta });
  return meta;
}

export function visibleSessionTitle(file, { liveName } = {}) {
  const fromState = String(liveName || "").trim();
  if (fromState) return fromState;
  const meta = file ? readMeta(file) : null;
  if (!meta) return "";
  const fromFile = String(meta.name || "").trim();
  if (fromFile) return fromFile;
  const derived = String(meta.title || "").trim();
  return derived && derived !== "新会话" ? derived : "";
}

// Pi 把斜杠和连字符都写作 "-"，不能从目录名反推工作区。
// 只读会话头，展开列表时才提取更早的会话标题。
const ownerCache = new Map();
function sessionOwner(file, stat) {
  const cached = ownerCache.get(file);
  if (cached && cached.ino === stat.ino && cached.mtime === stat.mtimeMs && cached.size === stat.size) return cached.cwd;
  let fd, cwd = "";
  try {
    fd = openSync(file, "r");
    const buffer = Buffer.allocUnsafe(Math.min(16384, stat.size));
    const chunk = buffer.subarray(0, readSync(fd, buffer, 0, buffer.length, 0));
    const end = chunk.indexOf(10);
    const header = parseEntry(chunk.toString("utf8", 0, end < 0 ? chunk.length : end));
    if (header?.type === "session" && typeof header.cwd === "string" && isAbsolute(header.cwd)
        && workspaceSlug(header.cwd) === basename(dirname(file))) cwd = resolve(header.cwd);
  } catch { return ""; }
  finally { if (fd !== undefined) closeSync(fd); }
  ownerCache.set(file, { ino: stat.ino, mtime: stat.mtimeMs, size: stat.size, cwd });
  if (ownerCache.size > 16384) ownerCache.delete(ownerCache.keys().next().value);
  return cwd;
}

export function matchesSessionWorkspace(file, stat, cwd) {
  const owner = sessionOwner(file, stat);
  // 历史导入记录可能没有原始路径，仍按现有会话目录处理。
  return !owner || owner === resolve(cwd);
}

function scanDirectory(dir) {
  let dirMtime = 0;
  try { dirMtime = statSync(dir).mtimeMs; } catch { return []; }

  let entries;
  const cachedDir = dirCache.get(dir);
  if (cachedDir && cachedDir.mtimeMs === dirMtime) {
    entries = cachedDir.entries;
  } else {
    try {
      entries = readdirSync(dir, { withFileTypes: true })
        .filter((e) => e.isFile() && e.name.endsWith(".jsonl"))
        .map((e) => ({ name: e.name, file: join(dir, e.name) }));
    } catch { return []; }
    dirCache.delete(dir);
    dirCache.set(dir, { mtimeMs: dirMtime, entries });
    if (dirCache.size > DIR_CACHE_LIMIT) dirCache.delete(dirCache.keys().next().value);
  }

  const files = [];
  for (let i = 0; i < entries.length; i += 1) {
    const file = entries[i].file;
    try {
      const stat = lstatSync(file);
      if (!stat.isFile()) continue;
      files.push({ file, stat, mtime: stat.mtimeMs });
    } catch { /* ignore */ }
  }
  files.sort((a, b) => b.mtime - a.mtime);
  return files;
}

function scanSessionFiles(cwd) {
  return scanDirectory(sessionsDir(cwd)).filter(({ file, stat }) => matchesSessionWorkspace(file, stat, cwd));
}

// 仅主入口使用。限定在本入口的会话根目录，跳过链接、失效目录和未获准的工作区。
export function workspaceSessionFiles(current) {
  const root = sessionRoot();
  let dirs;
  try { dirs = readdirSync(root, { withFileTypes: true }); } catch { return []; }
  const checked = new Map(), files = [];
  for (const dir of dirs) {
    if (!dir.isDirectory() || !dir.name.startsWith("--") || !dir.name.endsWith("--")) continue;
    const folder = join(root, dir.name);
    const fallback = current && folder === sessionsDir(current) ? current : "";
    for (const { file, stat, mtime } of scanDirectory(folder)) {
      const cwd = sessionOwner(file, stat) || fallback;
      if (!cwd || !stat.isFile()) continue;
      if (!checked.has(cwd)) checked.set(cwd, resolveWorkspace(cwd).path === cwd);
      if (!checked.get(cwd)) continue;
      files.push({ file, stat, mtime, cwd });
    }
  }
  return files.sort((a, b) => b.mtime - a.mtime || b.file.localeCompare(a.file));
}

export function listWorkspaceSidebar(current, { pinned, archive, include = [], expanded = [] }) {
  const groups = new Map(), sessions = [], pinnedWorkspaces = new Set();
  const wanted = new Set(include), full = new Set(expanded);
  const add = (path) => {
    if (!groups.has(path)) groups.set(path, { path, name: basename(path) || path, count: 0 });
    return groups.get(path);
  };
  for (const { file, stat, cwd } of workspaceSessionFiles(current)) {
    const archived = Boolean(archive[file]), pin = !archived && Boolean(pinned[file]);
    if (pin) pinnedWorkspaces.add(cwd);
    else if (!archived) {
      const group = add(cwd);
      group.count++;
      if (group.count > 4 && !full.has(cwd) && !wanted.has(file)) continue;
    }
    const meta = readMeta(file, stat);
    if (meta) sessions.push({ ...meta, cwd, archived, pinned: pin });
    else if (!archived && !pin) groups.get(cwd).count--;
  }
  // 全部会话都已置顶的工作区仍然要在选择菜单中出现。
  for (const path of pinnedWorkspaces) add(path);
  if (current) add(current);
  return { workspaceGroups: [...groups.values()], sessions, hasMore: false };
}

export function listSessionPage(cwd, { limit = 80, include = [] } = {}) {
  const files = scanSessionFiles(cwd);
  const wanted = new Set();
  const wantedNames = new Set();
  for (const item of include || []) {
    if (typeof item !== "string" || !item.endsWith(".jsonl")) continue;
    wanted.add(resolve(item));
    wantedNames.add(basename(item));
  }
  const picked = files.slice(0, Math.max(0, limit));
  if (wanted.size) {
    const seen = new Set(picked.map((item) => resolve(item.file)));
    for (const item of files) {
      const key = resolve(item.file);
      if ((wanted.has(key) || wantedNames.has(basename(item.file))) && !seen.has(key)) {
        picked.push(item);
        seen.add(key);
      }
    }
    picked.sort((a, b) => b.mtime - a.mtime);
  }
  const sessions = [];
  for (const item of picked) {
    const meta = readMeta(item.file, item.stat);
    if (meta) sessions.push(meta);
  }
  return { sessions, total: files.length, hasMore: picked.length < files.length };
}

export const listSessions = (cwd, options) => listSessionPage(cwd, options).sessions;

export function isSessionFile(file, cwd) {
  if (typeof file !== "string" || !file.endsWith(".jsonl")) return false;
  try {
    const rootReal = canonicalizePath(sessionsDir(cwd));
    const targetReal = canonicalizePath(file);
    if (!isInsideRoot(rootReal, targetReal) || targetReal === rootReal) return false;
    const stat = statSync(targetReal, { throwIfNoEntry: false });
    return !stat || (stat.isFile() && matchesSessionWorkspace(targetReal, stat, cwd));
  } catch { return false; }
}

export function findSessionFileById(cwd, sessionId) {
  if (!cwd || typeof sessionId !== "string" || !sessionId) return null;
  const files = scanSessionFiles(cwd);
  const directName = sessionId + ".jsonl";
  const suffix = "_" + sessionId + ".jsonl";
  let hit = files.find((item) => {
    const name = basename(item.file);
    return name === directName || name.endsWith(suffix);
  });
  if (!hit) {
    for (const item of files) {
      const meta = readMeta(item.file, item.stat);
      if (meta?.id === sessionId) { hit = item; break; }
    }
  }
  if (!hit) return null;
  return isSessionFile(hit.file, cwd) ? resolve(hit.file) : null;
}
