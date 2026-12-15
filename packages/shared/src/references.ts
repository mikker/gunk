import { looksLikeId } from "./id";

export type ReferenceMode = "inline" | "preview" | "embed" | "app";
export type GunkReference = { id: string; label: string; mode: ReferenceMode; height?: number; from: number; to: number };

export const EMBED_HEIGHT = { min: 160, max: 1200 } as const;

function validHeight(mode: string, height: number) {
  return (mode === "app" || mode === "embed") && Number.isInteger(height) &&
    height >= EMBED_HEIGHT.min && height <= EMBED_HEIGHT.max;
}

/** Plain text in, Markdown out. Never interpolate a title as raw link syntax. */
export function formatReference(id: string, label: string, mode: ReferenceMode = "inline", height?: number): string {
  if (!looksLikeId(id) || !["inline", "preview", "embed", "app"].includes(mode)) throw new RangeError("Invalid reference");
  if (height !== undefined && !validHeight(mode, height)) throw new RangeError("Invalid embed height");
  const size = height === undefined ? "" : `:${height}`;
  const safe = label.replace(/[\x00-\x1f\x7f]/g, " ").replace(/[\\[\]`*_~<>&!]/g, "\\$&");
  return mode === "inline" ? `[${safe}](gunk:${id})` : `![${safe}](gunk:${id}#${mode}${size})`;
}

/** Canonical subset, not a Markdown renderer. Offsets are UTF-16, end exclusive.
 * Shape only: consumers must still resolve through the authenticated API. */
export function* scanReferences(body: string): Generator<GunkReference> {
  if (!body.includes("](gunk:")) return;
  // Indentation is relative to the innermost list item's content column.
  // A blank ends a paragraph, but does not by itself end a list.
  // Each quote has its own list stack, relative to the quote prefix.
  const scopes = [[0]];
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
    function quote() {
      offset++;
      if (s[offset] === " " || s[offset] === "\t") offset++;
      column = 0;
      indent();
    }
    const end = s.trimEnd().length;
    indent();
    let depth = 0, columns = scopes[0]!;
    let changed = false;
    // Match existing containers before reading fence content. A missing
    // quote or an outdent ends even an unclosed fence in that container.
    for (;;) {
      if (offset < end) while (column < columns.at(-1)!) {
        columns.pop();
        changed = true;
      }
      if (depth + 1 === scopes.length || changed || column >= columns.at(-1)! + 4 || s[offset] !== ">") break;
      quote();
      columns = scopes[++depth]!;
    }
    if (scopes.length > depth + 1) {
      scopes.length = depth + 1;
      changed = true;
    }
    if (fence && !changed) {
      const close = s.slice(offset, end);
      if (column < columns.at(-1)! + 4 && close.startsWith(fence) && /^(`+|~+)$/.test(close)) fence = "";
      start = line.index + s.length;
      continue;
    }
    const ruleStart = thematicBreak(s, end);
    let rule = false;
    while (column < columns.at(-1)! + 4) {
      if (s[offset] === ">") {
        quote();
        columns = [0];
        scopes.push(columns);
        changed = true;
        continue;
      }
      if (offset === ruleStart) {
        rule = true;
        break;
      }
      listMark.lastIndex = offset;
      const mark = listMark.exec(s);
      if (!mark) break;
      changed = true;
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
    const skip: boolean = offset >= end || rule || !!marker || (deep && (changed || !paragraph));
    const heading = !deep && /^(?:#{1,6}(?:\s|$)|(?:=+|-+)\s*$)/.test(text);
    if (skip || changed || heading) {
      yield* scanBlock(body.slice(start, line.index), start);
      start = line.index + (skip ? s.length : 0);
    }
    fence = marker || "";
    paragraph = !skip && !heading;
  }
  if (!fence) yield* scanBlock(body.slice(start), start);
}

// A rule wins over a list marker. Check the suffix once so a long chain
// of real list markers never searches the rest of the line at each depth.
function thematicBreak(s: string, end: number): number {
  const mark = s[end - 1];
  if (mark !== "-" && mark !== "*" && mark !== "_") return -1;
  let start = -1, count = 0;
  for (let i = end - 1; i >= 0; i--) {
    if (s[i] === mark) {
      start = i;
      count++;
    } else if (s[i] !== " " && s[i] !== "\t") break;
  }
  return count >= 3 ? start : -1;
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
  const link = /\[((?:\\.|[^\\[\]`\r\n])*)\]\(gunk:([\w-]{32})(?:#(preview|embed|app)(?::([1-9]\d{2,3}))?)?\)/y;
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
    const height = match[4] ? Number(match[4]) : undefined;
    if (height !== undefined && !validHeight(match[3]!, height)) continue;
    tokens.lastIndex = link.lastIndex;
    yield {
      id: match[2]!, label: match[1]!.replace(/\\([!-/:-@[-`{-~])/g, "$1"),
      ...(height === undefined ? {} : {height}),
      mode: (match[3] ?? "inline") as ReferenceMode,
      from: start + token.index, to: start + link.lastIndex,
    };
  }
}

export function parseReferences(body: string): GunkReference[] {
  return Array.from(scanReferences(body));
}
