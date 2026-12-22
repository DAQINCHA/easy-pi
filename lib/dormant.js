/** 休眠会话只读快照：直接从磁盘 .jsonl 还原活动分支，不 spawn pi。 */
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { messageText, sessionsDir } from "./sessions.js";
import { externalizeMessageImages } from "./files.js";
import { buildBranchSiblings, parseSessionRecords, resolveActiveBranch } from "./tree-nav.js";

const latestByType = (list, type) => {
  for (let i = list.length - 1; i >= 0; i -= 1) if (list[i]?.type === type) return list[i];
  return null;
};

export function buildDormantSnapshot({ file, workspace, catalog = {} }) {
  const parsed = parseSessionRecords(readFileSync(file, "utf8"));
  const header = parsed.header || {};
  const records = parsed.records || [];
  const branch = resolveActiveBranch(records);
  const messages = [];
  const forkMessages = [];
  const stats = { userMessages: 0, assistantMessages: 0, toolCalls: 0 };
  const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, cost: 0, hasCost: false };
  let hasUsage = false;
  let leafId = "";

  for (const entry of branch) {
    if (entry?.type !== "message" || !entry.message || typeof entry.message !== "object") continue;
    const msg = entry.message;
    messages.push(msg);
    if (entry.id) leafId = entry.id;
    if (msg.role === "user") {
      stats.userMessages += 1;
      if (entry.id) forkMessages.push({ entryId: entry.id, text: messageText(msg) });
    } else if (msg.role === "assistant") {
      stats.assistantMessages += 1;
    }
    if (Array.isArray(msg.content)) {
      for (const b of msg.content) {
        if (b && (b.type === "toolCall" || b.type === "tool_use" || b.type === "toolcall")) stats.toolCalls += 1;
      }
    }
    const u = msg.usage;
    if (u && typeof u === "object") {
      for (const k of ["input", "output", "cacheRead", "cacheWrite"]) {
        const v = Number(u[k]);
        if (Number.isFinite(v)) { usage[k] += v; hasUsage = true; }
      }
      if (Number.isFinite(Number(u.total))) usage.total += Number(u.total);
      if (Number.isFinite(Number(u.cost?.total))) { usage.cost += Number(u.cost.total); usage.hasCost = true; }
    }
  }
  if (hasUsage) {
    usage.total ||= usage.input + usage.output + usage.cacheRead + usage.cacheWrite;
    stats.tokens = { input: usage.input, output: usage.output, cacheRead: usage.cacheRead, cacheWrite: usage.cacheWrite, total: usage.total };
    if (usage.hasCost) stats.cost = { total: usage.cost };
  }

  const models = Array.isArray(catalog.models) ? catalog.models : [];
  const mc = latestByType(branch, "model_change");
  const tc = latestByType(branch, "thinking_level_change");
  const modelId = mc?.modelId || mc?.model || "";
  const model = (modelId && models.find((m) => m && (m.id === modelId || m.name === modelId))) ||
    (modelId ? { id: modelId, name: modelId, provider: mc.provider || "" } : null);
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
      thinkingLevel: tc?.level || tc?.thinkingLevel || "off",
      isStreaming: false,
      isCompacting: false,
    },
    messages: externalizeMessageImages(messages),
    stats,
    models,
    thinkingLevels: Array.isArray(catalog.thinkingLevels) && catalog.thinkingLevels.length ? catalog.thinkingLevels : ["off"],
    commands: Array.isArray(catalog.commands) ? catalog.commands : [],
    forkMessages,
    branchMap: buildBranchSiblings(records, leafId),
    pendingUi: [],
    queue: { steering: [], followUp: [] },
  };
}
