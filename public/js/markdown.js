/* Small, dependency-free Markdown renderer tuned for chat transcripts with O(1) incremental streaming. */

const ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const ESC_RE = /[&<>"']/;
const ESC_G_RE = /[&<>"']/g;

export function escapeHtml(value) {
  const s = String(value);
  return ESC_RE.test(s) ? s.replace(ESC_G_RE, (ch) => ESCAPES[ch]) : s;
}

// pi 展开 /skill:name 后写入会话的精确信封。
export function parseSkillBlock(text) {
  const raw = String(text || "");
  const normalized = raw.includes("\r") ? raw.replace(/\r\n?/g, "\n") : raw;
  if (!normalized.includes("<skill name=") || !normalized.includes("</skill>") || !normalized.includes("References are relative to ")) return null;
  const head = normalized.match(
    /^[ \t]*(?:\n[ \t]*)*<skill name="([^"\n]+)" location="([^"\n]+)">[ \t]*\n(?:[ \t]*\n)*References are relative to ([^\n]+)\.[ \t]*\n(?:[ \t]*\n)*/,
  );
  if (!head) return null;
  const name = head[1].trim(), location = head[2].trim();
  const baseDir = location.slice(0, location.lastIndexOf("/"));
  if (!name || !location || !baseDir || head[3] !== baseDir) return null;

  const rest = normalized.slice(head[0].length);
  const closeRe = /\n[ \t]*<\/skill>[ \t]*(?=\n|$)/g;
  let lastClose = null;
  for (let m; (m = closeRe.exec(rest));) lastClose = m;
  if (!lastClose) return null;
  const content = rest.slice(0, lastClose.index);
  const tailMatch = rest.slice(lastClose.index + lastClose[0].length).match(/^(?:\n(?:[ \t]*\n)*((?=[\s\S]*\S)[\s\S]*)|[ \t\n]*)$/);
  if (!tailMatch) return null;
  return { name, location, content, userMessage: tailMatch[1] || undefined };
}

const ATTACHMENT_HEADERS = [
  "请读取以下附件（文件已保存，请用工具打开下面提供的绝对路径；不要假设文件内容已经贴在消息里）：",
  "请读取以下附件（文件已保存到工作目录，请用工具打开这些路径；不要假设文件内容已经贴在消息里）：",
];
const ATTACHMENT_NOTES = [
  "本界面不能解析 PDF / Office 等内容，需要 pi 用工具读取，或下载后用本机应用打开。",
  "此格式可能包含可执行内容，预览只显示文本，不会在页面里运行。",
];
const MAX_ATTACHMENT_FILES = 6;

function attachmentFenceOpen(text) {
  let open = null;
  for (const line of String(text).split("\n")) {
    const m = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if (!open) { if (m) open = { char: m[1][0], length: m[1].length }; }
    else if (m && m[1][0] === open.char && m[1].length >= open.length && !m[2].trim()) open = null;
  }
  return Boolean(open);
}

function parseAttachmentLine(line) {
  if (!line.startsWith("- ")) return null;
  const rest = line.slice(2);
  let name = "", path = "";
  for (let at = rest.indexOf("："); at >= 0; at = rest.indexOf("：", at + 1)) {
    const cand = rest.slice(at + 1);
    if (/^(?:\/|\\\\|[A-Za-z]:[\\/])/.test(cand)) { name = rest.slice(0, at); path = cand; break; }
  }
  if (!name || !path || /[\r\n]/.test(path)) return null;
  let note = "";
  for (const known of ATTACHMENT_NOTES) {
    const wrapped = "（" + known + "）";
    if (path.endsWith(wrapped)) { note = known; path = path.slice(0, -wrapped.length); break; }
  }
  if (!path) return null;
  const base = path.split(/[\\/]/).pop() || "";
  const match = base.match(/^[0-9a-z]+-[0-9a-f]{8}-(.+)$/);
  return match && match[1] === name ? { name, path, note } : null;
}

function parseAttachmentAt(text, index, header) {
  if (index > 0 && text.slice(index - 2, index) !== "\n\n") return null;
  if (attachmentFenceOpen(text.slice(0, index))) return null;
  const rest = text.slice(index + header.length);
  if (!rest.startsWith("\n")) return null;
  const lines = rest.slice(1).split("\n");
  if (!lines.length || lines.length > MAX_ATTACHMENT_FILES || lines.some((l) => !l)) return null;
  const files = [];
  for (const line of lines) {
    const file = parseAttachmentLine(line);
    if (!file) return null;
    files.push(file);
  }
  return { text: index > 0 ? text.slice(0, index - 2) : "", files };
}

export function parseAttachmentBlock(text) {
  const value = String(text || "");
  for (const header of ATTACHMENT_HEADERS) {
    for (let index = value.lastIndexOf(header); index >= 0; index = index > 0 ? value.lastIndexOf(header, index - 1) : -1) {
      const parsed = parseAttachmentAt(value, index, header);
      if (parsed) return parsed;
    }
  }
  return null;
}

const safeUrl = (url) => !/^\/api(?:\/|$|\?)/i.test(url) && (/^(https?:|mailto:)/i.test(url) || url.startsWith("/") || url.startsWith("#"));
const SITE_PATHS = new Set(["/", "/index.html", "/styles.css", "/logo.svg", "/manifest.webmanifest", "/sw.js"]);
const VIDEO_FILE_RE = /\.(?:mp4|webm|mov|m4v|ogv)$/i;
export const isVideoFilePath = (path) => VIDEO_FILE_RE.test(String(path || "").trim());

export function resolveMarkdownFileHref(href) {
  const url = String(href || "").trim();
  if (!url || url.startsWith("#") || /^(https?:|mailto:|data:|javascript:|vbscript:|blob:)/i.test(url)) return null;
  if (/^\/(api|js|icons)\//.test(url) || SITE_PATHS.has(url)) return null;
  let path = url;
  if (/^sandbox:/i.test(url)) {
    path = url.slice(8);
    try { path = decodeURIComponent(path); } catch { /* ignore */ }
  }
  if (/^file:/i.test(url)) {
    try {
      path = decodeURIComponent(new URL(url).pathname || "");
      if (/^\/[A-Za-z]:/.test(path)) path = path.slice(1);
    } catch { return null; }
  }
  if (/^\/(api|js|icons)\//.test(path) || SITE_PATHS.has(path)) return null;
  if (path.startsWith("/") && path.indexOf("/", 1) === -1 && path.includes(".")) return null;
  if (!path.startsWith("/") && !path.startsWith("./") && !path.startsWith("../") && !/^[A-Za-z]:[\\/]/.test(path)) {
    if (!path || /\s/.test(path)) return null;
  }
  return path;
}

// Positional capture groups: 1=cm, 2=str/key, 3=num, 4=kw (avoids V8 match.groups allocations per token).
const C_CM = "\\/\\/[^\\n]*|\\/\\*[\\s\\S]*?\\*\\/";
const Q_STR = '"(?:\\\\.|[^"\\\\])*"|\'(?:\\\\.|[^\'\\\\])*\'';
const NUM = "\\b\\d+(?:\\.\\d+)?\\b";
const makeLangRe = (cm, str, num, kw, flags = "g") => new RegExp(`(${cm})|(${str})|(${num})|(${kw})`, flags);

const LANG_PATTERNS = [
  [["js", "javascript", "ts", "typescript", "jsx", "tsx", "mjs", "node"], makeLangRe(C_CM, Q_STR, NUM, "\\b(?:const|let|var|function|return|if|else|for|while|do|switch|case|break|continue|class|extends|new|this|import|from|export|default|async|await|try|catch|finally|throw|typeof|instanceof|null|undefined|true|false|interface|type|implements|public|private|protected|static|readonly|enum|as|in|of|delete|void|yield|super|get|set)\\b")],
  [["py", "python"], makeLangRe("#[^\\n]*", Q_STR, NUM, "\\b(?:def|class|return|if|elif|else|for|while|import|from|as|with|try|except|finally|raise|lambda|None|True|False|and|or|not|in|is|global|nonlocal|pass|break|continue|yield|async|await|assert|del|match|case)\\b")],
  [["bash", "sh", "shell", "zsh", "console"], makeLangRe("(?:^|\\s)#[^\\n]*", '"[^"]*"|\'[^\']*\'', "\\b\\d+\\b", "\\b(?:if|then|else|elif|fi|for|do|done|while|until|case|esac|function|in|export|local|readonly|return|echo|cd|ls|grep|sed|awk|cat|rm|mv|cp|mkdir|git|npm|node|curl|chmod|sudo|source|set|shift|trap|exit)\\b")],
  [["json", "jsonc"], /()("(?:\\.|[^"\\])*")|(-?\b\d+(?:\.\d+)?\b)|\b(true|false|null)\b/g],
  [["css", "scss", "less"], /(\/\*[\s\S]*?\*\/)|("[^"]*"|'[^']*')|(#[0-9a-fA-F]{3,8}\b|\b\d+(?:\.\d+)?(?:px|rem|em|%|vh|vw|s|ms)?\b)|()/g],
  [["html", "htm", "xml", "svg"], /(<!--[\s\S]*?-->)|("[^"\n]*"|'[^'\n]*')|(&#?\w+;)|(<\/?[a-zA-Z][\w:-]*|\/?>)/g],
  [["sql", "mysql", "postgres", "postgresql", "sqlite"], makeLangRe("--[^\\n]*|\\/\\*[\\s\\S]*?\\*\\/", "'(?:''|[^'])*'|\"(?:\"\"|[^\"])*\"", NUM, "\\b(?:select|from|where|and|or|not|null|insert|into|values|update|set|delete|create|table|alter|drop|join|left|right|inner|outer|on|group|by|order|having|limit|offset|as|distinct|union|all|case|when|then|else|end|primary|key|foreign|references|index|view|if|exists|in|is|like|between|count|sum|avg|min|max)\\b", "gi")],
  [["swift"], makeLangRe(C_CM, '"(?:\\\\.|[^"\\\\])*"', NUM, "\\b(?:func|let|var|if|else|guard|return|for|in|while|repeat|switch|case|default|break|continue|class|struct|enum|protocol|extension|import|init|deinit|self|super|nil|true|false|try|catch|throw|throws|async|await|some|any|where|as|is|inout|public|private|internal|fileprivate|open|static|final|override|mutating|typealias|associatedtype)\\b")],
  [["yaml", "yml"], /(#[^\n]*)|("[^"\n]*"|'[^'\n]*'|^[ \t-]*[A-Za-z0-9_.-]+(?=\s*:))|(\b-?\d+(?:\.\d+)?\b)|(\b(?:true|false|null|yes|no|on|off)\b)/gmi],
  [["go", "golang"], makeLangRe(C_CM, '`[^`]*`|"(?:\\\\.|[^"\\\\])*"', NUM, "\\b(?:package|import|func|var|const|type|struct|interface|map|chan|go|defer|select|range|return|if|else|for|switch|case|default|break|continue|fallthrough|goto|nil|true|false|string|int|int64|float64|bool|byte|rune|error|make|new|len|cap|append|copy|delete|panic|recover)\\b")],
  [["diff", "patch"], /(^(?:diff|index|\+\+\+|---)[^\n]*)|()|()|(^@@[^\n]*|^\+[^\n]*|^-[^\n]*)/gm],
];
const LANG_MAP = new Map();
for (const [aliases, re] of LANG_PATTERNS) for (const a of aliases) LANG_MAP.set(a, re);

const HL_CACHE = new Map();
const HL_CACHE_LIMIT = 96;

export function highlight(code, lang) {
  const keyLang = String(lang || "").toLowerCase();
  const pattern = LANG_MAP.get(keyLang);
  if (!pattern) return escapeHtml(code);
  const cacheable = code.length <= 200000;
  const cacheKey = cacheable ? keyLang + "\0" + code : "";
  if (cacheable && HL_CACHE.has(cacheKey)) return HL_CACHE.get(cacheKey);
  pattern.lastIndex = 0;
  let out = "", last = 0, m;
  while ((m = pattern.exec(code))) {
    if (!m[0].length) { pattern.lastIndex += 1; continue; }
    if (m.index > last) out += escapeHtml(code.slice(last, m.index));
    const cls = m[1] ? "tok-cm" : m[2] ? "tok-str" : m[3] ? "tok-num" : m[4] ? "tok-kw" : "";
    const text = escapeHtml(m[0]);
    out += cls ? `<span class="${cls}">${text}</span>` : text;
    last = m.index + m[0].length;
  }
  if (last < code.length) out += escapeHtml(code.slice(last));
  if (cacheable) {
    HL_CACHE.set(cacheKey, out);
    if (HL_CACHE.size > HL_CACHE_LIMIT) HL_CACHE.delete(HL_CACHE.keys().next().value);
  }
  return out;
}

function codeBlock(code, lang) {
  const label = (lang || "text").replace(/[^\w+#.-]/g, "");
  const esc = escapeHtml(label);
  return `<div class="code"><div class="code-head"><span>${esc}</span><button class="code-copy" data-copy type="button">复制</button></div><pre><code class="lang-${esc}">${highlight(code, lang)}</code></pre></div>`;
}

function findBalancedParen(str, start) {
  let depth = 1, i = start;
  while (i < str.length && depth > 0) {
    const c = str.charCodeAt(i);
    if (c === 40) depth += 1;
    else if (c === 41) depth -= 1;
    else if (c <= 32) return -1;
    if (depth > 0) i += 1;
  }
  return depth === 0 ? i : -1;
}

/** O(N) chunk-jumping link/image replacer (skips immediately when no '[' or no closing bracket/paren). */
function replaceLinks(input, renderLink) {
  if (!input.includes("[")) return input;
  let out = "", i = 0, noClose = Infinity;
  while (i < input.length) {
    const br = i < noClose ? input.indexOf("[", i) : -1;
    if (br === -1) { out += input.slice(i); break; }
    const isImg = br > i && input.charCodeAt(br - 1) === 33; // '!'
    const start = isImg ? br - 1 : br;
    if (start > i) out += input.slice(i, start);
    let bDepth = 1, mid = br + 1;
    while (mid < input.length && bDepth > 0) {
      const c = input.charCodeAt(mid);
      if (c === 91) bDepth += 1;
      else if (c === 93) bDepth -= 1;
      if (bDepth > 0) mid += 1;
    }
    if (bDepth === 0 && input.charCodeAt(mid + 1) === 40) {
      const end = findBalancedParen(input, mid + 2);
      if (end >= 0) {
        out += renderLink(isImg, input.slice(br + 1, mid), input.slice(mid + 2, end));
        i = end + 1;
        continue;
      }
      if (input.indexOf(")", mid + 2) === -1) noClose = start;
    } else if (bDepth > 0) {
      noClose = start;
    }
    out += input.slice(start, br + 1);
    i = br + 1;
  }
  return out;
}

function inline(raw) {
  const stash = [];
  let text = String(raw);
  let sentinel = "\uE000";
  while (text.includes(sentinel)) sentinel += "\uE001";
  const tokenRe = new RegExp(sentinel + "(\\d+)" + sentinel, "g");
  const keep = (html) => { stash.push(html); return sentinel + (stash.length - 1) + sentinel; };
  const restore = (s) => {
    let cur = s;
    for (let pass = 0; pass < 4 && cur.includes(sentinel); pass += 1) {
      cur = cur.replace(tokenRe, (_, idx) => stash[Number(idx)] ?? "");
    }
    return cur;
  };

  if (text.includes("`")) {
    text = text.replace(/`([^`\n]+)`/g, (_, code) => keep("<code>" + escapeHtml(code) + "</code>"));
  }
  if (text.includes("![")) {
    text = replaceLinks(text, (isImg, label, url) => {
      if (!isImg) return `[${label}](${url})`;
      if (!/^https?:/i.test(url)) {
        const cleanUrl = url.replace(tokenRe, "");
        const filePath = resolveMarkdownFileHref(cleanUrl);
        if (filePath && isVideoFilePath(filePath)) {
          const href = "/api/file?path=" + encodeURIComponent(filePath) + "&mode=download";
          const textLabel = label ? restore(escapeHtml(label)) : escapeHtml(filePath.split(/[\\/]/).pop() || filePath);
          return keep('<a class="ws-file" href="' + escapeHtml(href) + '" data-ws-file="' + escapeHtml(filePath) + '">' + textLabel + '</a>');
        }
        return label;
      }
      return keep(`<img src="${escapeHtml(url)}" alt="${escapeHtml(label)}" loading="lazy" referrerpolicy="no-referrer">`);
    });
  }
  if (text.includes("[")) {
    text = replaceLinks(text, (isImg, label, url) => {
      if (isImg) return `![${label}](${url})`;
      const cleanUrl = url.replace(tokenRe, "");
      const labelHtml = restore(escapeHtml(label));
      const filePath = resolveMarkdownFileHref(cleanUrl);
      if (filePath) {
        const href = "/api/file?path=" + encodeURIComponent(filePath) + "&mode=download";
        return keep(`<a class="ws-file" href="${escapeHtml(href)}" data-ws-file="${escapeHtml(filePath)}">${labelHtml}</a>`);
      }
      if (!safeUrl(cleanUrl)) return label;
      return keep(`<a href="${escapeHtml(cleanUrl)}" target="_blank" rel="noopener noreferrer">${labelHtml}</a>`);
    });
  }

  text = escapeHtml(text);
  if (text.includes("*")) {
    text = text.replace(/\*\*\*([^*]+)\*\*\*/g, "<strong><em>$1</em></strong>")
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
      .replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>");
  }
  if (text.includes("~~")) text = text.replace(/~~([^~]+)~~/g, "<del>$1</del>");
  if (text.includes("http")) {
    const bareRe = new RegExp(`(^|[\\s(>])((?:https?:\\/\\/)[^\\s<>"')\\]${sentinel[0]}]+)`, "g");
    text = text.replace(bareRe, (_, lead, url) => lead + keep(`<a href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>`));
  }
  if (text.includes("\n")) text = text.replace(/\n/g, "<br>");
  return stash.length ? restore(text) : text;
}

const indentOf = (line) => { const m = line.match(/^[ \t]*/); return m ? m[0].replace(/\t/g, "  ").length : 0; };

function stripIndentCols(line, cols) {
  let col = 0, idx = 0;
  while (idx < line.length && col < cols) {
    if (line[idx] === "\t") col += 2;
    else if (line[idx] === " ") col += 1;
    else break;
    idx += 1;
  }
  return line.slice(idx);
}

function splitRow(line) {
  const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  const cells = [];
  let cur = "", inCode = false;
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (ch === "`") { inCode = !inCode; cur += ch; }
    else if (ch === "|" && !inCode) { cells.push(cur.trim()); cur = ""; }
    else cur += ch;
  }
  cells.push(cur.trim());
  return cells;
}

const TABLE_SEP_RE = /^\s*\|?(?:\s*:?-+:?\s*\|)*\s*:?-+:?\s*\|?\s*$/;
const isTableStart = (lines, i) => i + 1 < lines.length && lines[i].includes("|") && lines[i + 1].includes("-") && TABLE_SEP_RE.test(lines[i + 1]);
const checkboxify = (html) => html.replace(/^\[ \]\s+/, '<span class="task-box"></span>').replace(/^\[[xX]\]\s+/, '<span class="task-box done"></span>');

/** Parse normalized source into top-level blocks with exact character offsets for incremental streaming. */
function parseBlocksWithOffsets(norm, baseOffset = 0) {
  const lines = norm.split("\n");
  const starts = new Array(lines.length);
  for (let idx = 0, off = baseOffset; idx < lines.length; idx += 1) {
    starts[idx] = off;
    off += lines[idx].length + 1;
  }
  const endOffset = baseOffset + norm.length;
  const blocks = [];
  let para = [], paraStart = -1, i = 0;

  const flush = (nextIdx) => {
    if (!para.length) return;
    const end = nextIdx < lines.length ? starts[nextIdx] : endOffset;
    const raw = para.join("\n");
    blocks.push({ start: paraStart, end, raw, html: "<p>" + inline(raw) + "</p>" });
    para = [];
    paraStart = -1;
  };

  while (i < lines.length) {
    const line = lines[i];
    const fence = line.match(/^\s*(`{3,}|~{3,})\s*([^\s]*)(.*)$/);
    if (fence && !(fence[1][0] === "`" && (fence[2] + fence[3]).includes("`"))) {
      flush(i);
      const start = starts[i], marker = fence[1][0], size = fence[1].length;
      const lang = (fence[2] || "").replace(/[^\w+#.-]/g, "");
      const closeRe = new RegExp(`^\\s*\\${marker}{${size},}\\s*$`);
      const body = [];
      i += 1;
      while (i < lines.length && !closeRe.test(lines[i])) { body.push(lines[i]); i += 1; }
      if (i < lines.length) i += 1;
      const end = i < lines.length ? starts[i] : endOffset;
      blocks.push({ start, end, raw: norm.slice(start - baseOffset, end - baseOffset), html: codeBlock(body.join("\n"), lang) });
      continue;
    }
    if (!line.trim()) { flush(i); i += 1; continue; }
    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      flush(i);
      const start = starts[i], lv = heading[1].length;
      i += 1;
      const end = i < lines.length ? starts[i] : endOffset;
      blocks.push({ start, end, raw: line, html: `<h${lv}>${inline(heading[2].replace(/\s+#+\s*$/, ""))}</h${lv}>` });
      continue;
    }
    if (/^\s*([-*_])\s*(?:\1\s*){2,}$/.test(line)) {
      flush(i);
      const start = starts[i];
      i += 1;
      blocks.push({ start, end: i < lines.length ? starts[i] : endOffset, raw: line, html: "<hr>" });
      continue;
    }
    if (/^\s*>/.test(line)) {
      flush(i);
      const start = starts[i], quote = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) { quote.push(lines[i].replace(/^\s*>\s?/, "")); i += 1; }
      const end = i < lines.length ? starts[i] : endOffset;
      blocks.push({ start, end, raw: norm.slice(start - baseOffset, end - baseOffset), html: "<blockquote>" + renderMarkdown(quote.join("\n")) + "</blockquote>" });
      continue;
    }
    if (isTableStart(lines, i)) {
      flush(i);
      const start = starts[i], head = splitRow(lines[i]), rows = [];
      i += 2;
      while (i < lines.length && lines[i].includes("|") && lines[i].trim()) { rows.push(splitRow(lines[i])); i += 1; }
      let html = '<div class="table-wrap"><table><thead><tr>';
      for (const cell of head) html += "<th>" + inline(cell) + "</th>";
      html += "</tr></thead><tbody>";
      for (const row of rows) {
        html += "<tr>";
        for (let c = 0; c < head.length; c += 1) html += "<td>" + inline(row[c] ?? "") + "</td>";
        html += "</tr>";
      }
      const end = i < lines.length ? starts[i] : endOffset;
      blocks.push({ start, end, raw: norm.slice(start - baseOffset, end - baseOffset), html: html + "</tbody></table></div>" });
      continue;
    }
    if (/^\s*([-*+]|\d+[.)])\s+/.test(line)) {
      flush(i);
      const start = starts[i], baseIndent = indentOf(line), ordered = /^\s*\d+[.)]\s+/.test(line), items = [];
      while (i < lines.length) {
        const cur = lines[i], m = cur.match(/^([ \t]*)([-*+]|\d+[.)])\s+(.*)$/);
        if (!m) break;
        const ind = m[1].replace(/\t/g, "  ").length;
        if (ind < baseIndent) break;
        if (ind === baseIndent) { items.push({ text: m[3], nested: [] }); i += 1; continue; }
        if (!items.length) break;
        items[items.length - 1].nested.push(stripIndentCols(cur, Math.min(ind, baseIndent + 2)));
        i += 1;
      }
      const tag = ordered ? "ol" : "ul";
      let html = "<" + tag + ">";
      for (const it of items) {
        html += "<li>" + checkboxify(inline(it.text)) + (it.nested.length ? renderMarkdown(it.nested.join("\n")) : "") + "</li>";
      }
      const end = i < lines.length ? starts[i] : endOffset;
      blocks.push({ start, end, raw: norm.slice(start - baseOffset, end - baseOffset), html: html + "</" + tag + ">" });
      continue;
    }
    if (paraStart === -1) paraStart = starts[i];
    para.push(line);
    i += 1;
  }
  flush(lines.length);
  return blocks;
}

export function renderMarkdown(source) {
  const s = String(source ?? "");
  const norm = s.includes("\r") ? s.replace(/\r\n?/g, "\n") : s;
  return parseBlocksWithOffsets(norm).map((b) => b.html).join("");
}

/**
 * Incremental streaming markdown renderer.
 * Reuses all frozen prefix blocks (all blocks except the trailing 2 mutable blocks) in O(1),
 * proven byte-identical to full renderMarkdown(source).
 */
export function renderMarkdownIncremental(source, prev = null) {
  const s = String(source ?? "");
  const norm = s.includes("\r") ? s.replace(/\r\n?/g, "\n") : s;
  if (prev && prev.norm === norm) return { state: prev, prefixCount: prev.blocks.length };

  let blocks;
  let prefixCount = 0;
  if (prev && prev.frozenCount > 0 && norm.length >= prev.frozenEnd && norm.startsWith(prev.frozenPrefix)) {
    const tail = parseBlocksWithOffsets(norm.slice(prev.frozenEnd), prev.frozenEnd);
    blocks = prev.blocks.slice(0, prev.frozenCount).concat(tail);
    prefixCount = prev.frozenCount;
    while (prefixCount < blocks.length && prefixCount < prev.blocks.length && blocks[prefixCount].html === prev.blocks[prefixCount].html) {
      prefixCount += 1;
    }
  } else {
    blocks = parseBlocksWithOffsets(norm);
    if (prev) {
      while (prefixCount < blocks.length && prefixCount < prev.blocks.length && blocks[prefixCount].html === prev.blocks[prefixCount].html) {
        prefixCount += 1;
      }
    }
  }

  const frozenCount = blocks.length >= 3 ? blocks.length - 2 : 0;
  const frozenEnd = frozenCount > 0 ? blocks[frozenCount].start : 0;
  const frozenPrefix = frozenEnd > 0
    ? (prev && prev.frozenEnd === frozenEnd ? prev.frozenPrefix : norm.slice(0, frozenEnd))
    : "";
  const state = { norm, blocks, frozenCount, frozenEnd, frozenPrefix };
  return { state, prefixCount };
}

/** Patch a `.markdown` DOM container incrementally, preserving completed prefix nodes in place. */
export function patchMarkdownEl(container, source, doc) {
  const raw = String(source ?? "");
  if (container.__mdRaw === raw) return;
  const prev = container.__mdState || null;
  const prevCount = prev ? prev.blocks.length : 0;
  const { state, prefixCount } = renderMarkdownIncremental(raw, prev);
  const blocks = state.blocks;
  const d = doc || container.ownerDocument || (typeof document !== "undefined" ? document : null);
  const kids = prev && prefixCount > 0 && d ? container.children : null;

  if (kids && kids.length === prevCount) {
    const tmp = d.createElement("div");
    let curLen = kids.length;
    for (let k = prefixCount; k < blocks.length; k += 1) {
      tmp.innerHTML = blocks[k].html;
      const nextNode = tmp.firstElementChild;
      if (!nextNode) continue;
      if (k < curLen) kids[k].replaceWith(nextNode);
      else { container.appendChild(nextNode); curLen += 1; }
    }
    while (curLen > blocks.length) { container.lastElementChild?.remove(); curLen -= 1; }
  } else {
    container.innerHTML = blocks.map((b) => b.html).join("");
  }
  container.__mdRaw = raw;
  container.__mdState = state;
}
