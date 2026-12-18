/** 会话树导航、官方 fork/clone 辅助与 O(N) 整型数组分支兄弟 DP。 */
import { createHash } from "node:crypto";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { FileAccessError } from "./files.js";

export const TREE_COMMAND_NAME = "easy-pi-webui-tree";
export const TREE_EXTENSION_PATH = resolve(join(dirname(fileURLToPath(import.meta.url)), "..", "extensions", "easy-pi-webui-tree.ts"));
export const ALTERNATE_SUFFIX = " · 另一分支";
export const RETRY_WARNING = "重新生成会重新执行任务；已修改文件不会自动回滚。";
export const ENTRY_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
export const COMMAND_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9:_-]{0,127}$/;
const KNOWN_TYPES = new Set(["text", "image", "image_url", "thinking", "toolCall", "tool_use"]);

export const entryRole = (e) => String(e?.role || e?.message?.role || "");
export const fingerprintsMatch = (a, b) => Boolean(a && b && a.hash === b.hash && a.size === b.size);
export const expectedLeafAfterNavigate = (e) => (e?.parentId == null ? "" : String(e.parentId));

export function fileFingerprint(file) {
  const st = statSync(file);
  return { file: resolve(file), size: st.size, mtimeMs: st.mtimeMs, hash: createHash("sha256").update(readFileSync(file)).digest("hex") };
}

export function samePath(a, b) {
  if (!a || !b) return false;
  try { if (resolve(String(a)) === resolve(String(b))) return true; } catch { /* ignore */ }
  try { return realpathSync(String(a)) === realpathSync(String(b)); } catch { return false; }
}

export function sessionBusyReason({ streaming, running, pendingUi, compacting } = {}) {
  if (streaming || running || compacting) return "当前对话还在进行，结束后再试。这样不会中断现在的任务";
  if (pendingUi) return "当前对话正在等待确认，结束后再试。这样不会中断现在的任务";
  return "";
}

export function branchTitle(originalName, suffix = ALTERNATE_SUFFIX) {
  const base = String(originalName || "").trim() || "未命名会话";
  return base.endsWith(suffix) ? base : (base.length > 80 ? base.slice(0, 80) : base) + suffix;
}

export function reservedTreeCommand(message) {
  const text = String(message || "").trim();
  if (!text.startsWith("/")) return null;
  const sp = text.search(/\s/);
  const name = (sp === -1 ? text.slice(1) : text.slice(1, sp)).trim();
  return name === TREE_COMMAND_NAME || name.startsWith(TREE_COMMAND_NAME + ":") ? name : null;
}

export function treeCommandMessage(invocationName, entryId) {
  const name = String(invocationName ?? "");
  const id = String(entryId ?? "");
  if (!COMMAND_NAME_RE.test(name)) throw new FileAccessError("无效的导航命令名", 400, "bad_command");
  if (!ENTRY_ID_RE.test(id)) throw new FileAccessError("无效的消息编号", 400, "bad_entry");
  return `/${name} ${id}`;
}

export function resolveTreeCommand(commands, expectedPath = TREE_EXTENSION_PATH) {
  const match = (Array.isArray(commands) ? commands : []).find((i) => {
    if (!i || (i.source && i.source !== "extension")) return false;
    const n = String(i.name || "");
    return (n === TREE_COMMAND_NAME || n.startsWith(TREE_COMMAND_NAME + ":")) && samePath(i.sourceInfo?.path, expectedPath);
  });
  if (!match) throw new FileAccessError("树导航扩展未加载。请重启 easy-pi-webui 服务后再试，不要把这条命令当作普通消息发送。", 503, "tree_command_missing");
  const name = String(match.name || "").trim();
  if (!COMMAND_NAME_RE.test(name)) throw new FileAccessError("树导航命令名无效", 503, "tree_command_missing");
  return name;
}

export function extractPrompt(message) {
  const content = message && (message.content || message.message?.content);
  const blocks = Array.isArray(content) ? content : typeof content === "string" ? [{ type: "text", text: content }] : [];
  const texts = [], images = [];
  let bad = false;
  for (const b of blocks) {
    if (!b || typeof b !== "object") continue;
    const t = String(b.type || "");
    if (t === "text") { if (b.text) texts.push(String(b.text)); }
    else if (t === "image" || t === "image_url") {
      if (b.data) images.push({ mimeType: b.mimeType || "image/png", data: String(b.data) });
      else bad = true;
    } else if (t && !KNOWN_TYPES.has(t)) bad = true;
  }
  const text = texts.join("\n").trim();
  if (bad) return { ok: false, text, images, reason: "这条消息的附件不完整，无法安全保留后重试。请直接复制文字后再发。" };
  if (!text && !images.length) return { ok: false, text: "", images: [], reason: "找不到可重新发送的原文" };
  return { ok: true, text, images };
}

