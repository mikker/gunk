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
  expect(parseReferences(bad.join("\n"))).toEqual([]);
  expect(parseReferences("[".repeat(100000) + "a".repeat(3000000) + ref)).toHaveLength(1);
});
