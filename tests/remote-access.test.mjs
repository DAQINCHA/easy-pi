import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, it } from "node:test";
import { isTrustedOrigin } from "../lib/files.js";
import { listDirectories } from "../lib/config.js";
import { startServer } from "./helpers/harness.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

function cookiePair(setCookieHeader) {
  return String(setCookieHeader || "").split(";")[0].trim();
}

describe("reverse-proxy origin trust (Tailscale Serve / LAN)", () => {
  it("accepts same-host direct requests and loopback X-Forwarded-Host, rejects spoofing", () => {
    assert.equal(
      isTrustedOrigin({
        headers: { host: "192.168.1.10:30142", origin: "http://192.168.1.10:30142" },
        socket: { remoteAddress: "192.168.1.25" },
      }),
      true,
    );

    // Loopback reverse proxy (e.g. tailscale serve -> http://127.0.0.1:30142)
    assert.equal(
      isTrustedOrigin({
        headers: {
          host: "127.0.0.1:30142",
          origin: "https://ubuntu-box.tailnet.ts.net",
          "x-forwarded-host": "ubuntu-box.tailnet.ts.net",
        },
        socket: { remoteAddress: "127.0.0.1" },
      }),
      true,
    );

    assert.equal(
      isTrustedOrigin({
        headers: {
          host: "127.0.0.1:30142",
          origin: "https://ubuntu-box.tailnet.ts.net",
          "x-forwarded-host": "ubuntu-box.tailnet.ts.net",
        },
        socket: { remoteAddress: "::1" },
      }),
      true,
    );

    // Non-loopback client spoofing X-Forwarded-Host must be rejected
    assert.equal(
      isTrustedOrigin({
        headers: {
          host: "192.168.1.10:30142",
          origin: "https://evil.example",
          "x-forwarded-host": "evil.example",
        },
        socket: { remoteAddress: "192.168.1.99" },
      }),
      false,
    );

    // Mismatched Origin even over loopback proxy must be rejected
    assert.equal(
      isTrustedOrigin({
        headers: {
          host: "127.0.0.1:30142",
          origin: "https://evil.example",
          "x-forwarded-host": "ubuntu-box.tailnet.ts.net",
        },
        socket: { remoteAddress: "127.0.0.1" },
      }),
      false,
    );
  });

  it("supports explicit PI_TRUSTED_ORIGINS entries", () => {
    const prev = process.env.PI_TRUSTED_ORIGINS;
    process.env.PI_TRUSTED_ORIGINS = "https://custom.tailnet.ts.net, lan.box:8443";
    try {
      assert.equal(
        isTrustedOrigin({
          headers: { host: "127.0.0.1:30142", origin: "https://custom.tailnet.ts.net" },
          socket: { remoteAddress: "10.0.0.5" },
        }),
        true,
      );
      assert.equal(
        isTrustedOrigin({
          headers: { host: "127.0.0.1:30142", origin: "http://lan.box:8443" },
          socket: { remoteAddress: "10.0.0.5" },
        }),
        true,
      );
      assert.equal(
        isTrustedOrigin({
          headers: { host: "127.0.0.1:30142", origin: "http://custom.tailnet.ts.net" },
          socket: { remoteAddress: "10.0.0.5" },
        }),
        false,
      );
    } finally {
      if (prev === undefined) delete process.env.PI_TRUSTED_ORIGINS;
      else process.env.PI_TRUSTED_ORIGINS = prev;
    }
  });
});

