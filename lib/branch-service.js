/**
 * 会话分支编排：同会话树导航（编辑重发 / 重新生成 / 切版本）、官方 fork / clone 与会话文件并发锁。
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { FileAccessError } from "./files.js";
import { resolveSessionFile } from "./history.js";
import { visibleSessionTitle } from "./sessions.js";
import {
  ALTERNATE_SUFFIX, RETRY_WARNING, TREE_EXTENSION_PATH,
  branchTitle, cloneLeafState, entryRole, expectedLeafAfterNavigate,
  extractPrompt, fileFingerprint, fingerprintsMatch, findUserEntry,
  parseSessionRecords, reservedTreeCommand, resolveTreeCommand,
  samePath, sessionBusyReason, treeCommandMessage,
} from "./tree-nav.js";

const VALID_MODES = new Set(["preview", "retry", "edit-send", "alternate", "fork", "clone", "switch"]);

export function createBranchService({ pool, getWorkspace, invalidateSessions, log, json }) {
  const sessionLocks = new Set();

  const sendFileError = (res, err) =>
    err instanceof FileAccessError
      ? json(res, err.status, { error: err.message, code: err.code })
      : json(res, 400, { error: err.message || String(err) });

  function lockSessionFile(file) {
    const key = resolve(file);
    if (sessionLocks.has(key)) throw new FileAccessError("正在处理同样的请求，请稍等", 409, "busy");
    sessionLocks.add(key);
    return key;
  }

  async function liveBusyReason(file, bridge) {
    for (const b of pool.bridges.values()) {
      if (!b.sessionFile || !samePath(b.sessionFile, file)) continue;
      const id = pool.statusId(b);
      const rt = id ? pool.sessionRuntime.get(id) : null;
      const reason = sessionBusyReason({ streaming: b.streaming, running: rt?.running, pendingUi: b.pendingUi?.size });
      if (reason) return reason;
    }
    if (!bridge) return "";
    const local = sessionBusyReason({ streaming: bridge.streaming, pendingUi: bridge.pendingUi?.size });
    if (local) return local;
    try {
      const d = (await pool.command(bridge, { type: "get_state" })).data;
      return sessionBusyReason({ streaming: d?.isStreaming, compacting: d?.isCompacting });
    } catch { return ""; }
  }

  async function currentLeafId(bridge) {
    try {
      const d = (await pool.command(bridge, { type: "get_tree" })).data;
      if (d && ("leafId" in d || "currentLeafId" in d)) return String(d.leafId || d.currentLeafId || "");
    } catch { /* fallback */ }
    return (await pool.branchEntries(bridge)).leafId || "";
  }

  async function navigateTree(bridge, targetId, expectedLeaf, code, label) {
    const cmds = (await pool.command(bridge, { type: "get_commands" })).data?.commands || [];
    const invocation = resolveTreeCommand(cmds, TREE_EXTENSION_PATH);
    const errors = [];
    const onRec = (item) => { if (item?.record?.type === "extension_error") errors.push(item.record); };
    bridge.on("record", onRec);
    let response;
    try {
      response = await bridge.send({ type: "prompt", message: treeCommandMessage(invocation, targetId) }, 60000);
    } finally {
      bridge.off("record", onRec);
    }
    if (!response.success) throw new FileAccessError(response.error || label + "失败", 502, code);
    const disp = response.data?.disposition;
    if (disp && disp !== "handled") {
      throw new FileAccessError(label + "命令没有被扩展处理，已中止" + (code === "tree_nav_failed" ? "，没有向模型发送请求。" : "。"), 502, code);
    }
    if (errors.length) {
      throw new FileAccessError(errors[0].error || errors[0].message || label + "扩展报错，已中止。", 502, code);
    }
    const after = await currentLeafId(bridge);
    if (String(after || "") !== String(expectedLeaf || "")) {
      throw new FileAccessError(label + "后活动分支没有落在预期位置，已中止。", 502, code);
    }
  }

  async function promptUser(bridge, prompt) {
    const imgs = prompt?.images || [];
    const text = String(prompt?.text || "").trim() || (imgs.length ? "请看这张图片。" : "");
    if (!text && !imgs.length) throw new FileAccessError("没有可发送的内容", 400, "empty");
    if (reservedTreeCommand(text)) {
      throw new FileAccessError("这是内部导航命令，请使用「编辑」或「重新生成」，不要当作普通消息发送。", 400, "reserved_command");
    }
    const payload = imgs.length ? { type: "prompt", message: text, images: imgs } : { type: "prompt", message: text };
    const started = await bridge.send(payload);
    if (!started.success) throw new FileAccessError(started.error || "发送失败", 400, "prompt_failed");
    if (started.data?.disposition === "handled") {
      throw new FileAccessError("请求被当成命令处理了，没有发给模型", 502, "prompt_failed");
    }
    return started;
  }

  async function runSplitSession(bridge, { sessionFile, commandName, rpcPayload }) {
    const beforeFp = fileFingerprint(sessionFile);
    let liveName = "";
    try { liveName = String((await pool.command(bridge, { type: "get_state" })).data?.sessionName || "").trim(); } catch { /* ignore */ }
    const originalTitle = visibleSessionTitle(sessionFile, { liveName });
    const previousKey = bridge.key;
    const previousId = previousKey?.startsWith("s:") ? previousKey.slice(2) : "";
    const response = await bridge.send(rpcPayload, 60000);
    if (!response.success) throw new FileAccessError(response.error || "无法创建分支", 400, commandName + "_failed");
    if (response.data?.cancelled) throw new FileAccessError("创建分支已取消", 400, commandName + "_cancelled");

    const state = (await pool.command(bridge, { type: "get_state" })).data || {};
    const { sessionId: newId, sessionFile: newFile } = state;
    if (!newId || (previousId && newId === previousId) || (newFile && samePath(newFile, sessionFile))) {
      throw new FileAccessError(
        "官方 " + commandName + " 没有创建新会话，已中止，没有改成同会话冒充。",
        502,
        commandName + "_no_new_session",
      );
    }
    if (previousKey) pool.bridges.delete(previousKey);
    bridge.key = "s:" + newId;
    pool.bridges.set(bridge.key, bridge);
    if (newFile) bridge.sessionFile = newFile;
    log(commandName + " migrated session key", bridge.key);
    let originalUnchanged = true;
    try { originalUnchanged = fingerprintsMatch(beforeFp, fileFingerprint(sessionFile)); } catch { originalUnchanged = false; }
    try { await pool.command(bridge, { type: "set_session_name", name: branchTitle(originalTitle, ALTERNATE_SUFFIX) }); } catch { /* ignore */ }
    invalidateSessions();
    return { snapshot: await pool.snapshot(bridge), originalUnchanged };
  }

  async function handleSessionBranch(req, res, body) {
    const workspace = getWorkspace();
    if (!workspace) return json(res, 400, { error: "请先选择工作目录" });
    const { mode, file, entryId, from, key, targetLeafId } = body || {};
    if (!VALID_MODES.has(mode)) return json(res, 400, { error: "不支持的操作", code: "bad_mode" });
    if (!file || (mode === "switch" ? !targetLeafId : !entryId)) {
      return json(res, 400, { error: "缺少会话或消息", code: "missing_entry" });
    }

    let sessionFile, lockKey;
    try {
      const resolved = resolveSessionFile(file, workspace);
      sessionFile = resolved.real || resolved.file;
      lockKey = lockSessionFile(sessionFile);
    } catch (error) {
      return sendFileError(res, error);
    }

    try {
      let bridge = key ? pool.bridges.get(key) : null;
      if (mode !== "preview" && key && !bridge) {
        try { bridge = await pool.ensureBridge(key); } catch { bridge = null; }
      }
      if (mode !== "preview" && !bridge) return json(res, 400, { error: "请先打开这个会话", code: "no_session" });
      if (bridge?.exited) return json(res, 409, { error: "当前会话已断开，请重新打开后再试", code: "disconnected" });
      if (bridge?.sessionFile && !samePath(bridge.sessionFile, sessionFile)) {
        return json(res, 409, { error: "打开的会话与请求的文件不一致", code: "session_mismatch" });
      }
      if (mode !== "preview") {
        const busy = await liveBusyReason(sessionFile, bridge);
        if (busy) return json(res, 409, { error: busy, code: "busy" });
      }

      let entries = [], liveLeafId = "";
      if (bridge) ({ entries, leafId: liveLeafId } = await pool.branchEntries(bridge));
      if (!entries.length) entries = parseSessionRecords(readFileSync(sessionFile, "utf8")).records || [];

      if (mode === "switch") {
        const target = entries.find((e) => e && String(e.id) === String(targetLeafId));
        if (!target) return json(res, 400, { error: "找不到这个版本", code: "missing_entry" });
        if (entryRole(target) === "user") {
          return json(res, 409, { error: "这个版本只有你的消息、还没有回复，暂时不能直接切过去", code: "user_leaf" });
        }
        await navigateTree(bridge, String(targetLeafId), String(targetLeafId), "branch_switch_failed", "版本切换");
        invalidateSessions();
        return json(res, 200, { ok: true, mode, sameSession: true, navigated: true, sent: false, warning: "", snapshot: await pool.snapshot(bridge) });
      }

      if (mode === "clone") {
        if (!liveLeafId) try { liveLeafId = await currentLeafId(bridge); } catch { /* ignore */ }
        const leafCheck = cloneLeafState(entries, liveLeafId, entryId);
        if (!leafCheck.ok) return json(res, leafCheck.status, { error: leafCheck.error, code: leafCheck.code });
        const migrated = await runSplitSession(bridge, { sessionFile, commandName: "clone", rpcPayload: { type: "clone" } });
        return json(res, 200, {
          ok: true, mode, newSession: true, sameSession: false, sent: false,
          draft: "", images: [], originalFile: sessionFile,
          originalUnchanged: migrated.originalUnchanged, snapshot: migrated.snapshot,
        });
      }

      const userEntry = findUserEntry(entries, entryId, from);
      const prompt = extractPrompt(userEntry);
      if (!prompt.ok) return json(res, 400, { error: prompt.reason, code: "incomplete_prompt" });

      if (mode === "preview") {
        return json(res, 200, {
          ok: true, mode, sameSession: true, navigated: false, sent: false,
          entryId: userEntry.id, prompt: { text: prompt.text, images: prompt.images }, warning: RETRY_WARNING,
        });
      }

      if (mode === "retry" || mode === "edit-send") {
        const sendPrompt = mode === "edit-send"
          ? { text: body.message !== undefined ? String(body.message).trim() : prompt.text, images: Array.isArray(body.images) ? body.images : prompt.images }
          : prompt;
        if (!sendPrompt.text && !(sendPrompt.images || []).length) return json(res, 400, { error: "没有可发送的内容", code: "empty" });
        if (reservedTreeCommand(sendPrompt.text)) {
          return json(res, 400, { error: "这是内部导航命令，请使用「编辑」或「重新生成」，不要当作普通消息发送。", code: "reserved_command" });
        }
        if (sendPrompt.images?.length) {
          const check = extractPrompt({ content: sendPrompt.images.map((image) => ({ type: "image", ...image })) });
          if (!check.ok && check.reason) return json(res, 400, { error: check.reason, code: "incomplete_prompt" });
        }
        await navigateTree(bridge, userEntry.id, expectedLeafAfterNavigate(userEntry), "tree_nav_failed", "树导航");
        try {
          await promptUser(bridge, sendPrompt);
        } catch (error) {
          let snap = null;
          try { snap = await pool.snapshot(bridge); } catch { /* ignore */ }
          return json(res, error instanceof FileAccessError ? error.status : 400, {
            ok: false, mode, sameSession: true, navigated: true, sent: false,
            error: error.message || String(error), code: error.code || "prompt_failed",
            snapshot: snap, warning: RETRY_WARNING, prompt: { text: sendPrompt.text, images: sendPrompt.images || [] },
          });
        }
        invalidateSessions();
        return json(res, 200, { ok: true, mode, sameSession: true, navigated: true, sent: true, warning: RETRY_WARNING, snapshot: await pool.snapshot(bridge) });
      }

      // fork / alternate
      const migrated = await runSplitSession(bridge, { sessionFile, commandName: "fork", rpcPayload: { type: "fork", entryId: userEntry.id } });
      return json(res, 200, {
        ok: true, mode, newSession: true, sameSession: false, sent: false,
        draft: prompt.text, images: prompt.images, warning: RETRY_WARNING,
        originalFile: sessionFile, originalUnchanged: migrated.originalUnchanged, snapshot: migrated.snapshot,
      });
    } catch (error) {
      return sendFileError(res, error);
    } finally {
      if (lockKey) sessionLocks.delete(lockKey);
    }
  }

  async function handleFork(req, res, body) {
    const bridge = await pool.ensureBridge(body.key);
    const entryId = String(body.entryId || "");
    if (!entryId) return json(res, 400, { error: "missing entryId" });
    const lockKey = bridge.sessionFile ? lockSessionFile(bridge.sessionFile) : null;
    try {
      const busy = await liveBusyReason(bridge.sessionFile || "", bridge);
      if (busy) return json(res, 409, { error: busy, code: "busy" });
      const response = await bridge.send({ type: "fork", entryId }, 60000);
      if (!response.success) return json(res, 400, { error: response.error || "fork failed" });
      if (response.data?.cancelled) return json(res, 400, { error: "fork cancelled" });
      const state = (await pool.command(bridge, { type: "get_state" })).data || {};
      if (state.sessionId && "s:" + state.sessionId !== bridge.key) {
        pool.bridges.delete(bridge.key);
        bridge.key = "s:" + state.sessionId;
        pool.bridges.set(bridge.key, bridge);
        log("fork migrated session key", bridge.key);
      }
      if (state.sessionFile) bridge.sessionFile = state.sessionFile;
      bridge.autoNameTried = false;
      invalidateSessions();
      return json(res, 200, { text: response.data?.text || "", snapshot: await pool.snapshot(bridge) });
    } finally {
      if (lockKey) sessionLocks.delete(lockKey);
    }
  }

  return { handleSessionBranch, handleFork };
}
