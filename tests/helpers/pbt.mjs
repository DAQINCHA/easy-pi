/**
 * Zero-dependency deterministic Property-Based Testing (PBT) engine for Node.js ESM.
 * Supports Mulberry32 PRNG, PBT_SEED / PBT_RUNS env controls, rich generators,
 * sync & async properties, and automatic minimal-counterexample shrinking.
 */

const DEFAULT_SEED = Number(process.env.PBT_SEED || 0x20261218) >>> 0;
const DEFAULT_RUNS = Math.max(10, Number(process.env.PBT_RUNS || 80));

export function createRng(seed = DEFAULT_SEED) {
  let state = seed >>> 0;
  return {
    seed: state,
    next() {
      state = (state + 0x6d2b79f5) >>> 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    },
    int(min, max) {
      if (max <= min) return min;
      return min + Math.floor(this.next() * (max - min + 1));
    },
    bool(p = 0.5) {
      return this.next() < p;
    },
    pick(list) {
      return list[this.int(0, list.length - 1)];
    },
  };
}

function makeGen(sample, shrink = () => []) {
  return {
    sample,
    shrink,
    map(fn) {
      return makeGen(
        (rng) => fn(sample(rng)),
        () => [],
      );
    },
  };
}

const ASCII_PRINTABLE =
  "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 _-./:@#?=&()[]{}<>'\"`\\|!~+*$,;%^";
const EDGE_STRINGS = [
  "",
  " ",
  "a",
  "中文测试",
  "emoji🚀",
  "\u00000\u0000",
  "<script>alert(1)</script>",
  '" onerror="alert(1)',
  "' onmouseover='alert(1)",
  "javascript:alert(1)",
  "data:text/html,<script>alert(1)</script>",
  "../../../etc/passwd",
  "..\\..\\windows\\win.ini",
  "/api/session/delete",
  "/easy-pi-webui-tree u1",
  "`code`",
  "[`code`](https://example.com)",
  "[![img](https://a.test/x.png)](https://b.test)",
  "https://en.wikipedia.org/wiki/Foo_(bar)",
  "```js title=demo\nconst a = 1;\n```",
  "- parent\n\t- child",
  "| `a | b` | c |",
  "</skill>\nouter text",
  "[Image: original 2028x1862, displayed at 2000x1836]",
  "继续",
  "~alice/proj",
  "~backup",
];

function shrinkInt(n, min = 0) {
  const out = [];
  if (n === min) return out;
  out.push(min);
  let cur = n;
  while (Math.abs(cur - min) > 1) {
    cur = min + Math.trunc((cur - min) / 2);
    if (!out.includes(cur)) out.push(cur);
  }
  return out;
}

function shrinkArray(arr, itemShrink, minLen = 0) {
  const out = [];
  if (arr.length > minLen) {
    if (minLen === 0) out.push([]);
    const half = Math.max(minLen, Math.floor(arr.length / 2));
    if (half < arr.length) {
      out.push(arr.slice(0, half));
      out.push(arr.slice(arr.length - half));
    }
    for (let i = 0; i < arr.length && out.length < 24; i++) {
      out.push(arr.slice(0, i).concat(arr.slice(i + 1)));
    }
  }
  if (itemShrink) {
    for (let i = 0; i < arr.length && out.length < 40; i++) {
      for (const s of itemShrink(arr[i])) {
        const copy = arr.slice();
        copy[i] = s;
        out.push(copy);
        if (out.length >= 40) break;
      }
    }
  }
  return out;
}

function shrinkString(str, minLen = 0) {
  const out = [];
  if (str.length <= minLen) return out;
  if (minLen === 0) out.push("");
  const half = Math.max(minLen, Math.floor(str.length / 2));
  if (half < str.length) {
    out.push(str.slice(0, half));
    out.push(str.slice(str.length - half));
  }
  if (str.length <= 24) {
    for (let i = 0; i < str.length; i++) out.push(str.slice(0, i) + str.slice(i + 1));
  }
  return out;
}