export function findUserEntry(entries, entryId, from) {
  const id = String(entryId || "");
  if (!ENTRY_ID_RE.test(id)) throw new FileAccessError("无效的消息编号", 400, "bad_entry");
  const byId = new Map();
  for (const item of Array.isArray(entries) ? entries : []) if (item?.id) byId.set(String(item.id), item);
  const target = byId.get(id);
  if (!target) throw new FileAccessError("找不到这条消息", 400, "missing_entry");
  if (entryRole(target) === "user") return target;
  if (from === "user") throw new FileAccessError("只能从用户消息开始编辑或重新生成", 400, "not_user");
  const seen = new Set();
  for (let cur = target; cur?.parentId && !seen.has(cur.id);) {
    seen.add(cur.id);
    cur = byId.get(String(cur.parentId));
    if (cur && entryRole(cur) === "user") return cur;
  }
  throw new FileAccessError("找不到对应的用户请求", 400, "missing_entry");
}

export function cloneLeafState(entries, leafId, expectedUserEntryId) {
  const list = Array.isArray(entries) ? entries : [];
  const id = String(leafId || "");
  if (!id) return { ok: false, status: 400, code: "no_leaf", error: "当前没有可复制的完整回复" };
  const leaf = list.find((item) => item && String(item.id) === id);
  if (!leaf) return { ok: false, status: 409, code: "stale_leaf", error: "当前对话状态已变化，无法创建分支" };
  if (entryRole(leaf) === "user") return { ok: false, status: 409, code: "stale_leaf", error: "请等这轮回复完成后再创建分支" };
  let user;
  try { user = findUserEntry(list, id, "assistant"); }
  catch (e) { return { ok: false, status: 400, code: "missing_entry", error: e.message || "找不到对应的用户请求" }; }
  if (expectedUserEntryId && String(user.id) !== String(expectedUserEntryId)) {
    return { ok: false, status: 409, code: "stale_leaf", error: "当前对话已经继续，无法按原来的回复创建分支" };
  }
  return { ok: true, leafId: id, userId: user.id };
}

export function resolveActiveBranch(entries, leafId = "") {
  const list = Array.isArray(entries) ? entries.filter((i) => i && i.graph !== false) : [];
  if (!list.length) return [];
  const byId = new Map();
  for (const i of list) if (i.id) byId.set(String(i.id), i);
  if (!byId.size) return list.slice();
  const isMsg = (i) => i.type === "message" || i.kind === "message" || Boolean(i.message);

  let leaf = leafId ? byId.get(String(leafId)) || null : null;
  if (!leaf) {
    for (let i = list.length - 1; i >= 0; i -= 1) {
      const it = list[i];
      if (it.id && (isMsg(it) || (it.parentId && byId.has(String(it.parentId))))) { leaf = it; break; }
    }
  }
  if (!leaf) for (let i = list.length - 1; i >= 0; i -= 1) if (list[i].id) { leaf = list[i]; break; }
  if (!leaf) return list.slice();

  const path = [], seen = new Set();
  for (let cur = leaf; cur; cur = cur.parentId ? byId.get(String(cur.parentId)) : null) {
    const k = cur.id ? String(cur.id) : cur;
    if (seen.has(k)) break;
    seen.add(k);
    path.push(cur);
  }
  return path.reverse();
}

export function activeBranchUserIds(raw, leafId) {
  const list = Array.isArray(raw) ? raw.filter((i) => i && typeof i === "object" && i.id) : [];
  const path = resolveActiveBranch(list, leafId);
  if (!path.length) return null;
  const ids = new Set();
  for (const n of path) if ((n.type === "message" || n.message) && entryRole(n) === "user") ids.add(String(n.id));
  return ids;
}

