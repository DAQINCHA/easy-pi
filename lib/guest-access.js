/**
 * 团队访问密码管理与跨进程热加载：
 * - 只存加盐 scrypt 摘要（0o600 原子写入），每次更换密码换新盐使旧 Cookie 立即作废。
 * - 管理员进程写入 guest-access.json；团队进程通过 stat 缓存 + 目录监听实时生效。
 */
import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { readFileSync, statSync, watch } from "node:fs";
import { basename, dirname } from "node:path";
import { promisify } from "node:util";
import { AUTH_COOKIE_NAME, createAuth } from "./auth.js";
import { resolveStateDir, writeAtomic } from "./config.js";

const derive = promisify(scrypt);
const digest = (password, salt) => derive(password, salt, 32, { N: 131072, r: 8, p: 1, maxmem: 160 * 1024 * 1024 });
const HEX32 = /^[a-f0-9]{32}$/;
const HEX64 = /^[a-f0-9]{64}$/;

export function isValidGuestPassword(password) {
  if (typeof password !== "string" || !password.trim()) return false;
  const len = Array.from(password).length;
  return len >= 1 && len <= 128;
}

function fail(statusCode, message, code = "") {
  return Object.assign(new Error(message), { statusCode, code });
}

function parseRecord(raw) {
  const record = JSON.parse(raw);
  if (!record || typeof record !== "object" || Array.isArray(record)) {
    throw new Error("团队登录配置无效");
  }
  if (record.disabled === true) return { state: "disabled" };
  if (!HEX32.test(record.salt) || !HEX64.test(record.hash)) {
    throw new Error("团队登录配置无效");
  }
  return { state: "enabled", salt: record.salt, hash: record.hash };
}

export function readGuestAccessFile(file) {
  if (!file) return { state: "default", salt: "", hash: "" };
  let raw;
  try {
    raw = readFileSync(file, "utf8");
  } catch (err) {
    if (err?.code === "ENOENT") return { state: "default", salt: "", hash: "" };
    return { state: "disabled", salt: "", hash: "", error: err.message };
  }
  try {
    const parsed = parseRecord(raw);
    return { state: parsed.state, salt: parsed.salt || "", hash: parsed.hash || "" };
  } catch (err) {
    return { state: "disabled", salt: "", hash: "", error: err.message };
  }
}

/** 管理员端：读取 / 更换 / 停用团队密码配置。 */
export function createGuestAccessManager({ file, ownerAuth, guestPort = 0 } = {}) {
  let changing = false;
  const port = Number.isInteger(guestPort) && guestPort >= 1 && guestPort <= 65535 ? guestPort : null;

  function status() {
    const rec = readGuestAccessFile(file);
    return {
      state: rec.state,
      enabled: rec.state !== "disabled",
      configured: rec.state !== "default",
      disabled: rec.state === "disabled",
      port,
    };
  }

  async function settings({ action, password } = {}) {
    if (action === undefined) return status();
    if (!["save", "disable"].includes(action)) throw fail(400, "不支持的团队设置");
    if (changing) throw fail(409, "正在更新团队设置，请稍后再试");
    changing = true;
    try {
      let record = { disabled: true };
      if (action === "save") {
        if (!isValidGuestPassword(password)) throw fail(400, "团队密码须为 1 至 128 个字符，不能全为空格");
        if (ownerAuth?.enabled && ownerAuth.verifyPassword(password)) throw fail(400, "请使用与管理员不同的密码");
        const salt = randomBytes(16).toString("hex");
        const hash = (await digest(password, salt)).toString("hex");
        record = { salt, hash };
      }
      const saved = writeAtomic(file, JSON.stringify(record) + "\n");
      if (!saved.ok) throw fail(500, "保存团队密码失败：" + (saved.error || "未知错误"));
      return status();
    } finally {
      changing = false;
    }
  }

  return { status, settings };
}

