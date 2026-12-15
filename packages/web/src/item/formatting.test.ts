import { expect, test } from "bun:test";
import { EditorState } from "@codemirror/state";
import { format, slashAt } from "./formatting";

function body(doc: string, anchor = doc.length, head = anchor) {
  return EditorState.create({ doc, selection: { anchor, head }, extensions: [EditorState.lineSeparator.of("\n")] });
}

test("inline toggles preserve backwards selections, empty cursors and CRLF", () => {
  const state = body("Tea\r\nCake", 4, 0);
  const wrapped = state.update(format(state, "italic")).state;
  expect(wrapped.sliceDoc()).toBe("_Tea_\r\nCake");
  expect(wrapped.selection.main.anchor).toBe(4);
  expect(wrapped.selection.main.head).toBe(1);
  expect(wrapped.update(format(wrapped, "italic")).state.sliceDoc()).toBe(state.sliceDoc());
  const empty = body("");
  const code = empty.update(format(empty, "code")).state;
  expect(code.sliceDoc()).toBe("``");
  expect(code.selection.main.head).toBe(1);
});

test("prefix changes cover selected lines only and preserve indentation", () => {
  const state = body("- [x] A\r\n  B\r\nC", 0, 13);
  const numbered = state.update(format(state, "number")).state;
  expect(numbered.sliceDoc()).toBe("1. A\r\n  2. B\r\nC");
  expect(numbered.update(format(numbered, "number")).state.sliceDoc()).toBe("A\r\n  B\r\nC");
  const empty = body("");
  expect(empty.update(format(empty, "task")).state.selection.main.head).toBe(6);
});

test("slash is a bounded line prefix, never a path or a disabled link", () => {
  for (const text of ["https://", "a/", "    /", "x".repeat(1000) + "/h", "/link"]) expect(slashAt(body(text), false)).toBeUndefined();
  expect(slashAt(body("a\r\n /h2"), true)).toEqual({ from:4, to:7, rows:["h2"] });
});

test("reference commands require link search", () => {
  for (const command of ["link", "preview", "embed", "app"] as const) {
    const state = body(`/${command}`);
    expect(slashAt(state, true)?.rows).toEqual([command]);
    expect(slashAt(state, false)).toBeUndefined();
  }
});
