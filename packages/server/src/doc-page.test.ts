import { expect, test } from "bun:test";
import { DOC_APP_SOURCE, DOC_LIB_SOURCE, renderDocEditorPage } from "./doc-page";
import { renderMarkdown, safeUrl } from "./markdown";

type Hunk = { start: number; end: number; text: string };
type Lib = {
  renderMarkdown(md: string): string;
  safeUrl(u: string): string | null;
  hunk(a: string, b: string): Hunk | null;
  hunks(a: string, b: string): Hunk[];
  merge(base: string, local: string, remote: string, s: number, e: number): { text: string; selStart: number; selEnd: number };
  replaceOnce(t: string, o: string, n: string): string | null;
  patchFor(from: string, to: string): { oldText: string; newText: string } | null;
};
// The browser source, run here as it runs in the page.
const lib = new Function(`${DOC_LIB_SOURCE}; return gunkDoc;`)() as Lib;

function applyHunks(a: string, hs: Hunk[]): string {
  let out = "";
  let i = 0;
  for (const h of hs) {
    expect(h.start).toBeGreaterThanOrEqual(i);
    out += a.slice(i, h.start) + h.text;
    i = h.end;
  }
  return out + a.slice(i);
}

/** A seeded PRNG, so a failure reproduces. */
function rng(seed: number) {
  return () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
}
function edit(r: () => number, s: string, n = 1 + Math.floor(r() * 3)): string {
  const alphabet = "ab \n#*-x";
  for (let k = 0; k < n; k++) {
    const at = Math.floor(r() * (s.length + 1));
    const del = r() < 0.5 ? Math.floor(r() * 4) : 0;
    let ins = "";
    for (let j = Math.floor(r() * 4); j > 0; j--) ins += alphabet[Math.floor(r() * alphabet.length)];
    s = s.slice(0, at) + ins + s.slice(at + del);
  }
  return s;
}

test("the inline script can't end its <script> element early", () => {
  for (const src of [DOC_LIB_SOURCE, DOC_APP_SOURCE]) {
    expect(src.toLowerCase()).not.toContain("</script");
    expect(src).not.toContain("<!--");
  }
});

test("the client Markdown renderer matches the server's", () => {
  const corpus = [
    "# Title\n\nPara with **bold**, *it*, _it_, ~~del~~ and `code <b>`.",
    "- a\n- b\n  continued\n\n1. one\n2) two\n\n---\n\n> quote\n> > nested\n\ntext",
    "```js\n<script>alert(1)</script>\n```\n~~~\nraw\n~~~",
    "[ok](https://x.test/a?b=1&c=2) [bad](javascript:alert(1)) [rel](./file.txt) [proto](//evil) ![img](./i.png) [![a](b.png)](https://c)",
    '<img src=x onerror=alert(1)> " \' & <',
    "line one\nline two\n\n#nospace\n###### h6 ###",
    ">".repeat(40) + " deep",
    "**a*b**c* _x_y_ snake_case_word \u0000null",
    "a\r\nb\rc",
    "x".repeat(300 * 1024),
  ];
  for (const md of corpus) expect(lib.renderMarkdown(md)).toBe(renderMarkdown(md));
  for (const u of ["https://a", "mailto:a@b", "javascript:x", " http://a ", "//x", "a\\b", "data:x", "./y"]) {
    expect(lib.safeUrl(u)).toBe(safeUrl(u));
  }
});

test("hunks turn a into b, in order", () => {
  const r = rng(1);
  for (let n = 0; n < 2000; n++) {
    const a = edit(r, "hello world\n# title\nsome text here", 3);
    const b = edit(r, a);
    expect(applyHunks(a, lib.hunks(a, b))).toBe(b);
  }
  expect(lib.hunks("same", "same")).toEqual([]);
  // Two far-apart edits stay two spans.
  const a = "alpha beta gamma delta epsilon zeta eta theta";
  const b = "ALPHA beta gamma delta epsilon zeta eta THETA";
  expect(lib.hunks(a, b)).toHaveLength(2);
});

