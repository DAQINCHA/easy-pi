/** 可选访问密码认证（HttpOnly Cookie + Bearer），含反代右侧真实 IP 与原子限流。 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { resolveStateDir, writeAtomic } from "./config.js";

export const AUTH_COOKIE_NAME = "easy_pi_auth";
const DEFAULT_TTL_HOURS = 24 * 30;
const MAX_FAILURES = 10;
const LOCK_MS = 60 * 1000;

export function isLoopbackAddress(address) {
  const raw = String(address || "").trim().toLowerCase();
  return raw === "127.0.0.1" || raw === "::1" || raw === "::ffff:127.0.0.1";
}

const sha256 = (v) => createHash("sha256").update(String(v), "utf8").digest();
const safeEqual = (a, b) => timingSafeEqual(sha256(a), sha256(b));

function parseCookies(header) {
  const out = {};
  for (const part of String(header || "").split(";")) {
    const idx = part.indexOf("=");
    if (idx > 0) out[part.slice(0, idx).trim()] = part.slice(idx + 1).trim();
  }
  return out;
}

function isHttpsRequest(req) {
  if (req?.socket?.encrypted) return true;
  if (isLoopbackAddress(req?.socket?.remoteAddress)) {
    const proto = String(req?.headers?.["x-forwarded-proto"] || "").split(",")[0].trim().toLowerCase();
    if (proto === "https") return true;
  }
  return false;
}

function clientKey(req) {
  const remote = String(req?.socket?.remoteAddress || "unknown");
  if (isLoopbackAddress(remote)) {
    const parts = String(req?.headers?.["x-forwarded-for"] || "").split(",").map((s) => s.trim()).filter(Boolean);
    if (parts.length) return parts[parts.length - 1];
  }
  return remote;
}

function loadOrCreateSecret(stateDir) {
  const file = join(stateDir, "auth-secret");
  try {
    const existing = readFileSync(file, "utf8").trim();
    if (existing.length >= 32) return existing;
  } catch { /* create */ }
  const secret = randomBytes(32).toString("hex");
  writeAtomic(file, secret + "\n");
  return secret;
}

export function createAuth({ password = "", ttlHours = DEFAULT_TTL_HOURS, stateDir = resolveStateDir(), cookieName = AUTH_COOKIE_NAME, allowBearer = true } = {}) {
  const secretPassword = String(password || "");
  const cookie = typeof cookieName === "string" && /^[a-zA-Z0-9_-]{1,64}$/.test(cookieName) ? cookieName : AUTH_COOKIE_NAME;
  const enabled = secretPassword.length > 0;
  const parsedTtl = Number(ttlHours);
  const ttlSeconds = Math.max(60, Math.floor((Number.isFinite(parsedTtl) && parsedTtl > 0 ? parsedTtl : DEFAULT_TTL_HOURS) * 3600));
  const serverSecret = enabled ? loadOrCreateSecret(stateDir) : "";
  const signingKey = enabled ? sha256(`easy-pi-auth-v1:${serverSecret}:${secretPassword}`) : null;
  const failures = new Map();

  const sign = (b64) => createHmac("sha256", signingKey).update(b64, "utf8").digest("base64url");

  function issueToken(nowMs = Date.now()) {
    const payloadB64 = Buffer.from(JSON.stringify({ v: 1, exp: Math.floor(nowMs / 1000) + ttlSeconds, n: randomBytes(8).toString("hex") }), "utf8").toString("base64url");
    return `${payloadB64}.${sign(payloadB64)}`;
  }

  function verifyToken(token, nowMs = Date.now()) {
    if (!enabled || !token || typeof token !== "string") return false;
    const parts = token.split(".");
    if (parts.length !== 2 || !parts[0] || !parts[1] || !safeEqual(parts[1], sign(parts[0]))) return false;
    try {
      const data = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
      return Boolean(data && data.v === 1 && typeof data.exp === "number" && data.exp > Math.floor(nowMs / 1000));
    } catch { return false; }
  }

  function verifyPassword(candidate) {
    if (!enabled) return true;
    return typeof candidate === "string" && candidate.length > 0 && safeEqual(candidate, secretPassword);
  }

  function isAuthenticated(req) {
    if (!enabled) return true;
    if (verifyToken(parseCookies(req?.headers?.cookie)[cookie])) return true;
    if (!allowBearer) return false;
    const authHeader = String(req?.headers?.authorization || "");
    return /^bearer\s+/i.test(authHeader) && verifyPassword(authHeader.replace(/^bearer\s+/i, "").trim());
  }

  function buildCookie(req, value, maxAge) {
    const parts = [`${cookie}=${value}`, "Path=/", "HttpOnly", "SameSite=Lax", `Max-Age=${Math.max(0, Math.floor(maxAge))}`];
    if (isHttpsRequest(req)) parts.push("Secure");
    return parts.join("; ");
  }

  function checkRateLimit(req, nowMs = Date.now()) {
    const key = clientKey(req);
    const entry = failures.get(key);
    if (!entry) return { blocked: false, retryAfterSec: 0 };
    if (entry.blockedUntil > nowMs) return { blocked: true, retryAfterSec: Math.max(1, Math.ceil((entry.blockedUntil - nowMs) / 1000)) };
    if (entry.blockedUntil > 0) failures.delete(key);
    return { blocked: false, retryAfterSec: 0 };
  }

  function bumpFailure(key, nowMs) {
    const entry = failures.get(key) || { count: 0, blockedUntil: 0 };
    if (entry.blockedUntil > 0 && entry.blockedUntil <= nowMs) { entry.count = 0; entry.blockedUntil = 0; }
    entry.count += 1;
    if (entry.count >= MAX_FAILURES) entry.blockedUntil = nowMs + LOCK_MS;
    failures.delete(key);
    failures.set(key, entry);
    if (failures.size > 500) {
      for (const [k, v] of failures) {
        if (k !== key && v.blockedUntil <= nowMs) { failures.delete(k); if (failures.size <= 500) break; }
      }
      if (failures.size > 500) {
        const oldest = failures.keys().next().value;
        if (oldest && oldest !== key) failures.delete(oldest);
      }
    }
  }

  function recordFailure(req, nowMs = Date.now()) { bumpFailure(clientKey(req), nowMs); }

  function beginAttempt(req, nowMs = Date.now()) {
    const check = checkRateLimit(req, nowMs);
    if (check.blocked) return check;
    bumpFailure(clientKey(req), nowMs);
    return { blocked: false, retryAfterSec: 0 };
  }

  return {
    enabled,
    ttlSeconds,
    verifyPassword,
    verifyToken,
    issueToken,
    isAuthenticated,
    loginCookie: (req) => buildCookie(req, issueToken(), ttlSeconds),
    logoutCookie: (req) => buildCookie(req, "", 0),
    checkRateLimit,
    beginAttempt,
    recordFailure,
    clearFailures: (req) => failures.delete(clientKey(req)),
  };
}
