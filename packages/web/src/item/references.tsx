import type { Range } from "@codemirror/state";
import { Popover } from "@base-ui/react/popover";
import { syntaxTree } from "@codemirror/language";
import { Decoration, type DecorationSet, EditorView, ViewPlugin, type ViewUpdate, WidgetType } from "@codemirror/view";
import { parseReferences, type ItemLinks, type ItemResponse, type LinkedItem } from "@gunk/shared";
import { useEffect, useRef, useState } from "preact/hooks";
import { api } from "../lib/api";
import { BASE, linkClick } from "../lib/router";
import { DocumentIconView } from "../ui/DocumentIcon";
import { PreviewCard, previewReads } from "./previewCard";
import { AppEmbed } from "./appEmbed";
import { DocumentEmbed, embedHtml, mapEmbedOffsets } from "./documentEmbed";
import { embedReads } from "./embedReads";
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
  const subscribe = previewReads();
  const documents = embedReads(embedHtml);
  function render(view: EditorView) {
    const {state} = view;
    const marks: Range<Decoration>[] = [];
    for (const range of view.visibleRanges) {
      syntaxTree(state).iterate({...range, enter({name, from, to}) {
        if ((name !== "Link" && name !== "Image") || from < range.from || to > range.to || to > state.doc.lineAt(from).to) return;
        if (!state.readOnly && view.hasFocus && state.selection.ranges.some(r => r.from < to && r.to > from)) return;
        const [ref] = parseReferences(state.sliceDoc(from, to));
        if (!ref || ref.from || ref.to !== to - from) return false;
        let widget: WidgetType | undefined;
        if (ref.mode === "inline") widget = new Reference(ref.id, ref.label, preview);
        else if (name === "Image") {
          switch (ref.mode) {
            case "preview": widget = new PreviewCard(ref.id, ref.label, subscribe); break;
            case "embed": widget = new DocumentEmbed(ref.id, ref.label, documents, ref.height); break;
            case "app": widget = new AppEmbed(ref.id, ref.label, ref.height); break;
          }
        }
        if (widget) marks.push(Decoration.replace({widget}).range(from, to));
        return false;
      }});
    }
    return Decoration.set(marks, true);
  }
  return [EditorView.theme({
    ".embed-grip": {display:"grid", placeItems:"center", flex:"0 0 24px", cursor:"ns-resize", touchAction:"none", userSelect:"none"},
    ".embed-grip::before": {content:'""', width:"36px", height:"4px", borderRadius:"4px", background:"var(--faint)"},
    ".embed-grip:hover::before, .embed-grip:active::before, .embed-grip:focus-visible::before": {background:"var(--accent)"},
    ".embed-grip:focus-visible": {outline:"2px solid var(--accent)", outlineOffset:"-3px"},
    ".md-reference": { color:"var(--accent)", textDecoration:"underline", textDecorationColor:"var(--faint)", textUnderlineOffset:"3px", padding:"4px 0", cursor:"pointer" },
    ".md-reference:hover": {textDecorationColor:"currentColor"},
    ".md-reference::before": {content:"'↗'", fontSize:".82em", color:"var(--muted)", marginRight:".18em"},
  }), ViewPlugin.fromClass(class {
    decorations: DecorationSet;
    constructor(view: EditorView) { this.decorations = render(view); }
    update(u: ViewUpdate) {
      if (u.docChanged) mapEmbedOffsets(u);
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
          <DocumentIconView icon={meta.icon} hasIndexHtml={meta.hasIndexHtml} /><span>{meta.title || "Untitled"}<small>{meta.tags.join(" · ")} Updated {new Date(meta.updatedAt).toLocaleDateString()}</small></span>Open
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
  const [due, setDue] = useState(false);
  const [busy, setBusy] = useState(false);
  const depth = useRef(0);
  useEffect(() => {
    // One second look after the index alarm, deferred while offscreen.
    let visible = false, started = false, elapsed = false;
    let timer: number;
    const check = () => {
      if (!visible || document.hidden) return;
      if (!started) {
        started = true;
        load({});
        timer = window.setTimeout(() => { elapsed = true; check(); }, 6000);
      } else if (elapsed) {
        setDue(true);
        observer.disconnect();
        document.removeEventListener("visibilitychange", check);
      }
    };
    const observer = new IntersectionObserver(entries => {
      visible = !!entries.at(-1)?.isIntersecting;
      check();
    }, {rootMargin:"120px"});
    observer.observe(host.current!);
    document.addEventListener("visibilitychange", check);
    return () => {
      clearTimeout(timer);
      observer.disconnect();
      document.removeEventListener("visibilitychange", check);
    };
  }, []);
  useEffect(() => {
    if (due && !busy) {
      setDue(false);
      load({});
    }
  }, [due, busy]);
  useEffect(() => {
    if (!page) return;
    const controller = new AbortController();
    const {signal} = controller;
    const append = !!page.cursor;
    async function fetchPage() {
      let after = page?.cursor;
      const rows: LinkedItem[] = [];
      // Refresh as one replacement, replaying as many nonempty pages as
      // the reader has opened. Never mix old cursors with fresh results.
      const wanted = append ? 1 : Math.max(1, depth.current);
      let pages = 0;
      do {
        const params = new URLSearchParams({limit:"6"});
        if (after) params.set("backlinksCursor", after);
        const result = await api<ItemLinks>(`/api/items/${id}/links?${params}`, {signal});
        if (signal.aborted) return;
        after = result.backlinksCursor;
        if (result.backlinks.length) {
          rows.push(...result.backlinks);
          pages++;
        }
      } while (after && pages < wanted);
      depth.current = append ? depth.current + pages : pages;
      set(old => append ? old.concat(rows) : rows);
      next(after);
    }
    setBusy(true);
    fail(false);
    next(undefined);
    void fetchPage().catch(() => {
      if (!signal.aborted) fail(true);
    }).finally(() => { if (!signal.aborted) setBusy(false); });
    return () => controller.abort();
  }, [page, id]);
  return <footer ref={host} class="backlinks">
    {items.length > 0 && <h2>Linked from</h2>}
    {items.map(item => <a key={item.id} href={`${BASE}/items/${item.id}`} onClick={e => linkClick(e, e.currentTarget.pathname)}>
      <DocumentIconView icon={item.icon} hasIndexHtml={item.hasIndexHtml} /><span>{item.title || "Untitled"}</span>
    </a>)}
    {failed ? <button type="button" class="ghost" onClick={() => load({...page})}>Retry backlinks</button> : cursor && <button type="button" class="ghost" onClick={() => load({cursor})}>Show more</button>}
  </footer>;
}
