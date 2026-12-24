import { expect, test } from "bun:test";
import { MAX_MARKDOWN_BYTES, MAX_QUOTE_DEPTH, renderMarkdown, safeUrl } from "./markdown";

test("raw HTML is escaped, never passed through", () => {
  const out = renderMarkdown('<script>alert(1)</script>\n\n<img src=x onerror="alert(1)">');
  expect(out).not.toContain("<script");
  expect(out).not.toContain("<img");
  expect(out).toContain("&#60;script&#62;");
});

test("unsafe link schemes are dropped", () => {
  for (const u of ["javascript:alert(1)", "JaVaScRiPt:x", "data:text/html,x", "vbscript:x", "java\tscript:x", "//evil.test/x"]) {
    expect(safeUrl(u)).toBeNull();
  }
  for (const u of ["https://a.test/x", "./img.png", "img.png", "/x", "#top", "mailto:a@b.c"]) expect(safeUrl(u)).toBe(u);
  const out = renderMarkdown("[x](javascript:alert(1)) ![y](data:image/png;base64,AA)");
  expect(out).not.toContain("href=");
  expect(out).not.toContain("<img");
});

test("attribute values can't be broken out of", () => {
  const out = renderMarkdown('[a](https://x.test/"onmouseover="alert(1)) ![b"c](./a"b.png)');
  expect(out).not.toMatch(/"\s*onmouseover/);
  expect(out).toContain('alt="b&#34;c"');
});

test("basic markup", () => {
  const out = renderMarkdown("# Title\n\nSome **bold** and *it* and `co*de*`\n\n- a\n- b\n\n1. one\n\n```\n<x>\n```\n\n> quoted\n\n---\n[link](https://a.test/a_b_c)");
  expect(out).toContain("<h1>Title</h1>");
  expect(out).toContain("<strong>bold</strong>");
  expect(out).toContain("<em>it</em>");
  expect(out).toContain("<code>co*de*</code>");
  expect(out).toContain("<ul><li>a</li><li>b</li></ul>");
  expect(out).toContain("<ol><li>one</li></ol>");
  expect(out).toContain("<pre><code>&#60;x&#62;</code></pre>");
  expect(out).toContain("<blockquote><p>quoted</p></blockquote>");
  expect(out).toContain("<hr>");
  expect(out).toContain('href="https://a.test/a_b_c"');
});

test("blockquotes nest at most MAX_QUOTE_DEPTH deep; deeper > is text", () => {
  const html = renderMarkdown(">".repeat(20_000) + " <x>");
  expect(html.match(/<blockquote>/g)?.length).toBe(MAX_QUOTE_DEPTH);
  expect(html).toContain("&#62;".repeat(10));
  expect(html).toContain("&#60;x&#62;");
  expect(html).not.toContain("<x>");
});

test("inline markup takes linear time on adversarial input", () => {
  const units = ["*a ", "_a ", "**a ", "~~a ", "[", "![", "[a](", "`a ", "*_~[`("];
  for (const unit of units) {
    const s = unit.repeat(Math.floor(MAX_MARKDOWN_BYTES / unit.length));
    // The fastest of three, so a busy machine's pauses don't count.
    let best = Infinity;
    for (let i = 0; i < 3; i++) {
      const t = performance.now();
      renderMarkdown(s);
      best = Math.min(best, performance.now() - t);
    }
    // Quadratic versions took 0.7-1.6 s on 120 KB (several seconds on 256 KB); linear ones a few ms on 256 KB.
    expect(best).toBeLessThan(500);
  }
});

test("emphasis still renders, and can't cross its own delimiter", () => {
  expect(renderMarkdown("*a* _b_ **c** ~~d~~")).toBe("<p><em>a</em> <em>b</em> <strong>c</strong> <del>d</del></p>");
  expect(renderMarkdown("**a*b**")).toBe("<p>**a*b**</p>");
  expect(renderMarkdown("[![i](/i.png)](/x)")).toBe('<p><a href="/x" rel="noopener noreferrer"><img alt="i" src="/i.png"></a></p>');
});

test("bodies over MAX_MARKDOWN_BYTES get a note, not a render", () => {
  const html = renderMarkdown("<b>x</b>".repeat(MAX_MARKDOWN_BYTES / 8 + 1));
  expect(html).toContain("too large to show here");
  expect(html).not.toContain("x</b>");
  // Counted in bytes: multi-byte characters count fully.
  expect(renderMarkdown("é".repeat(MAX_MARKDOWN_BYTES / 2 + 1))).toContain("too large to show here");
  expect(renderMarkdown("é".repeat(MAX_MARKDOWN_BYTES / 2 - 1))).not.toContain("too large to show here");
});
