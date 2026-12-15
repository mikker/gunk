import { DocumentIconView } from "../ui/DocumentIcon";
import { WidgetType, type EditorView } from "@codemirror/view";
import type { ItemResponse } from "@gunk/shared";
import { render } from "preact";
import { api } from "../lib/api";
import { BASE, linkClick } from "../lib/router";
import { Icon } from "../ui/icons";
import css from "./previewCard.css?inline";

type Meta = ItemResponse["item"] | null | undefined;
type Paint = (item: Meta) => void;
type Read = { subscribers: Set<Paint>; controller?: AbortController; item?: Meta };

// Shared only while cards for this target intersect the editor's near viewport.
export function previewReads() {
  const reads = new Map<string, Read>();
  let active = 0;
  function pump() {
    for (const [id, read] of reads) {
      if (active >= 3) return;
      if (read.controller) continue;
      active++;
      const controller = read.controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 10000);
      void api<ItemResponse>(`/api/items/${id}?body=0&data=0`, {signal:controller.signal})
        .then(result => result.item, () => null)
        .then(item => {
          read.item = item;
          for (const paint of read.subscribers) paint(item);
        }).finally(() => {
          clearTimeout(timeout);
          active--;
          pump();
        });
    }
  }
  return (id: string, paint: Paint) => {
    let read = reads.get(id);
    if (!read) reads.set(id, read = { subscribers: new Set() });
    read.subscribers.add(paint);
    paint(read.item);
    pump();
    return () => {
      read.subscribers.delete(paint);
      if (!read.subscribers.size) {
        reads.delete(id);
        read.controller?.abort();
      }
    };
  };
}

const sheet = new CSSStyleSheet();
sheet.replaceSync(css);
const cleanup = new WeakMap<HTMLElement, () => void>();

export class PreviewCard extends WidgetType {
  constructor(readonly id: string, readonly label: string, readonly subscribe: ReturnType<typeof previewReads>) { super(); }
  override eq(other: PreviewCard) { return other.id === this.id && other.label === this.label; }
  toDOM(view: EditorView) {
    const root = view.root;
    if (!root.adoptedStyleSheets.includes(sheet)) root.adoptedStyleSheets.push(sheet);
    const host = document.createElement("span");
    host.className = "md-preview";
    host.onmousedown = e => e.preventDefault();
    const path = `${BASE}/items/${this.id}`;
    const edit = () => {
      const anchor = view.posAtDOM(host) + 2;
      view.focus();
      view.dispatch({selection:{anchor}, scrollIntoView:true});
    };
    const paint: Paint = item => {
      const title = item?.title || this.label || "Untitled";
      render(<>
        <a href={item ? path : undefined} onClick={e => item && linkClick(e, path)}>
          <DocumentIconView icon={item?.icon} hasIndexHtml={item?.hasIndexHtml} size={22} />
          <span><strong>{title}</strong><small>{item ? [
            ...item.tags, `Updated ${new Date(item.updatedAt).toLocaleDateString()}`,
          ].join(" · ") : item === null ? "Document unavailable" : "Loading…"}</small></span>
          {item && <Icon name="chevron" />}
        </a>
        {!view.state.readOnly && <button type="button" aria-label="Edit reference" onClick={edit}><Icon name="pencil" /></button>}
      </>, host);
    };
    paint(undefined);
    let unsubscribe: (() => void) | undefined;
    const observer = new IntersectionObserver(entries => {
      if (!host.isConnected) return;
      if (entries.at(-1)?.isIntersecting) unsubscribe ??= this.subscribe(this.id, paint);
      else if (unsubscribe) {
        unsubscribe();
        unsubscribe = undefined;
        paint(undefined);
      }
    }, {rootMargin:"120px"});
    observer.observe(host);
    cleanup.set(host, () => {
      observer.disconnect();
      unsubscribe?.();
      render(null, host);
    });
    return host;
  }
  override destroy(dom: HTMLElement) { cleanup.get(dom)?.(); }
}