test("merge: remote edits elsewhere apply, overlapping ones yield to the local edit", () => {
  const base = "one two three four five six seven eight";
  const local = "one two THREE four five six seven eight";
  const remote = "one two three four five six seven EIGHT!";
  expect(lib.merge(base, local, remote, 0, 0).text).toBe("one two THREE four five six seven EIGHT!");
  // Overlap: local wins its span.
  expect(lib.merge(base, local, "one two thr33 four five six seven eight", 0, 0).text).toBe(local);
  // No local edit: remote as is. No remote edit: local as is.
  expect(lib.merge(base, base, remote, 0, 0).text).toBe(remote);
  expect(lib.merge(base, local, base, 0, 0).text).toBe(local);
});

test("merge keeps the caret where it was in the text", () => {
  const base = "hello world";
  // Typing "!" at the end while someone inserts at the start: the caret follows.
  const m = lib.merge(base, "hello world!", ">> hello world", 12, 12);
  expect(m.text).toBe(">> hello world!");
  expect(m.selStart).toBe(15);
  // No local change, remote deletes before the caret.
  const d = lib.merge(base, base, "world", 8, 8);
  expect(d).toEqual({ text: "world", selStart: 2, selEnd: 2 });
  // Remote inserts after the caret: the caret stays.
  expect(lib.merge(base, base, "hello big world", 5, 5).selStart).toBe(5);
});

test("merge is consistent on random edits", () => {
  const r = rng(7);
  for (let n = 0; n < 2000; n++) {
    const base = edit(r, "The quick brown fox\njumps over\nthe lazy dog.", 2);
    const local = edit(r, base, 1);
    const remote = edit(r, base);
    const a = Math.floor(r() * (local.length + 1));
    const b = a + Math.floor(r() * (local.length - a + 1));
    const m = lib.merge(base, local, remote, a, b);
    // The local edit always survives, as a span of the result.
    const L = lib.hunk(base, local);
    if (L) expect(m.text).toContain(L.text);
    expect(m.selStart).toBeGreaterThanOrEqual(0);
    expect(m.selStart).toBeLessThanOrEqual(m.selEnd);
    expect(m.selEnd).toBeLessThanOrEqual(m.text.length);
    // A caret in the local edit keeps its place in it.
    if (L && a >= L.start && a <= L.start + L.text.length) {
      expect(m.text.slice(m.selStart - (a - L.start), m.selStart - (a - L.start) + L.text.length)).toBe(L.text);
    }
    expect(lib.merge(base, base, remote, 0, 0).text).toBe(remote);
    expect(lib.merge(base, local, base, 0, 0).text).toBe(local);
  }
});

test("patchFor anchors on text that occurs once, as the server's replaceOnce needs", () => {
  const r = rng(3);
  for (let n = 0; n < 2000; n++) {
    const from = edit(r, "aaaa aaaa\naaaa bbbb aaaa", 2);
    const to = edit(r, from);
    const p = lib.patchFor(from, to);
    if (from === to || from === "") {
      expect(p).toBeNull();
      continue;
    }
    expect(p!.oldText.length).toBeGreaterThan(0);
    expect(lib.replaceOnce(from, p!.oldText, p!.newText)).toBe(to);
  }
  // A small edit sends a small patch.
  const long = "x".repeat(50) + " unique words here " + "y".repeat(5000);
  const p = lib.patchFor(long, long.replace("words", "terms"))!;
  expect(p.oldText.length).toBeLessThan(40);
});

test("the editor page escapes the title and body", () => {
  const html = renderDocEditorPage({ title: "<b>T</b>", files: [{ path: "a b/c.txt", size: 2048 } as never] }, "</textarea><b>x");
  expect(html).toContain("<title>&#60;b&#62;T&#60;/b&#62;</title>");
  expect(html.match(/<\/textarea>/g)).toHaveLength(1);
  expect(html).toContain('href="./a%20b/c.txt"');
  expect(html).toContain("2.0 KB");
});
