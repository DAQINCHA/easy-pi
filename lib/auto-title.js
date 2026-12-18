/** 首次对话结束后用短命 `pi --print` 子进程自动起标题，受进程组与 titleJobs 统一回收。 */
import { spawn } from "node:child_process";
import { buildEnv, PROCESS_GROUPS, signalChild } from "./pi-bridge.js";
import { messageText } from "./sessions.js";

const AUTO_TITLE_DISABLED = /^(0|off|false|no)$/i.test(String(process.env.PI_AUTO_TITLE || ""));
const clip = (v, n) => { const s = String(v || ""); return s.length > n ? s.slice(0, n) + "…" : s; };

export function cleanTitle(raw) {
  const line = String(raw || "").split(/\r?\n/).map((s) => s.trim()).find(Boolean) || "";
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

export function createAutoTitle({ pool, getWorkspace, isShuttingDown, invalidateSessions, log = () => {} }) {
  const titleJobs = new Set();

  function generateTitle(userText, assistantText, cwd = getWorkspace()) {
    return new Promise((resolveTitle) => {
      if (isShuttingDown()) return resolveTitle("");
      const prompt = [
        "给下面这段对话起一个简短标题。",
        "要求：6 到 12 个汉字（英文不超过 40 个字符），只输出标题本身，不要引号、不要标点结尾、不要解释。",
        "",
        "用户：" + clip(userText, 700),
        assistantText ? "助手：" + clip(assistantText, 700) : "",
      ].join("\n");
      const args = ["--print", "--no-session", "--no-tools", "--no-extensions", "--no-context-files"];
      if (process.env.PI_TITLE_MODEL) args.push("--model", process.env.PI_TITLE_MODEL);
      args.push("--", prompt);

      let child;
      try {
        child = spawn(process.env.PI_BIN || "pi", args, { cwd, env: buildEnv(), stdio: ["ignore", "pipe", "ignore"], detached: PROCESS_GROUPS });
      } catch { return resolveTitle(""); }

      const job = { child, timer: null };
      titleJobs.add(job);
      let output = "";
      let settled = false;
      const done = (v) => {
        if (settled) return;
        settled = true;
        clearTimeout(job.timer);
        titleJobs.delete(job);
        resolveTitle(v);
      };
      job.timer = setTimeout(() => { signalChild(child, "SIGTERM"); done(""); }, 25000);
      job.timer.unref?.();
      child.stdout.on("data", (c) => { output = (output + c.toString("utf8")).slice(0, 4000); });
      child.on("error", () => done(""));
      child.on("close", () => done(cleanTitle(output)));
    });
  }

  async function maybeAutoName(bridge) {
    if (isShuttingDown() || AUTO_TITLE_DISABLED || bridge.autoNameTried) return;
    bridge.autoNameTried = true;
    try {
      if ((await pool.command(bridge, { type: "get_state" })).data?.sessionName) return;
      const messages = (await pool.command(bridge, { type: "get_messages" })).data?.messages || [];
      const users = messages.filter((m) => m.role === "user");
      if (users.length !== 1) return;
      const userText = messageText(users[0]).replace(/\[Image:[^\]]*\]/gi, " ").trim();
      const assistant = messages.find((m) => m.role === "assistant" && messageText(m).trim());
      const assistantText = assistant ? messageText(assistant) : "";
      if (!userText && !assistantText.trim()) return;
      const title = await generateTitle(userText || "（用户发来一张图片）", assistantText, bridge.cwd);
      if (!title || (await pool.command(bridge, { type: "get_state" })).data?.sessionName) return;
      await bridge.send({ type: "set_session_name", name: title }, 15000);
      invalidateSessions();
      log("auto title:", title);
    } catch (e) {
      log("auto title skipped:", e.message);
    }
  }

  return { titleJobs, generateTitle, maybeAutoName };
}
