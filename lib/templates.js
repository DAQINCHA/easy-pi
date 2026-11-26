/**
 * 常用任务模板：存在本机状态目录的 templates.json（原子替换、0600）。
 * 两类范围：
 * - global：所有项目通用；
 * - workspaces[<绝对路径>]：只属于当前工作目录。
 * 没有任何自定义时，调用方回落到 DEFAULT_TEMPLATES（原来空对话里的 4 个建议）。
 */
import { chmodSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { dirname, join } from "node:path";
import { STATE_DIR } from "./config.js";

const TEMPLATES_FILE = join(STATE_DIR, "templates.json");
const MAX_TEMPLATES = 24;
const MAX_TITLE = 60;
const MAX_PROMPT = 4000;

export const DEFAULT_TEMPLATES = [
  { id: "default-project", title: "了解一下这个项目", prompt: "帮我快速看一下这个项目是做什么的" },
  { id: "default-changes", title: "检查最近的改动", prompt: "看看最近有哪些改动，有没有遗留问题" },
  { id: "default-script", title: "写一个小脚本", prompt: "帮我写一个脚本，" },
  { id: "default-explain", title: "解释一段代码", prompt: "解释一下这段代码：" },
];

function cleanItem(item) {
  if (!item || typeof item !== "object") return null;
  const id = typeof item.id === "string" ? item.id.trim() : "";
  const title = typeof item.title === "string" ? item.title.trim().slice(0, MAX_TITLE) : "";
  const prompt = typeof item.prompt === "string" ? item.prompt.slice(0, MAX_PROMPT) : "";
  if (!id || !title || !prompt.trim()) return null;
  return { id, title, prompt };
}

function readRaw() {
  try {
    const parsed = JSON.parse(readFileSync(TEMPLATES_FILE, "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function normalize(data) {
  const out = { version: 1, global: [], workspaces: {} };
  if (!data || typeof data !== "object") return out;
  out.global = Array.isArray(data.global) ? data.global.map(cleanItem).filter(Boolean).slice(0, MAX_TEMPLATES) : [];
  if (data.workspaces && typeof data.workspaces === "object" && !Array.isArray(data.workspaces)) {
    for (const [key, list] of Object.entries(data.workspaces)) {
      if (!Array.isArray(list)) continue;
      const cleaned = list.map(cleanItem).filter(Boolean).slice(0, MAX_TEMPLATES);
      if (cleaned.length) out.workspaces[key] = cleaned;
    }
  }
  return out;
}

/** 原子写入；失败时保留原文件。 */
function writeRaw(data) {
  const tmp = join(dirname(TEMPLATES_FILE), "." + "templates-" + process.pid + "-" + Date.now() + ".tmp");
  try {
    mkdirSync(dirname(TEMPLATES_FILE), { recursive: true, mode: 0o700 });
    writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, TEMPLATES_FILE);
    return true;
  } catch {
    try { unlinkSync(tmp); } catch { /* ignore */ }
    return false;
  }
}

function listFor(data, scope, workspace) {
  if (scope === "global") return data.global;
  if (!workspace) return [];
  return data.workspaces[workspace] || [];
}

/** 合并后的列表：先是全局，再是当前项目；按 id 去重（全局优先）。 */
export function listTemplates(workspace) {
  const data = normalize(readRaw());
  const merged = [];
  const seen = new Set();
  for (const item of [...data.global, ...(workspace ? data.workspaces[workspace] || [] : [])]) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    merged.push({ ...item, scope: data.global.some((entry) => entry.id === item.id) ? "global" : "workspace" });
  }
  if (!merged.length) {
    return {
      templates: DEFAULT_TEMPLATES.map((item) => ({ ...item, scope: "default" })),
      customized: false,
    };
  }
  return { templates: merged.slice(0, MAX_TEMPLATES), customized: true };
}

function newId() {
  return "t-" + Date.now().toString(36) + "-" + randomBytes(3).toString("hex");
}

function scopeKey(body) {
  return body && body.scope === "global" ? "global" : "workspace";
}

function targetList(data, scope, workspace, create) {
  if (scope === "global") return data.global;
  if (!workspace) {
    const error = new Error("请先选择工作目录");
    error.status = 400;
    error.code = "no_workspace";
    throw error;
  }
  if (!data.workspaces[workspace] && create) data.workspaces[workspace] = [];
  return data.workspaces[workspace] || null;
}

/** 第一次自定义时，先把默认 4 条落成真实条目，这样编辑/删除默认卡片也说得通。 */
function seedDefaults(data, scope, workspace) {
  const hasAny = data.global.length > 0 || Object.keys(data.workspaces).length > 0;
  if (hasAny) return;
  const copy = DEFAULT_TEMPLATES.map((item) => ({ ...item }));
  if (scope === "global") data.global = copy;
  else if (workspace) data.workspaces[workspace] = copy;
}

function fail(status, code, message) {
  const error = new Error(message);
  error.status = status;
  error.code = code;
  return error;
}

/** 新增（无 id）或编辑（有 id）。返回最新合并列表。 */
export function saveTemplate(workspace, body) {
  const title = typeof body.title === "string" ? body.title.trim() : "";
  const prompt = typeof body.prompt === "string" ? body.prompt : "";
  if (!title) throw fail(400, "bad_title", "标题不能为空");
  if (!prompt.trim()) throw fail(400, "bad_prompt", "内容不能为空");
  const data = normalize(readRaw());
  const scope = scopeKey(body);
  if (scope === "workspace" && !workspace) throw fail(400, "no_workspace", "请先选择工作目录");
  seedDefaults(data, scope, workspace);
  const list = targetList(data, scope, workspace, true);
  const id = typeof body.id === "string" && body.id.trim() ? body.id.trim() : "";
  const item = cleanItem({ id: id || newId(), title, prompt });
  if (!item) throw fail(400, "bad_template", "模板内容无效");
  // 改作用域时把另一个作用域里的同 id 旧条目删掉，避免留下重复副本。
  if (id) {
    if (scope === "global") {
      if (workspace && data.workspaces[workspace]) {
        const rest = data.workspaces[workspace].filter((entry) => entry.id !== id);
        if (rest.length) data.workspaces[workspace] = rest;
        else delete data.workspaces[workspace];
      }
    } else {
      data.global = data.global.filter((entry) => entry.id !== id);
    }
  }
  const index = id ? list.findIndex((entry) => entry.id === id) : -1;
  if (index >= 0) list[index] = item;
  else {
    if (list.length >= MAX_TEMPLATES) throw fail(400, "too_many", "常用任务最多 " + MAX_TEMPLATES + " 条");
    list.push(item);
  }
  if (!writeRaw(data)) throw fail(500, "write_failed", "保存失败，原文件已保留");
  return listTemplates(workspace);
}

export function deleteTemplate(workspace, body) {
  const id = typeof body.id === "string" ? body.id.trim() : "";
  if (!id) throw fail(400, "missing_id", "缺少模板编号");
  const data = normalize(readRaw());
  const scope = scopeKey(body);
  if (scope === "workspace" && !workspace) throw fail(400, "no_workspace", "请先选择工作目录");
  seedDefaults(data, scope, workspace);
  const list = targetList(data, scope, workspace, false);
  if (!list) throw fail(400, "not_found", "没有这条常用任务");
  const index = list.findIndex((entry) => entry.id === id);
  if (index < 0) throw fail(400, "not_found", "没有这条常用任务");
  list.splice(index, 1);
  if (!list.length && scope === "workspace" && workspace) delete data.workspaces[workspace];
  if (!writeRaw(data)) throw fail(500, "write_failed", "删除失败，原文件已保留");
  return listTemplates(workspace);
}

/** 恢复默认：默认清掉全部自定义（全局 + 当前项目）。 */
export function resetTemplates(workspace, body) {
  const data = normalize(readRaw());
  const scope = body && body.scope === "workspace" ? "workspace" : "all";
  if (scope === "all") {
    data.global = [];
    data.workspaces = {};
  } else if (workspace) {
    delete data.workspaces[workspace];
  }
  if (!writeRaw(data)) throw fail(500, "write_failed", "恢复失败，原文件已保留");
  return listTemplates(workspace);
}
