import { expect, test } from "bun:test";
import { inline, parseExcerpt, plain } from "./excerpt";

test("blocks: headings, paragraphs, lists, quotes, code, rules", () => {
  const md = "# Plan\n\nOne line\nwrapped.\n\n## Next\n\n- a\n  - b\n- [x] done\n1. first\n\n> quoted\n> more\n\n```\nx < y\n```\n\n---";
  const b = parseExcerpt(md);
  expect(b.map((x) => x.kind)).toEqual(["heading", "p", "heading", "li", "li", "li", "li", "quote", "code", "hr"]);
  expect(b[1]).toEqual({ kind: "p", text: [{ text: "One line wrapped." }] });
  expect(b[4]).toMatchObject({ kind: "li", depth: 1, text: [{ text: "b" }] });
  expect(b[5]).toMatchObject({ kind: "li", checked: true, text: [{ text: "done" }] });
  expect(b[6]).toMatchObject({ kind: "li", ordered: true, marker: "1." });
  expect(b[7]).toEqual({ kind: "quote", text: [{ text: "quoted more" }] });
  expect(b[8]).toEqual({ kind: "code", text: "x < y" });
});

test("a leading heading that repeats the title is dropped", () => {
  expect(parseExcerpt("# Launch plan\n\nBody", "launch plan ").map((b) => b.kind)).toEqual(["p"]);
  expect(parseExcerpt("# Other\n\nBody", "Launch plan").map((b) => b.kind)).toEqual(["heading", "p"]);
});

test("inline: bold, italic, code, strike; links keep their text, images their alt", () => {
  expect(inline("a **b** *c* `d*e*` ~~f~~")).toEqual([
    { text: "a " },
    { text: "b", strong: true },
    { text: " " },
    { text: "c", em: true },
    { text: " " },
    { text: "d*e*", code: true },
    { text: " " },
    { text: "f", strike: true },
  ]);
  expect(plain(inline("see [the **docs**](https://x) ![chart](./c.png)"))).toBe("see the docs chart");
  expect(inline("snake_case_name")).toEqual([{ text: "snake_case_name" }]);
});

test("markup stays text", () => {
  expect(plain(inline("<script>alert(1)</script>"))).toBe("<script>alert(1)</script>");
});

test("empty", () => {
  expect(parseExcerpt("")).toEqual([]);
  expect(parseExcerpt("   \n\n")).toEqual([]);
});
