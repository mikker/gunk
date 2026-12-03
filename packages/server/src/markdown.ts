// A minimal, safe Markdown renderer for the read-only artifact index page
// (PLAN §4.3: "the body rendered as Markdown and sanitized"). It never passes
// raw HTML through: every character of input is escaped, and only the markup
// below is produced. Links and images keep only http(s), mailto and relative
// URLs. The page is served inside the artifact sandbox regardless.
//
// Supported: ATX headings, paragraphs, fenced code, blockquotes, flat - * + and
// 1. lists, horizontal rules, `code`, **bold**, *italic*/_italic_, ~~strike~~,
// [links](url) and ![images](url).
//
// Bounded work: every regex scans only up to the next delimiter (no character
// is rescanned from many starts), blockquotes nest at most MAX_QUOTE_DEPTH
// deep, and input over MAX_MARKDOWN_BYTES isn't rendered at all.

/** Deeper `>` levels are shown as literal text. */
export const MAX_QUOTE_DEPTH = 32;
/** Larger bodies get a "too large to preview" note instead. */
export const MAX_MARKDOWN_BYTES = 256 * 1024;

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

/** Returns `url` if it's safe to put in href/src, else null. */
export function safeUrl(url: string): string | null {
  const u = url.trim();
  if (u === "") return null;
  // Strip anything that could smuggle a scheme past the check.
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f\s\\]/.test(u)) return null;
  const scheme = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(u);
  if (scheme) return /^(https?|mailto)$/i.test(scheme[1]!) ? u : null;
  if (u.startsWith("//")) return null;
  return u;
}

function inline(src: string): string {
  // Code spans, images and links become placeholders first, so emphasis never
  // reaches inside them (or inside a URL).
  const held: string[] = [];
  const hold = (html: string) => {
    held.push(html);
    return `\u0000${held.length - 1}\u0000`;
  };
  let s = src.replace(/\u0000/g, "");
  s = s.replace(/`([^`\n]+)`/g, (_m, c: string) => hold(`<code>${escapeHtml(c)}</code>`));
  s = s.replace(/!\[([^[\]\n]*)\]\(([^()\s]+)\)/g, (m, alt: string, url: string) => {
    const safe = safeUrl(url);
    return safe ? hold(`<img alt="${escapeHtml(alt)}" src="${escapeHtml(safe)}">`) : m;
  });
  s = s.replace(/\[([^[\]\n]+)\]\(([^()\s]+)\)/g, (m, text: string, url: string) => {
    const safe = safeUrl(url);
    return safe ? hold(`<a href="${escapeHtml(safe)}" rel="noopener noreferrer">${escapeHtml(text)}</a>`) : m;
  });
  s = escapeHtml(s)
    .replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>")
    .replace(/~~([^~\n]+)~~/g, "<del>$1</del>")
    .replace(/(^|[^\w*])\*(?!\s)([^*\n]+?)\*(?!\w)/g, "$1<em>$2</em>")
    .replace(/(^|[^\w])_(?!\s)([^_\n]+?)_(?!\w)/g, "$1<em>$2</em>");
  // eslint-disable-next-line no-control-regex
  // A held link may hold an earlier image (`[![alt](src)](href)`); each refers
  // only to earlier ones, so this ends.
  const restore = (t: string): string =>
    t.replace(/\u0000(\d+)\u0000/g, (_m, i: string) => restore(held[Number(i)] ?? ""));
  return restore(s);
}

export function renderMarkdown(md: string): string {
  if (md.length > MAX_MARKDOWN_BYTES || new TextEncoder().encode(md).byteLength > MAX_MARKDOWN_BYTES) {
    return `<p><em>This body is too large to preview here (over ${MAX_MARKDOWN_BYTES / 1024} KB).</em></p>`;
  }
  return renderBlocks(md, 0);
}

function renderBlocks(md: string, depth: number): string {
  // eslint-disable-next-line no-control-regex
  const lines = md.replace(/\r\n?/g, "\n").replace(/\u0000/g, "").split("\n");
  const out: string[] = [];
  let para: string[] = [];
  let list: { tag: "ul" | "ol"; items: string[] } | null = null;
  let quote: string[] | null = null;

  const flushPara = () => {
    if (para.length) out.push(`<p>${inline(para.join("\n")).replace(/\n/g, "<br>\n")}</p>`);
    para = [];
  };
  const flushList = () => {
    if (list) out.push(`<${list.tag}>${list.items.map((i) => `<li>${inline(i)}</li>`).join("")}</${list.tag}>`);
    list = null;
  };
  const flushQuote = () => {
    if (quote) out.push(`<blockquote>${renderBlocks(quote.join("\n"), depth + 1)}</blockquote>`);
    quote = null;
  };
  const flushAll = () => {
    flushPara();
    flushList();
    flushQuote();
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const fence = /^(`{3,}|~{3,})/.exec(line);
    if (fence) {
      flushAll();
      const code: string[] = [];
      i++;
      while (i < lines.length && !lines[i]!.startsWith(fence[1]!)) code.push(lines[i++]!);
      out.push(`<pre><code>${escapeHtml(code.join("\n"))}</code></pre>`);
      continue;
    }
    if (depth < MAX_QUOTE_DEPTH && /^>\s?/.test(line)) {
      flushPara();
      flushList();
      (quote ??= []).push(line.replace(/^>\s?/, ""));
      continue;
    }
    flushQuote();
    if (line.trim() === "") {
      flushPara();
      flushList();
      continue;
    }
    const h = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (h) {
      flushPara();
      flushList();
      out.push(`<h${h[1]!.length}>${inline(h[2]!)}</h${h[1]!.length}>`);
      continue;
    }
    if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) {
      flushPara();
      flushList();
      out.push("<hr>");
      continue;
    }
    const li = /^\s*(?:([-*+])|(\d{1,9})[.)])\s+(.*)$/.exec(line);
    if (li) {
      flushPara();
      const tag = li[1] ? "ul" : "ol";
      const cur = list as { tag: "ul" | "ol"; items: string[] } | null;
      if (!cur || cur.tag !== tag) {
        flushList();
        list = { tag, items: [] };
      }
      list!.items.push(li[3]!);
      continue;
    }
    if (list) {
      const cur = list as { tag: "ul" | "ol"; items: string[] };
      if (/^\s+\S/.test(line)) {
        cur.items[cur.items.length - 1] += " " + line.trim();
        continue;
      }
      flushList();
    }
    para.push(line);
  }
  flushAll();
  return out.join("\n");
}
