import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { loadApp } from "./helpers/frontend.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const CSS = readFileSync(join(ROOT, "public/styles.css"), "utf8");

function parseRules() {
  const rules = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(CSS))) {
    const selectors = m[1].replace(/\/\*[\s\S]*?\*\//g, " ").replace(/@(?:media|supports|layer)[^{]*/g, " ").trim();
    if (!selectors || selectors.startsWith("@")) continue;
    const body = m[2];
    const color = (body.match(/(?:^|;)\s*color:\s*([^;]+)/m) || [])[1];
    const spinColor = (body.match(/(?:^|;)\s*--spin-color:\s*([^;]+)/m) || [])[1];
    const background = (body.match(/(?:^|;)\s*background:\s*([^;]+)/m) || [])[1];
    const borderColor = (body.match(/(?:^|;)\s*border-color:\s*([^;]+)/m) || [])[1];
    for (const selector of selectors.split(",").map((s) => s.trim()).filter(Boolean)) {
      rules.push({
        selector,
        index: m.index,
        color: color ? color.trim() : "",
        spinColor: spinColor ? spinColor.trim() : "",
        background: background ? background.trim() : "",
        borderColor: borderColor ? borderColor.trim() : "",
      });
    }
  }
  return rules;
}

function specificity(selector) {
  let id = 0, cls = 0, typ = 0;
  const tokens = [];
  const re = /::?[a-zA-Z-]+(?:\(([^()]*)\))?|\.[a-zA-Z0-9_-]+|#[a-zA-Z0-9_-]+|[a-zA-Z][a-zA-Z0-9-]*/g;
  let m;
  while ((m = re.exec(selector))) {
    tokens.push(m[0]);
    const tok = m[0];
    if (tok.startsWith("#")) id += 1;
    else if (tok.startsWith(".")) cls += 1;
    else if (tok.startsWith("::")) typ += 1;
    else if (tok.startsWith(":")) {
      const name = tok.slice(1).split("(")[0];
      const arg = m[1];
      if (name === "where") continue;
      if (name === "is" || name === "not" || name === "has") {
        const inner = String(arg || "").split(",").map((s) => s.trim()).filter(Boolean).map(specificity);
        if (inner.length) {
          inner.sort((a, b) => b.id - a.id || b.cls - a.cls || b.typ - a.typ);
          id += inner[0].id; cls += inner[0].cls; typ += inner[0].typ;
        }
      } else cls += 1;
    } else typ += 1;
  }
  return { id, cls, typ, tokens };
}

function better(a, b) {
  return (a.spec.id - b.spec.id) || (a.spec.cls - b.spec.cls) || (a.spec.typ - b.spec.typ) || (a.index - b.index);
}

function matches(selector, classes, hover, focus) {
  const parts = selector.split(/\s+/);
  const leaf = parts.at(-1);
  if (!leaf || !leaf.startsWith(".session-action")) return false;
  if (leaf.includes(":hover") && !hover) return false;
  if (leaf.includes(":focus-visible") && !focus) return false;
  if (leaf.includes(".pin") && !classes.includes("pin")) return false;
  if (leaf.includes(".on") && !classes.includes("on")) return false;
  const wrap = parts.length > 1 ? parts[0] : "";
  if (wrap.includes(":not(.active)") && classes.includes("in-active-wrap")) return false;
  if (wrap.includes(".session-wrap.active") && !classes.includes("in-active-wrap")) return false;
  if (wrap.includes(":not(.running)") && classes.includes("running")) return false;
  if (wrap.includes(":hover") && !classes.includes("wrap-hover")) return false;
  if (wrap.includes(":focus-within") && !classes.includes("wrap-focus")) return false;
  return true;
}

function winningProp(classes, hover, focus, prop) {
  const hits = parseRules()
    .filter((rule) => rule[prop] && matches(rule.selector, classes, hover, focus))
    .map((rule) => ({ ...rule, spec: specificity(rule.selector) }));
  assert.ok(hits.length, "no " + prop + " rule for " + classes.join(".") + " hover=" + hover);
  hits.sort(better);
  return hits.at(-1);
}

