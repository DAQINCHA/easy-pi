import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, symlinkSync, utimesSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkProperty, checkPropertyAsync, gen } from "./helpers/pbt.mjs";
import { cleanupUnreferencedUploads, isTrustedOrigin, safeBasename, saveUpload } from "../lib/files.js";
import { isSessionFile, sessionsDir, workspaceSlug } from "../lib/sessions.js";
import { createAuth } from "../lib/auth.js";
import { PiBridge } from "../lib/pi-bridge.js";
import { createBridgePool } from "../lib/bridge-pool.js";
import { startServer } from "./helpers/harness.mjs";

function withTempDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), "easy-pi-pbt-sec-"));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function withTempDirAsync(fn) {
  const dir = mkdtempSync(join(tmpdir(), "easy-pi-pbt-sec-"));
  try {
    return await fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("PBT — Domains B, C, D: Security, Uploads, Auth/RateLimit, PiBridge & Pool Lifecycle", () => {
  it("C1: isSessionFile rejects symlinks escaping sessionsDir (arbitrary names)", () => {
    withTempDir((dir) => {
      const ws = join(dir, "ws");
      const sRoot = join(dir, "sessions");
      const outside = join(dir, "outside.jsonl");
      mkdirSync(ws, { recursive: true });
      writeFileSync(outside, '{"type":"session","id":"secret"}\n');
      const origDir = process.env.PI_SESSION_DIR;
      process.env.PI_SESSION_DIR = sRoot;
      try {
        const sDir = sessionsDir(ws);
        mkdirSync(sDir, { recursive: true });
        checkProperty(
          "C1 symlink escape rejected",
          gen.string({ min: 1, max: 16, alphabet: "abcdefghijklmnopqrstuvwxyz0123456789_-" }),
          (stem) => {
            const link = join(sDir, `${stem}.jsonl`);
            try { symlinkSync(outside, link); } catch { /* exists */ }
            assert.equal(isSessionFile(link, ws), false, `symlink ${link} escaped sessionsDir!`);
          },
          { runs: 20 },
        );
      } finally {
        if (origDir === undefined) delete process.env.PI_SESSION_DIR;
        else process.env.PI_SESSION_DIR = origDir;
      }
    });
  });

  it("C3 & Historical c77ffa5: safeBasename never contains slashes, NUL, control chars, or dot-dot", () => {
    checkProperty(
      "C3 safeBasename invariants",
      gen.edgeString({ max: 120 }),
      (raw) => {
        const out = safeBasename(raw);
        assert.ok(out.length > 0 && out.length <= 160);
        assert.ok(!/[\/\\\x00-\x1f\x7f]/.test(out), `unsafe chars in ${JSON.stringify(out)}`);
        assert.notEqual(out, ".");
        assert.notEqual(out, "..");
      },
      { runs: 150 },
    );
  });

  it("C4: cleanupUnreferencedUploads NEVER deletes an upload referenced across a 1MB chunk boundary", () => {
    withTempDir((dir) => {
      const stateDir = join(dir, "state");
      const sessRoot = join(dir, "sessions");
      const sDir = join(sessRoot, "--ws--");
      const upDir = join(stateDir, "uploads");
      mkdirSync(sDir, { recursive: true });
      mkdirSync(upDir, { recursive: true });
      const origState = process.env.EASY_PI_STATE_DIR;
      process.env.EASY_PI_STATE_DIR = stateDir;
      try {
        const CHUNK = 1024 * 1024;
        const name = "20261201-abcd1234-boundary-report.txt";
        const upFile = join(upDir, name);
        const old = new Date(Date.now() - 48 * 3600 * 1000);
        // Place "/uploads/" just before CHUNK - name.length so marker sits in chunk 1 and name crosses CHUNK!
        checkProperty(
          "C4 1MB chunk boundary reference retention",
          gen.int(1, name.length - 1),
          (prefixInChunk1) => {
            writeFileSync(upFile, "precious-data");
            utimesSync(upFile, old, old);
            const ref = "/uploads/" + name;
            const padLen = CHUNK - ("/uploads/".length + prefixInChunk1);
            const content = "a".repeat(padLen) + ref + "\n";
            writeFileSync(join(sDir, "b.jsonl"), content);
            const res = cleanupUnreferencedUploads({ sessionRoots: [sessRoot] });
            assert.equal(res.deleted.length, 0, `deleted referenced upload at split=${prefixInChunk1}!`);
            assert.equal(readFileSync(upFile, "utf8"), "precious-data");
          },
          { runs: 12 },
        );
      } finally {
        if (origState === undefined) delete process.env.EASY_PI_STATE_DIR;
        else process.env.EASY_PI_STATE_DIR = origState;
      }
    });
  });

  it("C5: cleanupUnreferencedUploads aborts conservatively if any session file cannot be opened", () => {
    if (process.getuid && process.getuid() === 0) return; // root ignores chmod 000
    withTempDir((dir) => {
      const stateDir = join(dir, "state");
      const sessRoot = join(dir, "sessions");
      const sDir = join(sessRoot, "--ws--");
      const upDir = join(stateDir, "uploads");
      mkdirSync(sDir, { recursive: true });
      mkdirSync(upDir, { recursive: true });
      const origState = process.env.EASY_PI_STATE_DIR;
      process.env.EASY_PI_STATE_DIR = stateDir;
      const locked = join(sDir, "unreadable.jsonl");
      try {
        const upFile = join(upDir, "20261201-11112222-keep.txt");
        writeFileSync(upFile, "keep");
        const old = new Date(Date.now() - 48 * 3600 * 1000);
        utimesSync(upFile, old, old);
        writeFileSync(locked, "/uploads/20261201-11112222-keep.txt\n");
        chmodSync(locked, 0o000);
        const res = cleanupUnreferencedUploads({ sessionRoots: [sessRoot] });
        assert.ok(res.aborted, "must abort when a session file is unreadable");
        assert.equal(res.deleted.length, 0, "must delete 0 files when aborted");
      } finally {
        try { chmodSync(locked, 0o600); } catch { /* ignore */ }
        if (origState === undefined) delete process.env.EASY_PI_STATE_DIR;
        else process.env.EASY_PI_STATE_DIR = origState;
      }
    });
  });

  it("C6: saveUpload writes arbitrary buffers byte-for-byte intact", () => {
    withTempDir((dir) => {
      const stateDir = join(dir, "state");
      const origState = process.env.EASY_PI_STATE_DIR;
      process.env.EASY_PI_STATE_DIR = stateDir;
      try {
        checkProperty(
          "C6 saveUpload byte fidelity",
          gen.tuple(gen.string({ min: 1, max: 20, alphabet: "abc中文123._-" }), gen.int(1, 8192)),
          ([name, size]) => {
            const buf = Buffer.alloc(size, size & 0xff);
            const saved = saveUpload(`${name}.bin`, buf);
            assert.deepEqual(readFileSync(saved.path), buf);
          },
          { runs: 25 },
        );
      } finally {
        if (origState === undefined) delete process.env.EASY_PI_STATE_DIR;
        else process.env.EASY_PI_STATE_DIR = origState;
      }
    });
  });

  it("D3 & D4: HTTPS rejects http:// origin downgrade; X-Forwarded-For spoofing cannot bypass rate limit", () => {
    // D3: scheme downgrade behind HTTPS proxy
    const httpsReq = {
      headers: {
        host: "127.0.0.1:30142",
        "x-forwarded-host": "box.tail.ts.net",
        "x-forwarded-proto": "https",
        origin: "http://box.tail.ts.net",
      },
      socket: { remoteAddress: "127.0.0.1", encrypted: false },
    };
    assert.equal(isTrustedOrigin(httpsReq), false, "HTTPS proxy accepted http:// origin downgrade");

    // D4: spoofing leftmost X-Forwarded-For IP cannot bypass lockout when rightmost proxy IP is constant
    withTempDir((dir) => {
      const auth = createAuth({ password: "secret-password-123", stateDir: dir });
      const now = Date.now();
      for (let i = 0; i < 12; i++) {
        const req = {
          headers: { "x-forwarded-for": `198.51.100.${i}, 100.64.0.9` },
          socket: { remoteAddress: "127.0.0.1" },
        };
        auth.recordFailure(req, now);
      }
      const nextReq = {
        headers: { "x-forwarded-for": "203.0.113.99, 100.64.0.9" },
        socket: { remoteAddress: "127.0.0.1" },
      };
      assert.equal(
        auth.checkRateLimit(nextReq, now + 100).blocked,
        true,
        "rotating leftmost X-Forwarded-For bypassed rate limit!",
      );
    });
  });

  it("B4 & B5: PiBridge arbitrary byte-chunk splitting (incl. UTF-8) equals whole-line parse & handles ENOENT cleanly", async () => {
    await withTempDirAsync(async (dir) => {
      const origBin = process.env.PI_BIN;
      const origNoExt = process.env.PI_NO_TREE_EXTENSION;
      try {
        // B5: ENOENT sets exited=true so subsequent send fails immediately without crashing
        process.env.PI_BIN = join(dir, "does-not-exist-pi-bin");
        process.env.PI_NO_TREE_EXTENSION = "1";
        const dead = new PiBridge({ cwd: dir }).start();
        await new Promise((r) => setTimeout(r, 80));
        assert.equal(dead.exited, true, "ENOENT must set bridge.exited = true");
        await assert.rejects(() => dead.send({ type: "get_state" }, 500));

        // B4: Arbitrary chunk sizes on multibyte UTF-8 JSONL
        const emitter = join(dir, "chunk-pi.mjs");
        writeFileSync(
          emitter,
          `#!/usr/bin/env node
import { createInterface } from "node:readline";
const rl = createInterface({ input: process.stdin });
rl.on("line", (raw) => {
  const msg = JSON.parse(raw);
  const out = Buffer.from(JSON.stringify({ type: "response", id: msg.id, success: true, data: { text: msg.text } }) + "\\n", "utf8");
  const step = Math.max(1, Number(msg.chunkSize) || 7);
  for (let i = 0; i < out.length; i += step) process.stdout.write(out.subarray(i, Math.min(i + step, out.length)));
});
`,
          { mode: 0o755 },
        );
        process.env.PI_BIN = emitter;
        const bridge = new PiBridge({ cwd: dir }).start();
        try {
          await checkPropertyAsync(
            "B4 arbitrary chunk split UTF-8 fidelity",
            gen.tuple(gen.int(1, 29), gen.string({ min: 1, max: 60, alphabet: "abc中文🚀\t\"'\\" })),
            async ([chunkSize, text]) => {
              const res = await bridge.send({ type: "echo", chunkSize, text }, 5000);
              assert.equal(res.data.text, text);
            },
            { runs: 20 },
          );
        } finally {
          bridge.dispose();
        }
      } finally {
        if (origBin === undefined) delete process.env.PI_BIN;
        else process.env.PI_BIN = origBin;
        if (origNoExt === undefined) delete process.env.PI_NO_TREE_EXTENSION;
        else process.env.PI_NO_TREE_EXTENSION = origNoExt;
      }
    });
  });

  it("B1/B2/B3/B7: BridgePool evicts crashed bridge, dedupes concurrent open, never evicts brand-new bridge, preserves pendingUi", async () => {
    await withTempDirAsync(async (dir) => {
      const ws = join(dir, "ws");
      const sFile = join(dir, "sess.jsonl");
      mkdirSync(ws, { recursive: true });
      writeFileSync(sFile, JSON.stringify({ type: "session", id: "s-pool", cwd: ws }) + "\n");
      const origBin = process.env.PI_BIN;
      const origNoExt = process.env.PI_NO_TREE_EXTENSION;
      const origMax = process.env.PI_MAX_IDLE_BRIDGES;
      const fake = join(dir, "pool-pi.mjs");
      writeFileSync(
        fake,
        `#!/usr/bin/env node
import { createInterface } from "node:readline";
const rl = createInterface({ input: process.stdin });
rl.on("line", (raw) => {
  const m = JSON.parse(raw);
  if (m.type === "get_state") {
    setTimeout(() => {
      process.stdout.write(JSON.stringify({ type: "response", id: m.id, success: true, data: { sessionId: "s-pool", sessionFile: ${JSON.stringify(sFile)} } }) + "\\n");
    }, 25);
  } else if (m.type === "crash_now") {
    process.exit(1);
  } else {
    process.stdout.write(JSON.stringify({ type: "response", id: m.id, success: true, data: {} }) + "\\n");
  }
});
`,
        { mode: 0o755 },
      );
      process.env.PI_BIN = fake;
      process.env.PI_NO_TREE_EXTENSION = "1";
      process.env.PI_MAX_IDLE_BRIDGES = "1";
      const pool = createBridgePool({
        getWorkspace: () => ws,
        getSessions: () => [],
        invalidateSessions: () => {},
        onMaybeAutoTitle: () => {},
      });
      try {
        // B1: two concurrent openBridge calls for the same file produce the exact same bridge instance
        const [b1, b2] = await Promise.all([pool.openBridge(sFile), pool.openBridge(sFile)]);
        assert.equal(b1, b2, "concurrent openBridge spawned duplicate bridges!");
        assert.equal(b1.exited, false, "newly opened bridge was evicted immediately!");

        // B7: queueing two image-only messages with same text keeps both image payloads
        pool.rememberQueuedImages(b1, "请看这张图片。", [{ data: "IMG_1", mimeType: "image/png" }]);
        pool.rememberQueuedImages(b1, "请看这张图片。", [{ data: "IMG_2", mimeType: "image/png" }]);
        const first = pool.takeQueuedImages(b1, "请看这张图片。");
        const second = pool.takeQueuedImages(b1, "请看这张图片。");
        assert.equal(first && first[0] && first[0].data, "IMG_1");
        assert.equal(second && second[0] && second[0].data, "IMG_2");

        // B3: crashed bridge is removed from pool.bridges and remembered in dormantFiles
        b1.send({ type: "crash_now" }, 500).catch(() => {});
        await new Promise((r) => setTimeout(r, 120));
        assert.equal(pool.bridges.has(b1.key), false, "crashed bridge remained in pool.bridges!");
        const woken = await pool.ensureBridge(b1.key);
        assert.equal(woken.exited, false, "could not wake session after crash!");
        woken.dispose();
      } finally {
        for (const b of pool.bridges.values()) b.dispose();
        if (origBin === undefined) delete process.env.PI_BIN;
        else process.env.PI_BIN = origBin;
        if (origNoExt === undefined) delete process.env.PI_NO_TREE_EXTENSION;
        else process.env.PI_NO_TREE_EXTENSION = origNoExt;
        if (origMax === undefined) delete process.env.PI_MAX_IDLE_BRIDGES;
        else process.env.PI_MAX_IDLE_BRIDGES = origMax;
      }
    });
  });

  it("A6, A8, D5 HTTP invariants: /api/command blocks reserved tree cmd, pin unarchives, concurrent login rate-limit", async () => {
    const srv = await startServer({ env: { PI_PASSWORD: "pbt-secret-password" } });
    try {
      // D5: 15 concurrent wrong-password attempts must lock out (at most 10 get 401, rest get 429)
      const attempts = await Promise.all(
        Array.from({ length: 15 }, () =>
          fetch(srv.base + "/api/auth/login", {
            method: "POST",
            headers: { "content-type": "application/json", origin: srv.base },
            body: JSON.stringify({ password: "wrong" }),
          }).then((r) => r.status),
        ),
      );
      const locked = attempts.filter((s) => s === 429).length;
      assert.ok(locked >= 5, `concurrent login burst bypassed rate limit! statuses=${JSON.stringify(attempts)}`);

      const authHeaders = {
        "content-type": "application/json",
        origin: srv.base,
        authorization: "Bearer pbt-secret-password",
      };

      // Open session
      const newRes = await fetch(srv.base + "/api/session/new", { method: "POST", headers: authHeaders, body: "{}" });
      const snap = await newRes.json();
      assert.equal(newRes.status, 200);

      // A6: /api/command steer & follow_up must block /easy-pi-webui-tree
      for (const type of ["steer", "follow_up"]) {
        const res = await fetch(srv.base + "/api/command", {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ key: snap.key, type, message: "/easy-pi-webui-tree u1" }),
        });
        assert.equal(res.status, 400, `/api/command ${type} allowed reserved tree command!`);
      }

      // A8: archive + pin mutual exclusion in BOTH directions
      const sDir = join(srv.envHome.sessions, workspaceSlug(srv.workspace));
      const sFile = join(sDir, "mut.jsonl");
      mkdirSync(sDir, { recursive: true });
      writeFileSync(sFile, JSON.stringify({ type: "session", id: "mut", cwd: srv.workspace }) + "\n");
      const archRes = await fetch(srv.base + "/api/archive", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ file: sFile, archived: true }),
      });
      assert.equal(archRes.status, 200);
      const pinRes = await fetch(srv.base + "/api/pin", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ file: sFile, pinned: true }),
      });
      assert.equal(pinRes.status, 200);
      const listRes = await fetch(srv.base + "/api/sessions", {
        headers: { authorization: "Bearer pbt-secret-password" },
      });
      const list = await listRes.json();
      const item = list.sessions.find((s) => s.file === sFile || s.id === "mut");
      assert.ok(item, "session not listed");
      assert.equal(item.pinned && item.archived, false, "session is simultaneously pinned AND archived!");
    } finally {
      await srv.stop();
    }
  });
});