/** 团队端：监听 guest-access.json 变化并动态接管认证；文件不存在时平滑回退到 fallbackAuth。 */
export function createGuestRuntimeAuth({
  file,
  fallbackAuth,
  requirePassword = false,
  ttlHours,
  stateDir = resolveStateDir(),
  cookieName = AUTH_COOKIE_NAME,
  onChange = () => {},
  log = () => {},
} = {}) {
  let mode = "default"; // "default" | "enabled" | "disabled"
  let active = null; // { auth, salt, hash }
  let cachedSig = null;
  let initialized = false;
  let verifying = false;
  let watcher = null;

  function readSig() {
    if (!file) return "NONE";
    try {
      const st = statSync(file);
      return `${st.ino}:${st.mtimeMs}:${st.ctimeMs}:${st.size}`;
    } catch (err) {
      if (err?.code === "ENOENT") return "ENOENT";
      return `ERR:${err?.code || err?.message || "unknown"}`;
    }
  }

  function sync() {
    const sig = readSig();
    if (initialized && sig === cachedSig) return mode;
    const prevMode = mode;
    const prevSalt = active?.salt || "";
    const prevHash = active?.hash ? active.hash.toString("hex") : "";
    cachedSig = sig;
    if (sig === "NONE" || sig === "ENOENT") {
      // 由管理员启动的团队服务在没有启动密码时也不能短暂开放匿名访问。
      mode = requirePassword && !fallbackAuth?.enabled ? "disabled" : "default";
      active = null;
    } else {
      const rec = readGuestAccessFile(file);
      if (rec.state === "enabled") {
        const auth = createAuth({
          password: `${rec.salt}:${rec.hash}`,
          ttlHours,
          stateDir,
          cookieName,
          allowBearer: false,
        });
        mode = "enabled";
        active = { auth, salt: rec.salt, hash: Buffer.from(rec.hash, "hex") };
      } else {
        mode = "disabled";
        active = null;
        if (rec.error) log("WARN: 团队登录配置异常，已关闭团队访问：", rec.error);
      }
    }
    const nextSalt = active?.salt || "";
    const nextHash = active?.hash ? active.hash.toString("hex") : "";
    const changed = initialized && (prevMode !== mode || prevSalt !== nextSalt || prevHash !== nextHash);
    initialized = true;
    if (changed) {
      try { onChange(mode); } catch { /* ignore */ }
    }
    return mode;
  }

  sync();

  if (file) {
    const dir = dirname(file);
    const target = basename(file);
    try {
      watcher = watch(dir, (_eventType, filename) => {
        if (!filename || String(filename) === target) sync();
      });
      watcher.on?.("error", () => {});
      watcher.unref?.();
    } catch {
      /* 目录暂不存在时仍靠请求与 SSE 心跳调用 sync() 兜底 */
    }
  }

  function status(req) {
    sync();
    if (mode === "disabled") return { enabled: true, authenticated: false, disabled: true };
    if (mode === "enabled") return { enabled: true, authenticated: Boolean(active?.auth.isAuthenticated(req)) };
    return { enabled: Boolean(fallbackAuth?.enabled), authenticated: Boolean(fallbackAuth?.isAuthenticated(req)) };
  }

  function isAuthenticated(req) {
    sync();
    if (mode === "disabled") return false;
    if (mode === "enabled") return Boolean(active?.auth.isAuthenticated(req));
    return Boolean(fallbackAuth?.isAuthenticated(req));
  }

  function isDisabled() {
    sync();
    return mode === "disabled";
  }

  function isEnabled() {
    sync();
    if (mode === "default") return Boolean(fallbackAuth?.enabled);
    return true;
  }

  function logoutCookie(req) {
    sync();
    if (active) return active.auth.logoutCookie(req);
    return fallbackAuth.logoutCookie(req);
  }

  async function login(req, candidate) {
    sync();
    if (mode === "disabled") {
      return { status: 403, body: { error: "管理员已暂停团队访问", code: "guest_disabled" } };
    }
    if (mode === "default") {
      if (!fallbackAuth.enabled) return { status: 200, body: { ok: true, enabled: false } };
      const limit = fallbackAuth.beginAttempt(req);
      if (limit.blocked) {
        return {
          status: 429,
          body: { error: `尝试次数过多，请 ${limit.retryAfterSec} 秒后再试`, code: "rate_limited" },
          headers: { "retry-after": String(limit.retryAfterSec) },
        };
      }
      if (!fallbackAuth.verifyPassword(typeof candidate === "string" ? candidate : "")) {
        return { status: 401, body: { error: "密码错误", code: "bad_password" } };
      }
      fallbackAuth.clearFailures(req);
      return { status: 200, body: { ok: true, enabled: true }, headers: { "set-cookie": fallbackAuth.loginCookie(req) } };
    }

    const current = active;
    if (!current) return { status: 403, body: { error: "管理员已暂停团队访问", code: "guest_disabled" } };
    if (verifying) return { status: 429, body: { error: "正在验证团队密码，请稍后重试", code: "rate_limited" } };
    const limit = current.auth.beginAttempt(req);
    if (limit.blocked) {
      return {
        status: 429,
        body: { error: `尝试次数过多，请 ${limit.retryAfterSec} 秒后再试`, code: "rate_limited" },
        headers: { "retry-after": String(limit.retryAfterSec) },
      };
    }
    verifying = true;
    try {
      const ok = isValidGuestPassword(candidate) && timingSafeEqual(await digest(candidate, current.salt), current.hash);
      sync();
      if (!ok || current !== active) {
        return { status: 401, body: { error: "密码错误", code: "bad_password" } };
      }
      current.auth.clearFailures(req);
      return { status: 200, body: { ok: true, enabled: true }, headers: { "set-cookie": current.auth.loginCookie(req) } };
    } finally {
      verifying = false;
    }
  }

  function close() {
    if (watcher) {
      try { watcher.close(); } catch { /* ignore */ }
      watcher = null;
    }
  }

  return { sync, status, isAuthenticated, isDisabled, isEnabled, login, logoutCookie, close };
}
