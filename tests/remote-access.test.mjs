import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, it } from "node:test";
import { isTrustedOrigin } from "../lib/files.js";
import { listDirectories } from "../lib/config.js";
import { createGuestRuntimeAuth } from "../lib/guest-access.js";
import { createGuestService } from "../lib/guest-service.js";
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

  it("issues an expiring HttpOnly cookie on login and honors Secure behind an HTTPS proxy", async () => {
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
    assert.match(setCookieHttp, /Max-Age=[1-9]\d*/i);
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

describe("guest password management and cross-process live reload", () => {
  let sharedDir, allowFile, ownerServer, guestServer;
  const OWNER_PASS = "owner-secret-11";
  const INITIAL_GUEST_PASS = "initial-guest-22";
  const NEW_GUEST_PASS = "rotated-guest-33";

  before(async () => {
    sharedDir = mkdtempSync(join(tmpdir(), "epw-guest-access-"));
    allowFile = join(sharedDir, "workspaces.json");
    writeFileSync(allowFile, JSON.stringify({ version: 1, workspaces: [sharedDir] }) + "\n");
    ownerServer = await startServer({
      env: { PI_PASSWORD: OWNER_PASS, PI_GUEST_WORKSPACES_FILE: allowFile, PI_GUEST_PORT: "30143", INVOCATION_ID: "" },
    });
    guestServer = await startServer({
      workspace: sharedDir,
      env: {
        PI_PASSWORD: INITIAL_GUEST_PASS,
        PI_ALLOWED_WORKSPACES_FILE: allowFile,
        PI_AUTH_COOKIE_NAME: "easy_pi_auth_guest",
      },
    });
  });

  after(async () => {
    if (guestServer) await guestServer.stop();
    if (ownerServer) await ownerServer.stop();
    if (sharedDir) rmSync(sharedDir, { recursive: true, force: true });
  });

  it("controls only the paired team unit, checks its login endpoint and rejects overlapping operations", async () => {
    let unit = "inactive", ownerPid = process.pid, paused = false;
    const commands = [];
    const run = async (program, args) => {
      assert.equal(program, "systemctl");
      assert.equal(args[0], "--user");
      if (args[1] === "show") {
        assert.deepEqual(args.slice(2, 4), ["easy-pi.service", "easy-pi-guest.service"]);
        return { stdout: `Id=easy-pi.service\nMainPID=${ownerPid}\nWorkingDirectory=${ROOT}\n\n` +
          `Id=easy-pi-guest.service\nLoadState=loaded\nActiveState=${unit}\nWorkingDirectory=${ROOT}\n` };
      }
      assert.deepEqual(args.slice(2), ["easy-pi-guest.service"]);
      commands.push(args[1]);
      unit = args[1] === "start" ? "active" : "inactive";
    };
    const options = { run, port: guestServer.port, workspacesFile: allowFile, access: { status: () => ({ disabled: paused }) } };
    const service = createGuestService(options);
    assert.equal((await service.status()).state, "stopped");
    await assert.rejects(service.change("restart"), { statusCode: 400 });
    await assert.rejects(createGuestService({ ...options, workspacesFile: "" }).change("start"), /工作区/);
    paused = true;
    await assert.rejects(service.change("start"), /密码/);
    paused = false;
    ownerPid = -1;
    await assert.rejects(service.change("stop"), { statusCode: 503 });
    ownerPid = process.pid;
    assert.deepEqual(commands, []);
    const starting = service.change("start");
    assert.equal((await service.status()).state, "starting");
    await assert.rejects(service.change("stop"), { statusCode: 409 });
    assert.equal((await starting).online, true);
    assert.equal((await service.change("start")).online, true);
    paused = true;
    assert.equal((await service.change("stop")).state, "stopped");
    assert.deepEqual(commands, ["start", "stop"]);
    paused = false;
    const locked = createGuestService({ ...options, probe: async () => "locked" });
    await assert.rejects(locked.change("start"), /团队密码/);
    assert.deepEqual(commands, ["start", "stop", "start", "stop"]);
    assert.equal((await locked.status()).state, "stopped");
  });

  it("keeps managed team access closed without a saved password or a startup password", () => {
    const auth = createGuestRuntimeAuth({ requirePassword: true, fallbackAuth: { enabled: false } });
    assert.equal(auth.isDisabled(), true);
    assert.equal(auth.isAuthenticated({}), false);
    auth.close();
  });

  it("lets owner rotate and revoke guest password while guest process applies changes live", async () => {
    // Owner logs in
    const ownerLogin = await fetch(ownerServer.base + "/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: OWNER_PASS }),
    });
    assert.equal(ownerLogin.status, 200);
    const ownerCookie = cookiePair(ownerLogin.headers.get("set-cookie"));

    // Guest initially logs in with startup fallback password
    const gLogin1 = await fetch(guestServer.base + "/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: INITIAL_GUEST_PASS }),
    });
    assert.equal(gLogin1.status, 200);
    const guestCookie1 = cookiePair(gLogin1.headers.get("set-cookie"));
    assert.equal((await fetch(guestServer.base + "/api/bootstrap", { headers: { cookie: guestCookie1 } })).status, 200);

    // 旧页面发出的退出请求不能再清除主服务或团队空间的登录凭据。
    for (const [server, cookie] of [[ownerServer, ownerCookie], [guestServer, guestCookie1]]) {
      const removed = await fetch(server.base + "/api/auth/logout", {
        method: "POST", headers: { "content-type": "application/json", cookie }, body: "{}",
      });
      assert.equal(removed.status, 404);
      assert.equal(removed.headers.has("set-cookie"), false);
    }

    // Guest cannot reach owner guest-settings endpoint
    assert.equal((await fetch(guestServer.base + "/api/guest-settings", { headers: { cookie: guestCookie1 } })).status, 404);
    const toggle = { method: "POST", body: JSON.stringify({ action: "start" }) };
    const headers = { "content-type": "application/json", cookie: ownerCookie };
    assert.equal((await fetch(ownerServer.base + "/api/guest-service")).status, 401);
    assert.equal((await fetch(guestServer.base + "/api/guest-service", { headers: { cookie: guestCookie1 } })).status, 404);
    assert.equal((await fetch(guestServer.base + "/api/guest-service", {
      ...toggle, headers: { ...headers, cookie: guestCookie1 },
    })).status, 404);
    assert.equal((await fetch(ownerServer.base + "/api/guest-service", {
      ...toggle, headers: { ...headers, origin: "https://example.org" },
    })).status, 403);
    assert.equal((await fetch(ownerServer.base + "/api/guest-service", { ...toggle, headers })).status, 503);

    // Owner sees initial default status inside guest-workspaces and guest-settings
    const wsRes = await fetch(ownerServer.base + "/api/guest-workspaces", { headers: { cookie: ownerCookie } });
    assert.equal(wsRes.status, 200);
    const wsData = await wsRes.json();
    assert.equal(wsData.guestAccess?.state, "default");
    assert.equal(wsData.guestAccess?.port, 30143);

    // Rejects password identical to owner password
    const samePass = await fetch(ownerServer.base + "/api/guest-settings", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: ownerCookie },
      body: JSON.stringify({ action: "save", password: OWNER_PASS }),
    });
    assert.equal(samePass.status, 400);

    // Owner saves new guest password
    const saveRes = await fetch(ownerServer.base + "/api/guest-settings", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: ownerCookie },
      body: JSON.stringify({ action: "save", password: NEW_GUEST_PASS }),
    });
    assert.equal(saveRes.status, 200);
    const saved = await saveRes.json();
    assert.equal(saved.state, "enabled");
    assert.equal(saved.configured, true);

    // Stored file must only hold salted hash, never plaintext password
    const storedRaw = readFileSync(join(sharedDir, "guest-access.json"), "utf8");
    assert.doesNotMatch(storedRaw, new RegExp(NEW_GUEST_PASS));

    // Guest old cookie and old password immediately stop working
    assert.equal((await fetch(guestServer.base + "/api/bootstrap", { headers: { cookie: guestCookie1 } })).status, 401);
    const oldLogin = await fetch(guestServer.base + "/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: INITIAL_GUEST_PASS }),
    });
    assert.equal(oldLogin.status, 401);

    // Guest logs in with rotated password
    const gLogin2 = await fetch(guestServer.base + "/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: NEW_GUEST_PASS }),
    });
    assert.equal(gLogin2.status, 200);
    const guestCookie2 = cookiePair(gLogin2.headers.get("set-cookie"));
    assert.equal((await fetch(guestServer.base + "/api/bootstrap", { headers: { cookie: guestCookie2 } })).status, 200);

    // Owner revokes guest access
    const disableRes = await fetch(ownerServer.base + "/api/guest-settings", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: ownerCookie },
      body: JSON.stringify({ action: "disable" }),
    });
    assert.equal(disableRes.status, 200);
    assert.equal((await disableRes.json()).disabled, true);

    // Guest active cookie rejected with disabled flag, and login blocked with 403
    const revokedBoot = await fetch(guestServer.base + "/api/bootstrap", { headers: { cookie: guestCookie2 } });
    assert.equal(revokedBoot.status, 401);
    assert.equal((await revokedBoot.json()).disabled, true);
    const blockedLogin = await fetch(guestServer.base + "/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: NEW_GUEST_PASS }),
    });
    assert.equal(blockedLogin.status, 403);
  });
});
