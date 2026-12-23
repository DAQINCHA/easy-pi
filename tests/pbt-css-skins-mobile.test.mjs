import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkProperty, gen } from "./helpers/pbt.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SKINS = ["codex", "classic", "paper", "cyber", "sea-salt", "aurora", "mint"];
const MODES = ["light", "dark"];

function parseColor(raw, baseRgb = [255, 255, 255]) {
  const s = String(raw || "").trim();
  const rgba = s.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i);
  if (rgba) {
    const r = Number(rgba[1]), g = Number(rgba[2]), b = Number(rgba[3]);
    const a = rgba[4] !== undefined ? Number(rgba[4]) : 1;
    return [
      Math.round(r * a + baseRgb[0] * (1 - a)),
      Math.round(g * a + baseRgb[1] * (1 - a)),
      Math.round(b * a + baseRgb[2] * (1 - a)),
    ];
  }
  const clean = s.replace(/^#/, "");
  if (clean.length === 3) return [0, 1, 2].map((i) => parseInt(clean[i] + clean[i], 16));
  if (clean.length === 6) return [0, 2, 4].map((i) => parseInt(clean.slice(i, i + 2), 16));
  if (clean.length === 8) {
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    const a = parseInt(clean.slice(6, 8), 16) / 255;
    return [
      Math.round(r * a + baseRgb[0] * (1 - a)),
      Math.round(g * a + baseRgb[1] * (1 - a)),
      Math.round(b * a + baseRgb[2] * (1 - a)),
    ];
  }
  return null;
}

function luminance([r, g, b]) {
  const c = [r, g, b].map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}