describe("sidebar session actions and list scrollbar", () => {
  it("keeps selected-row icons readable at rest, and forces high-contrast icons on hover/focus without borders", () => {
    // Also verify sessionItemHtml stamps .active onto .session-wrap directly (eliminating :has())
    const app = loadApp();
    app.state.key = "s:a";
    const activeHtml = app.sessionItemHtml({ id: "a", file: "/ws/a.jsonl", name: "A", modified: new Date().toISOString() });
    assert.match(activeHtml, /class="session-wrap active"/);
    const idleHtml = app.sessionItemHtml({ id: "b", file: "/ws/b.jsonl", name: "B", modified: new Date().toISOString() });
    assert.doesNotMatch(idleHtml, /class="session-wrap[^"]*active/);

    const rest = winningProp(["in-active-wrap"], false, false, "color");
    assert.match(rest.color, /var\(--text-selected\)/);
    assert.ok(rest.spec.cls >= 4, "resting selected color should be .session-wrap.active:not(.running) .session-action");

    const hover = winningProp(["in-active-wrap"], true, false, "color");
    assert.equal(hover.color, "var(--accent-fg)");
    const hoverBg = winningProp(["in-active-wrap"], true, false, "background");
    assert.match(hoverBg.background, /var\(--bg-hover\)/);
    assert.ok(better({ spec: hover.spec, index: hover.index }, { spec: rest.spec, index: rest.index }) > 0);

    const focus = winningProp(["in-active-wrap"], false, true, "color");
    assert.equal(focus.color, "var(--accent-fg)");

    const unselected = winningProp([], true, false, "color");
    assert.equal(unselected.color, "var(--accent-fg)");

    const pinOnSelected = winningProp(["in-active-wrap", "pin", "on"], true, false, "color");
    assert.equal(pinOnSelected.color, "var(--accent-fg)");

    // Unselected row button hover distinguishes itself from the --bg-hover row via color-mix, with no borders
    const unselectedBg = winningProp([], true, false, "background");
    assert.match(unselectedBg.background, /color-mix\(in srgb,\s*var\(--bg-hover\)\s*78%,\s*var\(--accent-fg\)\)/);
    const grouped = CSS.match(/\.session-action:hover[^{]*\{([^}]*)\}/);
    assert.ok(grouped, "missing .session-action:hover rule");
    assert.match(grouped[1], /background:\s*var\(--bg-hover\)/);
    assert.match(grouped[1], /color:\s*var\(--accent-fg\)/);
    assert.doesNotMatch(grouped[1], /border(-color)?:\s*[^;]*var\(--ink\)/);
    const base = CSS.match(/(?:^|\n)\.session-action\s*\{([^}]*)\}/);
    assert.ok(base, "missing .session-action rule");
    assert.doesNotMatch(base[1], /border(-color)?\s*:/);
  });

  it("keeps the selected row's actions hidden until hover, but readable on the selected background", () => {
    const action = parseRules().filter((r) => r.selector === ".session-wrap.active:not(.running) .session-action");
    assert.ok(action.length, "missing .session-wrap.active:not(.running) .session-action rule");
    assert.match(action[0].color, /var\(--text-selected\)/);
    const activeRule = CSS.match(/\.session-wrap\.active:not\(\.running\) \.session-action[^{]*\{([^}]*)\}/);
    assert.ok(activeRule, "missing selected-row action rule");
    assert.doesNotMatch(activeRule[1], /opacity/);
    assert.match(CSS, /\.session-wrap\.running \.session-action\s*\{[^}]*opacity:\s*0/);
  });

  it("keeps the running spinner readable on the selected session row", () => {
    const rules = parseRules();
    const selectedSpin = rules.filter((rule) => rule.selector === ".session-item.active .session-spin");
    assert.equal(selectedSpin.length, 1, "missing .session-item.active .session-spin rule");
    assert.match(selectedSpin[0].spinColor, /var\(--text-selected\)/);

    const base = rules.find((rule) => rule.selector === ".session-spin");
    assert.ok(base, "missing .session-spin base rule");
    assert.ok(
      better(
        { spec: specificity(selectedSpin[0].selector), index: selectedSpin[0].index },
        { spec: specificity(base.selector), index: base.index },
      ) > 0,
    );
    const baseBlock = CSS.match(/(?:^|\n)\.session-spin\s*\{([^}]*)\}/);
    assert.ok(baseBlock);
    assert.match(baseBlock[1], /--spin-color:\s*var\(--text-3\)/);
    assert.match(baseBlock[1], /border-radius:\s*50%/);
    assert.match(baseBlock[1], /repeating-conic-gradient\(/);
    assert.match(baseBlock[1], /mask:\s*radial-gradient/);
    assert.match(baseBlock[1], /animation:\s*spin 2\.4s linear infinite/);

    const selectedBg = rules
      .filter((rule) => rule.selector === ".session-item.active" || rule.selector === ".session-item:hover")
      .map((rule) => ({ ...rule, spec: specificity(rule.selector) }))
      .sort(better)
      .at(-1);
    assert.equal(selectedBg.selector, ".session-item.active");
    assert.match(selectedBg.background, /var\(--bg-selected\)/);
    assert.equal(rules.some((rule) => rule.selector === ".session-item.active:hover"), false);

    const dark = CSS.slice(CSS.indexOf('html[data-theme="dark"]'), CSS.indexOf('html[data-theme="light"]'));
    const light = CSS.slice(CSS.indexOf('html[data-theme="light"]'));
    assert.match(dark, /--bg-selected:\s*#ffffff;[\s\S]*?--text-selected:\s*#000000;/);
    assert.match(light, /--bg-selected:\s*#111111;[\s\S]*?--text-selected:\s*#ffffff;/);
  });

  it("does not let standard scrollbar properties override the thin square webkit thumb", () => {
    const layout = [];
    const re = /\.session-scroll\s*\{([^}]*)\}/g;
    let m;
    while ((m = re.exec(CSS))) {
      const before = CSS.lastIndexOf("@supports", m.index);
      const inFirefoxOnly =
        before !== -1 &&
        CSS.slice(before, m.index).includes("not selector(::-webkit-scrollbar)") &&
        !CSS.slice(before, m.index).includes("}");
      layout.push({ body: m[1], inFirefoxOnly, index: m.index });
    }
    const chromium = layout.filter((rule) => !rule.inFirefoxOnly);
    assert.ok(chromium.length);
    for (const rule of chromium) {
      assert.doesNotMatch(rule.body, /scrollbar-width/);
      assert.doesNotMatch(rule.body, /scrollbar-color/);
    }
    assert.match(CSS.match(/\.session-scroll::-webkit-scrollbar\s*\{[^}]*\}/)[0], /width:\s*10px/);
    const hidden = CSS.match(/\.session-scroll::-webkit-scrollbar-thumb\s*\{[^}]*\}/)[0];
    assert.match(hidden, /background:\s*var\(--session-scroll-thumb\)/);
    assert.match(hidden, /border:\s*3px solid transparent/);
    assert.match(hidden, /border-radius:\s*var\(--radius\)/);
    assert.match(hidden, /background-clip:\s*content-box/);
    assert.doesNotMatch(hidden, /transition\s*:/);
    assert.match(CSS, /(?:^|\n)::-webkit-scrollbar-thumb \{ background: var\(--scroll-thumb\); border: 3px solid transparent; border-radius: var\(--radius\);/);
  });

  it("fades the thumb via a registered color on the scroller, not a fake thumb transition", () => {
    const prop = CSS.match(/@property --session-scroll-thumb\s*\{([^}]*)\}/);
    assert.ok(prop);
    assert.match(prop[1], /syntax:\s*"<color>"/);
    assert.match(prop[1], /inherits:\s*true/);
    assert.match(prop[1], /initial-value:\s*transparent/);

    const layout = CSS.match(/\.session-scroll\s*\{([^}]*)\}/);
    assert.match(layout[1], /--session-scroll-thumb:\s*transparent/);
    assert.match(layout[1], /transition:\s*--session-scroll-thumb 200ms/);
    assert.doesNotMatch(layout[1], /scrollbar-width|scrollbar-color/);
    assert.match(CSS, /\.session-scroll\.is-scrolling\s*\{[^}]*--session-scroll-thumb:\s*var\(--scroll-thumb\)/);
    assert.match(CSS, /@media \(prefers-reduced-motion:\s*reduce\)\s*\{[^}]*\.session-scroll[^{]*\{[^}]*transition:\s*none/);

    const thumbs = [...CSS.matchAll(/--scroll-thumb:\s*(#[0-9a-fA-F]{6})/g)].map((m) => m[1]);
    assert.ok(thumbs.length >= 2);
  });

  it("keeps the sidebar search hard offset shadow at rest, without a click outline", () => {
    const search = CSS.match(/(?:^|\n)\.search\s*\{([^}]*)\}/);
    assert.ok(search);
    assert.match(search[1], /box-shadow:\s*var\(--shadow-soft\)/);
    assert.match(search[1], /height:\s*32px/);
    assert.doesNotMatch(CSS, /\.search:focus-within[^\{]*\{[^}]*outline\s*:/);
    assert.doesNotMatch(CSS, /\.search:has\([^)]*focus-visible/);
    const dark = CSS.slice(CSS.indexOf('html[data-theme="dark"]'), CSS.indexOf('html[data-theme="light"]'));
    const light = CSS.slice(CSS.indexOf('html[data-theme="light"]'));
    assert.match(dark, /--shadow-soft:\s*3px 3px 0 var\(--shadow-color\)/);
    assert.match(light, /--shadow-soft:\s*3px 3px 0 var\(--shadow-color\)/);
    assert.match(dark, /--shadow-color:\s*#333333/);
    assert.match(light, /--shadow-color:\s*#111111/);
  });

  it("binds a single scroll listener, shows on scroll, and does not show on hover", () => {
    const app = loadApp();
    let scrollListeners = 0;
    const origAdd = app.el.sessionList.addEventListener.bind(app.el.sessionList);
    app.el.sessionList.addEventListener = (type, fn, opts) => {
      assert.notEqual(type, "mouseenter", "scrollbar must not trigger on mouseenter");
      assert.notEqual(type, "mouseover", "scrollbar must not trigger on mouseover");
      if (type === "scroll") {
        scrollListeners += 1;
        assert.equal(opts?.passive, true, "scroll listener must be passive");
      }
      return origAdd(type, fn, opts);
    };
    app.bindAutoHideScrollbar(app.el.sessionList, ["scroll"], false);
    app.bindAutoHideScrollbar(app.el.sessionList, ["scroll"], false);
    assert.equal(scrollListeners, 1, "must bind scroll listener only once (idempotent)");

    assert.equal(app.el.sessionList.classList.contains("is-scrolling"), false);
    app.el.sessionList.emit("scroll");
    assert.equal(app.el.sessionList.classList.contains("is-scrolling"), true);
  });
});
