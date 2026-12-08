/**
 * 可选访问密码认证（默认关闭）。
 *
 * 通过环境变量 PI_PASSWORD 或命令行 --password 开启。
 * 浏览器使用 HttpOnly Cookie 维持登录态（兼容 EventSource SSE、图片预览和下载）；
 * 命令行工具也可使用 Authorization: Bearer <password> 请求头。
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { resolveStateDir } from "./state-dir.js";

export const AUTH_COOKIE_NAME = "easy_pi_auth";
const DEFAULT_TTL_HOURS = 24 * 30;
const MAX_FAILURES = 10;
const LOCK_MS = 60 * 1000;

export function isLoopbackAddress(address) {
  if (!address) return false;
  const raw = String(address).trim().toLowerCase();
  return raw === "127.0.0.1" || raw === "::1" || raw === "::ffff:127.0.0.1";
}

function sha256(value) {
  return createHash("sha256").update(String(value), "utf8").digest();
}

function safeEqualText(a, b) {
  return timingSafeEqual(sha256(a), sha256(b));
}

function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of String(header).split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) out[key] = val;
  }
  return out;
}

function isHttpsRequest(req) {
  if (req && req.socket && req.socket.encrypted) return true;
  if (req && isLoopbackAddress(req.socket && req.socket.remoteAddress)) {
    const proto = String((req.headers && req.headers["x-forwarded-proto"]) || "")
      .split(",")[0]
      .trim()
      .toLowerCase();
    if (proto === "https") return true;
  }
  return false;
}

function clientKey(req) {
  const remote = String((req && req.socket && req.socket.remoteAddress) || "unknown");
  if (isLoopbackAddress(remote)) {
    const fwd = String((req && req.headers && req.headers["x-forwarded-for"]) || "")
      .split(",")[0]
      .trim();
    if (fwd) return fwd;
  }
  return remote;
}

function loadOrCreateSecret(stateDir) {
  const file = join(stateDir, "auth-secret");
  try {
    const existing = readFileSync(file, "utf8").trim();
    if (existing.length >= 32) return existing;
  } catch {
    /* create below */
  }
  const secret = randomBytes(32).toString("hex");
  const tmp = join(dirname(file), ".auth-secret-" + process.pid + "-" + Date.now() + ".tmp");
  try {
    mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    writeFileSync(tmp, secret + "\n", { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, file);
  } catch {
    try { unlinkSync(tmp); } catch { /* ignore */ }
  }
  return secret;
}

export function createAuth({
  password = "",
  ttlHours = DEFAULT_TTL_HOURS,
  stateDir = resolveStateDir(),
} = {}) {
  const secretPassword = String(password || "");
  const enabled = secretPassword.length > 0;
  const parsedTtl = Number(ttlHours);
  const ttlSeconds = Math.max(
    60,
    Math.floor((Number.isFinite(parsedTtl) && parsedTtl > 0 ? parsedTtl : DEFAULT_TTL_HOURS) * 3600),
  );
  const serverSecret = enabled ? loadOrCreateSecret(stateDir) : "";
  const signingKey = enabled
    ? createHash("sha256").update("easy-pi-auth-v1:" + serverSecret + ":" + secretPassword, "utf8").digest()
    : null;

  const failures = new Map();

  function signPayload(payloadB64) {
    return createHmac("sha256", signingKey).update(payloadB64, "utf8").digest("base64url");
  }

  function issueToken(nowMs = Date.now()) {
    const payload = JSON.stringify({
      v: 1,
      exp: Math.floor(nowMs / 1000) + ttlSeconds,
      n: randomBytes(8).toString("hex"),
    });
    const payloadB64 = Buffer.from(payload, "utf8").toString("base64url");
    return payloadB64 + "." + signPayload(payloadB64);
  }

  function verifyToken(token, nowMs = Date.now()) {
    if (!enabled || !token || typeof token !== "string") return false;
    const parts = token.split(".");
    if (parts.length !== 2) return false;
    const [payloadB64, sig] = parts;
    if (!payloadB64 || !sig) return false;
    const expected = signPayload(payloadB64);
    if (!safeEqualText(sig, expected)) return false;
    try {
      const data = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8"));
      if (!data || data.v !== 1 || typeof data.exp !== "number") return false;
      return data.exp > Math.floor(nowMs / 1000);
    } catch {
      return false;
    }
  }

  function verifyPassword(candidate) {
    if (!enabled) return true;
    if (typeof candidate !== "string" || !candidate.length) return false;
    return safeEqualText(candidate, secretPassword);
  }

  function isAuthenticated(req) {
    if (!enabled) return true;
    const cookies = parseCookies(req && req.headers && req.headers.cookie);
    if (verifyToken(cookies[AUTH_COOKIE_NAME])) return true;
    const authHeader = String((req && req.headers && req.headers.authorization) || "");
    if (/^bearer\s+/i.test(authHeader)) {
      const bearer = authHeader.replace(/^bearer\s+/i, "").trim();
      if (verifyPassword(bearer)) return true;
    }
    return false;
  }

  function buildCookie(req, value, maxAge) {
    const parts = [
      AUTH_COOKIE_NAME + "=" + value,
      "Path=/",
      "HttpOnly",
      "SameSite=Lax",
      "Max-Age=" + Math.max(0, Math.floor(maxAge)),
    ];
    if (isHttpsRequest(req)) parts.push("Secure");
    return parts.join("; ");
  }

  function loginCookie(req) {
    return buildCookie(req, issueToken(), ttlSeconds);
  }

  function logoutCookie(req) {
    return buildCookie(req, "", 0);
  }

  function checkRateLimit(req, nowMs = Date.now()) {
    const key = clientKey(req);
    const entry = failures.get(key);
    if (!entry) return { blocked: false, retryAfterSec: 0 };
    if (entry.blockedUntil > nowMs) {
      return { blocked: true, retryAfterSec: Math.max(1, Math.ceil((entry.blockedUntil - nowMs) / 1000)) };
    }
    if (entry.blockedUntil > 0 && entry.blockedUntil <= nowMs) {
      failures.delete(key);
    }
    return { blocked: false, retryAfterSec: 0 };
  }

  function recordFailure(req, nowMs = Date.now()) {
    const key = clientKey(req);
    const entry = failures.get(key) || { count: 0, blockedUntil: 0 };
    if (entry.blockedUntil > 0 && entry.blockedUntil <= nowMs) {
      entry.count = 0;
      entry.blockedUntil = 0;
    }
    entry.count += 1;
    if (entry.count >= MAX_FAILURES) {
      entry.blockedUntil = nowMs + LOCK_MS;
    }
    failures.set(key, entry);
    if (failures.size > 500) {
      const oldest = failures.keys().next().value;
      if (oldest) failures.delete(oldest);
    }
  }

  function clearFailures(req) {
    failures.delete(clientKey(req));
  }

  return {
    enabled,
    ttlSeconds,
    verifyPassword,
    verifyToken,
    issueToken,
    isAuthenticated,
    loginCookie,
    logoutCookie,
    checkRateLimit,
    recordFailure,
    clearFailures,
  };
}
