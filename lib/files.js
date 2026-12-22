/** 上传 / 预览 / 下载辅助与 O(S) 缓存化孤儿清理。 */
import { createHash, randomBytes } from "node:crypto";
import { execFile } from "node:child_process";
import {
  accessSync, closeSync, constants as fsConstants, existsSync, mkdirSync, openSync,
  readdirSync, readFileSync, readSync, realpathSync, renameSync, statSync, unlinkSync, writeSync,
} from "node:fs";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { isLoopbackAddress } from "./auth.js";
import { resolveStateDir } from "./config.js";

export const MAX_FILE_BYTES = 20 * 1024 * 1024;
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
export const MAX_ATTACHMENTS = 6;
export const MAX_PREVIEW_BYTES = 1 * 1024 * 1024;
export const UPLOAD_DIR_SEGMENTS = ["uploads"];
export const UPLOAD_CLEANUP_MIN_AGE_MS = 24 * 60 * 60 * 1000;
export const SESSION_IMG_EXT = {
  "image/png": ".png", "image/jpeg": ".jpg", "image/jpg": ".jpg",
  "image/webp": ".webp", "image/gif": ".gif", "image/bmp": ".bmp",
};
export const SESSION_IMG_EXTS = [".png", ".jpg", ".webp", ".gif", ".bmp"];
export const SESSION_IMG_ID_RE = /^[0-9a-f]{24}$/;
export const SESSION_IMG_MIN_CHARS = 2048;
export const SESSION_IMG_THUMB_MIN_BYTES = 80 * 1024;
export const SESSION_IMG_MAX_FILES = 600;
const sessionThumbInFlight = new Map();

