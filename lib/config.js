/**
 * 本机运行时状态与工作区配置（默认 ~/.easy-pi，可由 EASY_PI_STATE_DIR 覆盖）。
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
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const LEGACY_DATA_DIR = join(HERE, "..", "data");
const LEGACY_CONFIG_FILE = join(homedir(), ".config", "easy-pi-webui", "settings.json");
const DIR_LIST_LIMIT = 500;
const VALUE_FLAGS = new Set(["port", "host", "workspace", "password"]);
const NAME_COLLATOR = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

export function resolveStateDir() {
  const raw = String(process.env.EASY_PI_STATE_DIR || "").trim();
  if (!raw) return join(homedir(), ".easy-pi");
  if (raw === "~") return homedir();
  if (raw.startsWith("~/")) return join(homedir(), raw.slice(2));
  return resolve(raw);
}

const stateFile = (name) => join(resolveStateDir(), name);

/** 同目录临时文件 -> 0o600 -> rename 原子替换，失败保留原文件。 */
export function writeAtomic(file, content) {
  const dir = dirname(file);
  const tmp = join(dir, `.${basename(file)}-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.tmp`);
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(tmp, content, { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, file);
    return { ok: true, error: null };
  } catch (error) {
    try { unlinkSync(tmp); } catch { /* ignore */ }
    return { ok: false, error: error.message };
  }
}

export function readSettings() {
  for (const file of [stateFile("settings.json"), LEGACY_CONFIG_FILE]) {
    let raw;
    try { raw = readFileSync(file, "utf8"); } catch (e) {
      if (e.code === "ENOENT") continue;
      return { data: null, error: e.message };
    }
    try {
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("内容不是对象");
      return { data: parsed, error: null };
    } catch (e) {
      return { data: null, error: e.message };
    }
  }
  return { data: null, error: null };
}

export function saveWorkspaceSetting(path) {
  const current = readSettings();
  if (current.error) return { ok: false, error: "本机配置无法读取或解析，已保留原文件：" + current.error };
  return writeAtomic(stateFile("settings.json"), JSON.stringify({ ...(current.data || {}), version: 1, workspace: path }, null, 2) + "\n");
}

// 每个入口启动时读取自己的范围。未设置时保留原行为，配置损坏时拒绝访问。
function readAccessRoots({ data, error }) {
  if (error) return [];
  if (data?.accessRoots === undefined) return null;
  if (!Array.isArray(data.accessRoots)) return [];
  const roots = new Set();
  for (const entry of data.accessRoots) {
    if (typeof entry !== "string" || !(entry === "~" || entry.startsWith("~/") || isAbsolute(entry))) return [];
    const root = expandHomePath(entry);
    try {
      if (realpathSync(root) === root && statSync(root).isDirectory()) roots.add(root);
    } catch { /* 不可用的目录不开放 */ }
  }
  return [...roots];
}

export let accessRoots = null;

export function configureAccessRoots(settings) {
  accessRoots = readAccessRoots(settings);
}

export function isInsideRoot(rootReal, targetReal) {
  if (!rootReal || !targetReal) return false;
  const root = rootReal.endsWith(sep) ? rootReal.slice(0, -1) : rootReal;
  return targetReal === root || targetReal.startsWith(root + sep);
}

export const pathAllowed = (path) => accessRoots === null || accessRoots.some((root) => isInsideRoot(root, path));

export function resolveWorkspace(raw) {
  const text = String(raw || "").trim();
  if (!text) return { error: "请输入目录路径" };
  const absolute = expandHomePath(text);
  const denied = { error: "该目录不在允许的访问范围内", status: 403 };
  if (!pathAllowed(absolute)) return denied;
  try {
    const path = realpathSync(absolute);
    if (!pathAllowed(path)) return denied;
    if (!statSync(path).isDirectory()) return { error: "这不是目录：" + absolute };
    accessSync(path, fsConstants.R_OK | fsConstants.X_OK);
    return { path };
  } catch (e) {
    return { error: `目录无法访问：${absolute}（${e.message}）` };
  }
}


export function expandHomePath(raw) {
  const text = String(raw ?? "").trim();
  if (!text) return "";
  if (text === "~") return homedir();
  if (text.startsWith("~/")) return join(homedir(), text.slice(2));
  return resolve(text);
}

