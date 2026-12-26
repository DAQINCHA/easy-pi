/** 当前工作区只读历史：按 (ino, size, mtimeMs) 缓存轻量活动正文索引，线性无 ReDoS 导出。 */
import { createReadStream, readdirSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { createInterface } from "node:readline";
import { canonicalizePath, contentDisposition, FileAccessError, isInsideRoot, safeBasename } from "./files.js";
import { matchesSessionWorkspace, messageText, sessionsDir, workspaceSessionFiles } from "./sessions.js";
import { resolveActiveBranch } from "./tree-nav.js";

export const MAX_QUERY_LENGTH = 200;
export const MAX_RESULTS = 50;
export const MAX_SESSION_FILES = 2000;
export const MAX_SCAN_BYTES = 64 * 1024 * 1024;
export const MAX_FILE_BYTES = 16 * 1024 * 1024;
export const MAX_LINE_BYTES = 4 * 1024 * 1024;
export const SNIPPET_RADIUS = 48;
const SCAN_TIME_MS = 4000;
const SEARCH_CACHE_LIMIT = 2048;
const ESC_MAP = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const TABLE_SEP_RE = /^\s*\|?(?:\s*:?-+:?\s*\|)*\s*:?-+:?\s*\|?\s*$/;
const INLINE_SPECIAL_RE = /[`*~[]/g;

const searchIndexCache = new Map();

export const normalizeQuery = (q) => String(q || "").replace(/\s+/g, " ").trim();
export const escapeRegExp = (v) => String(v).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const escapeHtml = (v) => String(v || "").replace(/[&<>"']/g, (ch) => ESC_MAP[ch]);
export const visibleText = (m) => messageText(m || {}).replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
export const isSearchableMessage = (i) => Boolean(i?.searchable && (i.role === "user" || i.role === "assistant"));
const hasBlockType = (m, types) => Array.isArray(m?.content) && m.content.some((b) => b && types.includes(b.type));

export function makeSearcher(query) {
  const normalized = normalizeQuery(query);
  if (!normalized) return null;
  if (normalized.length > MAX_QUERY_LENGTH) throw new FileAccessError("搜索词过长", 400, "query_too_long");
  const re = new RegExp(escapeRegExp(normalized).split(" ").join("\\s+"), "i");
  return { query: normalized, re, test: (t) => re.test(String(t || "")) };
}

function extractEntry(e) {
  if (!e || typeof e !== "object") return null;
  const id = e.id || "", parentId = e.parentId || "", timestamp = e.timestamp || "";
  if (e.type === "session") return { kind: "header", id, cwd: e.cwd || null, timestamp, parentSession: e.parentSession || null, graph: false, searchable: false };
  if (e.type === "session_info") return { kind: "info", name: typeof e.name === "string" ? e.name : "", hasName: typeof e.name === "string", id, parentId, timestamp, graph: Boolean(id || parentId), searchable: false };
  if (e.type === "message" && e.message) {
    const m = e.message, role = m.role, searchable = role === "user" || role === "assistant";
    return {
      kind: "message", id: id || m.id || "", parentId: parentId || m.parentId || "", timestamp: timestamp || m.timestamp || "",
      role, text: searchable ? visibleText(m) : "",
      hasImages: searchable && hasBlockType(m, ["image", "image_url"]),
      searchable, graph: true,
    };
  }
  return id || parentId ? { kind: e.type || "other", id, parentId, timestamp, role: "", text: "", searchable: false, graph: true } : { kind: "other", graph: false, searchable: false };
}

function ingestLine(result, line, maxLine) {
  const bytes = Buffer.byteLength(line, "utf8");
  if (result.bytes !== undefined) result.bytes += bytes + 1;
  if (bytes > maxLine) { result.skippedBad += 1; result.truncated = true; return; }
  const trimmed = String(line || "").trim();
  if (!trimmed) return;
  let entry;
  try { entry = JSON.parse(trimmed); } catch { result.skippedBad += 1; return; }
  const item = extractEntry(entry);
  if (!item) return;
  if (item.kind === "header") result.header = item;
  if (item.kind === "info" && item.hasName) result.name = item.name;
  if (item.kind !== "header" && item.graph !== false && (item.id || item.kind === "message" || item.kind === "info")) result.messages.push(item);
}

export function activeBranch(messages, options = {}) {
  const list = Array.isArray(messages) ? messages.filter((i) => i && i.graph !== false && (i.id || i.kind === "message")) : [];
  return resolveActiveBranch(list, options.leafId || "");
}

export function parseSessionEntries(text, options = {}) {
  const maxLine = options.maxLineBytes || MAX_LINE_BYTES;
  const result = { header: null, name: "", messages: [], skippedBad: 0, truncated: false };
  for (const line of String(text || "").split(/\n/)) ingestLine(result, line, maxLine);
  return result;
}

async function readSessionEntries(file, size, options = {}) {
  const maxFile = options.maxFileBytes || MAX_FILE_BYTES;
  const maxLine = options.maxLineBytes || MAX_LINE_BYTES;
  const result = { header: null, name: "", messages: [], skippedBad: 0, truncated: false, bytes: 0 };
  if (!size) return result;
  if (size > maxFile) result.truncated = true;
  const stream = createReadStream(file, { encoding: "utf8", end: Math.max(0, Math.min(size, maxFile) - 1) });
  const rl = createInterface({ input: stream, crlfDelay: Infinity });
  try {
    for await (const line of rl) ingestLine(result, line, maxLine);
  } finally { rl.close(); stream.destroy(); }
  return result;
}

export function resolveSessionFile(file, cwd) {
  if (typeof file !== "string" || !file.endsWith(".jsonl")) throw new FileAccessError("无效的会话文件", 400, "invalid_session");
  let rootReal;
  try { rootReal = canonicalizePath(sessionsDir(cwd)); } catch { throw new FileAccessError("无效的会话目录", 403, "forbidden"); }
  const real = canonicalizePath(file);
  if (!isInsideRoot(rootReal, real)) throw new FileAccessError("会话不在当前工作区", 403, "forbidden");
  try {
    const st = statSync(real);
    if (!st.isFile()) throw new FileAccessError("无效的会话文件", 400, "invalid_session");
    if (!matchesSessionWorkspace(file, st, cwd)) throw new FileAccessError("会话不在当前工作区", 403, "forbidden");
    return { file, real, stat: st };
  } catch (e) {
    if (e instanceof FileAccessError) throw e;
    throw new FileAccessError("找不到这个会话文件", 404, "not_found");
  }
}

export function listSessionFiles(cwd, { limit = MAX_SESSION_FILES } = {}) {
  const dir = sessionsDir(cwd);
  let rootReal, entries;
  try { rootReal = canonicalizePath(dir); entries = readdirSync(dir, { withFileTypes: true }); } catch { return []; }
  const files = [];
  for (const e of entries) {
    // dirent.isFile() is false for symlinks, so join(rootReal, name) is canonical without per-file realpathSync.
    if (!e.isFile() || !e.name.endsWith(".jsonl")) continue;
    const file = join(dir, e.name);
    const real = join(rootReal, e.name);
    try {
      const st = statSync(real);
      if (st.isFile() && matchesSessionWorkspace(file, st, cwd)) files.push({ file, real, ino: st.ino, size: st.size, mtime: st.mtimeMs, updatedAt: st.mtime.toISOString() });
    } catch { /* ignore */ }
  }
  files.sort((a, b) => b.mtime - a.mtime);
  return files.slice(0, Math.max(1, limit));
}

function extractSnippet(text, searcher, radius = SNIPPET_RADIUS) {
  const flat = String(text || "").replace(/\s+/g, " ").trim();
  if (!flat) return "";
  const m = searcher.re.exec(flat);
  if (!m) return flat.slice(0, radius * 2);
  const start = Math.max(0, m.index - radius);
  const end = Math.min(flat.length, m.index + m[0].length + radius);
  return (start > 0 ? "…" : "") + flat.slice(start, end) + (end < flat.length ? "…" : "");
}

export function highlightSnippet(text, searcher) {
  const raw = String(text || "");
  if (!searcher) return escapeHtml(raw);
  const re = new RegExp(searcher.re.source, "gi");
  let out = "", last = 0;
  for (let m; (m = re.exec(raw));) {
    if (!m[0].length) break;
    out += escapeHtml(raw.slice(last, m.index)) + "<mark>" + escapeHtml(m[0]) + "</mark>";
    last = m.index + m[0].length;
  }
  return out + escapeHtml(raw.slice(last));
}

function sessionLabel(parsed, fallbackFile) {
  const name = String(parsed.name || "").trim();
  const first = (parsed.messages || []).find((m) => m.role === "user" && m.text);
  const title = first ? first.text.slice(0, 80) : name || basename(fallbackFile || "").replace(/\.jsonl$/, "") || "未命名会话";
  return { name, title };
}

async function loadSearchDoc(item, options) {
  const custom = Boolean(options.maxFileBytes || options.maxLineBytes);
  const cached = !custom ? searchIndexCache.get(item.real) : null;
  if (cached && cached.ino === item.ino && cached.size === item.size && cached.mtimeMs === item.mtime) return cached;
  const parsed = await readSessionEntries(item.real, item.size, options);
  const visible = activeBranch(parsed.messages).filter(isSearchableMessage);
  const labels = sessionLabel({ ...parsed, messages: visible }, item.file);
  const titleText = (labels.name + " " + labels.title).trim();
  // 只缓存一份正文。空消息也占一个位置，确保搜索结果仍能跳到原来的消息。
  const offsets = new Uint32Array(visible.length + 1);
  const bodyText = visible.map(({ text }, i) => {
    offsets[i + 1] = offsets[i] + text.length + 1;
    return text;
  }).join("\n");
  const doc = {
    ino: item.ino, size: item.size, mtimeMs: item.mtime, bytes: parsed.bytes || item.size || 0,
    id: parsed.header?.id || basename(item.file).replace(/\.jsonl$/, ""),
    name: labels.name, title: labels.title, titleText, bodyText, offsets,
  };
  if (!custom) {
    searchIndexCache.delete(item.real);
    searchIndexCache.set(item.real, doc);
    if (searchIndexCache.size > SEARCH_CACHE_LIMIT) searchIndexCache.delete(searchIndexCache.keys().next().value);
  }
  return doc;
}

export async function searchWorkspaceSessions(cwd, query, options = {}) {
  const searcher = makeSearcher(query);
  if (!searcher) return { query: "", results: [], scanned: 0, total: 0, truncated: false, truncatedReason: "" };
  const started = Date.now(), timeLimit = options.timeLimitMs || SCAN_TIME_MS, byteLimit = options.maxScanBytes || MAX_SCAN_BYTES;
  const resultLimit = options.maxResults || MAX_RESULTS, archive = options.archive || {}, pinned = options.pinned || {};
  const limit = options.maxFiles || MAX_SESSION_FILES;
  const files = options.allWorkspaces
    ? workspaceSessionFiles(cwd).slice(0, limit).map(({ file, stat, mtime, cwd }) => ({
        file, real: file, cwd, mtime, ino: stat.ino, size: stat.size, updatedAt: stat.mtime.toISOString(),
      }))
    : listSessionFiles(cwd, { limit });
  const results = [];
  let scanned = 0, bytes = 0, truncated = false, truncatedReason = "";

  for (const item of files) {
    if (Date.now() - started > timeLimit) { truncated = true; truncatedReason = "time"; break; }
    if (bytes >= byteLimit) { truncated = true; truncatedReason = "bytes"; break; }
    scanned += 1;
    let doc;
    try { doc = await loadSearchDoc(item, options); } catch { continue; }
    bytes += doc.bytes;
    const titleHit = searcher.test(doc.titleText);
    let snippet = "", messageIndex = -1, quote = "";
    if (titleHit) {
      snippet = extractSnippet(doc.titleText, searcher) || doc.title;
    } else {
      const hit = searcher.re.exec(doc.bodyText);
      if (!hit) continue;
      const { offsets } = doc;
      for (let i = 0; i + 1 < offsets.length; i++) {
        if (offsets[i + 1] <= hit.index) continue;
        const text = doc.bodyText.slice(offsets[i], offsets[i + 1] - 1);
        // 关键词可能跨过消息边界，此时仍优先摘录能完整匹配的单条消息。
        const contained = hit.index >= offsets[i] && hit.index + hit[0].length < offsets[i + 1];
        if (!contained && !searcher.test(text)) continue;
        messageIndex = i;
        snippet = extractSnippet(text, searcher);
        quote = text.slice(0, 200);
        break;
      }
    }
    results.push({
      file: item.file, cwd: item.cwd || cwd, id: doc.id, name: doc.name, title: doc.title, updatedAt: item.updatedAt,
      archived: Boolean(archive[item.file]), pinned: Boolean(pinned[item.file]),
      match: titleHit ? "title" : "body", snippet, messageIndex, quote,
    });
    if (results.length >= resultLimit) {
      if (scanned < files.length) { truncated = true; truncatedReason = truncatedReason || "results"; }
      break;
    }
  }
  if (!truncated && files.length >= (options.maxFiles || MAX_SESSION_FILES)) {
    truncated = true;
    truncatedReason = truncatedReason || "files";
  }
  return { query: searcher.query, results, scanned, total: files.length, truncated, truncatedReason };
}

export function exportFileName(title, ext = "md") {
  const d = new Date();
  const stamp = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const stem = safeBasename((title || "会话") + "-" + stamp);
  const suffix = ext.startsWith(".") ? ext : "." + ext;
  return stem.endsWith(suffix) ? stem : stem + suffix;
}

function rewriteOneLink(label, href) {
  const url = String(href || "").trim();
  if (/^(javascript|vbscript|data):/i.test(url)) return label || "";
  if (/^(https?|mailto):/i.test(url)) return `[${label}](${url})`;
  if (/\/api\//i.test(url)) return label + "（页面接口链接已去掉，离线无效）";
  return label + "（本地文件路径离线无法打开）";
}

export function rewriteExportText(text) {
  const input = String(text || "");
  if (!input.includes("[")) return input;
  let out = "", i = 0, noClose = Infinity;
  while (i < input.length) {
    const open = i < noClose ? input.indexOf("[", i) : -1;
    if (open === -1) { out += input.slice(i); break; }
    if (open > i) out += input.slice(i, open);
    const mid = input.indexOf("](", open);
    if (mid > open) {
      const end = scanBalancedLinkEnd(input, mid + 2);
      if (end >= 0) {
        out += rewriteOneLink(input.slice(open + 1, mid), input.slice(mid + 2, end));
        i = end + 1;
        continue;
      }
      if (input.indexOf(")", mid + 2) === -1) noClose = open;
    } else noClose = open;
    out += "[";
    i = open + 1;
  }
  return out;
}

function scanBalancedLinkEnd(value, start) {
  let depth = 0;
  for (let p = start; p < value.length; p += 1) {
    const ch = value[p];
    if (ch === "\\" && p + 1 < value.length) { p += 1; continue; }
    if (ch === "\n") return -1;
    if (ch === "(") depth += 1;
    else if (ch === ")") { if (depth === 0) return p; depth -= 1; }
  }
  return -1;
}

/** O(N) chunk-jumping inline renderer (no per-char array allocations or ReDoS). */
function renderInline(src) {
  const value = String(src || "");
  if (!value) return "";
  let out = "", i = 0, noClose = Infinity;
  const re = new RegExp(INLINE_SPECIAL_RE.source, "g");
  while (i < value.length) {
    re.lastIndex = i;
    const hit = re.exec(value);
    if (!hit) { out += escapeHtml(value.slice(i)); break; }
    if (hit.index > i) out += escapeHtml(value.slice(i, hit.index));
    i = hit.index;
    const ch = value[i];
    if (ch === "`") {
      const end = value.indexOf("`", i + 1);
      if (end > i) { out += "<code>" + escapeHtml(value.slice(i + 1, end)) + "</code>"; i = end + 1; continue; }
    } else if (ch === "*" || ch === "~") {
      const tok = ch === "~" ? "~~" : value[i + 1] === "*" ? "**" : "*";
      const tag = tok === "**" ? "strong" : tok === "~~" ? "del" : "em";
      if (value.startsWith(tok, i)) {
        const end = value.indexOf(tok, i + tok.length);
        if (end > i + tok.length) { out += `<${tag}>${renderInline(value.slice(i + tok.length, end))}</${tag}>`; i = end + tok.length; continue; }
      }
    } else if (ch === "[" && i < noClose) {
      const mid = value.indexOf("](", i);
      if (mid > i) {
        const end = scanBalancedLinkEnd(value, mid + 2);
        if (end >= 0) {
          const label = value.slice(i + 1, mid), url = value.slice(mid + 2, end).trim();
          out += /^(https?|mailto):/i.test(url) ? `<a href="${escapeHtml(url)}" rel="noreferrer noopener">${escapeHtml(label)}</a>` : escapeHtml(label);
          i = end + 1;
          continue;
        }
        if (value.indexOf(")", mid + 2) === -1) noClose = i;
      } else noClose = i;
    }
    out += escapeHtml(ch);
    i += 1;
  }
  return out;
}

