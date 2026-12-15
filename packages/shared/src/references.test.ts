import { expect, test } from "bun:test";
import { formatReference, parseReferences } from "./references";

const id = "0".repeat(26) + "a_B-12";
const ref = formatReference(id, "ok");

test("safe labels and exact ranges in all modes", () => {
  for (const mode of ["inline", "preview", "embed", "app"] as const) {
    const label = `](${ref}) \\ <b> & * \`!`;
    const md = formatReference(id, label + "\n", mode);
    expect(parseReferences("🙂\r\n" + md)).toEqual([{ id, mode, label: label + " ", from: 4, to: 4 + md.length }]);
  }
  expect(() => formatReference("slug", "bad")).toThrow();
});

test("ignore code, escapes, malformed destinations and mismatched modes", () => {
  const bad = [`\\${ref}`, `!${ref}`, `    ${ref}`, `\`\`${ref}\`\``, `~~~md\n${ref}\n~~~`,
    `\`\`\`\n${ref}\n\`\`\``, `[x](gunk:${id}#embed)`, `![x](gunk:${id}#bad)`, `[x](gunk:${id}/)`, `[x](gunk:${"I".repeat(32)})`];
  expect(parseReferences(bad.join("\n\n"))).toEqual([]);
  expect(parseReferences("[".repeat(100000) + "a".repeat(3000000) + ref)).toHaveLength(1);
});

test("inline code can cross soft breaks but not block boundaries", () => {
  for (const boundary of ["\n\n", "\r\n \t\r\n", "\r\r", "\n~~~\nx\n~~~\n"]) {
    const body = "`open" + boundary + ref + "`";
    expect(parseReferences(body)).toMatchObject([{ from: body.indexOf(ref), id }]);
  }
  expect(parseReferences("`open\n" + ref + "`\n\n" + ref)).toHaveLength(1);
  expect(parseReferences("unmatched ` " + ref)).toHaveLength(1);
});

// Link vs CodeBlock/FencedCode in @lezer/markdown.
test("indentation continues paragraphs and is relative to list content", () => {
  for (const prefix of ["- A\n    ", "paragraph\n    ", "paragraph\n\t", "- A\n      ",
    "- A\n\n    ", "- A\n  - B\n\n       ", "1. A\n   + B\r\n     ", "- A\n\n\t"]) {
    expect(parseReferences(prefix + ref)).toMatchObject([{ from: prefix.length, to: prefix.length + ref.length, id }]);
  }
  for (const prefix of ["paragraph\n\n    ", "# Heading\n    ", "- A\n\n      ", "-     ",
    "- A\n  - B\n\n        ", "- A\n    ```\n    ", "- A\n  - ~~~\n    "]) {
    expect(parseReferences(prefix + ref)).toEqual([]);
  }
});

test("thematic breaks take precedence over list markers at the current depth", () => {
  for (const rule of ["- - -", "* * *", "_ _ _", "-\t--  "]) {
    expect(parseReferences(`- A\n\n${rule}\n\n    ${ref}`)).toEqual([]);
    expect(parseReferences(`- A\n  ${rule}\n      ${ref}`)).toEqual([]);
    expect(parseReferences(`- A\n  ${rule}\n\n    ${ref}`)).toHaveLength(1);
  }
  for (const prefix of ["- - - ", "* * * ", "- ".repeat(20000)]) {
    expect(parseReferences(prefix + ref)).toMatchObject([{ from: prefix.length }]);
  }
});

test("quoted fences consume only code in the same list and quote containers", () => {
  for (const body of [
    `- > ~~~\n  > ${ref}\n  > ~~~\n  ${ref}`,
    `- A\n  > \`\`\`md\n  > ${ref}\n  > \`\`\`\n  > ${ref}`,
    `> - ~~~\r\n>   ${ref}\r\n>   ~~~\r\n>   ${ref}`,
    `1. > > ~~~\n   > > ${ref}\n   > ${ref}`,
    `- > ~~~\n  > ${ref}\n- > ${ref}`,
    `- ~~~\n  > ~~~\n  ${ref}\n  ~~~\n- ${ref}`,
  ]) {
    expect(parseReferences(body)).toMatchObject([{ from: body.lastIndexOf(ref), to: body.length }]);
  }
});

test("only apps and document embeds take a bounded pixel height", () => {
  for (const mode of ["app", "embed"] as const) {
    for (const height of [160, 450, 1200]) {
      const md = formatReference(id, "Notes", mode, height);
      expect(md).toBe(`![Notes](gunk:${id}#${mode}:${height})`);
      expect(parseReferences(md)).toEqual([{id, label:"Notes", mode, height, from:0, to:md.length}]);
    }
    for (const height of [159, 1201, 200.5, NaN]) {
      expect(() => formatReference(id, "", mode, height)).toThrow();
      expect(parseReferences(`![](gunk:${id}#${mode}:${height})`)).toEqual([]);
    }
  }
  expect(() => formatReference(id, "", "inline", 320)).toThrow();
  expect(parseReferences(`![](gunk:${id}#preview:320)`)).toEqual([]);
});