export function readWorkspaceAllowlist(filePath) {
  const resolvedFile = expandHomePath(filePath);
  const empty = { file: resolvedFile, items: [], validPaths: [], defaultWorkspace: "" };
  if (!resolvedFile) return empty;
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(resolvedFile, "utf8"));
  } catch (e) {
    return e.code === "ENOENT" ? empty : { ...empty, error: "无法读取团队工作区配置，已保留原文件" };
  }
  if (!Array.isArray(parsed?.workspaces) || parsed.workspaces.some((item) => typeof item !== "string")) {
    return { ...empty, error: "团队工作区配置格式有误，已保留原文件" };
  }
  const items = [];
  const validPaths = [];
  const seenRaw = new Set();
  const seenValid = new Set();
  for (const entry of parsed.workspaces) {
    const text = String(entry ?? "").trim();
    if (seenRaw.has(text)) continue;
    seenRaw.add(text);
    const checked = resolveWorkspace(entry);
    const path = checked.path || text;
    const alias = parsed.names?.[path] ?? parsed.names?.[text];
    const name = typeof alias === "string" && alias.trim() ? alias.trim() : basename(path) || path;
    if (checked.path) {
      if (!seenValid.has(checked.path)) {
        items.push({ path, name, valid: true, error: "" });
        seenValid.add(checked.path);
        validPaths.push(checked.path);
      }
    } else {
      items.push({ path, name, valid: false, error: checked.error || "目录无法访问" });
    }
  }
  const defaultWorkspace = items.some((item) => item.path === parsed.defaultWorkspace)
    ? parsed.defaultWorkspace : "";
  return { file: resolvedFile, items, validPaths, defaultWorkspace };
}

// 继续保留旧服务识别的路径数组，名称和默认值都不改变磁盘上的目录。
export function writeWorkspaceAllowlist(filePath, items, defaultWorkspace) {
  const resolvedFile = expandHomePath(filePath);
  if (!resolvedFile) return { ok: false, error: "未配置白名单文件路径" };
  const workspaces = items.map((item) => item.path);
  const names = Object.fromEntries(items.filter(({ path, name }) => name && name !== basename(path)).map(({ path, name }) => [path, name]));
  const data = { version: 1, workspaces, names, defaultWorkspace };
  return writeAtomic(resolvedFile, JSON.stringify(data, null, 2) + "\n");
}

export function listDirectories(rawPath, { fallbackDir = "", includeHidden = false, limit = DIR_LIST_LIMIT } = {}) {
  let home;
  try { home = realpathSync(homedir()); } catch { home = homedir(); }
  if (!pathAllowed(home)) home = accessRoots[0] || "";
  const checked = resolveWorkspace(String(rawPath || "").trim() || String(fallbackDir || "").trim() || home);
  if (checked.error) return checked;

  const current = checked.path;
  let rawEntries;
  try { rawEntries = readdirSync(current, { withFileTypes: true }); } catch (e) {
    return { error: `无法读取目录：${current}（${e.message}）` };
  }

  const dirs = [];
  let hiddenCount = 0;
  for (const entry of rawEntries) {
    const full = join(current, entry.name);
    let isDir = entry.isDirectory();
    if (!isDir && entry.isSymbolicLink()) {
      try { isDir = pathAllowed(realpathSync(full)) && statSync(full).isDirectory(); } catch { continue; }
    }
    if (!isDir) continue;
    try { accessSync(full, fsConstants.R_OK | fsConstants.X_OK); } catch { continue; }
    const hidden = entry.name.startsWith(".");
    if (hidden) hiddenCount += 1;
    if (hidden && !includeHidden) continue;
    dirs.push({ name: entry.name, path: full, hidden });
  }
  dirs.sort((a, b) => (a.hidden !== b.hidden ? (a.hidden ? 1 : -1) : NAME_COLLATOR.compare(a.name, b.name)));

  const maxItems = Math.max(1, Math.min(2000, Math.floor(Number(limit) || DIR_LIST_LIMIT)));
  const truncated = dirs.length > maxItems;
  const parentDir = dirname(current);
  const rootDir = resolve(current, "/");
  const roots = accessRoots === null ? [{ label: "主目录", path: home }]
    : accessRoots.map((path) => ({ label: path === homedir() ? "主目录" : path === "/mnt" ? "挂载点" : path, path }));
  if (accessRoots === null && rootDir !== home) roots.push({ label: "根目录", path: rootDir });
  return {
    path: current,
    parent: parentDir !== current && pathAllowed(parentDir) ? parentDir : null,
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
    const eq = arg.indexOf("=");
    const name = eq === -1 ? arg.slice(2) : arg.slice(2, eq);
    if (eq !== -1) out[name] = arg.slice(eq + 1);
    else if (argv[i + 1] && !argv[i + 1].startsWith("--")) out[name] = argv[++i];
    else if (!VALUE_FLAGS.has(name)) out[name] = true;
  }
  return out;
}

function readRecordFile(name) {
  for (const target of [stateFile(name), join(LEGACY_DATA_DIR, name)]) {
    try {
      const parsed = JSON.parse(readFileSync(target, "utf8"));
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch (e) {
      if (e.code === "ENOENT") continue;
      return {};
    }
  }
  return {};
}

function writeRecordFile(name, map) {
  const res = writeAtomic(stateFile(name), JSON.stringify(map, null, 2));
  if (!res.ok) console.log("[easy-pi-webui]", name, "write failed:", res.error);
  return res.ok;
}

export const readArchive = () => readRecordFile("archived.json");
export const writeArchive = (map) => writeRecordFile("archived.json", map);
export const readPinned = () => readRecordFile("pinned.json");
export const writePinned = (map) => writeRecordFile("pinned.json", map);
