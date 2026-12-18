/** 常用任务模板（全局 + 按工作区隔离，原子落盘）。 */
import { readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { resolveStateDir, writeAtomic } from "./config.js";

const templatesFile = () => join(resolveStateDir(), "templates.json");
const MAX_TEMPLATES = 24;
const MAX_TITLE = 60;
const MAX_PROMPT = 4000;

export const DEFAULT_TEMPLATES = [
  { id: "default-project", title: "了解一下这个项目", prompt: "帮我快速看一下这个项目是做什么的" },
  { id: "default-changes", title: "检查最近的改动", prompt: "看看最近有哪些改动，有没有遗留问题" },
  { id: "default-script", title: "写一个小脚本", prompt: "帮我写一个脚本，" },
  { id: "default-explain", title: "解释一段代码", prompt: "解释一下这段代码：" },
];

const fail = (status, code, message) => Object.assign(new Error(message), { status, code });

function cleanItem(item) {
  if (!item || typeof item !== "object") return null;
  const id = typeof item.id === "string" ? item.id.trim() : "";
  const title = typeof item.title === "string" ? item.title.trim().slice(0, MAX_TITLE) : "";
  const prompt = typeof item.prompt === "string" ? item.prompt.slice(0, MAX_PROMPT) : "";
  return id && title && prompt.trim() ? { id, title, prompt } : null;
}

function loadData() {
  const out = { version: 1, global: [], workspaces: {} };
  let parsed = null;
  try { parsed = JSON.parse(readFileSync(templatesFile(), "utf8")); } catch { return out; }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return out;
  out.global = Array.isArray(parsed.global) ? parsed.global.map(cleanItem).filter(Boolean).slice(0, MAX_TEMPLATES) : [];
  if (parsed.workspaces && typeof parsed.workspaces === "object" && !Array.isArray(parsed.workspaces)) {
    for (const [k, list] of Object.entries(parsed.workspaces)) {
      if (!Array.isArray(list)) continue;
      const cleaned = list.map(cleanItem).filter(Boolean).slice(0, MAX_TEMPLATES);
      if (cleaned.length) out.workspaces[k] = cleaned;
    }
  }
  return out;
}

const saveData = (data, errMsg) => {
  if (!writeAtomic(templatesFile(), JSON.stringify(data, null, 2) + "\n").ok) throw fail(500, "write_failed", errMsg);
};

const scopeKey = (body, workspace) =>
  body?.scope === "global" || (body?.scope === "default" && !workspace) ? "global" : "workspace";

function seedDefaults(data, scope, workspace) {
  const wsList = workspace && Array.isArray(data.workspaces[workspace]) ? data.workspaces[workspace] : [];
  if (data.global.length > 0 || wsList.length > 0) return;
  const copy = DEFAULT_TEMPLATES.map((item) => ({ ...item }));
  if (scope === "global") data.global = copy;
  else if (workspace) data.workspaces[workspace] = copy;
}

export function listTemplates(workspace) {
  const data = loadData();
  const globalIds = new Set(data.global.map((e) => e.id));
  const merged = [];
  const seen = new Set();
  for (const item of [...data.global, ...(workspace ? data.workspaces[workspace] || [] : [])]) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    merged.push({ ...item, scope: globalIds.has(item.id) ? "global" : "workspace" });
  }
  if (!merged.length) return { templates: DEFAULT_TEMPLATES.map((item) => ({ ...item, scope: "default" })), customized: false };
  return { templates: merged, customized: true };
}

export function saveTemplate(workspace, body) {
  const title = typeof body?.title === "string" ? body.title.trim() : "";
  const prompt = typeof body?.prompt === "string" ? body.prompt : "";
  if (!title) throw fail(400, "bad_title", "标题不能为空");
  if (!prompt.trim()) throw fail(400, "bad_prompt", "内容不能为空");
  const data = loadData();
  const scope = scopeKey(body, workspace);
  if (scope === "workspace" && !workspace) throw fail(400, "no_workspace", "请先选择工作目录");
  seedDefaults(data, scope, workspace);
  const list = scope === "global" ? data.global : (data.workspaces[workspace] ||= []);
  const id = typeof body.id === "string" && body.id.trim() ? body.id.trim() : "";
  const item = cleanItem({ id: id || `t-${Date.now().toString(36)}-${randomBytes(3).toString("hex")}`, title, prompt });
  if (!item) throw fail(400, "bad_template", "模板内容无效");
  if (id) {
    if (scope === "global" && workspace && data.workspaces[workspace]) {
      const rest = data.workspaces[workspace].filter((e) => e.id !== id);
      if (rest.length) data.workspaces[workspace] = rest; else delete data.workspaces[workspace];
    } else if (scope === "workspace") {
      data.global = data.global.filter((e) => e.id !== id);
    }
  }
  const index = id ? list.findIndex((e) => e.id === id) : -1;
  if (index >= 0) list[index] = item;
  else {
    if (list.length >= MAX_TEMPLATES) throw fail(400, "too_many", `常用任务最多 ${MAX_TEMPLATES} 条`);
    list.push(item);
  }
  saveData(data, "保存失败，原文件已保留");
  return listTemplates(workspace);
}

export function deleteTemplate(workspace, body) {
  const id = typeof body?.id === "string" ? body.id.trim() : "";
  if (!id) throw fail(400, "missing_id", "缺少模板编号");
  const data = loadData();
  const scope = scopeKey(body, workspace);
  if (scope === "workspace" && !workspace) throw fail(400, "no_workspace", "请先选择工作目录");
  seedDefaults(data, scope, workspace);
  const list = scope === "global" ? data.global : data.workspaces[workspace];
  const index = list ? list.findIndex((e) => e.id === id) : -1;
  if (index < 0) throw fail(400, "not_found", "没有这条常用任务");
  list.splice(index, 1);
  if (!list.length && scope === "workspace" && workspace) delete data.workspaces[workspace];
  saveData(data, "删除失败，原文件已保留");
  return listTemplates(workspace);
}

export function resetTemplates(workspace, body) {
  const data = loadData();
  if (body?.scope === "workspace") {
    if (workspace) delete data.workspaces[workspace];
  } else {
    data.global = [];
    if (workspace) delete data.workspaces[workspace];
  }
  saveData(data, "恢复失败，原文件已保留");
  return listTemplates(workspace);
}