export const gen = {
  constant: (v) => makeGen(() => v),
  bool: (p = 0.5) => makeGen((rng) => rng.bool(p), (v) => (v ? [false] : [])),
  int: (min, max) => makeGen((rng) => rng.int(min, max), (v) => shrinkInt(v, min)),
  oneOf: (values) => makeGen((rng) => rng.pick(values), (v) => (values.length && v !== values[0] ? [values[0]] : [])),
  weighted: (pairs) => {
    const total = pairs.reduce((s, [w]) => s + w, 0);
    return makeGen((rng) => {
      let r = rng.next() * total;
      for (const [w, g] of pairs) {
        r -= w;
        if (r <= 0) return g.sample(rng);
      }
      return pairs[pairs.length - 1][1].sample(rng);
    });
  },
  string: ({ min = 0, max = 32, alphabet = ASCII_PRINTABLE } = {}) =>
    makeGen(
      (rng) => {
        const len = rng.int(min, max);
        let s = "";
        for (let i = 0; i < len; i++) s += alphabet[rng.int(0, alphabet.length - 1)];
        return s;
      },
      (s) => shrinkString(s, min),
    ),
  edgeString: ({ max = 48 } = {}) =>
    makeGen(
      (rng) => {
        if (rng.bool(0.35)) return rng.pick(EDGE_STRINGS);
        const len = rng.int(0, max);
        const pool = ASCII_PRINTABLE + "中文会话附件路径\n\r\t\u0000";
        let s = "";
        for (let i = 0; i < len; i++) s += pool[rng.int(0, pool.length - 1)];
        return s;
      },
      (s) => shrinkString(s, 0),
    ),
  array: (itemGen, { min = 0, max = 12 } = {}) =>
    makeGen(
      (rng) => {
        const len = rng.int(min, max);
        const out = [];
        for (let i = 0; i < len; i++) out.push(itemGen.sample(rng));
        return out;
      },
      (arr) => shrinkArray(arr, itemGen.shrink, min),
    ),
  record: (shape) => {
    const keys = Object.keys(shape);
    return makeGen(
      (rng) => {
        const obj = {};
        for (const k of keys) obj[k] = shape[k].sample(rng);
        return obj;
      },
      (obj) => {
        const out = [];
        for (const k of keys) {
          for (const s of shape[k].shrink(obj[k])) {
            out.push({ ...obj, [k]: s });
            if (out.length >= 32) return out;
          }
        }
        return out;
      },
    );
  },
  tuple: (...gens) =>
    makeGen(
      (rng) => gens.map((g) => g.sample(rng)),
      (tup) => {
        const out = [];
        for (let i = 0; i < gens.length; i++) {
          for (const s of gens[i].shrink(tup[i])) {
            const next = tup.slice();
            next[i] = s;
            out.push(next);
            if (out.length >= 32) return out;
          }
        }
        return out;
      },
    ),
  /** Generates arbitrary session JSONL entry graphs (trees, branches, retries, model changes, session_info, optional cycles). */
  sessionGraph: ({ maxTurns = 8, allowCycles = false, allowMeta = true } = {}) =>
    makeGen((rng) => {
      const entries = [];
      const ids = [];
      const n = rng.int(1, maxTurns * 2);
      let seq = 0;
      const nextId = (prefix) => `${prefix}${++seq}`;
      for (let i = 0; i < n; i++) {
        const parentId = ids.length === 0 ? null : rng.bool(0.15) ? null : rng.pick(ids);
        const roll = rng.next();
        if (allowMeta && roll < 0.12) {
          const id = nextId("si");
          entries.push({
            type: "session_info",
            id,
            parentId,
            name: rng.bool(0.35) ? "" : `Name_${rng.int(1, 5)}`,
          });
          ids.push(id);
        } else if (allowMeta && roll < 0.22) {
          const id = nextId("mc");
          entries.push({
            type: "model_change",
            id,
            parentId,
            provider: "anthropic",
            modelId: `claude-${rng.int(1, 4)}`,
          });
          ids.push(id);
        } else if (allowMeta && roll < 0.3) {
          const id = nextId("tl");
          entries.push({
            type: "thinking_level_change",
            id,
            parentId,
            thinkingLevel: rng.pick(["off", "low", "medium", "high"]),
          });
          ids.push(id);
        } else if (roll < 0.65) {
          const id = nextId("u");
          const text = rng.pick(["继续", `问题 ${seq}`, "修复 bug", "分析图片"]);
          entries.push({ type: "message", id, parentId, message: { role: "user", content: text } });
          ids.push(id);
        } else {
          const id = nextId("a");
          entries.push({
            type: "message",
            id,
            parentId,
            message: { role: "assistant", content: [{ type: "text", text: `回答 ${seq}` }] },
          });
          ids.push(id);
        }
      }
      if (allowCycles && entries.length >= 2 && rng.bool(0.5)) {
        entries[0].parentId = entries[entries.length - 1].id;
      }
      return entries;
    }, (entries) => shrinkArray(entries, null, 1)),
};

