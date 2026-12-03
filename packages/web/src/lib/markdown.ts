// The live preview (PLAN §4.5): Markdown -> HTML with marked, sanitized with
// DOMPurify. Relative image and link URLs resolve through the capability root,
// so `![](./chart.png)` shows the item's file.

import DOMPurify from "dompurify";
import { Marked } from "marked";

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
    if (node.tagName === "IMG") {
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

export function renderMarkdown(md: string, root: string | null): string {
  hook();
  const html = marked.parse(md) as string;
  currentRoot = root;
  try {
    return DOMPurify.sanitize(html, { FORBID_TAGS: ["style", "form"], FORBID_ATTR: ["style"] });
  } finally {
    currentRoot = null;
  }
}
