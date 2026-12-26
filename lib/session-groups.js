/** 只保存文件夹名称、顺序和会话归属，不改动 pi 的会话文件。 */
import { randomUUID } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { resolveStateDir, writeAtomic } from "./config.js";
import { isSessionFile } from "./sessions.js";

const groupsFile = () => join(resolveStateDir(), "session-groups.json");
const fail = (status, message) => Object.assign(new Error(message), { status });
const isRecord = (value) => value && typeof value === "object" && !Array.isArray(value);

function load(workspace) {
  let data = {};
  try {
    data = JSON.parse(readFileSync(groupsFile(), "utf8"));
  } catch (e) {
    if (e.code !== "ENOENT") throw fail(500, "无法读取文件夹，已保留原文件");
  }
  const entry = data?.[workspace] ?? { groups: [], byFile: {} };
  if (!isRecord(data) || !Array.isArray(entry.groups) || !isRecord(entry.byFile) ||
      entry.groups.some((g) => typeof g?.id !== "string" || typeof g.name !== "string")) {
    throw fail(500, "文件夹数据格式有误，已保留原文件");
  }
  data[workspace] = entry;
  return data;
}

export function readSessionGroups(workspace) {
  try { return load(workspace)[workspace]; }
  catch (e) { return { groups: [], byFile: {}, error: e.message }; }
}

// 一次只改一个文件夹或一条会话，避免另一台设备用过期的列表覆盖新改动。
export function updateSessionGroups(workspace, { action, id, name, file, targetId, position }) {
  const data = load(workspace);
  const { groups, byFile } = data[workspace];
  const group = groups.find((g) => g.id === id);
  if (action !== "create" && !(action === "move" && id === null) && !group) {
    throw fail(409, "文件夹已不存在，请刷新列表");
  }
  if (action === "create" || action === "rename") {
    name = typeof name === "string" ? name.trim() : "";
    if (!name || name.length > 40 || /[\r\n]/.test(name)) throw fail(400, "请输入 1 到 40 个字的文件夹名");
    if (["置顶", "归档"].includes(name) || groups.some((g) => g.name === name && (action === "create" || g !== group))) {
      throw fail(409, "这个文件夹名已被使用");
    }
    if (action === "create") {
      id = randomUUID();
      groups.push({ id, name });
    } else group.name = name;
  } else if (action === "reorder") {
    // 用目标文件夹定位，在服务器最新的列表上移动，保留其他设备新增的文件夹。
    if (id === targetId || !["before", "after"].includes(position)) throw fail(400, "无效的文件夹位置");
    const target = groups.find((g) => g.id === targetId);
    if (!target) throw fail(409, "目标文件夹已不存在，请刷新列表");
    groups.splice(groups.indexOf(group), 1);
    groups.splice(groups.indexOf(target) + (position === "after" ? 1 : 0), 0, group);
  } else if (action === "delete") {
    groups.splice(groups.indexOf(group), 1);
    for (const [path, groupId] of Object.entries(byFile)) {
      if (groupId === id) delete byFile[path];
    }
  } else if (action !== "move") throw fail(400, "不支持的文件夹操作");

  if (action === "move" || (action === "create" && file !== undefined)) {
    if (!isSessionFile(file, workspace) || (id !== null && !statSync(file, { throwIfNoEntry: false })?.isFile())) {
      throw fail(400, "当前工作区找不到这条会话，请先发送一条消息");
    }
    const target = resolve(file);
    if (byFile[target] === id || (!byFile[target] && id === null)) return { id };
    if (id === null) delete byFile[target];
    else byFile[target] = id;
  }
  if (!writeAtomic(groupsFile(), JSON.stringify(data, null, 2) + "\n").ok) throw fail(500, "文件夹保存失败");
  return { id };
}
