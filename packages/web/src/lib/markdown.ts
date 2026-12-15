// The live preview (PLAN §4.5): Markdown -> HTML with marked, sanitized with
// DOMPurify. Relative image and link URLs resolve through the capability root,
// so `![](./chart.png)` shows the item's file.

import DOMPurify from "dompurify";
import { Marked, type Token } from "marked";

const marked = new Marked({ gfm: true, breaks: false, async: false });

/** True for "img.png", "./a/b.png", "../x": not "/x", "#x", "//host", "https:", "data:". */
export function isRelativeUrl(url: string): boolean {
  return url !== "" && !/^(?:[a-z][a-z0-9+.-]*:|\/|#|\?)/i.test(url);
}

/** Resolves a relative URL against the item root; leaves the rest alone. */
export function resolveAgainst(url: string, root: string | null): string {
  if (!root || !isRelativeUrl(url)) return url;
  try {
    return new URL(url, root).href;
  } catch {
    return url;
  }
}

let currentRoot: string | null = null;
let hooked = false;

function hook(): void {
  if (hooked) return;
  hooked = true;
  DOMPurify.addHook("afterSanitizeAttributes", (node) => {
    if (node.tagName === "INPUT") {
      node.setAttribute("disabled", "");
    } else if (node.tagName === "IMG") {
      const src = node.getAttribute("src");
      if (src) node.setAttribute("src", resolveAgainst(src, currentRoot));
      // `![Uploading x…]()` while a file uploads: just the alt text, no broken-image icon.
      else node.removeAttribute("src");
      node.setAttribute("loading", "lazy");
    } else if (node.tagName === "A") {
      const href = node.getAttribute("href");
      if (href && !href.startsWith("#")) {
        node.setAttribute("href", resolveAgainst(href, currentRoot));
        node.setAttribute("target", "_blank");
        node.setAttribute("rel", "noopener noreferrer");
      }
    }
  });
}

export function renderMarkdown(md: string, root: string | null, taskKey?: string): string {
  hook();
  let index = 0;
  const renderer = taskKey ? new Marked({ renderer: {
    checkbox({ checked }) {
      return `<input disabled type="checkbox" data-task="${taskKey}:${index++}"${checked ? " checked" : ""}>`;
    },
  } }) : marked;
  const html = renderer.parse(md) as string;
  currentRoot = root;
  try {
    return DOMPurify.sanitize(html, { FORBID_TAGS: ["style", "form"], FORBID_ATTR: ["style"] });
  } finally {
    currentRoot = null;
  }
}

// Marked strips indentation in nested blocks but retains line breaks. Only
// resolve source positions on activation, never by matching task labels.
export function taskOffset(md: string, index: number, checked: boolean): number {
  const source = md.replace(/\r\n?/g, "\n");
  let ordinal = 0;
  function locate(tokens: Token[], line: number): number {
    for (const token of tokens) {
      if (token.type === "list_item" && token.task && ordinal++ === index) return line;
      const children = token.type === "list" ? token.items :
        token.type === "list_item" || token.type === "blockquote" ? token.tokens : null;
      if (children) {
        const found = locate(children, line);
        if (found >= 0) return found;
      }
      line += token.raw.match(/\n/g)?.length ?? 0;
    }
    return -1;
  }
  const line = locate(marked.lexer(source), 0);
  if (line < 0) return -1;
  const lines = /\r\n?|\n/g;
  for (let i = 0; i < line; i++) if (!lines.exec(md)) return -1;
  const prefix = /^[ \t>]*(?:(?:[-+*]|\d+[.)])[ \t]+)+(?=\[[ xX]\])/.exec(md.slice(lines.lastIndex));
  if (!prefix) return -1;
  const offset = lines.lastIndex + prefix[0].length;
  // Fail closed if token normalization shifted a line: changing this one
  // character must change the requested checkbox in marked's own parse.
  const next = md.slice(0, offset + 1) + (checked ? "x" : " ") + md.slice(offset + 2);
  let matches = false;
  marked.walkTokens(marked.lexer(next.replace(/\r\n?/g, "\n")), token => {
    if (token.type === "checkbox" && index-- === 0) matches = token.checked === checked;
  });
  return matches ? offset : -1;
}