describe("server directory browser", () => {
  it("lists subdirectories, symlinked dirs, and filters hidden dirs by default", () => {
    const root = mkdtempSync(join(tmpdir(), "epw-dirlist-"));
    try {
      const target = join(root, "linked-target");
      mkdirSync(join(root, "alpha"));
      mkdirSync(join(root, "Beta"));
      mkdirSync(join(root, ".secret-dir"));
      mkdirSync(target);
      writeFileSync(join(root, "plain.txt"), "hello");
      symlinkSync(target, join(root, "sym-dir"));
      symlinkSync(join(root, "plain.txt"), join(root, "sym-file"));

      const normal = listDirectories(root);
      assert.equal(normal.error, undefined);
      assert.equal(normal.path, realpathSync(root));
      assert.equal(normal.hiddenCount, 1);
      assert.deepEqual(
        normal.entries.map((item) => item.name),
        ["alpha", "Beta", "linked-target", "sym-dir"],
      );

      const withHidden = listDirectories(root, { includeHidden: true });
      assert.equal(withHidden.entries.some((item) => item.name === ".secret-dir" && item.hidden === true), true);

      const bad = listDirectories(join(root, "plain.txt"));
      assert.match(bad.error || "", /不是目录/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("optional password auth and remote HTTP endpoints", () => {
  let server;
  const PASSWORD = "test-remote-secret-99";

  before(async () => {
    server = await startServer({
      env: { PI_PASSWORD: PASSWORD },
    });
  });

  after(async () => {
    if (server) await server.stop();
  });

  it("blocks API access without login while keeping static shell and auth status accessible", async () => {
    const html = await fetch(server.base + "/");
    assert.equal(html.status, 200);

    const status = await fetch(server.base + "/api/auth/status").then((r) => r.json());
    assert.deepEqual(status, { enabled: true, authenticated: false });

    for (const path of ["/api/bootstrap", "/api/sessions", "/api/workspace/list", "/api/events?key=x"]) {
      const res = await fetch(server.base + path);
      assert.equal(res.status, 401, "expected 401 for " + path);
      const body = await res.json();
      assert.equal(body.code, "auth_required");
    }
  });

  it("issues HttpOnly cookie on login, honors Secure behind HTTPS proxy, and supports logout", async () => {
    const bad = await fetch(server.base + "/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: "wrong" }),
    });
    assert.equal(bad.status, 401);

    // Plain LAN HTTP login: HttpOnly cookie without Secure
    const loginHttp = await fetch(server.base + "/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: PASSWORD }),
    });
    assert.equal(loginHttp.status, 200);
    const setCookieHttp = loginHttp.headers.get("set-cookie") || "";
    assert.match(setCookieHttp, /easy_pi_auth=/);
    assert.match(setCookieHttp, /HttpOnly/i);
    assert.doesNotMatch(setCookieHttp, /;\s*Secure/i);

    const cookie = cookiePair(setCookieHttp);
    const bootstrapRes = await fetch(server.base + "/api/bootstrap", {
      headers: { cookie },
    });
    assert.equal(bootstrapRes.status, 200);
    const bootstrap = await bootstrapRes.json();
    assert.equal(bootstrap.authEnabled, true);
    assert.equal(typeof bootstrap.canNativePick, "boolean");

    // Directory browser endpoint works with cookie
    const subDir = join(server.workspace, "child-folder");
    mkdirSync(subDir, { recursive: true });
    const listRes = await fetch(
      server.base + "/api/workspace/list?path=" + encodeURIComponent(server.workspace),
      { headers: { cookie } },
    );
    assert.equal(listRes.status, 200);
    const listed = await listRes.json();
    assert.equal(listed.entries.some((entry) => entry.name === "child-folder"), true);

    // Simulated tailscale serve HTTPS reverse proxy: Origin matches X-Forwarded-Host
    const proxyLogin = await fetch(server.base + "/api/auth/login", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "https://ubuntu-box.tailnet.ts.net",
        "x-forwarded-host": "ubuntu-box.tailnet.ts.net",
        "x-forwarded-proto": "https",
      },
      body: JSON.stringify({ password: PASSWORD }),
    });
    assert.equal(proxyLogin.status, 200);
    const setCookieHttps = proxyLogin.headers.get("set-cookie") || "";
    assert.match(setCookieHttps, /;\s*Secure/i);

    const proxySwitch = await fetch(server.base + "/api/workspace", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie: cookiePair(setCookieHttps),
        origin: "https://ubuntu-box.tailnet.ts.net",
        "x-forwarded-host": "ubuntu-box.tailnet.ts.net",
      },
      body: JSON.stringify({ path: subDir }),
    });
    assert.equal(proxySwitch.status, 200);

    // Restore original workspace
    const restore = await fetch(server.base + "/api/workspace", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ path: server.workspace }),
    });
    assert.equal(restore.status, 200);

    // Bearer header works for CLI / scripts
    const bearerRes = await fetch(server.base + "/api/auth/status", {
      headers: { authorization: "Bearer " + PASSWORD },
    });
    assert.deepEqual(await bearerRes.json(), { enabled: true, authenticated: true });

    // Logout clears cookie
    const logoutRes = await fetch(server.base + "/api/auth/logout", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({}),
    });
    assert.equal(logoutRes.status, 200);
    assert.match(logoutRes.headers.get("set-cookie") || "", /Max-Age=0/i);
  });

  it("rate-limits repeated wrong passwords per client IP", async () => {
    const fakeIp = "203.0.113.42";
    for (let i = 0; i < 10; i += 1) {
      const res = await fetch(server.base + "/api/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json", "x-forwarded-for": fakeIp },
        body: JSON.stringify({ password: "bad-" + i }),
      });
      assert.equal(res.status, 401);
    }
    const blocked = await fetch(server.base + "/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": fakeIp },
      body: JSON.stringify({ password: PASSWORD }),
    });
    assert.equal(blocked.status, 429);
  });
});

describe("frontend remote UX helpers and CSS integrity", () => {
  it("provides plain-HTTP clipboard fallback, directory browser, auth modal, and balanced CSS braces", () => {
    const js = readFileSync(join(ROOT, "public/js/app.js"), "utf8");
    const css = readFileSync(join(ROOT, "public/styles.css"), "utf8");

    assert.match(js, /async function copyText\(/);
    assert.match(js, /document\.execCommand\("copy"\)/);
    assert.match(js, /function openWorkspaceBrowser\(/);
    assert.match(js, /function openAuthModal\(/);
    assert.match(js, /\/api\/workspace\/list/);
    assert.match(js, /\/api\/auth\/login/);

    const opens = (css.match(/\{/g) || []).length;
    const closes = (css.match(/\}/g) || []).length;
    assert.equal(opens, closes, "styles.css braces must stay balanced");
  });
});
