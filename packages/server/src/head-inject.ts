// Adds tags to an HTML page's <head> without a full parser (HTMLRewriter isn't
// in Bun's tests the way it is in workerd and celld, and we need to know what the
// head already holds before writing). A light tokenizer walks the head the way
// a browser's parser would: comments, the doctype, raw-text elements (script,
// style, title, …) skipped whole; it stops at </head>, <body>, or anything that
// starts the body (another element, or text). The new tags go there, so they
// land in the head even when the page leaves <head> or </head> out.

export type HeadInfo = {
  /** Every `rel` token of the head's <link>s, lower-cased. */
  rels: ReadonlySet<string>;
  /** The head's <meta name> -> content, names lower-cased (the first of each wins). */
  metas: ReadonlyMap<string, string>;
};

export type HeadScan = HeadInfo & { insertAt: number };

const HEAD_ELEMENTS = new Set(["base", "link", "meta", "script", "style", "title", "noscript", "template"]);
const RAW_TEXT = new Set(["script", "style", "title", "noscript", "template", "textarea", "xmp"]);

export function scanHead(html: string): HeadScan {
  const rels = new Set<string>();
  const metas = new Map<string, string>();
  const done = (insertAt: number): HeadScan => ({ rels, metas, insertAt });
  let i = html.charCodeAt(0) === 0xfeff ? 1 : 0;
  while (i < html.length) {
    const lt = html.indexOf("<", i);
    const text = html.slice(i, lt < 0 ? html.length : lt);
    const ink = text.search(/\S/);
    if (ink >= 0) return done(i + ink); // text starts the body
    if (lt < 0) break;
    i = lt;
    if (html.startsWith("<!--", i)) {
      const end = html.indexOf("-->", i + 4);
      i = end < 0 ? html.length : end + 3;
      continue;
    }
    if (html[i + 1] === "!" || html[i + 1] === "?") {
      const end = html.indexOf(">", i);
      i = end < 0 ? html.length : end + 1;
      continue;
    }
    const closing = html[i + 1] === "/";
    const nameMatch = /^[a-zA-Z][^\s/>]*/.exec(html.slice(i + (closing ? 2 : 1), i + 64));
    if (!nameMatch) return done(i); // a stray "<" is text
    const name = nameMatch[0].toLowerCase();
    const end = tagEnd(html, i + (closing ? 2 : 1) + nameMatch[0].length);
    if (closing) {
      if (name === "head" || name === "body" || name === "html") return done(i);
      i = end;
      continue;
    }
    if (name === "html" || name === "head") {
      i = end;
      continue;
    }
    if (!HEAD_ELEMENTS.has(name)) return done(i);
    const attrs = parseAttrs(html.slice(i + 1 + nameMatch[0].length, end - 1));
    if (name === "link") for (const r of (attrs.get("rel") ?? "").toLowerCase().split(/\s+/)) r && rels.add(r);
    if (name === "meta") {
      const n = attrs.get("name")?.trim().toLowerCase();
      if (n && !metas.has(n)) metas.set(n, attrs.get("content") ?? "");
    }
    i = end;
    if (RAW_TEXT.has(name)) {
      const close = new RegExp(`</${name}[\\s/>]`, "i").exec(html.slice(i));
      i = close ? i + close.index + close[0].length - 1 : html.length;
      const gt = html.indexOf(">", i);
      i = gt < 0 ? html.length : gt + 1;
    }
  }
  return done(html.length);
}

/** The index just past the tag's ">", skipping quoted attribute values. */
function tagEnd(html: string, from: number): number {
  let quote = "";
  for (let j = from; j < html.length; j++) {
    const c = html[j]!;
    if (quote) {
      if (c === quote) quote = "";
    } else if (c === '"' || c === "'") quote = c;
    else if (c === ">") return j + 1;
  }
  return html.length;
}

function parseAttrs(s: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of s.matchAll(/([^\s"'=\/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g)) {
    const k = m[1]!.toLowerCase();
    if (!out.has(k)) out.set(k, m[2] ?? m[3] ?? m[4] ?? "");
  }
  return out;
}

/** `html` with what `tags(head)` returns inserted at the end of its head. */
export function injectHead(html: string, tags: (head: HeadInfo) => string): string {
  const scan = scanHead(html);
  const add = tags(scan);
  return add ? html.slice(0, scan.insertAt) + add + html.slice(scan.insertAt) : html;
}
