// A tiny Markdown reader for the dashboard cards' previews (IndexRow.excerpt).
// It turns text into blocks and inline runs, never HTML, so the cards render
// them as plain Preact nodes and nothing in an excerpt can inject markup. It
// knows headings, paragraphs, lists (with tasks and nesting), quotes, fenced
// code and rules; inline, bold, italic, code and strike. Links keep their text,
// images their alt. Pure. marked + DOMPurify (lib/markdown) would do it
// properly, but they'd triple the dashboard bundle.

export type Inline = { text: string; strong?: true; em?: true; code?: true; strike?: true };

export type Block =
  | { kind: "heading"; level: number; text: Inline[] }
  | { kind: "p"; text: Inline[] }
  | { kind: "li"; depth: number; ordered: boolean; marker: string; checked?: boolean; text: Inline[] }
  | { kind: "quote"; text: Inline[] }
  | { kind: "code"; text: string }
  | { kind: "hr" };

const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const TASK = /^\[([ xX])\]\s+(.*)$/;
const FENCE = /^\s*(```|~~~)/;
const RULE = /^\s*([-*_])(\s*\1){2,}\s*$/;
const QUOTE = /^\s*>\s?(.*)$/;

/** Blocks of a Markdown excerpt. A leading heading equal to `title` is dropped: the card shows the title already. */
export function parseExcerpt(md: string, title = ""): Block[] {
  const lines = md.replace(/\r\n?/g, "\n").split("\n");
  const blocks: Block[] = [];
  let para: string[] = [];
  let quote: string[] = [];
  const flush = () => {
    if (para.length) blocks.push({ kind: "p", text: inline(para.join(" ")) });
    if (quote.length) blocks.push({ kind: "quote", text: inline(quote.join(" ")) });
    para = [];
    quote = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (FENCE.test(line)) {
      flush();
      const body: string[] = [];
      while (++i < lines.length && !FENCE.test(lines[i]!)) body.push(lines[i]!);
      blocks.push({ kind: "code", text: body.join("\n") });
      continue;
    }
    if (!line.trim()) {
      flush();
      continue;
    }
    const h = HEADING.exec(line);
    if (h) {
      flush();
      blocks.push({ kind: "heading", level: h[1]!.length, text: inline(h[2]!) });
      continue;
    }
    if (RULE.test(line)) {
      flush();
      blocks.push({ kind: "hr" });
      continue;
    }
    const li = ITEM.exec(line);
    if (li) {
      flush();
      const depth = Math.min(3, Math.floor(li[1]!.replace(/\t/g, "  ").length / 2));
      const marker = li[2]!;
      const task = TASK.exec(li[3]!);
      blocks.push({
        kind: "li",
        depth,
        ordered: /\d/.test(marker),
        marker: /\d/.test(marker) ? `${Number.parseInt(marker, 10)}.` : "•",
        ...(task ? { checked: task[1] !== " " } : {}),
        text: inline(task ? task[2]! : li[3]!),
      });
      continue;
    }
    const q = QUOTE.exec(line);
    if (q) {
      if (para.length) flush();
      quote.push(q[1]!);
      continue;
    }
    // A lazy continuation: a wrapped list item or quote keeps going.
    const last = blocks[blocks.length - 1];
    if (!para.length && !quote.length && last?.kind === "li" && /^\s/.test(line)) {
      last.text.push({ text: " " }, ...inline(line.trim()));
      continue;
    }
    if (quote.length) quote.push(line.trim());
    else para.push(line.trim());
  }
  flush();

  const first = blocks[0];
  if (first?.kind === "heading" && plain(first.text).trim().toLowerCase() === title.trim().toLowerCase()) blocks.shift();
  return blocks;
}

export function plain(runs: Inline[]): string {
  return runs.map((r) => r.text).join("");
}

// `code` first (its contents are literal), then images and links (keep the
// text), then emphasis.
const TOKEN =
  /(?<tick>`+)(?<code>[^`]+?)\k<tick>|!\[(?<alt>[^\]]*)\]\([^)]*\)|\[(?<link>[^\]]+)\]\([^)]*\)|(?<bold>\*\*|__)(?<strong>.+?)\k<bold>|\*(?![\s*])(?<em>.+?)\*|(?<!\w)_(?![\s_])(?<em2>.+?)_(?!\w)|~~(?<strike>.+?)~~/;

/** Inline runs of one block's text. */
export function inline(text: string, style: Omit<Inline, "text"> = {}): Inline[] {
  const out: Inline[] = [];
  let rest = text;
  while (rest) {
    const m = TOKEN.exec(rest);
    if (!m) {
      out.push({ text: rest, ...style });
      break;
    }
    if (m.index) out.push({ text: rest.slice(0, m.index), ...style });
    const g = m.groups!;
    if (g.code !== undefined) out.push({ text: g.code, ...style, code: true });
    else if (g.alt !== undefined) g.alt && out.push({ text: g.alt, ...style });
    else if (g.link !== undefined) out.push(...inline(g.link, style));
    else if (g.strong !== undefined) out.push(...inline(g.strong, { ...style, strong: true }));
    else if ((g.em ?? g.em2) !== undefined) out.push(...inline((g.em ?? g.em2)!, { ...style, em: true }));
    else if (g.strike !== undefined) out.push(...inline(g.strike, { ...style, strike: true }));
    rest = rest.slice(m.index + m[0].length);
  }
  return out;
}

/** The excerpt as one line of plain text, for a list row: blocks' text joined, code and rules left out. */
export function excerptLine(md: string, title = "", max = 160): string {
  const parts: string[] = [];
  let len = 0;
  for (const b of parseExcerpt(md, title)) {
    if (b.kind === "code" || b.kind === "hr") continue;
    const t = plain(b.text).replace(/\s+/g, " ").trim();
    if (!t) continue;
    parts.push(t);
    len += t.length + 1;
    if (len >= max) break;
  }
  // A sentence ends itself; a heading or list item gets a dot after it.
  const line = parts.reduce((acc, t) => (acc ? `${acc}${/[.!?:;…]$/.test(acc) ? " " : " · "}${t}` : t), "");
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
}