/** O(N) 整型数组单遍 DP，避免对象克隆与热路径 Map/Set 分配。 */
export function buildBranchSiblings(raw, leafId) {
  if (!Array.isArray(raw) || !raw.length) return {};
  const ids = [], isMsg = [], isUser = [], rawParent = [];
  const byId = new Map();
  for (let i = 0; i < raw.length; i += 1) {
    const it = raw[i];
    if (!it || typeof it !== "object" || !it.id) continue;
    const id = String(it.id);
    const idx = ids.length;
    ids.push(id);
    rawParent.push(it.parentId == null ? "" : String(it.parentId));
    const msg = it.type === "message" || Boolean(it.message);
    isMsg.push(msg ? 1 : 0);
    isUser.push(msg && entryRole(it) === "user" ? 1 : 0);
    byId.set(id, idx);
  }
  const n = ids.length;
  if (!n) return {};

  const parent = new Int32Array(n).fill(-1);
  const head = new Int32Array(n).fill(-1);
  const next = new Int32Array(n).fill(-1);
  for (let i = 0; i < n; i += 1) {
    const pid = rawParent[i];
    if (!pid) continue;
    const p = byId.get(pid);
    if (p !== undefined && p !== i) {
      parent[i] = p;
      next[i] = head[p];
      head[p] = i;
    }
  }

  let leaf = leafId ? byId.get(String(leafId)) : undefined;
  if (leaf === undefined) {
    for (let i = n - 1; i >= 0; i -= 1) if (isMsg[i] || parent[i] >= 0) { leaf = i; break; }
  }
  if (leaf === undefined) leaf = n - 1;

  // Active branch path + mark active user nodes.
  const activeUsers = [];
  const onPath = new Uint8Array(n);
  for (let cur = leaf; cur >= 0 && !onPath[cur]; cur = parent[cur]) {
    onPath[cur] = 1;
    if (isUser[cur]) activeUsers.push(cur);
  }
  if (!activeUsers.length) return {};

  // Iterative post-order DP on Int32Arrays for max-index non-user message / max-index node.
  const bestAny = new Int32Array(n);
  const bestMsg = new Int32Array(n).fill(-1);
  const state = new Uint8Array(n); // 0=unvisited, 1=expanded, 2=done
  const stack = new Int32Array(n * 2);
  let sp = 0;
  for (let r = 0; r < n; r += 1) {
    if (state[r]) continue;
    stack[sp++] = r;
    while (sp > 0) {
      const u = stack[--sp];
      if (state[u] === 1) {
        let bA = u;
        let bM = isMsg[u] && !isUser[u] ? u : -1;
        for (let c = head[u]; c >= 0; c = next[c]) {
          if (state[c] !== 2) continue;
          if (bestAny[c] > bA) bA = bestAny[c];
          if (bestMsg[c] > bM) bM = bestMsg[c];
        }
        bestAny[u] = bA;
        bestMsg[u] = bM;
        state[u] = 2;
      } else if (state[u] === 0) {
        state[u] = 1;
        stack[sp++] = u;
        for (let c = head[u]; c >= 0; c = next[c]) if (!state[c]) stack[sp++] = c;
      }
    }
  }

  // Memoized semantic parent (skip non-message control entries, cycle-safe).
  const semPar = new Int32Array(n).fill(-2); // -2=unset, -1=root, >=0=message node idx
  const groups = new Map();
  const findSem = (u) => {
    let cur = parent[u];
    let steps = 0;
    while (cur >= 0 && !isMsg[cur]) {
      if (semPar[cur] !== -2) return semPar[cur];
      if (++steps > n) return -1;
      cur = parent[cur];
    }
    const anchor = cur;
    for (let x = parent[u]; x >= 0 && !isMsg[x] && semPar[x] === -2; x = parent[x]) semPar[x] = anchor;
    return anchor;
  };
  for (let i = 0; i < n; i += 1) {
    if (!isUser[i]) continue;
    const a = findSem(i);
    semPar[i] = a;
    let g = groups.get(a);
    if (!g) { g = []; groups.set(a, g); }
    g.push(i);
  }

  const map = {};
  for (let k = activeUsers.length - 1; k >= 0; k -= 1) {
    const u = activeUsers[k];
    const sibs = groups.get(semPar[u]);
    if (!sibs || sibs.length < 2) continue;
    const idx = sibs.indexOf(u);
    if (idx >= 0) map[ids[u]] = { index: idx + 1, total: sibs.length, leaves: sibs.map((s) => ids[bestMsg[s] >= 0 ? bestMsg[s] : bestAny[s]]) };
  }
  return map;
}

export function parseSessionRecords(text) {
  const records = [];
  let header = null, name = "";
  for (const line of String(text || "").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let entry;
    try { entry = JSON.parse(trimmed); } catch { continue; }
    if (!entry || typeof entry !== "object") continue;
    if (entry.type === "session") header = entry;
    if (entry.type === "session_info" && typeof entry.name === "string") name = entry.name;
    if (entry.id || entry.type === "message" || entry.parentId) records.push(entry);
  }
  return { header, name, records };
}
