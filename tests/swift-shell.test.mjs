import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SWIFT_DIR = join(ROOT, "shells/swift");
const SOURCES_DIR = join(SWIFT_DIR, "Sources");

function readSwift(name) {
  return readFileSync(join(SOURCES_DIR, name), "utf8");
}

function stripSwiftStringsAndComments(source) {
  // Remove multi-line strings, single-line strings, block comments, and line comments
  // so delimiter balance checks do not get confused by JS/CSS templates inside Swift.
  let out = "";
  let i = 0;
  while (i < source.length) {
    if (source.startsWith("/*", i)) {
      const end = source.indexOf("*/", i + 2);
      if (end === -1) break;
      i = end + 2;
      continue;
    }
    if (source.startsWith("//", i)) {
      const end = source.indexOf("\n", i + 2);
      if (end === -1) break;
      i = end + 1;
      continue;
    }
    if (source.startsWith('"""', i)) {
      const end = source.indexOf('"""', i + 3);
      if (end === -1) break;
      i = end + 3;
      continue;
    }
    if (source[i] === '"') {
      i += 1;
      while (i < source.length) {
        if (source[i] === "\\" && i + 1 < source.length) {
          i += 2;
          continue;
        }
        if (source[i] === '"') {
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    out += source[i];
    i += 1;
  }
  return out;
}

describe("macOS Swift multi-host shell", () => {
  it("keeps balanced braces and parens across every Swift source file", () => {
    const files = readdirSync(SOURCES_DIR).filter((name) => name.endsWith(".swift"));
    assert.ok(files.includes("HostStore.swift"));
    for (const file of files) {
      const stripped = stripSwiftStringsAndComments(readSwift(file));
      const openCurly = (stripped.match(/\{/g) || []).length;
      const closeCurly = (stripped.match(/\}/g) || []).length;
      const openParen = (stripped.match(/\(/g) || []).length;
      const closeParen = (stripped.match(/\)/g) || []).length;
      assert.equal(openCurly, closeCurly, file + " curly braces mismatch");
      assert.equal(openParen, closeParen, file + " parens mismatch");
    }
  });

  it("decouples remote host startup from local ServerLocator and supports multi-window switching", () => {
    const appDelegate = readSwift("AppDelegate.swift");
    const hostStore = readSwift("HostStore.swift");
    const windowCtrl = readSwift("ShellWindowController.swift");
    const notify = readSwift("NotificationBridge.swift");
    const plist = readFileSync(join(SWIFT_DIR, "Info.plist"), "utf8");

    assert.match(hostStore, /static func normalizeURL\(/);
    assert.match(hostStore, /\.ts\.net/);
    assert.match(hostStore, /func addRemote\(/);
    assert.match(hostStore, /func updateRemote\(/);
    assert.match(hostStore, /func removeRemote\(/);

    assert.match(appDelegate, /PI_REMOTE_URL/);
    assert.match(appDelegate, /ensureLocalServer/);
    assert.match(appDelegate, /添加远程设备…/);
    assert.match(appDelegate, /在新窗口打开/);
    assert.match(appDelegate, /编辑 \/ 删除远程设备/);

    assert.match(windowCtrl, /easyPiHostSwitch/);
    assert.match(windowCtrl, /shellHosts/);
    assert.match(windowCtrl, /切换设备…/);
    assert.match(windowCtrl, /removeAllScriptMessageHandlers/);

    assert.match(notify, /func register\(/);
    assert.match(notify, /func unregister\(/);
    assert.match(notify, /windowId/);

    assert.match(plist, /<key>NSAllowsLocalNetworking<\/key>\s*<true\/>/);
    assert.match(plist, /<key>NSAllowsArbitraryLoadsInWebContent<\/key>\s*<true\/>/);
  });
});
