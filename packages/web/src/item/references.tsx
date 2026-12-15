import type { Range } from "@codemirror/state";
import { Popover } from "@base-ui/react/popover";
import { syntaxTree } from "@codemirror/language";
import { Decoration, type DecorationSet, EditorView, ViewPlugin, type ViewUpdate, WidgetType } from "@codemirror/view";
import { parseReferences, type ItemLinks, type ItemResponse, type LinkedItem } from "@gunk/shared";
import { useEffect, useRef, useState } from "preact/hooks";
import { api } from "../lib/api";
import { BASE, linkClick } from "../lib/router";
import { Icon } from "../ui/icons";
import "./references.css";

export type Target = { anchor: HTMLAnchorElement; id: string };
type Preview = (target: Target | null, delay?: number) => void;

class Reference extends WidgetType {
  constructor(readonly id: string, readonly label: string, readonly preview: Preview) { super(); }
  override eq(other: Reference) { return other.id === this.id && other.label === this.label; }
  toDOM() {
    const anchor = document.createElement("a");
    anchor.className = "md-reference";
    anchor.href = `${BASE}/items/${this.id}`;
    anchor.textContent = this.label || "Untitled";
    const target = {anchor, id: this.id};
    anchor.onmousedown = e => e.preventDefault();
    anchor.onpointerenter = e => { if (e.pointerType === "mouse") this.preview(target, 260); };
    anchor.onpointerleave = e => { if (e.pointerType === "mouse") this.preview(null, 180); };
    anchor.onclick = e => {
      if (matchMedia("(pointer: coarse)").matches || (e as PointerEvent).pointerType === "touch") {
        e.preventDefault();
        this.preview(target);
      } else linkClick(e, anchor.pathname);
    };
    return anchor;
  }
}

export function references(preview: Preview) {
  function render(view: EditorView) {
    const {state} = view;
    const marks: Range<Decoration>[] = [];
    for (const range of view.visibleRanges) {
      syntaxTree(state).iterate({...range, enter({name, from, to}) {
        if (name !== "Link" || from < range.from || to > range.to || to > state.doc.lineAt(from).to) return;
        if (!state.readOnly && view.hasFocus && state.selection.ranges.some(r => r.from < to && r.to > from)) return;
        const [ref] = parseReferences(state.sliceDoc(from, to));
        if (ref?.mode === "inline" && !ref.from && ref.to === to - from)
          marks.push(Decoration.replace({widget: new Reference(ref.id, ref.label, preview)}).range(from, to));
        return false;
      }});
    }
    return Decoration.set(marks, true);
  }
  return [EditorView.theme({
    ".md-reference": { color:"var(--accent)", textDecoration:"underline", textDecorationColor:"var(--faint)", textUnderlineOffset:"3px", padding:"4px 0", cursor:"pointer" },
    ".md-reference:hover": {textDecorationColor:"currentColor"},
    ".md-reference::before": {content:"'↗'", fontSize:".82em", color:"var(--muted)", marginRight:".18em"},
  }), ViewPlugin.fromClass(class {
    decorations: DecorationSet;
    constructor(view: EditorView) { this.decorations = render(view); }
    update(u: ViewUpdate) {
      if (u.docChanged || u.viewportChanged || u.focusChanged || u.selectionSet || syntaxTree(u.state) !== syntaxTree(u.startState))
        this.decorations = render(u.view);
    }
  }, { decorations: v => v.decorations })];
}

export function ReferencePreview({ target, preview }: { target: Target; preview: Preview }) {
  const [meta, set] = useState<ItemResponse["item"] | null>();
  useEffect(() => {
    const controller = new AbortController();
    const {signal} = controller;
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(e => e.isIntersecting)) preview(null);
    });
    observer.observe(target.anchor);
    // Only the hovered/tapped target, never fan out from a document render.
    void api<ItemResponse>(`/api/items/${target.id}?body=0&data=0`, {signal}).then(r => set(r.item), () => { if (!signal.aborted) set(null); });
    return () => { observer.disconnect(); controller.abort(); };
  }, [target]);
  return <Popover.Root open onOpenChange={open => { if (!open) preview(null); }}>
    <Popover.Portal><Popover.Positioner className="floating" anchor={target.anchor} sideOffset={6} collisionPadding={10}>
      <Popover.Popup className="ref-panel" initialFocus={false} finalFocus={false} onPointerEnter={() => preview(target)} onPointerLeave={e => { if (e.pointerType === "mouse") preview(null, 180); }}>
        {meta ? <a href={target.anchor.pathname} onClick={e => linkClick(e, target.anchor.pathname)}>
          <Icon name={meta.hasIndexHtml ? "app" : "doc"} /><span>{meta.title || "Untitled"}<small>{meta.tags.join(" · ")} Updated {new Date(meta.updatedAt).toLocaleDateString()}</small></span>Open
        </a> : <div role="status">{meta === null ? "Document unavailable" : "Loading…"}</div>}
      </Popover.Popup>
    </Popover.Positioner></Popover.Portal>
  </Popover.Root>;
}

export function Backlinks({ id }: { id: string }) {
  const host = useRef<HTMLElement>(null);
  const [items, set] = useState<LinkedItem[]>([]);
  const [cursor, next] = useState<string>();
  const [failed, fail] = useState(false);
  const [page, load] = useState<{cursor?: string}>();
  useEffect(() => {
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(e => e.isIntersecting)) return;
      observer.disconnect();
      load({});
    }, {rootMargin:"120px"});
    observer.observe(host.current!);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!page) return;
    const controller = new AbortController();
    const {signal} = controller;
    async function fetchPage() {
      let after = page?.cursor;
      fail(false);
      next(undefined);
      do {
        const params = new URLSearchParams({limit:"6"});
        if (after) params.set("backlinksCursor", after);
        const result = await api<ItemLinks>(`/api/items/${id}/links?${params}`, {signal});
        if (signal.aborted) return;
        after = result.backlinksCursor;
        if (result.backlinks.length) {
          set(old => old.concat(result.backlinks));
          next(after);
          return;
        }
      } while (after);
    }
    void fetchPage().catch(() => { if (!signal.aborted) fail(true); });
    return () => controller.abort();
  }, [page, id]);
  return <footer ref={host} class="backlinks">
    {items.length > 0 && <h2>Linked from</h2>}
    {items.map(item => <a key={item.id} href={`${BASE}/items/${item.id}`} onClick={e => linkClick(e, e.currentTarget.pathname)}>
      <Icon name={item.hasIndexHtml ? "app" : "doc"} /><span>{item.title || "Untitled"}</span>
    </a>)}
    {failed ? <button class="btn btn-ghost" onClick={() => load({...page})}>Retry backlinks</button> : cursor && <button class="btn btn-ghost" onClick={() => load({cursor})}>Show more</button>}
  </footer>;
}
