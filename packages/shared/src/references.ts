import { looksLikeId } from "./id";

export type ReferenceMode = "inline" | "preview" | "embed" | "app";
export type GunkReference = { id: string; label: string; mode: ReferenceMode; from: number; to: number };

/** Plain text in, Markdown out. Never interpolate a title as raw link syntax. */
export function formatReference(id: string, label: string, mode: ReferenceMode = "inline"): string {
  if (!looksLikeId(id) || !["inline", "preview", "embed", "app"].includes(mode)) throw new RangeError("Invalid reference");
  const safe = label.replace(/[\x00-\x1f\x7f]/g, " ").replace(/[\\[\]`*_~<>&!]/g, "\\$&");
  return mode === "inline" ? `[${safe}](gunk:${id})` : `![${safe}](gunk:${id}#${mode})`;
}

/** Canonical subset, not a Markdown renderer. Offsets are UTF-16, end exclusive.
 * Shape only: consumers must still resolve through the authenticated API. */
export function* scanReferences(body: string): Generator<GunkReference> {
  if (!body.includes("](gunk:")) return;
  // Indentation is relative to the innermost list item's content column.
  // A blank ends a paragraph, but does not by itself end a list.
  const columns = [0];
  const listMark = /(?:[-+*]|\d{1,9}[.)])(?=[ \t\r\n]|$)/y;
  let paragraph = false;
  let fence = "";
  let start = 0;
  for (const line of body.matchAll(/[^\r\n]*(?:\r\n?|\n|$)/g)) {
    const s = line[0];
    if (!s) break;
    let offset = 0, column = 0;
    function indent() {
      while (s[offset] === " " || s[offset] === "\t") {
        column += s[offset++] === " " ? 1 : 4 - column % 4;
      }
    }
    indent();
    const blank = !s[offset] || s[offset] === "\r" || s[offset] === "\n";
    if (fence && (blank || column >= columns.at(-1)!)) {
      const close = s.slice(offset).trimEnd();
      if (column < columns.at(-1)! + 4 && close.startsWith(fence) && /^(`+|~+)$/.test(close)) fence = "";
      start = line.index + s.length;
      continue;
    }
    fence = "";
    if (!blank) while (column < columns.at(-1)!) columns.pop();
    let item = false;
    while (column < columns.at(-1)! + 4) {
      listMark.lastIndex = offset;
      const mark = listMark.exec(s);
      if (!mark) break;
      item = true;
      offset += mark[0].length;
      column += mark[0].length;
      const minimum = column + 1;
      indent();
      // Five spaces after a marker start indented code in the item.
      columns.push(column >= minimum + 4 ? minimum : Math.max(minimum, column));
    }
    const deep = column >= columns.at(-1)! + 4;
    const text = s.slice(offset);
    const marker = !deep && /^(`{3,}|~{3,})/.exec(text)?.[1];
    // Indented code cannot interrupt an open paragraph.
    const skip: boolean = blank || !!marker || (deep && (item || !paragraph));
    const heading = !deep && /^(?:#{1,6}(?:\s|$)|(?:=+|-+|_{3,}|\*{3,})\s*$)/.test(text);
    if (skip || item || heading) {
      yield* scanBlock(body.slice(start, line.index), start);
      start = line.index + (skip ? s.length : 0);
    }
    fence = marker || "";
    paragraph = !skip && !heading && !!text && !/^[\r\n]/.test(text);
  }
  if (!fence) yield* scanBlock(body.slice(start), start);
}

function* scanBlock(s: string, start: number): Generator<GunkReference> {
  if (!s.includes("](gunk:")) return;
  // Only open a span if a matching run exists in this block. Index the
  // last run per length once rather than searching ahead for every opener.
  const last = new Map<number, number>();
  for (const run of s.matchAll(/\\.|`+/g)) {
    if (run[0][0] === "`") last.set(run[0].length, run.index);
  }
  let ticks = 0;
  const tokens = /\\.|`+|!?\[/g;
  const link = /\[((?:\\.|[^\\[\]`\r\n])*)\]\(gunk:([\w-]{32})(?:#(preview|embed|app))?\)/y;
  for (let token; (token = tokens.exec(s));) {
    const t = token[0];
    if (t.startsWith("`")) {
      if (ticks === t.length) ticks = 0;
      else if (!ticks && last.get(t.length) !== token.index) ticks = t.length;
      continue;
    }
    if (ticks || t.startsWith("\\")) continue;
    const image = t === "![";
    link.lastIndex = token.index + Number(image);
    const match = link.exec(s);
    if (!match || image !== !!match[3] || !looksLikeId(match[2]!)) continue;
    tokens.lastIndex = link.lastIndex;
    yield {
      id: match[2]!, label: match[1]!.replace(/\\([!-/:-@[-`{-~])/g, "$1"),
      mode: (match[3] ?? "inline") as ReferenceMode,
      from: start + token.index, to: start + link.lastIndex,
    };
  }
}

export function parseReferences(body: string): GunkReference[] {
  return Array.from(scanReferences(body));
}