const splitTableRow = (l) => l.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());
const isTableStart = (ls, i) => Boolean(ls[i]?.includes("|") && i + 1 < ls.length && ls[i + 1].includes("-") && TABLE_SEP_RE.test(ls[i + 1]));

function renderBlocks(text) {
  const lines = String(text || "").replace(/\r\n/g, "\n").split("\n");
  let html = "", i = 0;
  const startsBlock = (idx) => {
    const s = lines[idx];
    return s !== undefined && (!s.trim() || /^\s*(```|#{1,6}\s|[-*_]{3,}\s*$|>\s?|[-*+]\s|\d+\.\s)/.test(s) || isTableStart(lines, idx));
  };
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i += 1; continue; }
    if (/^\s*```/.test(line)) {
      const code = [];
      for (i += 1; i < lines.length && !/^\s*```/.test(lines[i]); i += 1) code.push(lines[i]);
      if (i < lines.length) i += 1;
      html += "<pre><code>" + escapeHtml(code.join("\n")) + "</code></pre>";
      continue;
    }
    const h = line.match(/^(#{1,6})\s+(.+)$/);
    if (h) { html += `<h${h[1].length}>${renderInline(h[2])}</h${h[1].length}>`; i += 1; continue; }
    if (/^\s*(?:[-*_]\s*){3,}$/.test(line)) { html += "<hr>"; i += 1; continue; }
    if (/^\s*>\s?/.test(line)) {
      const q = [];
      for (; i < lines.length && /^\s*>\s?/.test(lines[i]); i += 1) q.push(lines[i].replace(/^\s*>\s?/, ""));
      html += "<blockquote>" + renderBlocks(q.join("\n")) + "</blockquote>";
      continue;
    }
    if (isTableStart(lines, i)) {
      const head = splitTableRow(lines[i]);
      i += 2;
      let rows = "";
      for (; i < lines.length && lines[i].includes("|") && lines[i].trim(); i += 1) {
        const cols = splitTableRow(lines[i]);
        rows += "<tr>" + head.map((_, c) => `<td>${renderInline(cols[c] || "")}</td>`).join("") + "</tr>";
      }
      html += `<table><thead><tr>${head.map((c) => `<th>${renderInline(c)}</th>`).join("")}</tr></thead><tbody>${rows}</tbody></table>`;
      continue;
    }
    if (/^\s*[-*+]\s+/.test(line) || /^\s*\d+\.\s+/.test(line)) {
      const ordered = /^\s*\d+\.\s+/.test(line);
      const re = ordered ? /^\s*\d+\.\s+(.*)$/ : /^\s*[-*+]\s+(.*)$/;
      const items = [];
      for (; i < lines.length && re.test(lines[i]); i += 1) items.push(`<li>${renderInline(lines[i].match(re)[1])}</li>`);
      html += ordered ? `<ol>${items.join("")}</ol>` : `<ul>${items.join("")}</ul>`;
      continue;
    }
    const buf = [];
    for (; i < lines.length && !startsBlock(i); i += 1) buf.push(lines[i]);
    const body = buf.join("\n").trim();
    if (body) html += `<p>${renderInline(body)}</p>`;
  }
  return html || "<p></p>";
}

export const renderSafeMarkdown = (src) => renderBlocks(rewriteExportText(src));

function formatTime(v) {
  if (!v) return "";
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return String(v);
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function buildMarkdownExport(view) {
  const lines = [`# ${view.title || "未命名会话"}`];
  if (view.name && view.name !== view.title) lines.push("", "会话名：" + view.name);
  lines.push("", view.scopeNote);
  if (view.warning) lines.push("", "> " + view.warning);
  lines.push("");
  if (!view.messages.length) lines.push("这个会话还没有可见的对话正文。");
  for (const m of view.messages) {
    const when = formatTime(m.timestamp);
    lines.push(`## ${m.role === "user" ? "你" : "助手"}${when ? " · " + when : ""}`, "", rewriteExportText(m.text || "").trim() || "（没有可见正文）");
    if (m.hasImages) lines.push("", "（原对话中有图片，离线文档无法附带，不能当作已打包。）");
    lines.push("");
  }
  return lines.join("\n").trim() + "\n";
}

const EXPORT_CSS = `:root{color-scheme:light dark}body{margin:0 auto;max-width:720px;padding:32px 20px 64px;font:16px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#222}header{margin-bottom:28px;padding-bottom:16px;border-bottom:1px solid #d8d8d8}h1{font-size:1.6rem;margin:0 0 8px}.meta,.note,.warn,.empty,footer{color:#555;font-size:.92rem}.warn{background:#fff6e5;border:1px solid #e8d2a0;padding:8px 12px;border-radius:8px}section.msg{margin:22px 0}section.msg h2{font-size:.92rem;margin:0 0 8px;color:#555}section.msg h2 span{font-weight:400}section.user .body{background:#f3f6fb;border-radius:12px;padding:10px 14px}pre{overflow:auto;padding:12px;border-radius:8px;background:#111;color:#f5f5f5}code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:.9em}p code{background:rgba(127,127,127,.15);padding:0 .25em;border-radius:4px}blockquote{margin:12px 0;padding:2px 0 2px 14px;border-left:3px solid #d0d0d0;color:#555}blockquote p{margin:4px 0}hr{border:0;border-top:1px solid #d8d8d8;margin:20px 0}table{border-collapse:collapse;width:100%;margin:12px 0;font-size:.95rem}th,td{border:1px solid #ddd;padding:6px 10px;text-align:left;vertical-align:top}th{background:rgba(127,127,127,.08)}del{opacity:.75}a{color:inherit;text-decoration:underline}footer{margin-top:40px;padding-top:16px;border-top:1px solid #d8d8d8}@media(prefers-color-scheme:dark){body{color:#eee;background:#151515}.meta,.note,.warn,.empty,footer{color:#bbb}section.user .body{background:#222831}.warn{background:#3a2e14;border-color:#8a732e}blockquote{border-color:#444;color:#bbb}hr,header,footer{border-color:#333}th,td{border-color:#3a3a3a}}`;

export function buildHtmlExport(view) {
  const title = view.title || "未命名会话";
  const generated = view.generatedAt || new Date().toISOString();
  const sections = view.messages.length
    ? view.messages.map((m) => {
      const when = formatTime(m.timestamp);
      const body = renderSafeMarkdown(m.text || "（没有可见正文）") + (m.hasImages ? '<p class="note">原对话中有图片，离线文档无法附带，不能当作已打包。</p>' : "");
      return `<section class="msg ${escapeHtml(m.role)}"><h2>${m.role === "user" ? "你" : "助手"}${when ? ` <span>${escapeHtml(when)}</span>` : ""}</h2><div class="body">${body}</div></section>`;
    }).join("\n")
    : '<p class="empty">这个会话还没有可见的对话正文。</p>';
  return `<!DOCTYPE html>\n<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src 'none'; font-src 'none'; script-src 'none'; connect-src 'none'; base-uri 'none'; form-action 'none';"><title>${escapeHtml(title)}</title><style>${EXPORT_CSS}</style></head><body><header><h1>${escapeHtml(title)}</h1>${view.name && view.name !== title ? `<p class="meta">会话名：${escapeHtml(view.name)}</p>` : ""}<p class="meta">${escapeHtml(view.scopeNote)}</p><p class="note">导出时间：${escapeHtml(formatTime(generated) || generated)}</p>${view.warning ? `<p class="warn">${escapeHtml(view.warning)}</p>` : ""}</header><main>${sections}</main><footer>由 Easy-Pi WebUI 导出。本文不包含隐藏的思考过程、工具原始输出或密钥。文中的本地文件路径在离线打开时无法访问，也不含任何服务凭证。</footer></body></html>\n`;
}

export function makeExportView(parsed, options = {}) {
  const branch = activeBranch(parsed.messages || []).filter(isSearchableMessage);
  const labels = sessionLabel({ ...parsed, messages: branch }, options.file || "");
  const warnings = [];
  if (options.streaming) warnings.push("导出时对话还在进行，以下是到目前为止已经保存的内容，不一定是最终回复。");
  if (parsed.truncated || parsed.skippedBad > 0) warnings.push("原会话文件过大或包含损坏记录，部分历史内容可能已省略。");
  return {
    id: parsed.header?.id || "", name: rewriteExportText(labels.name),
    title: rewriteExportText(labels.title).replace(/\s+/g, " ").trim() || labels.title,
    createdAt: parsed.header?.timestamp || "", messages: branch.filter((i) => i.text || i.hasImages),
    scopeNote: "范围：当前会话的活动分支（重新生成后被放弃的对话不会包含在内）。默认只导出你和助手的可见正文，不含思考过程和工具原始输出。",
    warning: warnings.join(" "), generatedAt: options.generatedAt || new Date().toISOString(),
  };
}

export async function exportSessionFile(file, cwd, { format = "md", streaming = false, generatedAt } = {}) {
  const resolved = resolveSessionFile(file, cwd);
  const parsed = await readSessionEntries(resolved.real, resolved.stat.size);
  const view = makeExportView(parsed, { file: resolved.file, streaming, generatedAt });
  const isHtml = format === "html";
  const filename = exportFileName(view.title, isHtml ? ".html" : ".md");
  const type = isHtml ? "text/html; charset=utf-8" : "text/markdown; charset=utf-8";
  return {
    filename, type, body: isHtml ? buildHtmlExport(view) : buildMarkdownExport(view),
    headers: {
      "content-type": type, "content-disposition": contentDisposition(filename, "attachment"),
      "x-content-type-options": "nosniff", "cache-control": "no-store", "x-frame-options": "DENY",
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; img-src 'none'; script-src 'none'; sandbox",
    },
  };
}
