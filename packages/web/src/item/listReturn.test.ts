import { expect, test } from "bun:test";
import { defineLanguageFacet, Language } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { GFM, parser } from "@lezer/markdown";
import { listReturn } from "./listReturn";

const markdown = new Language(defineLanguageFacet(), parser.configure(GFM));
function press(text: string, readOnly = false) {
  const anchor = text.indexOf("|");
  const state = EditorState.create({ doc: text.replace("|", ""), selection: { anchor },
    extensions: [markdown, EditorState.lineSeparator.of("\n"), EditorState.readOnly.of(readOnly)] });
  const edit = listReturn(state);
  if (!edit) return;
  const next = state.update(edit).state;
  return next.sliceDoc(0, next.selection.main.head) + "|" + next.sliceDoc(next.selection.main.head);
}

test("continue and exit Markdown lists", () => {
  for (const marker of ["-", "*", "+", "9.", "9)"]) {
    const next = marker.replace("9", "10");
    expect(press(`${marker} ab|cd`)).toBe(`${marker} ab\n${next} |cd`);
    expect(press(`${marker} |`)).toBe("|");
    for (const check of [" ", "x", "X"]) {
      expect(press(`${marker} [${check}] milk|`)).toBe(`${marker} [${check}] milk\n${next} [ ] |`);
      expect(press(`  ${marker} [${check}] |`)).toBe("|");
    }
  }
  expect(press("- parent\n    * child|")).toBe("- parent\n    * child\n    * |");
});

test("keep CRLF intact on either side of CR and at EOF", () => {
  for (const end of ["|\r\n", "\r|\n"]) {
    expect(press(`- abc${end}tail`)).toBe("- abc\r\n- |\r\ntail");
    expect(press(`- [ ] ${end}tail`)).toBe("|\r\ntail");
  }
  expect(press("- a\r\n- b|")).toBe("- a\r\n- b\r\n- |");
});

test("ordinary Enter outside lists, in examples and inside markers", () => {
  for (const text of ["hello|", "-no|", "```\n- abc|\n```", "    - abc|", "-| abc", "- [|x] task", "--- |"])
    expect(press(text)).toBeUndefined();
  expect(press("- abc|", true)).toBeUndefined();
});
