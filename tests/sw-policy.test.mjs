import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import vm from "node:vm";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const source = readFileSync(join(root, "public/sw.js"), "utf8");

function loadSw({ fetchImpl } = {}) {
  const listeners = new Map();
  const stores = new Map();
  const opened = [];
  const added = [];
  const fetchCalls = [];
  const cacheObj = (name) => {
    if (!stores.has(name)) stores.set(name, new Map());
    const map = stores.get(name);
    const keyOf = (k) => (typeof k === "string" ? k : k?.url || String(k));
    return {
      async add(req) { added.push(keyOf(req)); map.set(keyOf(req), { ok: true, type: "basic", body: "cached:" + keyOf(req) }); },
      async put(req, res) { map.set(keyOf(req), res); },
      async match(req) { return map.get(keyOf(req)) || null; },
    };
  };
  const self = {
    location: { origin: "http://127.0.0.1:30142" },
    addEventListener(type, fn) { listeners.set(type, fn); },
    skipWaiting: async () => {},
    clients: { claim: async () => {}, matchAll: async () => [], openWindow: async () => {} },
  };
  const ctx = vm.createContext({
    self,
    URL,
    Request: class { constructor(url, opts = {}) { this.url = url; this.cache = opts.cache; } },
    caches: {
      async open(name) { opened.push(name); return cacheObj(name); },
      async keys() { return [...stores.keys()]; },
      async delete(name) { stores.delete(name); },
    },
    fetch: async (req, opts) => {
      fetchCalls.push({ req, opts });
      return fetchImpl ? fetchImpl(req, opts) : { ok: true, type: "basic", clone() { return { ...this }; } };
    },
  });
  vm.runInContext(source, ctx, { filename: "public/sw.js" });
  return { listeners, stores, opened, added, fetchCalls };
}

describe("service worker cache policy", () => {
  it("uses a versioned cache name and never intercepts /api/* endpoints", async () => {
    assert.match(source, /const CACHE_NAME = "pi-webui-v\d+"/);
    const sw = loadSw();
    const apiPaths = [
      "/api/upload",
      "/api/file?path=/tmp/a&mode=download",
      "/api/sessions/search?q=test",
      "/api/session/export?file=/tmp/s.jsonl",
      "/api/session/branch",
      "/api/events?key=k1",
    ];
    for (const p of apiPaths) {
      let intercepted = false;
      sw.listeners.get("fetch")({
        request: { method: "GET", mode: "cors", url: "http://127.0.0.1:30142" + p },
        respondWith() { intercepted = true; },
      });
      assert.equal(intercepted, false, `SW must not intercept ${p}`);
    }
    assert.equal(sw.fetchCalls.length, 0);
  });

  it("only pre-caches the shell (including task-status.js), normalizes navigate cache key to /index.html, and cleans stale caches", async () => {
    const sw = loadSw();
    let installWait;
    sw.listeners.get("install")({ waitUntil(p) { installWait = p; } });
    await installWait;
    assert.ok(sw.added.includes("/js/task-status.js"), "must pre-cache /js/task-status.js");
    assert.equal(sw.added.some((u) => u.includes("/api/")), false, "must never pre-cache /api/*");

    // Navigate requests use no-cache and normalize cache key to /index.html (not query string URLs)
    let navResp;
    sw.listeners.get("fetch")({
      request: { method: "GET", mode: "navigate", url: "http://127.0.0.1:30142/?session=abc&t=123" },
      respondWith(p) { navResp = p; },
    });
    assert.ok(navResp, "navigate request should be handled");
    await navResp;
    assert.equal(sw.fetchCalls[0].opts.cache, "no-cache");
    const activeCache = sw.stores.get(sw.opened[0]);
    assert.ok(activeCache.has("/index.html"), "navigate response cached under /index.html");
    assert.equal(activeCache.has("http://127.0.0.1:30142/?session=abc&t=123"), false, "query URL must not bloat cache");

    // Stale caches are deleted on activate
    sw.stores.set("pi-webui-v1", new Map());
    let actWait;
    sw.listeners.get("activate")({ waitUntil(p) { actWait = p; } });
    await actWait;
    assert.equal(sw.stores.has("pi-webui-v1"), false);
  });
});
