import { EditorSelection, type EditorState } from "@codemirror/state";
import { syntaxTree } from "@codemirror/language";

export const referenceModes = { link: "inline", preview: "preview", embed: "embed", app: "app" } as const;
export type ReferenceCommand = keyof typeof referenceModes;
export function isReference(command: Command): command is ReferenceCommand {
  return command in referenceModes;
}

export const commands = {
  h1: "Heading 1", h2: "Heading 2", h3: "Heading 3", bullet: "Bullet list", number: "Numbered list",
  task: "Task list", bold: "Bold", italic: "Italic", code: "Inline code", link: "Link document",
  preview: "Preview document", embed: "Embed document", app: "Insert app",
};
export type Command = keyof typeof commands;
const marks = { bold: "**", italic: "_", code: "`" };
const prefixes = { h1: "# ", h2: "## ", h3: "### ", bullet: "- ", number: "1. ", task: "- [ ] " };

export function slashAt(state: EditorState, links: boolean) {
  const { main, ranges } = state.selection;
  if (!main.empty || ranges.length !== 1) return;
  const to = main.head;
  const text = state.sliceDoc(Math.max(0, to - 32), to);
  const match = /(?:^|\n) {0,3}\/([a-z0-9]*)$/i.exec(text);
  if (!match || (to > 32 && match.index === 0 && !text.startsWith("\n"))) return;
  const from = to - match[1]!.length - 1;
  for (let n = syntaxTree(state).resolveInner(from, 1); ; ) {
    if (/^(FencedCode|CodeBlock|InlineCode|HTMLBlock|Link|Image)$/.test(n.name)) return;
    if (!n.parent) break;
    n = n.parent;
  }
  const query = match[1]!.toLowerCase();
  const rows = (Object.keys(commands) as Command[]).filter(c => (links || !isReference(c)) &&
    (c.startsWith(query) || commands[c].toLowerCase().replaceAll(" ", "").includes(query)));
  if (rows.length) return { from, to, rows };
}

type Span = { from: number; to: number };
export function formattingRange(state: EditorState, { from, to }: Span = state.selection.main) {
  // CM keeps the CR in a CRLF line. Never put markup between the two units.
  const beforeCR = (p: number) => p > 0 && state.sliceDoc(p - 1, p + 1) === "\r\n" ? p - 1 : p;
  return { from: beforeCR(from), to: beforeCR(to) };
}

export function format(state: EditorState, command: Exclude<Command, ReferenceCommand>, slash?: Span) {
  const { doc, selection } = state;
  const range = selection.main;
  const { from, to } = formattingRange(state, slash);
  if (command === "bold" || command === "italic" || command === "code") {
    const mark = marks[command], size = mark.length;
    const wrapped = !slash && from >= size && state.sliceDoc(from - size, from) === mark && state.sliceDoc(to, to + size) === mark;
    // Change delimiters only: selected Yjs characters retain their identities.
    const changes = slash ? { from, to, insert: mark + mark } : wrapped ? [
      { from: from - size, to: from }, { from: to, to: to + size },
    ] : [{ from, insert: mark }, { from: to, insert: mark }];
    const a = from + (wrapped ? -size : size), b = a + (slash ? 0 : to - from);
    return {
      changes,
      selection: range.anchor > range.head ? EditorSelection.range(b, a) : EditorSelection.range(a, b),
    };
  }
  if (slash) return { changes: { from, to, insert: prefixes[command] }, selection: { anchor: from + prefixes[command].length } };
  const edits = [];
  for (let pos = from; ; ) {
    const line = doc.lineAt(pos);
    const match = /^([ \t]*)(#{1,6} |(?:[-+*]|\d+[.)]) (?:\[[ xX]\] )?)?/.exec(line.text)!;
    const start = line.from + match[1]!.length;
    const old = match[2] ?? "";
    const insert: string = command === "number" ? `${edits.length + 1}. ` : prefixes[command];
    const same = command === "number" ? /^\d+[.)] $/.test(old)
      : command === "task" ? old.includes("[")
      : command === "bullet" ? /^[-+*] $/.test(old)
      : old === insert;
    edits.push({ from: start, to: start + old.length, insert, same });
    pos = line.to + 1;
    if (pos >= to) break;
  }
  const remove = edits.every(e => e.same);
  // A mixed selection may already include completed tasks. Don't uncheck them.
  const changes = state.changes(edits.filter(e => remove || !e.same || command === "number")
    .map(({from, to, insert}) => ({ from, to, insert: remove ? "" : insert })));
  return { changes, selection: selection.map(changes, 1) };
}
