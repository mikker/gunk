import { WidgetType, type EditorView } from "@codemirror/view";
import DOMPurify from "dompurify";
import { render } from "preact";
import { renderMarkdown } from "../lib/markdown";
import { BASE, linkClick } from "../lib/router";
import { Icon } from "../ui/icons";
import { embedReads, type Snapshot } from "./embedReads";
import css from "./documentEmbed.css?inline";

// A leaf renderer, never another editor. Nested references, including cycles,
// become labels; no media requests, interactive HTML or links into the parent.
export function embedHtml(text: string) {
  const template = document.createElement("template");
  const limit = 32000;
  template.innerHTML = renderMarkdown(text.slice(0, limit), null);
  for (const img of template.content.querySelectorAll("img")) img.replaceWith(`↗ ${img.alt || "Image"}`);
  for (const input of template.content.querySelectorAll("input")) input.replaceWith(input.checked ? "☑ " : "☐ ");
  return DOMPurify.sanitize(template.innerHTML, {
    ALLOWED_TAGS: "p br hr strong em del code pre blockquote h1 h2 h3 h4 h5 h6 ul ol li table thead tbody tr th td".split(" "),
    ALLOWED_ATTR: [], ALLOW_DATA_ATTR: false, ALLOW_ARIA_ATTR: false,
  }) + (text.length > limit ? "…" : "");
}

const sheet = new CSSStyleSheet();
sheet.replaceSync(css);
const cleanup = new WeakMap<HTMLElement, () => void>();

export class DocumentEmbed extends WidgetType {
  constructor(readonly id: string, readonly label: string, readonly subscribe: ReturnType<typeof embedReads>) { super(); }
  override eq(other: DocumentEmbed) { return other.id === this.id && other.label === this.label; }
  toDOM(view: EditorView) {
    if (!view.root.adoptedStyleSheets.includes(sheet)) view.root.adoptedStyleSheets.push(sheet);
    const host = document.createElement("span");
    host.className = "md-embed";
    host.onmousedown = e => e.preventDefault();
    const path = `${BASE}/items/${this.id}`;
    const edit = () => {
      const anchor = view.posAtDOM(host) + 2;
      view.focus();
      view.dispatch({selection:{anchor}, scrollIntoView:true});
    };
    const paint = (snapshot: Snapshot) => {
      const ready = typeof snapshot === "object";
      render(<>
        <span class="embed-header">
          <a href={ready ? path : undefined} onClick={e => ready && linkClick(e, path)}>
            <Icon name="doc" /><strong>{this.label || "Document"}</strong>{ready && "Open ↗"}
          </a>
          {!view.state.readOnly && <button type="button" aria-label="Edit reference" onClick={edit}><Icon name="pencil" /></button>}
        </span>
        {ready ? <span class="embed-body" tabIndex={0} dangerouslySetInnerHTML={{__html:snapshot.html || "Empty document"}} /> :
          <span class="embed-body" role="status">{snapshot === "unavailable" ? "Document unavailable" : snapshot === "waiting" ? "Preview paused" : "Loading…"}</span>}
      </>, host);
    };
    paint("waiting");
    let release: (() => void) | undefined;
    const observer = new IntersectionObserver(entries => {
      if (!host.isConnected) return;
      if (entries.at(-1)?.isIntersecting) release ??= this.subscribe(this.id, paint);
      else if (release) {
        release();
        release = undefined;
        paint("waiting");
      }
    });
    observer.observe(host);
    cleanup.set(host, () => {
      observer.disconnect();
      release?.();
      render(null, host);
    });
    return host;
  }
  override destroy(dom: HTMLElement) { cleanup.get(dom)?.(); }
}
