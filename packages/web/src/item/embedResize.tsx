import { Facet } from "@codemirror/state";
import { WidgetType, type EditorView } from "@codemirror/view";
import { EMBED_HEIGHT, parseReferences } from "@gunk/shared";
import { useLayoutEffect, useRef } from "preact/hooks";

export const resizeEdit = Facet.define<(edit: () => void) => void>();
const {min, max} = EMBED_HEIGHT;
const clamp = (n: number) => Math.min(max, Math.max(min, Math.round(n)));

function size(host: HTMLElement, height?: number) {
  host.style.setProperty("--embed-height", height === undefined ? "" : `${height}px`);
}

export abstract class ResizableEmbed extends WidgetType {
  constructor(readonly id: string, readonly label: string, readonly height?: number) { super(); }
  override eq(other: this) {
    return other.id === this.id && other.label === this.label && other.height === this.height;
  }
  // Keep the live frame or document subscription across edits, including undo.
  override updateDOM(host: HTMLElement, _view: EditorView, previous: this) {
    if (previous.id !== this.id || previous.label !== this.label) return false;
    size(host, this.height);
    return true;
  }
  protected host(className: string) {
    const host = document.createElement("span");
    host.className = className;
    host.onmousedown = e => e.preventDefault();
    size(host, this.height);
    return host;
  }
}

export function ResizeGrip({host, view}: {host: HTMLElement; view: EditorView}) {
  const grip = useRef<HTMLSpanElement>(null);
  const drag = useRef<{pointer: number; y: number; start: number} | null>(null);
  useLayoutEffect(() => {
    const observer = new ResizeObserver(() => {
      grip.current?.setAttribute("aria-valuenow", String(host.offsetHeight));
    });
    observer.observe(host);
    return () => {
      observer.disconnect();
      host.style.removeProperty("--drag-height");
    };
  }, []);

  function commit(height: number) {
    if (view.state.readOnly || !host.isConnected) return;
    // Resolve the current occurrence after any concurrent edits above it.
    const from = view.posAtDOM(host);
    const [ref] = parseReferences(view.state.sliceDoc(from, view.state.doc.lineAt(from).to));
    if (!ref || ref.from || (ref.mode !== "app" && ref.mode !== "embed")) return;
    const to = from + ref.to - 1;
    const old = ref.height === undefined ? "" : `:${ref.height}`;
    view.state.facet(resizeEdit)[0]?.(() => {
      view.dispatch({changes:{from:to - old.length, to, insert:`:${height}`}, userEvent:"input.resize"});
    });
  }
  function finish(pointer: number, y?: number) {
    const d = drag.current;
    if (!d || d.pointer !== pointer) return;
    drag.current = null;
    host.style.removeProperty("--drag-height");
    if (y === undefined) return;
    const height = clamp(d.start + y - d.y);
    if (height !== d.start) commit(height);
  }
  return <span class="embed-grip" role="separator" tabIndex={0} ref={grip}
    aria-label="Resize embed" aria-orientation="horizontal" aria-valuemin={min} aria-valuemax={max}
    onPointerDown={e => {
      if (e.button || drag.current) return;
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      drag.current = {pointer:e.pointerId, y:e.clientY, start:host.offsetHeight};
    }}
    onPointerMove={e => {
      const d = drag.current;
      if (d?.pointer === e.pointerId) host.style.setProperty("--drag-height", `${clamp(d.start + e.clientY - d.y)}px`);
    }}
    onPointerUp={e => finish(e.pointerId, e.clientY)}
    onLostPointerCapture={e => finish(e.pointerId)}
    onPointerCancel={e => finish(e.pointerId)}
    onKeyDown={e => {
      if (drag.current || e.altKey || e.ctrlKey || e.metaKey) return;
      const step = e.shiftKey ? 64 : 16;
      const h = host.offsetHeight;
      const next = {ArrowUp:h-step, ArrowDown:h+step, Home:min, End:max}[e.key];
      if (next === undefined) return;
      e.preventDefault();
      e.stopPropagation();
      if (clamp(next) !== h) commit(clamp(next));
    }} />;
}
