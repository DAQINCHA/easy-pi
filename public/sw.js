/* easy-pi-webui Service Worker：外壳 network-first，/api/* 永不拦截不缓存。 */
const CACHE_NAME = "pi-webui-v68";
const SHELL_ASSETS = [
  "/", "/index.html", "/styles.css?v=65", "/js/app.js?v=68", "/js/markdown.js", "/js/task-status.js",
  "/logo.svg", "/icons/mark.svg", "/icons/icon-192.png", "/icons/icon-512.png",
  "/icons/icon-512-maskable.png", "/icons/apple-touch-icon-180.png", "/manifest.webmanifest",
];
const SHELL_EXACT = new Set(["/styles.css", "/logo.svg", "/manifest.webmanifest"]);

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    await Promise.all(SHELL_ASSETS.map((url) => cache.add(new Request(url, { cache: "reload" })).catch(() => {})));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

const isShellAsset = (p) => SHELL_EXACT.has(p) || p.startsWith("/icons/") || (p.startsWith("/js/") && p.endsWith(".js"));

async function networkFirst(request, fallbackUrl) {
  const cache = await caches.open(CACHE_NAME);
  const key = fallbackUrl || request;
  try {
    const res = await fetch(request, { cache: "no-cache" });
    if (res && res.ok && res.type === "basic") cache.put(key, res.clone()).catch(() => {});
    return res;
  } catch (err) {
    const hit = await cache.match(key);
    if (hit) return hit;
    throw err;
  }
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  let url;
  try { url = new URL(req.url); } catch { return; }
  if (url.origin !== self.location.origin || url.pathname.startsWith("/api/")) return;
  if (req.mode === "navigate") return void event.respondWith(networkFirst(req, "/index.html"));
  if (isShellAsset(url.pathname)) event.respondWith(networkFirst(req));
});

self.addEventListener("notificationclick", (event) => {
  const target = event.notification.data;
  event.notification.close();
  event.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const existing = wins.find((client) => {
      const url = new URL(client.url);
      return url.origin === self.location.origin && ["/", "/index.html"].includes(url.pathname);
    });
    const client = existing || await self.clients.openWindow("/");
    if (target?.sessionId) client?.postMessage({ type: "visit-task", target });
    if (existing) await existing.focus().catch(() => {});
  })());
});