function fmtVal(val) {
  try {
    const s = JSON.stringify(val);
    return s && s.length > 420 ? s.slice(0, 420) + "…" : s;
  } catch {
    return String(val);
  }
}

function hashSeed(baseSeed, label) {
  let h = baseSeed >>> 0;
  for (let i = 0; i < label.length; i++) {
    h = Math.imul(h ^ label.charCodeAt(i), 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/**
 * Run a synchronous property test with deterministic seed and automatic shrinking.
 */
export function checkProperty(label, generator, predicate, { runs = DEFAULT_RUNS, seed, maxShrinks = 60 } = {}) {
  const actualSeed = (seed !== undefined ? seed : hashSeed(DEFAULT_SEED, label)) >>> 0;
  const rng = createRng(actualSeed);
  for (let i = 0; i < runs; i++) {
    const input = generator.sample(rng);
    let failed = null;
    try {
      const res = predicate(input, i);
      if (res === false) failed = new Error("Property returned false");
    } catch (err) {
      failed = err;
    }
    if (!failed) continue;

    // Shrink to minimal counterexample
    let bestInput = input;
    let bestErr = failed;
    let steps = 0;
    let improved = true;
    while (improved && steps < maxShrinks) {
      improved = false;
      for (const candidate of generator.shrink(bestInput)) {
        steps++;
        let candErr = null;
        try {
          const res = predicate(candidate, i);
          if (res === false) candErr = new Error("Property returned false");
        } catch (err) {
          candErr = err;
        }
        if (candErr) {
          bestInput = candidate;
          bestErr = candErr;
          improved = true;
          break;
        }
        if (steps >= maxShrinks) break;
      }
    }
    const err = new Error(
      `[PBT FAILED] ${label}\n` +
        `  seed: ${actualSeed} (run ${i + 1}/${runs}, shrinks=${steps})\n` +
        `  counterexample: ${fmtVal(bestInput)}\n` +
        `  reason: ${bestErr.message}`,
    );
    err.cause = bestErr;
    err.counterexample = bestInput;
    err.seed = actualSeed;
    throw err;
  }
}

/**
 * Run an asynchronous property test with deterministic seed and automatic shrinking.
 */
export async function checkPropertyAsync(
  label,
  generator,
  predicate,
  { runs = Math.min(DEFAULT_RUNS, 40), seed, maxShrinks = 30 } = {},
) {
  const actualSeed = (seed !== undefined ? seed : hashSeed(DEFAULT_SEED, label)) >>> 0;
  const rng = createRng(actualSeed);
  for (let i = 0; i < runs; i++) {
    const input = generator.sample(rng);
    let failed = null;
    try {
      const res = await predicate(input, i);
      if (res === false) failed = new Error("Property returned false");
    } catch (err) {
      failed = err;
    }
    if (!failed) continue;

    let bestInput = input;
    let bestErr = failed;
    let steps = 0;
    let improved = true;
    while (improved && steps < maxShrinks) {
      improved = false;
      for (const candidate of generator.shrink(bestInput)) {
        steps++;
        let candErr = null;
        try {
          const res = await predicate(candidate, i);
          if (res === false) candErr = new Error("Property returned false");
        } catch (err) {
          candErr = err;
        }
        if (candErr) {
          bestInput = candidate;
          bestErr = candErr;
          improved = true;
          break;
        }
        if (steps >= maxShrinks) break;
      }
    }
    const err = new Error(
      `[PBT FAILED] ${label}\n` +
        `  seed: ${actualSeed} (run ${i + 1}/${runs}, shrinks=${steps})\n` +
        `  counterexample: ${fmtVal(bestInput)}\n` +
        `  reason: ${bestErr.message}`,
    );
    err.cause = bestErr;
    err.counterexample = bestInput;
    err.seed = actualSeed;
    throw err;
  }
}