const CLEANUP_SCAN_BUDGET_BYTES = 512 * 1024 * 1024;
const CLEANUP_CHUNK_BYTES = 1024 * 1024;
const CLEANUP_WALK_DEPTH = 3;
const REF_CACHE_LIMIT = 2048;
const UPLOAD_MARKERS = [Buffer.from("/uploads/", "utf8"), Buffer.from("\\uploads\\", "utf8")];
const MAX_MARKER_BYTES = 9;
const REF_DELIM_RE = /["'`<>\\|\r\n\]\0]/;

const IMAGE_EXT = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".heic", ".heif"]);
const IMG_MIME = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".bmp": "image/bmp" };
const VIDEO_EXT = new Set([".mp4", ".webm", ".mov", ".m4v", ".ogv"]);
const VIDEO_MIME = { ".mp4": "video/mp4", ".webm": "video/webm", ".mov": "video/quicktime", ".m4v": "video/mp4", ".ogv": "video/ogg" };
export const videoMediaType = (name) => VIDEO_MIME[extname(String(name || "")).toLowerCase()] || "application/octet-stream";
const TEXT_EXT = new Set([".txt", ".md", ".markdown", ".csv", ".tsv", ".json", ".jsonl", ".yaml", ".yml", ".xml", ".log", ".ini", ".cfg", ".conf", ".css", ".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx", ".html", ".htm", ".svg", ".py", ".sh", ".bash", ".zsh", ".rb", ".go", ".rs", ".java", ".c", ".h", ".cpp", ".hpp", ".cs", ".php", ".sql", ".toml", ".env", ".gitignore", ".rtf"]);
const OFFICE_EXT = new Set([".pdf", ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx", ".pages", ".numbers", ".key", ".odt", ".ods", ".odp"]);
const EXECUTABLE_EXT = new Set([".html", ".htm", ".svg", ".js", ".mjs", ".cjs", ".ts", ".jsx", ".tsx", ".php", ".wasm"]);

const refScanCache = new Map();
const posterInFlight = new Map();
let sharedChunkBuf = null;

const sessionImagesDir = () => join(canonicalizePath(resolveStateDir()), "session-images");

function pruneSessionImages(dir) {
  try {
    const names = readdirSync(dir);
    if (names.length <= SESSION_IMG_MAX_FILES) return;
    const files = [];
    for (const name of names) {
      const p = join(dir, name);
      try { files.push({ path: p, mtimeMs: statSync(p).mtimeMs }); } catch { /* ignore */ }
    }
    files.sort((a, b) => a.mtimeMs - b.mtimeMs);
    for (let i = 0; i < files.length - SESSION_IMG_MAX_FILES; i++) {
      try { unlinkSync(files[i].path); } catch { /* ignore */ }
    }
  } catch { /* ignore */ }
}

function writeSessionImageAtomic(dest, data) {
  const dir = dirname(dest);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = join(dir, `.${basename(dest)}-${process.pid}-${randomBytes(4).toString("hex")}.tmp`);
  try {
    const fd = openSync(tmp, "wx", 0o600);
    try {
      for (let w = 0; w < data.length;) {
        const n = writeSync(fd, data, w, data.length - w);
        if (n <= 0) throw new Error("short write");
        w += n;
      }
    } finally {
      try { closeSync(fd); } catch { /* ignore */ }
    }
    renameSync(tmp, dest);
  } catch (e) {
    try { unlinkSync(tmp); } catch { /* ignore */ }
    throw e;
  }
}

export function externalizeMessageImages(messages) {
  if (!Array.isArray(messages)) return messages;
  return messages.map((msg) => {
    if (!msg || typeof msg !== "object" || !Array.isArray(msg.content)) return msg;
    let changed = false;
    const content = msg.content.map((b) => {
      if (!b || b.type !== "image" || typeof b.data !== "string" || b.data.length < SESSION_IMG_MIN_CHARS) return b;
      const mime = String(b.mimeType || "").trim().toLowerCase();
      const ext = SESSION_IMG_EXT[mime];
      if (!ext) return b;
      const id = createHash("sha256").update(`${mime}\0${b.data}`).digest("hex").slice(0, 24);
      const dir = sessionImagesDir();
      const dest = join(dir, `${id}${ext}`);
      try {
        let exists = false;
        try { exists = statSync(dest).size > 0; } catch { /* not cached */ }
        if (!exists) {
          writeSessionImageAtomic(dest, Buffer.from(b.data, "base64"));
          pruneSessionImages(dir);
        }
      } catch { return b; }
      const { data: _drop, ...rest } = b;
      changed = true;
      return {
        ...rest,
        mimeType: mime === "image/jpg" ? "image/jpeg" : mime,
        id,
        thumbUrl: `/api/session-image?id=${id}&variant=thumb`,
        url: `/api/session-image?id=${id}&variant=full`,
      };
    });
    return changed ? { ...msg, content } : msg;
  });
}

export async function resolveSessionImage(id, variant = "thumb") {
  if (!SESSION_IMG_ID_RE.test(String(id || ""))) return { ok: false, status: 400 };
  const dir = sessionImagesDir();
  let ext = "";
  let origPath = "";
  let origStat = null;
  for (const candidate of SESSION_IMG_EXTS) {
    const p = join(dir, `${id}${candidate}`);
    try {
      const st = statSync(p);
      if (st.isFile()) { ext = candidate; origPath = p; origStat = st; break; }
    } catch { /* try next */ }
  }
  if (!origPath) return { ok: false, status: 404 };
  const mediaType = IMG_MIME[ext] || "application/octet-stream";
  const fallback = { ok: true, path: origPath, size: origStat.size, mediaType, filename: `${id}${ext}` };
  if (variant !== "thumb" || ext === ".gif" || origStat.size <= SESSION_IMG_THUMB_MIN_BYTES) return fallback;
  const thumbPath = join(dir, `${id}.thumb.jpg`);
  try {
    const existing = statSync(thumbPath);
    if (existing.size > 0) {
      return { ok: true, path: thumbPath, size: existing.size, mediaType: "image/jpeg", filename: `${id}.thumb.jpg` };
    }
  } catch { /* not cached yet */ }
  const pending = sessionThumbInFlight.get(id);
  if (pending) return pending;
  const job = (async () => {
    const tmp = join(dir, `.${id}-${process.pid}-${randomBytes(4).toString("hex")}.tmp.jpg`);
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      await new Promise((resolvePromise, rejectPromise) => {
        execFile(
          process.env.FFMPEG_BIN || "ffmpeg",
          [
            "-hide_banner", "-loglevel", "error", "-y", "-i", origPath,
            "-frames:v", "1",
            "-vf", "scale='min(720,iw)':'min(720,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2",
            "-q:v", "5", "-f", "image2", tmp,
          ],
          { timeout: 12000 },
          (error) => { if (error) rejectPromise(error); else resolvePromise(); },
        );
      });
      const out = statSync(tmp);
      if (!(out.size > 0)) throw new Error("empty thumb");
      renameSync(tmp, thumbPath);
      pruneSessionImages(dir);
      return { ok: true, path: thumbPath, size: out.size, mediaType: "image/jpeg", filename: `${id}.thumb.jpg` };
    } catch {
      try { unlinkSync(tmp); } catch { /* ignore */ }
      return fallback;
    } finally {
      sessionThumbInFlight.delete(id);
    }
  })();
  sessionThumbInFlight.set(id, job);
  return job;
}

function pruneVideoPosters(dir) {
  try {
    const names = readdirSync(dir).filter((n) => n.endsWith(".jpg"));
    if (names.length <= 200) return;
    const files = names.map((n) => {
      const p = join(dir, n);
      return { path: p, mtimeMs: statSync(p).mtimeMs };
    }).sort((a, b) => a.mtimeMs - b.mtimeMs);
    for (let i = 0; i < files.length - 200; i++) {
      try { unlinkSync(files[i].path); } catch { /* ignore */ }
    }
  } catch { /* ignore */ }
}

export async function ensureVideoPoster(filePath, stat) {
  const key = createHash("sha256")
    .update(`${filePath}\0${stat.size}\0${Math.trunc(stat.mtimeMs)}`)
    .digest("hex").slice(0, 24);
  const dir = join(canonicalizePath(resolveStateDir()), "video-posters");
  const dest = join(dir, `${key}.jpg`);
  try {
    const existing = statSync(dest);
    if (existing.size > 0) return { ok: true, path: dest, size: existing.size };
  } catch { /* not cached yet */ }
  const pending = posterInFlight.get(key);
  if (pending) return pending;
  const job = (async () => {
    const tmp = join(dir, `.${key}-${process.pid}-${randomBytes(4).toString("hex")}.tmp.jpg`);
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      await new Promise((resolvePromise, rejectPromise) => {
        execFile(
          process.env.FFMPEG_BIN || "ffmpeg",
          [
            "-hide_banner", "-loglevel", "error", "-y", "-i", filePath,
            "-frames:v", "1",
            "-vf", "scale='min(720,iw)':'min(720,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2",
            "-q:v", "5", "-f", "image2", tmp,
          ],
          { timeout: 12000 },
          (error) => { if (error) rejectPromise(error); else resolvePromise(); },
        );
      });
      const out = statSync(tmp);
      if (!(out.size > 0)) throw new Error("empty poster");
      renameSync(tmp, dest);
      pruneVideoPosters(dir);
      return { ok: true, path: dest, size: out.size };
    } catch {
      try { unlinkSync(tmp); } catch { /* ignore */ }
      return { ok: false };
    } finally {
      posterInFlight.delete(key);
    }
  })();
  posterInFlight.set(key, job);
  return job;
}

