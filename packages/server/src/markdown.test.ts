import { expect, test } from "bun:test";
import { renderMarkdown, safeUrl } from "./markdown";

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
