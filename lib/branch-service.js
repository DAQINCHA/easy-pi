/**
 * 会话分支编排：同会话树导航（编辑重发 / 重新生成）、官方 fork / clone，
 * 以及同一会话文件的并发锁。所有会改动历史的操作都在这里串起来。
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { FileAccessError } from "./files.js";
import { resolveSessionFile } from "./history.js";
import { visibleSessionTitle } from "./sessions.js";
import {
  ALTERNATE_SUFFIX,
  RETRY_WARNING,
  TREE_EXTENSION_PATH,
  branchTitle,
  cloneLeafState,
  expectedLeafAfterNavigate,
  extractPrompt,
  fileFingerprint,
  fingerprintsMatch,
  findUserEntry,
  parseSessionRecords,
  reservedTreeCommand,
  resolveTreeCommand,
  samePath,
  sessionBusyReason,
  treeCommandMessage,
} from "./tree-nav.js";

/**
 * @param {{
 *   pool: ReturnType<typeof import("./bridge-pool.js").createBridgePool>,
 *   getWorkspace: () => string | null,
 *   invalidateSessions: () => void,
 *   log: (...args: any[]) => void,
 *   json: Function,
 * }} options
 */
export function createBranchService({ pool, getWorkspace, invalidateSessions, log, json }) {
  const sessionLocks = new Set();

  function sendFileError(res, error) {
    if (error instanceof FileAccessError) {
      return json(res, error.status, { error: error.message, code: error.code });
    }
    return json(res, 400, { error: error.message || String(error) });
  }

  function sessionFileBusyReason(file) {
    let target;
    try { target = resolve(file); } catch { return ""; }
    for (const bridge of pool.bridges.values()) {
      if (!bridge.sessionFile) continue;
      if (!samePath(bridge.sessionFile, file) && !samePath(bridge.sessionFile, target)) continue;
      const id = pool.statusId(bridge);
      const runtime = id ? pool.sessionRuntime.get(id) : null;
      const reason = sessionBusyReason({
        streaming: Boolean(bridge.streaming),
        running: Boolean(runtime && runtime.running),
        pendingUi: Boolean(bridge.pendingUi && bridge.pendingUi.size),
      });
      if (reason) return reason;
    }
    return "";
  }

  async function liveBusyReason(file, bridge) {
    const local = sessionFileBusyReason(file);
    if (local) return local;
    if (!bridge) return "";
    if (bridge.streaming) return sessionBusyReason({ streaming: true });
    if (bridge.pendingUi && bridge.pendingUi.size) return sessionBusyReason({ pendingUi: true });
    try {
      const state = await pool.command(bridge, { type: "get_state" });
      return sessionBusyReason({
        streaming: Boolean(state.data && state.data.isStreaming),
        compacting: Boolean(state.data && state.data.isCompacting),
      });
    } catch {
      return "";
    }
  }

  function lockSessionFile(file) {
    const key = resolve(file);
    if (sessionLocks.has(key)) {
      throw new FileAccessError("正在处理同样的请求，请稍等", 409, "busy");
    }
    sessionLocks.add(key);
    return key;
  }

  function entriesFromFile(file) {
    const parsed = parseSessionRecords(readFileSync(file, "utf8"));
    return parsed.records || [];
  }

  async function readLiveEntries(bridge) {
    try {
      const response = await pool.command(bridge, { type: "get_entries" });
      const data = response.data || {};
      const entries = data.entries || data.nodes || data.messages || [];
      return {
        entries,
        leafId: String(data.leafId || data.currentLeafId || ""),
      };
    } catch {
      const response = await pool.command(bridge, { type: "get_tree" });
      const data = response.data || {};
      return {
        entries: data.entries || data.nodes || [],
        leafId: String(data.leafId || data.currentLeafId || ""),
      };
    }
  }

  async function currentLeafId(bridge) {
    try {
      const tree = await pool.command(bridge, { type: "get_tree" });
      if (tree && tree.data && ("leafId" in tree.data || "currentLeafId" in tree.data)) {
        return String(tree.data.leafId || tree.data.currentLeafId || "");
      }
    } catch {
      /* fall through */
    }
    const live = await readLiveEntries(bridge);
    return String(live.leafId || "");
  }

  async function ensureTreeInvocation(bridge) {
    const response = await pool.command(bridge, { type: "get_commands" });
    return resolveTreeCommand((response.data && response.data.commands) || [], TREE_EXTENSION_PATH);
  }

  function collectExtensionErrors(bridge) {
    const errors = [];
    const listener = (item) => {
      const record = item && item.record;
      if (record && record.type === "extension_error") errors.push(record);
    };
    bridge.on("record", listener);
    return {
      errors,
      stop() {
        bridge.off("record", listener);
      },
    };
  }

  async function navigateToUser(bridge, userEntry) {
    const invocation = await ensureTreeInvocation(bridge);
    const message = treeCommandMessage(invocation, userEntry.id);
    const expected = expectedLeafAfterNavigate(userEntry);
    const collector = collectExtensionErrors(bridge);
    let response;
    try {
      response = await bridge.send({ type: "prompt", message }, 60000);
    } finally {
      collector.stop();
    }
    if (!response.success) {
      throw new FileAccessError(response.error || "树导航失败", 502, "tree_nav_failed");
    }
    const disposition = response.data && response.data.disposition;
    if (disposition && disposition !== "handled") {
      throw new FileAccessError("树导航命令没有被扩展处理，已中止，没有向模型发送请求。", 502, "tree_nav_failed");
    }
    if (collector.errors.length) {
      const err = collector.errors[0];
      throw new FileAccessError(err.error || err.message || "树导航扩展报错，已中止，没有向模型发送请求。", 502, "tree_nav_failed");
    }
    const after = await currentLeafId(bridge);
    if (String(after || "") !== String(expected || "")) {
      throw new FileAccessError("树导航后活动分支没有落在预期位置，已中止，没有向模型发送请求。", 502, "tree_nav_failed");
    }
    return { invocation, after, expected };
  }

  /**
   * 切到目标叶子（assistant / toolResult 等非 user 条目）。
   * pi 的 navigateTree 对非 user 目标会把 leaf 直接设成 targetId，
   * 所以这里不向模型发 prompt，只发内部导航命令并核对 leaf。
   */
  async function navigateToLeaf(bridge, targetId) {
    const invocation = await ensureTreeInvocation(bridge);
    const message = treeCommandMessage(invocation, targetId);
    const collector = collectExtensionErrors(bridge);
    let response;
    try {
      response = await bridge.send({ type: "prompt", message }, 60000);
    } finally {
      collector.stop();
    }
    if (!response.success) {
      throw new FileAccessError(response.error || "切换版本失败", 502, "branch_switch_failed");
    }
    const disposition = response.data && response.data.disposition;
    if (disposition && disposition !== "handled") {
      throw new FileAccessError("版本切换命令没有被扩展处理，已中止。", 502, "branch_switch_failed");
    }
    if (collector.errors.length) {
      const err = collector.errors[0];
      throw new FileAccessError(err.error || err.message || "版本切换扩展报错，已中止。", 502, "branch_switch_failed");
    }
    const after = await currentLeafId(bridge);
    if (String(after || "") !== String(targetId)) {
      throw new FileAccessError("切换后活动分支没有落在目标版本，已中止。", 502, "branch_switch_failed");
    }
  }

  async function promptUser(bridge, prompt) {
    const text = String((prompt && prompt.text) || "").trim() || ((prompt && prompt.images && prompt.images.length) ? "请看这张图片。" : "");
    if (!text && !(prompt && prompt.images && prompt.images.length)) {
      throw new FileAccessError("没有可发送的内容", 400, "empty");
    }
    if (reservedTreeCommand(text)) {
      throw new FileAccessError("这是内部导航命令，请使用「编辑」或「重新生成」，不要当作普通消息发送。", 400, "reserved_command");
    }
    const payload = { type: "prompt", message: text };
    if (prompt && prompt.images && prompt.images.length) payload.images = prompt.images;
    const started = await bridge.send(payload);
    if (!started.success) {
      throw new FileAccessError(started.error || "发送失败", 400, "prompt_failed");
    }
    const disposition = started.data && started.data.disposition;
    if (disposition === "handled") {
      throw new FileAccessError("请求被当成命令处理了，没有发给模型", 502, "prompt_failed");
    }
    return started;
  }

  async function captureOriginalTitle(bridge, sessionFile) {
    let liveName = "";
    try {
      const beforeState = await pool.command(bridge, { type: "get_state" });
      liveName = String((beforeState.data && beforeState.data.sessionName) || "").trim();
    } catch {
      /* fall back to the original session file */
    }
    return visibleSessionTitle(sessionFile, { liveName });
  }

  async function migrateToNewSession(bridge, { previousKey, previousId, sessionFile, beforeFp, originalTitle, commandName }) {
    const state = await pool.command(bridge, { type: "get_state" });
    const newId = state.data && state.data.sessionId;
    const newFile = state.data && state.data.sessionFile;
    const label = commandName === "clone" ? "clone" : "fork";
    if (!newId || (previousId && newId === previousId) || (newFile && samePath(newFile, sessionFile))) {
      throw new FileAccessError(
        "官方 " + label + " 没有创建新会话，已中止，没有改成同会话冒充。",
        502,
        label === "clone" ? "clone_no_new_session" : "fork_no_new_session",
      );
    }
    if (previousKey) pool.bridges.delete(previousKey);
    bridge.key = "s:" + newId;
    pool.bridges.set(bridge.key, bridge);
    if (newFile) bridge.sessionFile = newFile;
    log(label + " migrated session key", bridge.key);
    let originalUnchanged = true;
    try { originalUnchanged = fingerprintsMatch(beforeFp, fileFingerprint(sessionFile)); } catch { originalUnchanged = false; }
    const name = branchTitle(originalTitle, ALTERNATE_SUFFIX);
    try { await pool.command(bridge, { type: "set_session_name", name }); } catch { /* ignore */ }
    invalidateSessions();
    return { snapshot: await pool.snapshot(bridge), originalUnchanged, name };
  }

  async function handleSessionBranch(req, res, body) {
    const workspace = getWorkspace();
    if (!workspace) return json(res, 400, { error: "请先选择工作目录" });
    const mode = body && body.mode;
    const file = body && body.file;
    const entryId = body && body.entryId;
    const from = body && body.from;
    const key = body && body.key;
    if (!["preview", "retry", "edit-send", "alternate", "fork", "clone", "switch"].includes(mode)) {
      return json(res, 400, { error: "不支持的操作", code: "bad_mode" });
    }
    const targetLeafId = body && body.targetLeafId;
    if (!file || (mode === "switch" ? !targetLeafId : !entryId)) {
      return json(res, 400, { error: "缺少会话或消息", code: "missing_entry" });
    }

    let sessionFile;
    try {
      const resolved = resolveSessionFile(file, workspace);
      sessionFile = resolved.real || resolved.file;
    } catch (error) {
      return sendFileError(res, error);
    }

    let lockKey;
    try {
      lockKey = lockSessionFile(sessionFile);
    } catch (error) {
      return sendFileError(res, error);
    }

    try {
      let bridge = key ? pool.bridges.get(key) : null;
      // 只读打开过的会话：真正要改历史前先唤醒 pi。
      if (mode !== "preview" && key && !bridge) {
        try {
          bridge = await pool.ensureBridge(key);
        } catch {
          bridge = null;
        }
      }
      if (mode !== "preview" && !bridge) {
        return json(res, 400, { error: "请先打开这个会话", code: "no_session" });
      }
      if (bridge && bridge.exited) {
        return json(res, 409, { error: "当前会话已断开，请重新打开后再试", code: "disconnected" });
      }
      if (bridge && bridge.sessionFile && !samePath(bridge.sessionFile, sessionFile)) {
        return json(res, 409, { error: "打开的会话与请求的文件不一致", code: "session_mismatch" });
      }

      if (mode !== "preview") {
        const busy = await liveBusyReason(sessionFile, bridge);
        if (busy) return json(res, 409, { error: busy, code: "busy" });
      }

      // 版本切换：只切 leaf，不发任何 prompt。目标必须是真实存在的条目。
      if (mode === "switch") {
        let entries = [];
        try {
          entries = (await readLiveEntries(bridge)).entries || [];
        } catch {
          entries = [];
        }
        if (!entries.length) entries = entriesFromFile(sessionFile);
        const target = entries.find((entry) => entry && String(entry.id) === String(targetLeafId));
        if (!target) {
          return json(res, 400, { error: "找不到这个版本", code: "missing_entry" });
        }
        const role = target.type === "message" && target.message ? String(target.message.role || "") : "";
        if (role === "user") {
          return json(res, 409, {
            error: "这个版本只有你的消息、还没有回复，暂时不能直接切过去",
            code: "user_leaf",
          });
        }
        try {
          await navigateToLeaf(bridge, String(targetLeafId));
        } catch (error) {
          return sendFileError(res, error);
        }
        invalidateSessions();
        return json(res, 200, {
          ok: true,
          mode: "switch",
          sameSession: true,
          navigated: true,
          sent: false,
          warning: "",
          snapshot: await pool.snapshot(bridge),
        });
      }

      let entries = [];
      let liveLeafId = "";
      if (bridge) {
        try {
          const live = await readLiveEntries(bridge);
          entries = live.entries || [];
          liveLeafId = live.leafId || "";
        } catch {
          entries = [];
        }
      }
      if (!entries.length) entries = entriesFromFile(sessionFile);
      if (mode === "clone" && !liveLeafId && bridge) {
        try { liveLeafId = await currentLeafId(bridge); } catch { /* ignore */ }
      }

      if (mode === "clone") {
        const leafCheck = cloneLeafState(entries, liveLeafId, entryId);
        if (!leafCheck.ok) {
          return json(res, leafCheck.status, { error: leafCheck.error, code: leafCheck.code });
        }
        const beforeFp = fileFingerprint(sessionFile);
        const originalTitle = await captureOriginalTitle(bridge, sessionFile);
        const previousKey = bridge.key;
        const previousId = previousKey && String(previousKey).startsWith("s:") ? previousKey.slice(2) : "";
        const response = await bridge.send({ type: "clone" }, 60000);
        if (!response.success) {
          return json(res, 400, { error: response.error || "无法创建分支", code: "clone_failed" });
        }
        if (response.data && response.data.cancelled) {
          return json(res, 400, { error: "创建分支已取消", code: "clone_cancelled" });
        }
        const migrated = await migrateToNewSession(bridge, {
          previousKey,
          previousId,
          sessionFile,
          beforeFp,
          originalTitle,
          commandName: "clone",
        });
        return json(res, 200, {
          ok: true,
          mode,
          newSession: true,
          sameSession: false,
          sent: false,
          draft: "",
          images: [],
          originalFile: sessionFile,
          originalUnchanged: migrated.originalUnchanged,
          snapshot: migrated.snapshot,
        });
      }

      const userEntry = findUserEntry(entries, entryId, from);
      const prompt = extractPrompt(userEntry);
      if (!prompt.ok) {
        return json(res, 400, { error: prompt.reason, code: "incomplete_prompt" });
      }

      if (mode === "preview") {
        return json(res, 200, {
          ok: true,
          mode,
          sameSession: true,
          navigated: false,
          sent: false,
          entryId: userEntry.id,
          prompt: { text: prompt.text, images: prompt.images },
          warning: RETRY_WARNING,
        });
      }

      const beforeFp = fileFingerprint(sessionFile);

      if (mode === "retry" || mode === "edit-send") {
        const sendPrompt = mode === "edit-send"
          ? {
              text: String(body.message != null ? body.message : prompt.text).trim() || prompt.text,
              images: Array.isArray(body.images) ? body.images : prompt.images,
            }
          : prompt;
        if (!sendPrompt.text && !(sendPrompt.images || []).length) {
          return json(res, 400, { error: "没有可发送的内容", code: "empty" });
        }
        const editImages = extractPrompt({ content: (sendPrompt.images || []).map((image) => ({ type: "image", ...image })) });
        if (sendPrompt.images && sendPrompt.images.length && !editImages.ok && editImages.reason) {
          return json(res, 400, { error: editImages.reason, code: "incomplete_prompt" });
        }
        try {
          await navigateToUser(bridge, userEntry);
        } catch (error) {
          return sendFileError(res, error);
        }
        try {
          await promptUser(bridge, sendPrompt);
        } catch (error) {
          let snapshotData = null;
          try { snapshotData = await pool.snapshot(bridge); } catch { /* ignore */ }
          const status = error instanceof FileAccessError ? error.status : 400;
          return json(res, status, {
            ok: false,
            mode,
            sameSession: true,
            navigated: true,
            sent: false,
            error: error.message || String(error),
            code: error.code || "prompt_failed",
            snapshot: snapshotData,
            warning: RETRY_WARNING,
            prompt: { text: sendPrompt.text, images: sendPrompt.images || [] },
          });
        }
        invalidateSessions();
        return json(res, 200, {
          ok: true,
          mode,
          sameSession: true,
          navigated: true,
          sent: true,
          warning: RETRY_WARNING,
          snapshot: await pool.snapshot(bridge),
        });
      }

      // fork / alternate: official fork from before the user request.
      // Capture the original visible title before the process switches to the new session.
      const originalTitle = await captureOriginalTitle(bridge, sessionFile);
      const previousKey = bridge.key;
      const previousId = previousKey && String(previousKey).startsWith("s:") ? previousKey.slice(2) : "";
      const response = await bridge.send({ type: "fork", entryId: userEntry.id }, 60000);
      if (!response.success) {
        return json(res, 400, { error: response.error || "无法创建分支", code: "fork_failed" });
      }
      if (response.data && response.data.cancelled) {
        return json(res, 400, { error: "创建分支已取消", code: "fork_cancelled" });
      }
      const migrated = await migrateToNewSession(bridge, {
        previousKey,
        previousId,
        sessionFile,
        beforeFp,
        originalTitle,
        commandName: "fork",
      });
      return json(res, 200, {
        ok: true,
        mode,
        newSession: true,
        sameSession: false,
        sent: false,
        draft: prompt.text,
        images: prompt.images,
        warning: RETRY_WARNING,
        originalFile: sessionFile,
        originalUnchanged: migrated.originalUnchanged,
        snapshot: migrated.snapshot,
      });
    } catch (error) {
      return sendFileError(res, error);
    } finally {
      if (lockKey) sessionLocks.delete(lockKey);
    }
  }

  /**
   * 独立的官方 fork 入口（/api/fork）：从任意 entryId 另开一个会话，
   * 复用同一个 pi 进程，只迁移 key / sessionFile。
   */
  async function handleFork(req, res, body) {
    const bridge = await pool.ensureBridge(body.key);
    const entryId = String(body.entryId || "");
    if (!entryId) return json(res, 400, { error: "missing entryId" });
    const response = await bridge.send({ type: "fork", entryId }, 60000);
    if (!response.success) return json(res, 400, { error: response.error || "fork failed" });
    if (response.data?.cancelled) return json(res, 400, { error: "fork cancelled" });

    // fork 必然换 sessionId：迁移 bridges 的 key，复用同一 bridge 实例，不新建 pi 进程。
    const state = await pool.command(bridge, { type: "get_state" });
    const newId = state.data?.sessionId;
    if (newId && "s:" + newId !== bridge.key) {
      pool.bridges.delete(bridge.key);
      bridge.key = "s:" + newId;
      pool.bridges.set(bridge.key, bridge);
      log("fork migrated session key", bridge.key);
    }
    if (state.data?.sessionFile) bridge.sessionFile = state.data.sessionFile;
    invalidateSessions();

    return json(res, 200, {
      text: response.data?.text || "",
      snapshot: await pool.snapshot(bridge),
    });
  }

  return { handleSessionBranch, handleFork };
}
