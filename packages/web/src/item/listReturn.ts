import { syntaxTree } from "@codemirror/language";
import type { EditorState, TransactionSpec } from "@codemirror/state";
import { formattingRange } from "./formatting";

export function listReturn(state: EditorState): TransactionSpec | undefined {
  if (state.readOnly || !state.selection.main.empty || state.selection.ranges.length !== 1) return;
  const { from } = formattingRange(state);
  const line = state.doc.lineAt(from);
  const text = line.text.replace(/\r$/, "");
  const match = /^([ \t]*)([-*+]|\d{1,9}[.)])([ \t]+)(?:\[[ xX]\]([ \t]+|$))?/.exec(text);
  if (!match) return;
  const [, indent, marker, gap, task] = match;
  // Require an actual Markdown marker, not an example inside a code block.
  const start = line.from + indent!.length;
  if (syntaxTree(state).resolveInner(start, 1).name !== "ListMark") return;

  if (!text.slice(match[0].length).trim()) {
    const to = line.from + text.length;
    return { changes: { from: line.from, to }, selection: { anchor: line.from } };
  }
  if (from < line.from + match[0].length) return;
  const next = marker!.replace(/^\d+/, n => String(Number(n) + 1));
  const crlf = line.text.endsWith("\r") || (line.to === state.doc.length && line.from >= 2 &&
    state.sliceDoc(line.from - 2, line.from) === "\r\n");
  const checkbox = task === undefined ? "" : "[ ]" + (task || " ");
  const insert = (crlf ? "\r\n" : "\n") + indent + next + gap + checkbox;
  return { changes: { from, insert }, selection: { anchor: from + insert.length } };
}
