import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { checkProperty, gen } from "./helpers/pbt.mjs";
import {
  escapeHtml,
  parseAttachmentBlock,
  parseSkillBlock,
  renderMarkdown,
  renderMarkdownIncremental,
  resolveMarkdownFileHref,
} from "../public/js/markdown.js";

describe("PBT — Domain E (Markdown): XSS Safety, Stash Nesting, Block Grammar & Linear Time", () => {
  it("E6: renderMarkdown never emits raw <script>, inline on*= handlers, or javascript:/data: hrefs", () => {
    checkProperty(
      "E6 markdown XSS safety",
      gen.edgeString({ max: 140 }),
      (src) => {
        const html = renderMarkdown(src);
        assert.ok(!/<script\b/i.test(html), `raw <script> emitted: ${html}`);
        assert.ok(!/<iframe\b/i.test(html), `raw <iframe> emitted: ${html}`);
        assert.ok(!/<[^>]*\son[a-z]+\s*=/i.test(html), `event handler attribute emitted: ${html}`);
        assert.ok(!/href\s*=\s*"\s*(javascript|vbscript|data):/i.test(html), `unsafe href emitted: ${html}`);
        assert.ok(!/src\s*=\s*"\s*(javascript|vbscript|data):/i.test(html), `unsafe src emitted: ${html}`);
      },
      { runs: 250 },
    );
  });

  it("E7: nested inline constructs never leak NUL stash tokens; images include referrerpolicy; /api/ links blocked", () => {
    const cases = [
      "[`code`](https://example.com)",
      "[![alt](https://a.test/i.png)](https://b.test/page)",
      "https://example.com/`foo`",
      "[Wiki](https://en.wikipedia.org/wiki/Foo_(bar))",
      "**https://example.com/bold**",
    ];
    for (const src of cases) {
      const html = renderMarkdown(src);
      assert.ok(!html.includes("\u0000") && !html.includes("\uE000"), `placeholder leaked for ${JSON.stringify(src)} -> ${html}`);
    }
    const nulAttack = renderMarkdown("raw \u00000\u0000 and `code`");
    assert.ok(!nulAttack.includes("raw <code>"), `raw NUL hijacked stash[0]: ${nulAttack}`);
    assert.ok(renderMarkdown("[`code`](https://example.com)").includes("<code>code</code>"));
    assert.ok(renderMarkdown("[Wiki](https://en.wikipedia.org/wiki/Foo_(bar))").includes('href="https://en.wikipedia.org/wiki/Foo_(bar)"'));
    assert.ok(renderMarkdown("![pic](https://a.test/x.png)").includes('referrerpolicy="no-referrer"'));
    assert.ok(!renderMarkdown("[del](/api/session/delete)").includes('href="/api/session/delete"'));

    checkProperty(
      "E7 arbitrary markdown never leaks internal stash tokens",
      gen.array(
        gen.oneOf([
          "`code`",
          "[`a`](https://example.com)",
          "![i](https://a.test/1.png)",
          "https://a.test/p_(1)",
          "**bold**",
          "text",
        ]),
        { min: 1, max: 10 },
      ),
      (parts) => {
        const html = renderMarkdown(parts.join(" "));
        assert.ok(!html.includes("\u0000") && !html.includes("\uE000"), `sentinel leaked: ${html}`);
      },
      { runs: 120 },
    );
  });

  it("E8: code fences with info strings, tab/1-space nested lists, pipe-in-code tables & nested </skill> parse cleanly", () => {
    // Code fence with space/meta in info string must NOT invert subsequent fences
    const fenced = "```js title=demo\nconst x = 1;\n```\n\nplain paragraph\n\n```py\ny = 2\n```";
    const fencedHtml = renderMarkdown(fenced);
    assert.ok(fencedHtml.includes("<p>plain paragraph</p>"), `fence inverted: ${fencedHtml}`);

    // Tab-indented & 1-space-indented nested lists must not chop '-' marker
    const listHtml = renderMarkdown("- parent\n\t- child\n- second\n - nested");
    assert.ok(listHtml.includes("<li>child</li>") || listHtml.includes("<ul><li>child"), `tab list corrupted: ${listHtml}`);

    // Table with pipe inside inline code stays 2 columns
    const tblHtml = renderMarkdown("| expr | desc |\n| --- | --- |\n| `a | b` | union |");
    assert.ok(tblHtml.includes("<code>a | b</code>"), `table split pipe inside code: ${tblHtml}`);

    // parseSkillBlock must not truncate at inner </skill> line
    const skillText =
      '<skill name="demo" location="/tmp/SKILL.md">\nReferences are relative to /tmp.\n\nExample:\n</skill>\nmore docs\n</skill>\n\nreal user prompt';
    const parsed = parseSkillBlock(skillText);
    assert.ok(parsed, "skill block not parsed");
    assert.equal(parsed.userMessage, "real user prompt");
    assert.ok(parsed.content.includes("more docs"));
  });

  it("E8: linear-time parsing on adversarial table separators & unclosed links (no ReDoS)", () => {
    checkProperty(
      "E8 markdown linear time",
      gen.int(500, 2500),
      (n) => {
        const doc = `| h1 | h2 |\n| ${"-".repeat(n)} x\n\n${"[a](".repeat(200)}end`;
        const t0 = performance.now();
        renderMarkdown(doc);
        const ms = performance.now() - t0;
        assert.ok(ms < 30, `renderMarkdown took ${ms.toFixed(1)}ms on n=${n}`);
      },
      { runs: 12 },
    );
  });

  it("Historical da30ea7 / a9a3ca2 / c77ffa5: attachment block, escapeHtml & local file href properties", () => {
    checkProperty(
      "escapeHtml neutralizes all 5 HTML metacharacters",
      gen.edgeString({ max: 80 }),
      (raw) => {
        const esc = escapeHtml(raw);
        assert.ok(!/[<>"']/.test(esc));
      },
      { runs: 100 },
    );

    checkProperty(
      "resolveMarkdownFileHref never accepts javascript/data/http/api URLs",
      gen.oneOf([
        "javascript:alert(1)",
        "data:text/html,hi",
        "https://example.com/a.md",
        "http://127.0.0.1/a.md",
        "/api/file?path=x",
        "#section",
        "mailto:a@b.com",
      ]),
      (href) => {
        assert.equal(resolveMarkdownFileHref(href), null);
      },
      { runs: 30 },
    );

    // Attachment parser round-trip with spaces and Chinese filenames
    checkProperty(
      "attachment block round-trip",
      gen.tuple(
        gen.string({ min: 0, max: 30, alphabet: "你好世界 hello 123\n" }),
        gen.string({ min: 1, max: 20, alphabet: "报告a1_-. " }),
      ),
      ([prefix, rawName]) => {
        const cleaned = rawName.trim().replace(/\s+/g, " ");
        const name = !cleaned || /^\.+$/.test(cleaned) ? "doc.txt" : cleaned;
        const full =
          (prefix.trim() ? prefix.trim() + "\n\n" : "") +
          "请读取以下附件（文件已保存，请用工具打开下面提供的绝对路径；不要假设文件内容已经贴在消息里）：\n" +
          `- ${name}：/tmp/uploads/20261201-abcd1234-${name}`;
        const parsed = parseAttachmentBlock(full);
        assert.ok(parsed, `failed to parse generated attachment block: ${full}`);
        assert.equal(parsed.files.length, 1);
        assert.equal(parsed.files[0].name, name);
      },
      { runs: 40 },
    );
  });

  it("Incremental Equivalence Theorem: renderMarkdownIncremental === renderMarkdown on every streaming cutpoint", () => {
    const blockGen = gen.oneOf(
      gen.constant("## Section Title\n\nParagraph with **bold**, `code`, and [link](https://example.com/a(1))."),
      gen.constant("```js\nconst x = 1;\n// comment\nreturn x + 2;\n```"),
      gen.constant("| A | B |\n| --- | --- |\n| `a|b` | 2 |\n| 3 | 4 |"),
      gen.constant("> quoted line 1\n> quoted line 2"),
      gen.constant("- [x] done\n  - nested\n- [ ] todo"),
      gen.constant("---"),
      gen.string({ min: 1, max: 40, alphabet: "abc *`[]()\n#-|>" }),
    );
    checkProperty(
      "incremental markdown byte-equivalence",
      gen.tuple(gen.array(blockGen, { min: 1, max: 8 }), gen.array(gen.int(1, 25), { min: 4, max: 16 })),
      ([blocks, steps]) => {
        const doc = blocks.join("\n\n");
        let incState = null;
        let pos = 0;
        for (const step of steps) {
          pos = Math.min(doc.length, pos + step);
          const prefix = doc.slice(0, pos);
          const res = renderMarkdownIncremental(prefix, incState);
          incState = res.state;
          const incHtml = incState.blocks.map((b) => b.html).join("");
          const fullHtml = renderMarkdown(prefix);
          assert.equal(incHtml, fullHtml, `mismatch at prefix len ${pos}`);
          if (pos === doc.length) break;
        }
        const finalRes = renderMarkdownIncremental(doc, incState);
        assert.equal(finalRes.state.blocks.map((b) => b.html).join(""), renderMarkdown(doc));
      },
      { runs: 80 },
    );
  });
});
