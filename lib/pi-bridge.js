/** Single `pi --mode rpc` subprocess with O(L) JSONL framing, process-group cleanup, and replay buffer. */
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { sessionsDir } from "./sessions.js";
import { TREE_EXTENSION_PATH } from "./tree-nav.js";

const EXTRA_PATH = ["/opt/homebrew/bin", "/usr/local/bin", `${homedir()}/.local/bin`, `${homedir()}/.pi/agent/bin`];
export const PROCESS_GROUPS = process.platform !== "win32";
let pendingSeq = 0;

export function signalChild(child, signal) {
  if (!child?.pid) return false;
  if (PROCESS_GROUPS) {
    try { process.kill(-child.pid, signal); return true; } catch { /* fall back */ }
  }
  if (child.exitCode !== null || child.signalCode !== null) return false;
  try { child.kill(signal); return true; } catch { return false; }
}

export function buildEnv() {
  const env = { ...process.env };
  const parts = String(env.PATH || "").split(":").filter(Boolean);
  for (const dir of EXTRA_PATH) if (!parts.includes(dir)) parts.push(dir);
  env.PATH = parts.join(":");
  return env;
}

export class PiBridge extends EventEmitter {
  constructor({ cwd, sessionFile = null, extensionPath = TREE_EXTENSION_PATH, sessionDir = null } = {}) {
    super();
    this.cwd = cwd;
    this.sessionFile = sessionFile;
    this.extensionPath = extensionPath;
    this.sessionDir = sessionDir;
    this.key = null;
    this.child = null;
    this.chunks = [];
    this.pending = new Map();
    this.events = [];
    this.seq = 0;
    this.stderrTail = "";
    this.exited = false;
    this.intentionalClose = false;
    this.lastActivity = Date.now();
  }

  start() {
    const args = ["--mode", "rpc", "--tools", "+codemode"];
    if (this.sessionFile) args.push("--session", this.sessionFile);
    if (this.sessionDir || String(process.env.PI_SESSION_DIR || "").trim()) {
      const customSessionDir = this.sessionDir || sessionsDir(this.cwd);
      mkdirSync(customSessionDir, { recursive: true });
      args.push("--session-dir", customSessionDir);
    }
    const ext = this.extensionPath || TREE_EXTENSION_PATH;
    if (ext && existsSync(ext) && process.env.PI_NO_TREE_EXTENSION !== "1") args.push("--extension", ext);

    this.child = spawn(process.env.PI_BIN || "pi", args, {
      cwd: this.cwd,
      env: buildEnv(),
      stdio: ["pipe", "pipe", "pipe"],
      detached: PROCESS_GROUPS,
    });
    this.child.stdin.on("error", () => {});
    this.child.stdout.on("data", (chunk) => this.#onStdout(chunk));
    this.child.stderr.on("data", (chunk) => {
      const text = chunk.toString("utf8");
      this.stderrTail = (this.stderrTail + text).slice(-8000);
      this.emit("stderr", text);
    });
    this.child.on("error", (error) => { this.exited = true; this.#failAll(error); });
    this.child.on("exit", (code, signal) => {
      this.exited = true;
      this.#failAll(new Error(`pi exited (${code ?? signal})`));
      this.emit("exit", { code, signal, stderr: this.stderrTail, intentional: this.intentionalClose });
    });
    return this;
  }

  #onStdout(chunk) {
    let start = 0;
    for (let nl; (nl = chunk.indexOf(10, start)) !== -1; start = nl + 1) {
      const part = chunk.subarray(start, nl);
      const rawBuf = this.chunks.length ? (this.chunks.push(part), Buffer.concat(this.chunks)) : part;
      this.chunks.length = 0;
      let line = rawBuf.toString("utf8");
      if (line.endsWith("\r")) line = line.slice(0, -1);
      if (!line.trim()) continue;
      let record;
      try { record = JSON.parse(line); } catch {
        this.emit("stderr", "unparseable record: " + line.slice(0, 200) + "\n");
        continue;
      }
      this.lastActivity = Date.now();
      if (record.type === "response" && record.id && this.pending.has(record.id)) {
        const entry = this.pending.get(record.id);
        clearTimeout(entry.timer);
        this.pending.delete(record.id);
        entry.resolve(record);
      } else {
        const seq = ++this.seq;
        // 回放只需要原始 JSON 行，解析出的对象只交给当前监听者。
        this.events.push({ seq, raw: line });
        if (this.events.length > 1600) this.events = this.events.slice(-1200);
        this.emit("record", { seq, record, raw: line });
      }
    }
    if (start < chunk.length) this.chunks.push(start === 0 ? chunk : chunk.subarray(start));
  }

  eventsSince(lastSeq) {
    // null 代表无法连续回放，空数组代表已经同步到最新。
    const first = this.events[0]?.seq ?? this.seq + 1;
    if (!Number.isSafeInteger(lastSeq) || lastSeq <= 0 || lastSeq > this.seq || lastSeq < first - 1) return null;
    return lastSeq === this.seq ? [] : this.events.slice(lastSeq - first + 1);
  }

  send(command, timeoutMs = 45000) {
    if (!this.child || this.exited) return Promise.reject(new Error("pi process is not running"));
    const id = command.id || `__ep_${++pendingSeq}`;
    if (this.pending.has(id)) return Promise.reject(new Error(`duplicate pending command id: ${id}`));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`command timed out: ${command.type}`)); }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        if (!this.child.stdin.write(JSON.stringify({ ...command, id }) + "\n", "utf8")) {
          this.child.stdin.once("drain", () => {});
        }
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error);
      }
    });
  }

  respondUi(id, payload) {
    return this.send({ type: "extension_ui_response", id, ...payload });
  }

  #failAll(error) {
    for (const [id, { reject, timer }] of this.pending) {
      clearTimeout(timer);
      this.pending.delete(id);
      reject(error);
    }
  }

  dispose() {
    if (!this.child || this.exited) return;
    this.intentionalClose = true;
    try { this.child.stdin.end(); } catch { /* ignore */ }
    const child = this.child;
    const timer = setTimeout(() => signalChild(child, "SIGTERM"), 2500);
    timer.unref?.();
    child.once("exit", () => {
      clearTimeout(timer);
      if (this.intentionalClose && signalChild(child, "SIGTERM")) {
        const sweep = setTimeout(() => signalChild(child, "SIGKILL"), 1000);
        sweep.unref?.();
      }
    });
  }
}
