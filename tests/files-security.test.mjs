import assert from "node:assert/strict";
import {
  existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync,
  utimesSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import {
  MAX_FILE_BYTES,
  UPLOAD_DIR_SEGMENTS,
  classifyFile,
  cleanupUnreferencedUploads,
  resolveWorkspaceFile,
  safeBasename,
  saveUpload,
} from "../lib/files.js";

// 上传目录现在由状态目录决定：每个用例指到自己的临时目录，绝不碰 ~/.easy-pi。
let stateDir;
const tempDirs = [];

function trackTemp(prefix) {
  const d = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(d);
  return d;
}

beforeEach(() => {
  stateDir = trackTemp("epw-state-");
  process.env.EASY_PI_STATE_DIR = stateDir;
});

afterEach(() => {
  delete process.env.EASY_PI_STATE_DIR;
  while (tempDirs.length) rmSync(tempDirs.pop(), { recursive: true, force: true });
});

function tempWorkspace() {
  const dir = trackTemp("epw-ws-");
  mkdirSync(join(dir, "sub"), { recursive: true });
  writeFileSync(join(dir, "hello.txt"), "你好世界");
  writeFileSync(join(dir, "sub", "note.md"), "# hi");
  return dir;
}

function tempProject() {
  const dir = trackTemp("epw-project-");
  const project = join(dir, "project");
  mkdirSync(project, { recursive: true });
  writeFileSync(join(project, "sibling.txt"), "project sibling");
  return { dir, project };
}

describe("safeBasename", () => {
  it("keeps Chinese names and strips path components", () => {
    assert.equal(safeBasename("报告.PDF"), "报告.PDF");
    assert.equal(safeBasename("../../etc/passwd"), "passwd");
    assert.equal(safeBasename("foo/bar/baz.txt"), "baz.txt");
    assert.equal(safeBasename("a\\b\\c.doc"), "c.doc");
  });
  it("neutralizes dangerous characters and empty names", () => {
    assert.equal(safeBasename('<>:"|?*.doc'), "_______.doc");
    assert.equal(safeBasename("."), "file");
    assert.equal(safeBasename(".."), "file");
    assert.equal(safeBasename(""), "file");
    assert.ok(safeBasename("a\u0000b.txt").includes("b.txt") || safeBasename("a\u0000b.txt") === "ab.txt");
  });
  it("keeps hidden file names", () => {
    assert.equal(safeBasename(".gitignore"), ".gitignore");
  });
});

describe("classifyFile", () => {
  it("labels office formats honestly and treats html/svg as text not executable preview kind image", () => {
    assert.equal(classifyFile("a.pdf").office, true);
    assert.equal(classifyFile("a.pdf").preview, "none");
    assert.match(classifyFile("a.docx").note, /不能解析/);
    assert.equal(classifyFile("x.svg").preview, "text");
    assert.equal(classifyFile("x.svg").untrusted, true);
    assert.equal(classifyFile("pic.png").preview, "image");
    assert.equal(classifyFile("notes.md").preview, "text");
  });
});

describe("resolveWorkspaceFile", () => {
  it("accepts relative and absolute paths inside the workspace", () => {
    const ws = tempWorkspace();
    const rel = resolveWorkspaceFile(ws, "hello.txt");
    assert.equal(readFileSync(rel.path, "utf8"), "你好世界");
    const abs = resolveWorkspaceFile(ws, join(ws, "sub", "note.md"));
    assert.equal(abs.relativePath.replace(/\\/g, "/"), "sub/note.md");
  });
  it("resolves relative traversal normally", () => {
    const ws = tempWorkspace();
    const name = "epw-rel-outside-" + Date.now() + ".txt";
    writeFileSync(join(tmpdir(), name), "sibling");
    assert.equal(readFileSync(resolveWorkspaceFile(ws, "../" + name).path, "utf8"), "sibling");
    assert.equal(readFileSync(resolveWorkspaceFile(ws, "sub/../hello.txt").path, "utf8"), "你好世界");
  });
  it("resolves encoded traversal once decoded", () => {
    const ws = tempWorkspace();
    const name = "epw-encoded-" + Date.now() + ".txt";
    writeFileSync(join(tmpdir(), name), "encoded");
    const decoded = decodeURIComponent("%2e%2e%2f" + encodeURIComponent(name));
    assert.equal(readFileSync(resolveWorkspaceFile(ws, decoded).path, "utf8"), "encoded");
  });
  it("follows workspace symlinks to external files", () => {
    const ws = tempWorkspace();
    const outside = join(tmpdir(), "epw-outside-" + Date.now() + ".txt");
    writeFileSync(outside, "secret");
    symlinkSync(outside, join(ws, "link.txt"));
    const got = resolveWorkspaceFile(ws, "link.txt");
    assert.equal(got.path, realpathSync(outside));
    assert.equal(readFileSync(got.path, "utf8"), "secret");
  });
  it("accepts absolute paths outside the workspace", () => {
    const ws = tempWorkspace();
    const name = "epw-abs-outside-" + Date.now() + ".txt";
    const outside = join(tmpdir(), name);
    writeFileSync(outside, "outside");
    const got = resolveWorkspaceFile(ws, outside);
    assert.equal(got.path, realpathSync(outside));
    assert.equal(got.relativePath, name);
    assert.equal(readFileSync(got.path, "utf8"), "outside");
  });
  it("rejects invalid, missing, and directory paths", () => {
    const ws = tempWorkspace();
    assert.throws(() => resolveWorkspaceFile(ws, ""), (error) => error.code === "invalid_path");
    assert.throws(() => resolveWorkspaceFile(ws, "bad\0name"), (error) => error.code === "invalid_path");
    assert.throws(() => resolveWorkspaceFile(ws, "missing.bin"), (error) => error.code === "not_found");
    assert.throws(() => resolveWorkspaceFile(ws, "sub"), (error) => error.code === "not_file");
  });
});

describe("saveUpload", () => {
  it("stores unique names under the state uploads root, not the workspace", () => {
    const ws = tempWorkspace();
    const uploads = join(realpathSync(stateDir), ...UPLOAD_DIR_SEGMENTS);
    const a = saveUpload("同名.txt", Buffer.from("one"));
    const b = saveUpload("同名.txt", Buffer.from("two"));
    assert.notEqual(a.path, b.path);
    assert.equal(readFileSync(a.path, "utf8"), "one");
    assert.equal(readFileSync(b.path, "utf8"), "two");
    assert.equal(a.name, "同名.txt");
    assert.ok(a.path.startsWith(uploads + "/"));
    assert.ok(!a.path.startsWith(realpathSync(ws) + "/"));
    assert.match(a.relativePath, /^uploads\//);
  });
  it("rejects an uploads symlink that points back at the state root", () => {
    symlinkSync(stateDir, join(stateDir, ...UPLOAD_DIR_SEGMENTS));
    assert.throws(() => saveUpload("x.txt", Buffer.from("x")), (error) => error.code === "upload_dir");
    assert.ok(!readdirSync(stateDir).includes("x.txt"));
  });
  it("rejects oversized buffers", () => {
    const huge = Buffer.alloc(MAX_FILE_BYTES + 1);
    assert.throws(() => saveUpload("big.bin", huge), (error) => error.status === 413);
  });
  it("refuses an uploads symlink that leaves the state dir", () => {
    const dir = mkdtempSync(join(tmpdir(), "epw-outside-"));
    const outside = join(dir, "outside");
    mkdirSync(outside);
    symlinkSync(outside, join(stateDir, ...UPLOAD_DIR_SEGMENTS));
    assert.throws(() => saveUpload("x.txt", Buffer.from("x")), (error) => error.code === "upload_dir");
    assert.deepEqual(readdirSync(outside), []);
    rmSync(dir, { recursive: true, force: true });
  });
});

describe("uploads read boundary", () => {
  it("reads uploads and other absolute paths by real path", () => {
    const ws = tempWorkspace();
    const { dir, project } = tempProject();
    const uploads = join(realpathSync(stateDir), ...UPLOAD_DIR_SEGMENTS);
    const saved = saveUpload("note.txt", Buffer.from("uploaded"));
    assert.ok(saved.path.startsWith(uploads + "/"));
    const got = resolveWorkspaceFile(ws, saved.path);
    assert.equal(got.path, realpathSync(saved.path));
    assert.equal(got.root, realpathSync(ws));
    assert.equal(readFileSync(got.path, "utf8"), "uploaded");

    // relative upload-looking paths still resolve from the workspace
    assert.throws(
      () => resolveWorkspaceFile(ws, saved.relativePath),
      (error) => error.code === "not_found",
    );
    // project siblings and unrelated absolute paths are readable too
    assert.equal(
      readFileSync(resolveWorkspaceFile(ws, join(project, "sibling.txt")).path, "utf8"),
      "project sibling",
    );
    const external = join(dir, "external.txt");
    writeFileSync(external, "external");
    assert.equal(readFileSync(resolveWorkspaceFile(ws, external).path, "utf8"), "external");
  });

  it("keeps ordinary workspace files and legacy workspace-local uploads working", () => {
    const ws = tempWorkspace();
    const legacyDir = join(ws, ".easy-pi-webui", "uploads");
    mkdirSync(legacyDir, { recursive: true });
    writeFileSync(join(legacyDir, "old.txt"), "legacy");

    assert.equal(resolveWorkspaceFile(ws, "hello.txt").relativePath.replace(/\\/g, "/"), "hello.txt");
    assert.equal(readFileSync(resolveWorkspaceFile(ws, ".easy-pi-webui/uploads/old.txt").path, "utf8"), "legacy");

    // an old workspace file stays readable by absolute path from another workspace
    const other = tempWorkspace();
    assert.equal(
      readFileSync(resolveWorkspaceFile(other, join(ws, ".easy-pi-webui", "uploads", "old.txt")).path, "utf8"),
      "legacy",
    );
  });

  it("follows an uploaded-file symlink outside the uploads root for reads", () => {
    const ws = tempWorkspace();
    const { dir } = tempProject();
    const uploads = join(realpathSync(stateDir), ...UPLOAD_DIR_SEGMENTS);
    saveUpload("first.txt", Buffer.from("first"));
    const outside = join(dir, "secret.txt");
    writeFileSync(outside, "secret");
    symlinkSync(outside, join(uploads, "link.txt"));
    const got = resolveWorkspaceFile(ws, join(uploads, "link.txt"));
    assert.equal(got.path, realpathSync(outside));
    assert.equal(readFileSync(got.path, "utf8"), "secret");
  });
});

describe("unreferenced upload cleanup", () => {
  const OLD = new Date("2020-01-01T00:00:00.000Z");

  function fixture() {
    const dir = mkdtempSync(join(tmpdir(), "epw-cleanup-"));
    const uploads = join(stateDir, ...UPLOAD_DIR_SEGMENTS);
    mkdirSync(uploads, { recursive: true });
    const sessionsRoot = join(dir, "sessions");
    const sessions = join(sessionsRoot, "--ws--");
    mkdirSync(sessions, { recursive: true });
    return {
      dir,
      uploads,
      sessionsRoot,
      addUpload(name, age = OLD) {
        const file = join(uploads, name);
        writeFileSync(file, "payload");
        utimesSync(file, age, age);
        return file;
      },
      addSession(name, text) {
        const file = join(sessions, name);
        writeFileSync(file, JSON.stringify({ type: "message", message: { role: "user", content: text } }) + "\n");
        return file;
      },
    };
  }

  it("deletes only old uploads that no session references", () => {
    const f = fixture();
    try {
      const kept = f.addUpload("aaa-kept.txt");
      const orphan = f.addUpload("bbb-orphan.txt");
      const fresh = f.addUpload("ccc-fresh.txt", new Date());
      f.addSession("s1.jsonl", "请读取这个文件：" + kept);

      const result = cleanupUnreferencedUploads({ sessionRoots: [f.sessionsRoot] });
      assert.deepEqual(result.deleted, ["bbb-orphan.txt"]);
      assert.equal(result.freedBytes, "payload".length);
      assert.equal(result.aborted, "");
      assert.ok(existsSync(kept), "referenced upload stays");
      assert.equal(existsSync(orphan), false, "unreferenced upload is removed");
      assert.ok(existsSync(fresh), "recent upload stays even without a reference");
    } finally {
      rmSync(f.dir, { recursive: true, force: true });
    }
  });

  it("does nothing when no session files can be read", () => {
    const f = fixture();
    try {
      const orphan = f.addUpload("bbb-orphan.txt");
      const emptyRoot = join(f.dir, "empty-sessions");
      mkdirSync(emptyRoot);
      const result = cleanupUnreferencedUploads({ sessionRoots: [emptyRoot] });
      assert.equal(result.aborted, "no_sessions");
      assert.deepEqual(result.deleted, []);
      assert.ok(existsSync(orphan));
    } finally {
      rmSync(f.dir, { recursive: true, force: true });
    }
  });

  it("keeps every file when the scan budget is exhausted", () => {
    const f = fixture();
    try {
      const orphan = f.addUpload("bbb-orphan.txt");
      f.addSession("s1.jsonl", "与上传无关的会话内容");
      const result = cleanupUnreferencedUploads({
        sessionRoots: [f.sessionsRoot],
        maxScanBytes: 1,
      });
      assert.equal(result.aborted, "scan_budget");
      assert.deepEqual(result.deleted, []);
      assert.ok(existsSync(orphan));
    } finally {
      rmSync(f.dir, { recursive: true, force: true });
    }
  });

  it("supports a dry run that reports without deleting", () => {
    const f = fixture();
    try {
      const orphan = f.addUpload("bbb-orphan.txt");
      f.addSession("s1.jsonl", "与上传无关的会话内容");
      const result = cleanupUnreferencedUploads({
        sessionRoots: [f.sessionsRoot],
        dryRun: true,
      });
      assert.deepEqual(result.deleted, ["bbb-orphan.txt"]);
      assert.ok(existsSync(orphan), "dry run never deletes");
    } finally {
      rmSync(f.dir, { recursive: true, force: true });
    }
  });
});
