/**
 * 休眠会话的只读快照：直接解析磁盘上的 .jsonl，按 parentId 还原活动分支，
 * 供 /api/session/open?lazy 在不启动 pi 的情况下“秒开”历史会话。
 *
 * 这个模块只读文件：不 spawn pi、不写磁盘、不改任何运行时状态。
 */
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { messageText, sessionsDir } from "./sessions.js";
import { buildBranchSiblings, parseSessionRecords } from "./tree-nav.js";

function entryIdOf(entry) {
  return entry && typeof entry.id === "string" ? entry.id : "";
}

function latestByType(records, type) {
  for (let i = records.length - 1; i >= 0; i -= 1) {
    if (records[i] && records[i].type === type) return records[i];
  }
  return null;
}

/** 从最后一条记录沿 parentId 往回走，得到当前活动分支（按时间正序）。 */
function activeBranch(records) {
  const byId = new Map();
  for (const entry of records) {
    const id = entryIdOf(entry);
    if (id) byId.set(id, entry);
  }
  let leaf = null;
  for (let i = records.length - 1; i >= 0; i -= 1) {
    if (entryIdOf(records[i])) {
      leaf = records[i];
      break;
    }
  }
  if (!leaf) return records.slice();
  const chain = [];
  const seen = new Set();
  for (let current = leaf; current; current = byId.get(current.parentId)) {
    const id = entryIdOf(current);
    if (!id || seen.has(id)) break;
    seen.add(id);
    chain.push(current);
  }
  if (!chain.length) return records.slice();
  // 老文件可能只有部分 parentId：链太短就直接按文件顺序，别丢掉前面的话。
  if (chain.length === 1 && records.length > 1 && !byId.has(leaf.parentId || "")) return records.slice();
  return chain.reverse();
}

function addUsage(total, usage) {
  if (!usage || typeof usage !== "object") return false;
  let seen = false;
  for (const key of ["input", "output", "cacheRead", "cacheWrite"]) {
    const value = Number(usage[key]);
    if (Number.isFinite(value)) {
      total[key] += value;
      seen = true;
    }
  }
  const explicitTotal = Number(usage.total);
  total.total += Number.isFinite(explicitTotal) ? explicitTotal : 0;
  const cost = Number(usage.cost && usage.cost.total);
  if (Number.isFinite(cost)) {
    total.cost += cost;
    total.hasCost = true;
  }
  return seen;
}

/**
 * @param {{ file: string, workspace: string, catalog?: { models?: any[], thinkingLevels?: string[], commands?: any[] } }} options
 */
export function buildDormantSnapshot({ file, workspace, catalog = {} }) {
  const parsed = parseSessionRecords(readFileSync(file, "utf8"));
  const header = parsed.header || {};
  const records = parsed.records || [];
  const branch = activeBranch(records);
  const messages = branch
    .filter((entry) => entry && entry.type === "message" && entry.message && typeof entry.message === "object")
    .map((entry) => entry.message);

  const modelChange = latestByType(records, "model_change");
  const thinkingChange = latestByType(records, "thinking_level_change");
  const models = Array.isArray(catalog.models) ? catalog.models : [];
  const modelId = modelChange ? modelChange.modelId || modelChange.model || "" : "";
  const model =
    (modelId && models.find((item) => item && (item.id === modelId || item.name === modelId))) ||
    (modelId ? { id: modelId, name: modelId, provider: modelChange.provider || "" } : null);

  const forkMessages = [];
  const stats = { userMessages: 0, assistantMessages: 0, toolCalls: 0 };
  const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, cost: 0, hasCost: false };
  let hasUsage = false;
  for (const entry of branch) {
    if (!entry || entry.type !== "message" || !entry.message) continue;
    const message = entry.message;
    if (message.role === "user") {
      stats.userMessages += 1;
      if (entry.id) forkMessages.push({ entryId: entry.id, text: messageText(message) });
    } else if (message.role === "assistant") {
      stats.assistantMessages += 1;
    }
    if (Array.isArray(message.content)) {
      for (const block of message.content) {
        if (block && (block.type === "toolCall" || block.type === "tool_use" || block.type === "toolcall")) {
          stats.toolCalls += 1;
        }
      }
    }
    if (addUsage(usage, message.usage)) hasUsage = true;
  }
  if (hasUsage) {
    if (!usage.total) usage.total = usage.input + usage.output + usage.cacheRead + usage.cacheWrite;
    stats.tokens = {
      input: usage.input,
      output: usage.output,
      cacheRead: usage.cacheRead,
      cacheWrite: usage.cacheWrite,
      total: usage.total,
    };
    if (usage.hasCost) stats.cost = { total: usage.cost };
  }

  // 休眠会话也有「历史版本」：直接拿活动分支最后一个真实消息当 leaf。
  let leafId = "";
  for (let i = branch.length - 1; i >= 0; i -= 1) {
    const entry = branch[i];
    if (entry && entry.type === "message" && entryIdOf(entry)) {
      leafId = entry.id;
      break;
    }
  }
  const branchMap = buildBranchSiblings(records, leafId);

  const sessionId = header.id || basename(file).replace(/\.jsonl$/, "");
  return {
    key: "s:" + sessionId,
    dormant: true,
    workspace,
    sessionsDir: sessionsDir(workspace),
    sessionFile: file,
    state: {
      sessionId,
      sessionName: parsed.name || "",
      cwd: header.cwd || workspace,
      sessionFile: file,
      timestamp: header.timestamp || "",
      model,
      thinkingLevel: (thinkingChange && (thinkingChange.level || thinkingChange.thinkingLevel)) || "off",
      isStreaming: false,
      isCompacting: false,
    },
    messages,
    stats,
    models,
    thinkingLevels: Array.isArray(catalog.thinkingLevels) && catalog.thinkingLevels.length
      ? catalog.thinkingLevels
      : ["off"],
    commands: Array.isArray(catalog.commands) ? catalog.commands : [],
    forkMessages,
    branchMap,
    pendingUi: [],
    queue: { steering: [], followUp: [] },
  };
}
