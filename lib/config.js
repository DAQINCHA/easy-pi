/**
 * 本机配置与工作目录：settings.json、archived.json、pinned.json 的读写，
 * 以及命令行参数解析和工作区路径校验。
 *
 * 运行时状态统一放一个目录（默认 ~/.easy-pi，可用 EASY_PI_STATE_DIR 覆盖）：
 * 上传、归档/置顶记录、本机配置都在这儿，项目文件夹只放代码。
 */
import {
  accessSync,
  chmodSync,
  constants as fsConstants,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveStateDir } from "./state-dir.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const log = (...args) => console.log("[easy-pi-webui]", ...args);

export const STATE_DIR = resolveStateDir();
const ARCHIVE_FILE = join(STATE_DIR, "archived.json");
const PINNED_FILE = join(STATE_DIR, "pinned.json");
// 旧位置只读回落：新位置没有文件时读这些，写入永远写新位置。
const LEGACY_DATA_DIR = join(HERE, "..", "data");
const LEGACY_ARCHIVE_FILE = join(LEGACY_DATA_DIR, "archived.json");
const LEGACY_PINNED_FILE = join(LEGACY_DATA_DIR, "pinned.json");

// 每台电脑自己的配置，不放 iCloud、不放 ~/.pi，避免污染 pi 的真实设置与凭据。
const CONFIG_DIR = STATE_DIR;
const CONFIG_FILE = join(STATE_DIR, "settings.json");
const LEGACY_CONFIG_FILE = join(homedir(), ".config", "easy-pi-webui", "settings.json");

export function readSettings() {
  for (const file of [CONFIG_FILE, LEGACY_CONFIG_FILE]) {
    let raw;
    try {
      raw = readFileSync(file, "utf8");
    } catch (error) {
      if (error.code === "ENOENT") continue;
      return { data: null, error: error.message };
    }
    try {
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("内容不是对象");
      return { data: parsed, error: null };
    } catch (error) {
      return { data: null, error: error.message };
    }
  }
  return { data: null, error: null };
}

/** 原子替换；保留未知字段；配置不可读时不覆盖旧文件。 */
export function saveWorkspaceSetting(path) {
  const current = readSettings();
  if (current.error) {
    return { ok: false, error: "本机配置无法读取或解析，已保留原文件：" + current.error };
  }
  const next = { ...(current.data || {}), version: 1, workspace: path };
  const tmp = join(CONFIG_DIR, ".settings-" + process.pid + "-" + Date.now() + ".tmp");
  try {
    mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 });
    writeFileSync(tmp, JSON.stringify(next, null, 2) + "\n", { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, CONFIG_FILE);
    return { ok: true, error: null };
  } catch (error) {
    try { unlinkSync(tmp); } catch { /* ignore */ }
    return { ok: false, error: error.message };
  }
}

/** 统一绝对化 + 校验 + canonical 路径，供启动和页面切换共用。 */
export function resolveWorkspace(raw) {
  const text = String(raw || "").trim();
  if (!text) return { error: "请输入目录路径" };
  const expanded = text.startsWith("~") ? join(homedir(), text.slice(1)) : text;
  const absolute = resolve(expanded);
  try {
    const stat = statSync(absolute);
    if (!stat.isDirectory()) return { error: "这不是目录：" + absolute };
    accessSync(absolute, fsConstants.R_OK | fsConstants.X_OK);
    return { path: realpathSync(absolute) };
  } catch (error) {
    return { error: "目录无法访问：" + absolute + "（" + error.message + "）" };
  }
}

const DIR_LIST_LIMIT = 500;

/** 列出服务器上的子目录，供远程 / Linux 目录浏览器使用。 */
export function listDirectories(rawPath, { fallbackDir = "", includeHidden = false, limit = DIR_LIST_LIMIT } = {}) {
  const home = (() => {
    try {
      return realpathSync(homedir());
    } catch {
      return homedir();
    }
  })();
  const initial = String(rawPath || "").trim() || String(fallbackDir || "").trim() || home;
  const checked = resolveWorkspace(initial);
  if (checked.error) return { error: checked.error };

  const current = checked.path;
  let rawEntries;
  try {
    rawEntries = readdirSync(current, { withFileTypes: true });
  } catch (error) {
    return { error: "无法读取目录：" + current + "（" + error.message + "）" };
  }

  const dirs = [];
  let hiddenCount = 0;
  for (const entry of rawEntries) {
    const full = join(current, entry.name);
    let isDir = entry.isDirectory();
    if (!isDir && entry.isSymbolicLink()) {
      try {
        isDir = statSync(full).isDirectory();
      } catch {
        continue;
      }
    }
    if (!isDir) continue;
    try {
      accessSync(full, fsConstants.R_OK | fsConstants.X_OK);
    } catch {
      continue;
    }
    const hidden = entry.name.startsWith(".");
    if (hidden) hiddenCount += 1;
    if (hidden && !includeHidden) continue;
    dirs.push({ name: entry.name, path: full, hidden });
  }

  dirs.sort((a, b) => {
    if (a.hidden !== b.hidden) return a.hidden ? 1 : -1;
    return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
  });

  const maxItems = Math.max(1, Math.min(2000, Math.floor(Number(limit) || DIR_LIST_LIMIT)));
  const truncated = dirs.length > maxItems;
  const parentDir = dirname(current);
  const parent = parentDir !== current ? parentDir : null;
  const rootDir = resolve(current, "/");
  const roots = [{ label: "主目录", path: home }];
  if (rootDir !== home) roots.push({ label: "根目录", path: rootDir });

  return {
    path: current,
    parent,
    home,
    roots,
    entries: truncated ? dirs.slice(0, maxItems) : dirs,
    hiddenCount,
    truncated,
  };
}

export function readFlags(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith("--")) continue;
    const [name, inline] = arg.slice(2).split("=");
    if (inline !== undefined) out[name] = inline;
    else if (argv[i + 1] && !argv[i + 1].startsWith("--")) out[name] = argv[++i];
    else out[name] = true;
  }
  return out;
}

/** 读归档/置顶记录；新位置没有文件时回落读项目根 data/ 下的旧文件。 */
function readRecordFile(file, legacyFile) {
  for (const target of [file, legacyFile]) {
    let raw;
    try {
      raw = readFileSync(target, "utf8");
    } catch (error) {
      if (error.code === "ENOENT") continue;
      return {};
    }
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return {};
    }
  }
  return {};
}

/** 同目录临时文件 -> 0o600 -> rename 原子替换，避免写到一半把 JSON 弄坏。 */
function writeRecordFile(file, map, label) {
  const tmp = join(dirname(file), "." + basename(file) + "-" + process.pid + "-" + Date.now() + ".tmp");
  try {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    writeFileSync(tmp, JSON.stringify(map, null, 2), { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, file);
  } catch (error) {
    try { unlinkSync(tmp); } catch { /* ignore */ }
    log(label + " write failed:", error.message);
  }
}

export function readArchive() {
  return readRecordFile(ARCHIVE_FILE, LEGACY_ARCHIVE_FILE);
}

export function writeArchive(map) {
  writeRecordFile(ARCHIVE_FILE, map, "archive");
}

export function readPinned() {
  return readRecordFile(PINNED_FILE, LEGACY_PINNED_FILE);
}

export function writePinned(map) {
  writeRecordFile(PINNED_FILE, map, "pinned");
}
