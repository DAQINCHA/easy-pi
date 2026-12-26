import { execFile } from "node:child_process";
import { setTimeout as wait } from "node:timers/promises";
import { promisify } from "node:util";
import { readWorkspaceAllowlist } from "./config.js";

const OWNER = "easy-pi.service";
const TEAM = "easy-pi-guest.service";
const exec = promisify(execFile);

function failure(statusCode, message) {
  return Object.assign(new Error(message), { statusCode });
}

async function probeTeam(port) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/auth/status`, {
      redirect: "error", signal: AbortSignal.timeout(600),
    });
    const data = response.ok && await response.json();
    if (data?.team === true) return data.enabled && !data.disabled ? "ready" : "locked";
  } catch { /* Type=simple 启动成功时，HTTP 端口可能还没就绪。 */ }
  return "offline";
}

// 只管理同一套 Easy Pi 的固定用户服务。浏览器不能指定服务名、命令或探测地址。
export function createGuestService({ port, workspacesFile, access, run = exec, probe = probeTeam }) {
  let changing = "";

  async function inspect() {
    const { stdout } = await run("systemctl", [
      "--user", "show", OWNER, TEAM, "--property=Id,LoadState,ActiveState,MainPID,WorkingDirectory",
    ], { timeout: 3000 });
    const units = stdout.trim().split(/\n\n+/).map((block) => Object.fromEntries(block.split("\n").map((line) => {
      const i = line.indexOf("=");
      return [line.slice(0, i), line.slice(i + 1)];
    })));
    const owner = units.find((row) => row.Id === OWNER);
    const team = units.find((row) => row.Id === TEAM);
    if (Number(owner?.MainPID) !== process.pid || team?.LoadState !== "loaded" ||
        !owner.WorkingDirectory || owner.WorkingDirectory !== team.WorkingDirectory) {
      throw failure(503, "当前主服务未关联同目录的团队服务，请检查用户服务配置。");
    }
    switch (team.ActiveState) {
      case "active": return "running";
      case "inactive": return "stopped";
      case "failed": return "failed";
      case "activating": return "starting";
      case "deactivating": return "stopping";
      default: throw failure(503, "暂时无法确认团队服务状态。");
    }
  }

  async function status() {
    if (changing) return { state: changing };
    try {
      const state = await inspect();
      if (state !== "running") return { state };
      const health = await probe(port);
      return { state, online: health === "ready", locked: health === "locked" };
    } catch {
      return { state: "unavailable", message: "无法管理团队服务，请检查 easy-pi-guest.service 的配置。" };
    }
  }

  const start = () => run("systemctl", ["--user", "start", TEAM], { timeout: 15000 });
  const stop = () => run("systemctl", ["--user", "stop", TEAM], { timeout: 15000 });

  async function change(action) {
    if (action !== "start" && action !== "stop") throw failure(400, "不支持的团队服务操作");
    if (changing) throw failure(409, "正在切换团队服务，请稍后再试");
    changing = action === "start" ? "starting" : "stopping";
    try {
      const state = await inspect();
      if (action === "stop") {
        if (state !== "stopped") await stop();
        if (await inspect() !== "stopped") throw failure(503, "团队服务尚未停止，请刷新状态。");
        return { state: "stopped" };
      }
      if (state === "starting" || state === "stopping") throw failure(409, "团队服务正在切换，请稍后再试");
      if (access.status().disabled) throw failure(409, "请先设置团队密码并恢复登录。");
      const list = readWorkspaceAllowlist(workspacesFile);
      if (!list.validPaths.length) throw failure(409, list.error || "请先添加可用的团队工作区。");
      if (!Number.isInteger(port) || port < 1 || port > 65535) throw failure(400, "请检查团队端口配置。");
      if (state !== "running") await start();
      // 进程启动和团队入口可登录是两件事。只回退本次新启动的服务。
      let health = "offline";
      for (let retry = 0; retry < 12; retry++) {
        health = await probe(port);
        if (health !== "offline") break;
        await wait(200);
      }
      if (health === "ready" && await inspect() === "running") return { state: "running", online: true };
      if (state !== "running") await stop();
      if (health === "locked") throw failure(409, "请先在团队管理中保存团队密码，再开启访问。");
      throw failure(503, "团队入口未就绪，请检查服务配置和端口。");
    } catch (err) {
      if (err.statusCode) throw err;
      throw failure(503, "无法切换团队服务，请检查 easy-pi-guest.service 的状态。");
    } finally {
      changing = "";
    }
  }

  return { status, change };
}
