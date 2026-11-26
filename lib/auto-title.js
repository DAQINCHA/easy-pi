/**
 * 首次对话结束后自动起标题：用一个短命的 pi --print 子进程生成，
 * 起完通过当前会话的 bridge 写回 set_session_name。
 * 子进程和计时器由 titleJobs 统一登记，退出时由进程池一并回收。
 */
import { spawn } from "node:child_process";
import { buildEnv, PROCESS_GROUPS, signalChild } from "./pi-bridge.js";
import { messageText } from "./sessions.js";

const AUTO_TITLE_DISABLED = /^(0|off|false|no)$/i.test(String(process.env.PI_AUTO_TITLE || ""));

function clip(value, limit) {
  const text = String(value || "");
  return text.length > limit ? text.slice(0, limit) + "…" : text;
}

export function cleanTitle(raw) {
  const lines = String(raw || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const line = lines[0] || "";
  const title = line
    .replace(/^#{1,6}\s*/, "")
    .replace(/^好的[，,、]?\s*/, "")
    .replace(/^(会话)?标题\s*[:：]\s*/, "")
    .replace(/^["'“”‘’`「」]+|["'“”‘’`「」]+$/g, "")
    .replace(/[。.!！?？,，;；:：\s]+$/, "")
    .trim();
  if (!title) return "";
  const chars = Array.from(title);
  return chars.length > 24 ? chars.slice(0, 24).join("") : title;
}

/**
 * @param {{
 *   pool: { command: Function },
 *   getWorkspace: () => string | null,
 *   isShuttingDown: () => boolean,
 *   invalidateSessions: () => void,
 *   log: (...args: any[]) => void,
 * }} options
 */
export function createAutoTitle({ pool, getWorkspace, isShuttingDown, invalidateSessions, log }) {
  /** 自动标题子进程，退出时要一并回收。 */
  const titleJobs = new Set();

  function generateTitle(userText, assistantText, cwd = getWorkspace()) {
    return new Promise((resolveTitle) => {
      if (isShuttingDown()) {
        resolveTitle("");
        return;
      }
      const prompt = [
        "给下面这段对话起一个简短标题。",
        "要求：6 到 12 个汉字（英文不超过 40 个字符），只输出标题本身，不要引号、不要标点结尾、不要解释。",
        "",
        "用户：" + clip(userText, 700),
        assistantText ? "助手：" + clip(assistantText, 700) : "",
      ].join("\n");

      const args = [
        "--print",
        "--no-session",
        "--no-tools",
        "--no-extensions",
        "--no-context-files",
      ];
      if (process.env.PI_TITLE_MODEL) args.push("--model", process.env.PI_TITLE_MODEL);
      args.push("--", prompt);

      let child;
      try {
        child = spawn(process.env.PI_BIN || "pi", args, {
          cwd,
          env: buildEnv(),
          stdio: ["ignore", "pipe", "ignore"],
          // 和 PiBridge 一致：独立进程组，退出时能把孙进程一起收掉。
          detached: PROCESS_GROUPS,
        });
      } catch {
        resolveTitle("");
        return;
      }

      const job = { child, timer: null };
      titleJobs.add(job);

      let output = "";
      let settled = false;
      const done = (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(job.timer);
        titleJobs.delete(job);
        resolveTitle(value);
      };
      job.timer = setTimeout(() => {
        signalChild(child, "SIGTERM");
        done("");
      }, 25000);
      job.timer.unref?.();

      child.stdout.on("data", (chunk) => {
        output += chunk.toString("utf8");
        if (output.length > 4000) output = output.slice(0, 4000);
      });
      child.on("error", () => done(""));
      child.on("close", () => done(cleanTitle(output)));
    });
  }

  async function maybeAutoName(bridge) {
    if (isShuttingDown() || AUTO_TITLE_DISABLED || bridge.autoNameTried) return;
    bridge.autoNameTried = true;
    try {
      const first = await pool.command(bridge, { type: "get_state" });
      if (first.data?.sessionName) return;

      const messages = (await pool.command(bridge, { type: "get_messages" })).data?.messages || [];
      const users = messages.filter((message) => message.role === "user");
      if (users.length !== 1) return;

      const userText = messageText(users[0])
        .replace(/\[Image:[^\]]*\]/gi, " ")
        .trim();
      const assistant = messages.find(
        (message) => message.role === "assistant" && messageText(message).trim(),
      );
      const assistantText = assistant ? messageText(assistant) : "";
      if (!userText && !assistantText.trim()) return;

      const title = await generateTitle(userText || "（用户发来一张图片）", assistantText, bridge.cwd);
      if (!title) return;

      // 生成期间用户可能自己改了名，再确认一次
      const current = await pool.command(bridge, { type: "get_state" });
      if (current.data?.sessionName) return;

      await bridge.send({ type: "set_session_name", name: title }, 15000);
      invalidateSessions();
      log("auto title:", title);
    } catch (error) {
      log("auto title skipped:", error.message);
    }
  }

  return { titleJobs, generateTitle, maybeAutoName };
}