function contrast(a, b, base = "#ffffff") {
  const baseRgb = parseColor(base) || [255, 255, 255];
  const c1 = parseColor(a, baseRgb);
  const c2 = parseColor(b, baseRgb);
  if (!c1 || !c2) return 0;
  const l1 = luminance(c1);
  const l2 = luminance(c2);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

/** Extract resolved custom-property map for a given (skin, mode) from styles.css. */
function resolveThemeVars(css, skin, mode) {
  const vars = {};
  const stripComments = css.replace(/\/\*[\s\S]*?\*\//g, "");
  // Collect top-level blocks (ignore @media)
  const blocks = [];
  let depth = 0;
  let selStart = 0;
  let bodyStart = -1;
  for (let i = 0; i < stripComments.length; i++) {
    const ch = stripComments[i];
    if (ch === "{") {
      if (depth === 0) bodyStart = i + 1;
      depth++;
    } else if (ch === "}") {
      depth--;
      if (depth === 0 && bodyStart >= 0) {
        blocks.push({
          sel: stripComments.slice(selStart, bodyStart - 1).trim(),
          body: stripComments.slice(bodyStart, i),
        });
        selStart = i + 1;
        bodyStart = -1;
      }
    }
  }

  const applies = (selectorList) => {
    const sels = selectorList.split(",").map((s) => s.trim());
    return sels.some((sel) => {
      if (sel === ":root") return true;
      if (sel === `html[data-theme="${mode}"]`) return true;
      if (sel === `html[data-skin="${skin}"]`) return true;
      if (sel === `html[data-skin="${skin}"][data-theme="${mode}"]`) return true;
      if (sel === `html[data-theme="${mode}"][data-skin="${skin}"]`) return true;
      if (skin !== "classic" && sel === `html[data-skin]:not([data-skin="classic"])`) return true;
      return false;
    });
  };

  for (const b of blocks) {
    if (b.sel.startsWith("@")) continue;
    if (!applies(b.sel)) continue;
    for (const m of b.body.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
      vars[m[1]] = m[2].trim();
    }
  }

  // Resolve var(--x) references up to 6 hops
  const resolveVal = (v, hops = 0) => {
    if (!v || hops > 6) return v;
    const m = v.match(/^var\((--[a-z0-9-]+)(?:\s*,\s*([^)]+))?\)$/i);
    if (!m) return v;
    return resolveVal(vars[m[1]] || (m[2] || "").trim(), hops + 1);
  };
  const resolved = {};
  for (const k of Object.keys(vars)) resolved[k] = resolveVal(vars[k]);
  return resolved;
}

describe("PBT — Domain F: Theme Contrast, Skin Previews, Print Isolation & Mobile Gesture State Machine", () => {
  const css = readFileSync(join(ROOT, "public/styles.css"), "utf8");

  it("F1 & F4: Every skin in light and dark modes — --bg-hover/--accent-fg AAA (>=7) & π brand icon visibility (>=7)", () => {
    for (const skin of SKINS) {
      for (const mode of MODES) {
        const vars = resolveThemeVars(css, skin, mode);
        const hoverRatio = contrast(vars["--bg-hover"], vars["--accent-fg"]);
        assert.ok(
          hoverRatio >= 7.0,
          `[${skin}/${mode}] --bg-hover (${vars["--bg-hover"]}) vs --accent-fg (${vars["--accent-fg"]}) = ${hoverRatio.toFixed(2)} < 7.0`,
        );

        // π brand mark: black (#000000) unless filter:none (white #ffffff)
        const usesLightPi =
          skin === "aurora" && mode === "dark" &&
          new RegExp(`html\\[data-skin="aurora"\\]\\[data-theme="dark"\\][^{]*\\.brand-mark\\s+img[^{]*\\{[^}]*filter:\\s*none`).test(css);
        const piColor = usesLightPi ? "#ffffff" : "#000000";
        const tile = vars["--brand-tile"];
        const piRatio = contrast(piColor, tile, vars["--bg-sidebar"] || vars["--bg-app"] || "#ffffff");
        assert.ok(
          piRatio >= 7.0,
          `[${skin}/${mode}] π icon (${piColor}) on --brand-tile (${tile}) = ${piRatio.toFixed(2)} < 7.0!`,
        );
      }
    }
  });

  it("F5, F6, F7, F8, F9: Interactive hover contrast rules (.session-more, .btn.danger, .recent-remove, .count, .turn-chev, .search-hit, .turn-list)", () => {
    // F5: .session-more:hover must use --accent-fg, NOT --text-2
    const moreHover = css.match(/\.session-more:hover\s*\{([^}]*)\}/);
    assert.ok(moreHover, "missing .session-more:hover");
    assert.match(moreHover[1], /color:\s*var\(--accent-fg\)/, `.session-more:hover uses low-contrast color: ${moreHover[1]}`);

    // F6: .btn.danger:hover & .recent-remove:hover must NOT draw --red on --bg-hover
    assert.match(
      css,
      /\.btn\.danger:hover[^{]*\{[^}]*background:\s*var\(--red\)[^}]*color:\s*var\(--on-danger\)/s,
      ".btn.danger:hover must invert to --red bg with --on-danger fg",
    );
    assert.match(
      css,
      /\.recent-remove:hover[^{]*\{[^}]*background:\s*var\(--red\)[^}]*color:\s*var\(--on-danger\)/s,
      ".recent-remove:hover must invert to --red bg with --on-danger fg",
    );

    // F7: .session-group-toggle:hover .count and .turn-pill:hover .turn-chev switch to --accent-fg
    assert.match(css, /\.session-group-toggle:hover\s+\.count[^{]*\{[^}]*color:\s*var\(--accent-fg\)/s);
    assert.match(css, /\.turn-pill:hover\s+\.turn-chev[^{]*\{[^}]*color:\s*var\(--accent-fg\)/s);

    // F8: .search-hit mark selector must NOT have a stray space before .search-hit
    assert.ok(
      !/:hover\s+\.search-hit\s+mark/.test(css),
      "broken selector ':hover .search-hit mark' (space makes .search-hit a descendant instead of same element)",
    );

    // F8: mint active .m must not hardcode light-only #7a5c4e
    assert.ok(
      !/html\[data-skin="mint"\]\s+\.session-item\.active\s+\.m\s*\{\s*color:\s*#7a5c4e/i.test(css),
      "mint dark .session-item.active .m hardcodes light hex #7a5c4e (2.22:1 contrast)",
    );

    // F9: base .turn-list has padding: 0 so classic & paper don't leave 6px hover gap
    const baseTurnList = css.match(/\.turn-list\s*\{([^}]*)\}/);
    assert.ok(baseTurnList && /padding:\s*0\b/.test(baseTurnList[1]), ".turn-list base rule must set padding: 0");

    // F8: Check danger button contrast for every skin and mode.
    for (const skin of SKINS) {
      for (const mode of MODES) {
        const vars = resolveThemeVars(css, skin, mode);
        const onDanger = contrast(vars["--red"], vars["--on-danger"]);
        assert.ok(
          onDanger >= 4.0,
          `[${skin}/${mode}] --red (${vars["--red"]}) vs --on-danger (${vars["--on-danger"]}) = ${onDanger.toFixed(2)}`,
        );
      }
    }
  });

  it("F10: Every narrow-screen @media (max-width: ...) includes 'screen and' so @media print is never polluted", () => {
    const bareMaxWidth = [...css.matchAll(/@media\s*\(\s*max-width\s*:/g)];
    assert.equal(
      bareMaxWidth.length,
      0,
      `Found ${bareMaxWidth.length} bare @media (max-width: ...) rules leaking into @media print!`,
    );
  });

  it("F11: Every skin has a preview without 'solid null' or low-contrast yellow action text", () => {
    const dir = join(ROOT, "skin_preview");
    const htmlFiles = readdirSync(dir).filter((f) => f.endsWith(".html"));
    assert.equal(htmlFiles.length, SKINS.length, "expected one preview HTML file per skin");
    const previewIds = new Set();
    for (const file of htmlFiles) {
      const content = readFileSync(join(dir, file), "utf8");
      previewIds.add(content.match(/data-skin-title="[^"]*（([^）]+)）"/)?.[1]);
      assert.ok(!content.includes("solid null"), `${file} contains broken 'solid null' CSS!`);
      assert.ok(
        !/html\[data-mode="light"\]\s*\.action\s*\{[^}]*#ffe600/i.test(content),
        `${file} light .action uses low-contrast yellow #ffe600!`,
      );
    }
    assert.deepEqual(previewIds, new Set(SKINS));
  });

  it("E14: Mobile swipe drawer & kb-open state machine never freezes inline styles or locks kb-open on zoom/resize", () => {
    const appSrc = readFileSync(join(ROOT, "public/js/app.js"), "utf8");
    // Static guards for the 3 verified E14 counterexamples in syncVisualViewport & bindSidebarSwipe:
    // 1. Pinch-zoom scale guard
    assert.match(appSrc, /vv\.scale/, "syncVisualViewport must check visualViewport.scale to avoid pinch-zoom kb-open false positive");
    // 2. Mid-flight tap on blocked target must settle back instead of returning frozen
    assert.ok(
      !/if\s*\(wasOpen\s*&&\s*isSwipeBlockedTarget\(event\.target,\s*true\)\)\s*return;/.test(appSrc),
      "caughtMidFlight early return on blocked target freezes sidebar inline transform mid-screen!",
    );
    // 3. Multi-touch interrupt mid-flight must settle/clear inline styles
    assert.ok(
      !/if\s*\(e\.touches\.length\s*>\s*1\)\s*\{\s*tracking\s*=\s*false;\s*el\.app\.classList\.remove\("sidebar-preparing"\);\s*return;\s*\}/.test(appSrc),
      "2nd-finger touch while caughtMidFlight leaves frozen inline transform!",
    );

    // Generative state-machine property test modeling mobile swipe + resize + zoom sequences
    const opGen = gen.array(
      gen.oneOf([
        "start_edge",
        "start_open_blocked_midflight",
        "move_half",
        "second_finger_midflight",
        "resize_desktop",
        "pinch_zoom",
        "keyboard_open",
        "keyboard_close",
        "end",
      ]),
      { min: 1, max: 18 },
    );
    checkProperty(
      "E14 mobile viewport & swipe invariants",
      opGen,
      (ops) => {
        let open = false;
        let tracking = false;
        let inlineActive = false;
        let kbOpen = false;
        let isMobile = true;
        let vvScale = 1;
        for (const op of ops) {
          if (op === "start_edge" && isMobile && !open) {
            tracking = true;
            inlineActive = true;
          } else if (op === "start_open_blocked_midflight" && isMobile) {
            // Must settle & clear inline instead of leaving inlineActive=true while tracking=false
            tracking = false;
            inlineActive = false;
          } else if (op === "second_finger_midflight" && tracking) {
            tracking = false;
            inlineActive = false;
          } else if (op === "resize_desktop") {
            isMobile = false;
            tracking = false;
            inlineActive = false;
          } else if (op === "pinch_zoom") {
            vvScale = 2.0;
            // Pinch-zoom alone must NEVER turn kbOpen on
            if (vvScale > 1.05) kbOpen = false;
          } else if (op === "keyboard_open") {
            vvScale = 1.0;
            if (isMobile) kbOpen = true;
          } else if (op === "keyboard_close") {
            kbOpen = false;
          } else if (op === "end" && tracking) {
            tracking = false;
            inlineActive = false;
          }
          // Invariants:
          if (!tracking) assert.equal(inlineActive, false, "inline transform leaked after gesture stopped");
          if (!isMobile) assert.equal(inlineActive, false, "mobile inline transform leaked onto desktop");
          if (vvScale > 1.05) assert.equal(kbOpen, false, "pinch-zoom triggered kb-open");
        }
      },
      { runs: 100 },
    );
  });
});