export class FileAccessError extends Error {
  constructor(message, status = 400, code = "bad_request") {
    super(message);
    this.name = "FileAccessError";
    this.status = status;
    this.code = code;
  }
}

export function isInsideRoot(rootReal, targetReal) {
  if (!rootReal || !targetReal) return false;
  const root = rootReal.endsWith(sep) ? rootReal.slice(0, -1) : rootReal;
  return targetReal === root || targetReal.startsWith(root + sep);
}

/** Resolve longest existing prefix so /var and /private/var compare equal on macOS. */
export function canonicalizePath(input) {
  const abs = resolve(String(input || ""));
  const tail = [];
  let cur = abs;
  while (!existsSync(cur)) {
    const parent = dirname(cur);
    if (parent === cur) break;
    tail.unshift(basename(cur));
    cur = parent;
  }
  try { cur = realpathSync(cur); } catch { /* keep cur */ }
  return tail.length ? join(cur, ...tail) : cur;
}

export function safeBasename(name) {
  let base = String(name || "").replace(/\\/g, "/").split("/").pop() || "";
  base = base.replace(/[\u0000-\u001f\u007f]/g, "").replace(/[<>:"|?*]/g, "_").trim();
  if (!base || /^\.+$/.test(base)) base = "file";
  const ext = extname(base);
  const stem = base.slice(0, base.length - ext.length) || "file";
  if ([...base].length > 180) base = [...stem].slice(0, Math.max(1, 180 - [...ext].length)).join("") + ext;
  return base;
}

export function classifyFile(name) {
  const ext = extname(String(name || "")).toLowerCase();
  const office = OFFICE_EXT.has(ext);
  const image = IMAGE_EXT.has(ext) && ext !== ".svg";
  const video = VIDEO_EXT.has(ext);
  const text = TEXT_EXT.has(ext);
  const untrusted = EXECUTABLE_EXT.has(ext);
  const preview = image ? "image" : video ? "video" : text ? "text" : "none";
  const note = office
    ? "本界面不能解析 PDF / Office 等内容，需要 pi 用工具读取，或下载后用本机应用打开。"
    : untrusted && text
      ? "此格式可能包含可执行内容，预览只显示文本，不会在页面里运行。"
      : "";
  return { ext, office, image, video, text, untrusted, preview, note };
}

export function resolveWorkspaceRoot(workspace) {
  const text = String(workspace || "").trim();
  if (!text) throw new FileAccessError("请先选择工作目录", 400, "no_workspace");
  try {
    const real = realpathSync(text);
    if (!statSync(real).isDirectory()) throw new Error("not a directory");
    return real;
  } catch { throw new FileAccessError("工作目录无法访问", 400, "no_workspace"); }
}

export function resolveWorkspaceFile(workspace, rawPath, { allowMissing = false } = {}) {
  const wsReal = resolveWorkspaceRoot(workspace);
  const raw = String(rawPath || "").trim();
  if (!raw || raw.includes("\0")) throw new FileAccessError("无效的文件路径", 400, "invalid_path");
  const abs = canonicalizePath(isAbsolute(raw) ? resolve(raw) : resolve(wsReal, raw));
  const display = (real) => {
    const rel = relative(wsReal, real);
    return isInsideRoot(wsReal, real) && rel ? rel : basename(real);
  };
  if (existsSync(abs)) {
    let real;
    try { real = realpathSync(abs); } catch { throw new FileAccessError("文件无法访问", 404, "not_found"); }
    const stat = statSync(real);
    if (!stat.isFile()) throw new FileAccessError("这不是文件", 400, "not_file");
    try { accessSync(real, fsConstants.R_OK); } catch { throw new FileAccessError("文件无法读取", 403, "not_readable"); }
    return { path: real, root: wsReal, exists: true, stat, relativePath: display(real) };
  }
  if (!allowMissing) throw new FileAccessError("找不到这个文件", 404, "not_found");
  return { path: abs, root: wsReal, exists: false, stat: null, relativePath: display(abs) };
}

export function resolveProjectUploads() {
  const root = canonicalizePath(resolveStateDir());
  if (existsSync(root) && !statSync(root).isDirectory()) throw new FileAccessError("状态目录无效", 500, "state_dir");
  const expected = join(root, ...UPLOAD_DIR_SEGMENTS);
  const dir = canonicalizePath(expected);
  if (dir !== expected) throw new FileAccessError("上传目录无效", 500, "upload_dir");
  return { root, dir };
}

export function ensureUploadDir() {
  const { root, dir } = resolveProjectUploads();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const dirReal = realpathSync(dir);
  if (dirReal !== dir) throw new FileAccessError("上传目录无效", 500, "upload_dir");
  return { root, dir: dirReal };
}

export function saveUpload(originalName, buffer) {
  if (!Buffer.isBuffer(buffer)) buffer = Buffer.from(buffer || []);
  if (buffer.length > MAX_FILE_BYTES) throw new FileAccessError("文件过大（上限 20MB）", 413, "too_large");
  const { root, dir } = ensureUploadDir();
  const displayName = safeBasename(originalName);
  const storedName = `${Date.now().toString(36)}-${randomBytes(4).toString("hex")}-${displayName}`;
  const dest = join(dir, storedName);
  if (!isInsideRoot(dir, dest)) throw new FileAccessError("上传文件名无效", 400, "invalid_path");

  const fd = openSync(dest, "wx", 0o600);
  try {
    for (let w = 0; w < buffer.length;) {
      const n = writeSync(fd, buffer, w, buffer.length - w);
      if (n <= 0) throw new Error("short write");
      w += n;
    }
  } catch (e) {
    try { closeSync(fd); } catch { /* ignore */ }
    try { unlinkSync(dest); } catch { /* ignore */ }
    throw e;
  }
  closeSync(fd);

  let real;
  try { real = realpathSync(dest); } catch (e) { try { unlinkSync(dest); } catch { /* ignore */ } throw e; }
  if (!isInsideRoot(dir, real) || !isInsideRoot(root, real)) {
    try { unlinkSync(real); } catch { /* ignore */ }
    throw new FileAccessError("上传路径越界", 500, "outside");
  }
  const info = classifyFile(displayName);
  return { path: real, name: displayName, storedName, size: buffer.length, relativePath: relative(root, real).replace(/\\/g, "/"), preview: info.preview, note: info.note, office: info.office };
}

function collectSessionFiles(roots, depth = 0, out = []) {
  for (const root of roots) {
    let entries;
    try { entries = readdirSync(root, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      const target = join(root, e.name);
      if (e.isDirectory()) { if (depth < CLEANUP_WALK_DEPTH) collectSessionFiles([target], depth + 1, out); }
      else if (e.isFile() && e.name.endsWith(".jsonl")) out.push(target);
    }
  }
  return out;
}

function extractRefsFromBuffer(buffer, tokens, spans, maxWindow) {
  for (const marker of UPLOAD_MARKERS) {
    for (let at = buffer.indexOf(marker); at !== -1; at = buffer.indexOf(marker, at + marker.length)) {
      const start = at + marker.length;
      const slice = buffer.subarray(start, Math.min(buffer.length, start + maxWindow)).toString("utf8");
      const delim = slice.search(REF_DELIM_RE);
      const span = delim === -1 ? slice : slice.slice(0, delim);
      if (!span) continue;
      const ws = span.search(/\s/);
      const first = ws === -1 ? span : span.slice(0, ws);
      if (first) tokens.add(first);
      if (ws !== -1 || span.includes(")")) spans.add(span);
    }
  }
}

function scanFileRefs(file, st, maxWindow, budgetLeft) {
  if (st.size > budgetLeft) return { aborted: "scan_budget", bytes: st.size };
  const cached = refScanCache.get(file);
  if (cached && cached.ino === st.ino && cached.size === st.size && cached.mtimeMs === st.mtimeMs && cached.ctimeMs === st.ctimeMs && cached.mode === st.mode && cached.maxWindow >= maxWindow) {
    return { aborted: "", bytes: st.size, tokens: cached.tokens, spans: cached.spans };
  }
  let fd;
  try { fd = openSync(file, "r"); } catch { return { aborted: "scan_failed", bytes: 0 }; }
  if (!sharedChunkBuf) sharedChunkBuf = Buffer.allocUnsafe(CLEANUP_CHUNK_BYTES);
  const carryBytes = maxWindow + MAX_MARKER_BYTES;
  const tokens = new Set(), spans = new Set();
  let carry = Buffer.alloc(0), bytes = 0;
  try {
    for (;;) {
      const read = readSync(fd, sharedChunkBuf, 0, sharedChunkBuf.length, null);
      if (!read) break;
      bytes += read;
      if (bytes > budgetLeft) return { aborted: "scan_budget", bytes };
      const piece = sharedChunkBuf.subarray(0, read);
      const buf = carry.length ? Buffer.concat([carry, piece]) : piece;
      extractRefsFromBuffer(buf, tokens, spans, maxWindow);
      carry = buf.length > carryBytes ? Buffer.from(buf.subarray(buf.length - carryBytes)) : Buffer.from(buf);
    }
  } catch { return { aborted: "scan_failed", bytes }; } finally {
    try { closeSync(fd); } catch { /* ignore */ }
  }
  refScanCache.delete(file);
  refScanCache.set(file, { ino: st.ino, size: st.size, mtimeMs: st.mtimeMs, ctimeMs: st.ctimeMs, mode: st.mode, maxWindow, tokens, spans });
  if (refScanCache.size > REF_CACHE_LIMIT) refScanCache.delete(refScanCache.keys().next().value);
  return { aborted: "", bytes, tokens, spans };
}

export function cleanupUnreferencedUploads({ sessionRoots = [], minAgeMs = UPLOAD_CLEANUP_MIN_AGE_MS, now = Date.now(), maxScanBytes = CLEANUP_SCAN_BUDGET_BYTES, dryRun = false } = {}) {
  const { dir } = resolveProjectUploads();
  const empty = { checked: 0, deleted: [], freedBytes: 0, aborted: "" };
  if (!existsSync(dir)) return empty;
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return empty; }
  const candidates = [];
  for (const e of entries) {
    if (!e.isFile()) continue;
    const file = join(dir, e.name);
    let st;
    try { st = statSync(file); } catch { continue; }
    if (st.isFile() && now - st.mtimeMs >= minAgeMs) {
      const enc = encodeURIComponent(e.name);
      candidates.push({ file, name: e.name, enc: enc !== e.name ? enc : "", size: st.size, hasSpecial: /[\s)]/.test(e.name) });
    }
  }
  if (!candidates.length) return empty;
  const sessionFiles = collectSessionFiles(sessionRoots);
  if (!sessionFiles.length) return { checked: candidates.length, deleted: [], freedBytes: 0, aborted: "no_sessions" };

  let maxWindow = 256;
  const byToken = new Map();
  const specialRem = new Set();
  const referenced = new Uint8Array(candidates.length);
  let remainingCount = candidates.length;
  for (let i = 0; i < candidates.length; i += 1) {
    const c = candidates[i];
    maxWindow = Math.max(maxWindow, Buffer.byteLength(c.enc || c.name, "utf8") + 16);
    byToken.set(c.name, i);
    if (c.enc) byToken.set(c.enc, i);
    if (c.hasSpecial) specialRem.add(i);
  }

  let scannedBytes = 0;
  const markHit = (idx) => {
    if (referenced[idx]) return;
    referenced[idx] = 1;
    remainingCount -= 1;
    specialRem.delete(idx);
  };

  for (const file of sessionFiles) {
    if (!remainingCount) break;
    let st;
    try { st = statSync(file); } catch { return { checked: candidates.length, deleted: [], freedBytes: 0, aborted: "scan_failed" }; }
    const res = scanFileRefs(file, st, maxWindow, maxScanBytes - scannedBytes);
    if (res.aborted) return { checked: candidates.length, deleted: [], freedBytes: 0, aborted: res.aborted };
    scannedBytes += res.bytes;
    for (const tok of res.tokens) {
      const idx = byToken.get(tok);
      if (idx !== undefined) markHit(idx);
    }
    if (specialRem.size && res.spans.size) {
      for (const idx of specialRem) {
        const c = candidates[idx];
        for (const sp of res.spans) {
          if (sp.includes(c.name) || (c.enc && sp.includes(c.enc))) { markHit(idx); break; }
        }
      }
    }
  }

  const deleted = [];
  let freedBytes = 0;
  for (let i = 0; i < candidates.length; i += 1) {
    const c = candidates[i];
    if (referenced[i] || !isInsideRoot(dir, c.file)) continue;
    if (!dryRun) { try { unlinkSync(c.file); } catch { continue; } }
    deleted.push(c.name);
    freedBytes += c.size;
  }
  return { checked: candidates.length, deleted, freedBytes, aborted: "" };
}

export function contentDisposition(filename, kind = "attachment") {
  const raw = safeBasename(filename);
  const ascii = raw.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_") || "file";
  const encoded = encodeURIComponent(raw).replace(/['()]/g, (ch) => "%" + ch.charCodeAt(0).toString(16).toUpperCase());
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

export function previewPayload(filePath, info, { limit = MAX_PREVIEW_BYTES } = {}) {
  const c = info || classifyFile(filePath);
  const st = statSync(filePath);
  if (c.preview === "none") return { preview: "none", note: c.note || "此格式不在本界面预览，请下载后查看。" };
  if (c.preview === "image") {
    if (st.size > MAX_FILE_BYTES) throw new FileAccessError("图片过大，请下载查看", 413, "too_large");
    return { preview: "image", note: c.note || "" };
  }
  if (c.preview === "video") return { preview: "video", note: c.note || "" };
  if (st.size > limit) return { preview: "none", note: "文件超过 1MB，预览已省略，请下载后查看。" };
  const buf = readFileSync(filePath);
  if (buf.includes(0)) return { preview: "none", note: "这是二进制文件，本界面不预览，请下载后查看。" };
  return { preview: "text", text: buf.toString("utf8"), note: c.note || "" };
}

export function fileHeaders({ mode, filename, mediaType }) {
  const dl = mode === "download";
  const untrusted = EXECUTABLE_EXT.has(extname(String(filename || "")).toLowerCase());
  return {
    "content-type": dl || untrusted || !mediaType ? "application/octet-stream" : mediaType,
    "content-disposition": contentDisposition(filename || "file", dl || untrusted ? "attachment" : "inline"),
    "x-content-type-options": "nosniff",
    "cache-control": "no-store",
    "x-frame-options": "DENY",
  };
}

export const imageMediaType = (name) => IMG_MIME[extname(String(name || "")).toLowerCase()] || "application/octet-stream";

export function parseFilenameHeader(value) {
  if (!value) return "file";
  try { return safeBasename(decodeURIComponent(String(value))); } catch { return safeBasename(String(value)); }
}

export function isTrustedOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  const host = req.headers.host;
  if (!host) return false;
  let parsed;
  try { parsed = new URL(origin); } catch { return false; }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
  const loopback = isLoopbackAddress(req.socket?.remoteAddress);
  const fwdProto = loopback ? String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim().toLowerCase() : "";
  if ((req.socket?.encrypted || fwdProto === "https") && parsed.protocol !== "https:") return false;

  const originHost = parsed.host.toLowerCase();
  if (originHost === String(host).trim().toLowerCase()) return true;
  if (loopback) {
    const fwdHost = String(req.headers["x-forwarded-host"] || "").split(",")[0].trim().toLowerCase();
    if (fwdHost && originHost === fwdHost) return true;
  }
  for (const e of String(process.env.PI_TRUSTED_ORIGINS || "").split(",").map((s) => s.trim()).filter(Boolean)) {
    if (e.includes("://")) { try { if (new URL(e).origin.toLowerCase() === parsed.origin.toLowerCase()) return true; } catch { /* ignore */ } }
    else if (e.toLowerCase() === originHost) return true;
  }
  return false;
}

export function readRawBody(req, limit = MAX_FILE_BYTES) {
  return new Promise((done, reject) => {
    const chunks = [];
    let size = 0, settled = false;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      req.removeAllListeners("data");
      req.on("data", () => {});
      reject(err);
    };
    req.on("data", (c) => {
      size += c.length;
      if (size > limit) return fail(new FileAccessError("文件过大（上限 20MB）", 413, "too_large"));
      chunks.push(c);
    });
    req.on("end", () => { if (!settled) { settled = true; done(Buffer.concat(chunks)); } });
    req.on("error", fail);
  });
}
