import { Popover } from "@base-ui/react/popover";
import { syntaxTree } from "@codemirror/language";
import { Facet, Prec } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { formatReference, LIMITS } from "@gunk/shared";
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { Api } from "../lib/api";
import { useDocumentSearch } from "../lib/documentSearch";
import { Icon } from "../ui/icons";

const referenceEnabled = Facet.define<() => boolean>();

/** Toolbar command. Pass the slash command range to replace it. */
export function openReferencePicker(view: EditorView, range = { from: view.state.selection.main.from, to: view.state.selection.main.to }) {
  if (!view.state.facet(referenceEnabled)[0]?.() || view.composing) return false;
  view.focus();
  view.dispatch({ changes: { ...range, insert: "[[" }, selection: { anchor: range.from + 2 }, scrollIntoView: true, userEvent: "input.reference" });
  return true;
}

export type Draft = { from: number; query: string; view: EditorView; accept: (id: string, title: string) => void };
export type Keys = { current: ((event: KeyboardEvent) => boolean) | null };

export function completion(show: (draft: Draft | null) => void, keys: Keys, enabled: () => boolean, boundary: () => void) {
  let current: Draft | null = null;
  function close() {
    if (current) show(current = null);
  }
  function refresh(view: EditorView) {
    const { selection, doc } = view.state;
    const end = selection.main.head;
    if (!enabled() || !view.hasFocus || !selection.main.empty || selection.ranges.length !== 1) return close();
    // Only inspect the maximum possible trigger suffix, even on very long lines.
    const match = /\[\[([^\[\]\r\n]*)$/.exec(doc.sliceString(Math.max(0, end - LIMITS.titleMaxLength - 2), end));
    if (!match) return close();
    const from = end - match[0].length;
    if (/[!\\]/.test(doc.sliceString(Math.max(0, from - 1), from))) return close();
    for (let n = syntaxTree(view.state).resolveInner(from, 1); ; ) {
      if (/^(InlineCode|FencedCode|CodeBlock|URL|Image|Link)$/.test(n.name)) return close();
      if (!n.parent) break;
      n = n.parent;
    }
    const draft: Draft = { from, view, query: match[1]!, accept(id, title) {
      if (current !== draft || !enabled() || !view.hasFocus || view.composing) return;
      const to = draft.from + match[0].length;
      if (view.state.sliceDoc(draft.from, to) !== match[0]) return close();
      const insert = formatReference(id, title || "Untitled");
      close();
      boundary();
      view.dispatch({ changes: { from: draft.from, to, insert }, selection: { anchor: draft.from + insert.length }, userEvent: "input.complete", scrollIntoView: true });
      boundary();
      view.focus();
    } };
    show(current = draft);
  }
  return { close, extension: [
    referenceEnabled.of(enabled),
    EditorView.updateListener.of(u => {
      if (!enabled() || !u.view.hasFocus) return close();
      if (u.docChanged && u.transactions.some(t => t.isUserEvent("input") || t.isUserEvent("delete"))) refresh(u.view);
      else if (current && u.docChanged) {
        // Preserve the exact pending choice across unrelated peer changes only.
        const start = current.from, end = start + 2 + current.query.length;
        let changed = false;
        u.changes.iterChangedRanges((a,b) => { if (a < end && b > start) changed = true; });
        current.from = u.changes.mapPos(start, 1);
        if (changed || u.state.selection.main.head !== current.from + end - start) close();
      } else if (u.selectionSet) close();
    }),
    Prec.highest(EditorView.domEventHandlers({ keydown(event, view) {
      if (!current || view.composing || event.isComposing || event.keyCode === 229) return false;
      if (event.key === "Escape") { close(); return true; }
      return keys.current?.(event) ?? false;
    } })),
  ] };
}

export function Picker({ draft, keys, id, close }: { draft: Draft; keys: Keys; id: string; close: () => void }) {
  const { view, query } = draft;
  const { hits, loading, failed } = useDocumentSearch(query, id, 8);
  const title = query.trim();
  const rows = hits.map(h => ({ id: h.id, title: h.title || "Untitled", app: h.hasIndexHtml }));
  if (title && !loading && !failed && !hits.some(h => h.title.toLowerCase() === title.toLowerCase())) rows.push({id:"", title, app:false});
  const [active, select] = useState<string>();
  useLayoutEffect(() => select(undefined), [query]);
  const index = Math.max(0, rows.findIndex(r => r.id === active));
  const busy = useRef(false);
  const [message, status] = useState("");
  async function pick(i: number) {
    const row = rows[i];
    if (!row || busy.current || view.composing) return;
    if (row.id) return draft.accept(row.id, row.title);
    busy.current = true;
    status("Creating…");
    try {
      const { item } = await Api.create({ title, teamAccess: "none", orgAccess: "none" });
      draft.accept(item.id, item.title);
      status("");
    } catch { status("Couldn’t create document"); }
    finally { busy.current = false; }
  }
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    list.current?.children[index]?.scrollIntoView({block:"nearest"});
    keys.current = e => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return false;
      if (e.key === "Enter") { void pick(index); return true; }
      if (!rows.length || !["ArrowUp", "ArrowDown"].includes(e.key)) return false;
      select(rows[(index + rows.length + (e.key === "ArrowDown" ? 1 : -1)) % rows.length]!.id);
      return true;
    };
    return () => { keys.current = null; };
  });
  // A mobile keyboard shrinks the visual viewport, not necessarily the page.
  // Keep the caret in that viewport; Base UI flips/clamps the panel around it.
  useLayoutEffect(() => {
    const viewport = window.visualViewport;
    const scroll = view.dom.closest(".doc-scroll");
    if (!viewport || !scroll) return;
    const reveal = () => {
      const r = view.coordsAtPos(view.state.selection.main.head);
      if (!r) return;
      const bottom = viewport.offsetTop + viewport.height - 12;
      if (r.bottom > bottom) scroll.scrollTop += r.bottom - bottom;
    };
    reveal();
    viewport.addEventListener("resize", reveal);
    return () => viewport.removeEventListener("resize", reveal);
  }, [view]);
  const anchor = {contextElement: view.contentDOM, getBoundingClientRect() {
    const r = view.coordsAtPos(view.state.selection.main.head);
    return r ? new DOMRect(r.left, r.top, 1, r.bottom - r.top) : view.dom.getBoundingClientRect();
  }};
  return <Popover.Root open onOpenChange={open => { if (!open) close(); }}>
    <Popover.Portal><Popover.Positioner className="floating" anchor={anchor} align="start" sideOffset={5} collisionPadding={8}>
      <Popover.Popup className="ref-panel" initialFocus={false} finalFocus={false} onMouseDown={e => e.preventDefault()}>
        <div ref={list} role="listbox" aria-label="Link document">
          {rows.map((row,i) => <div key={row.id} role="option" aria-selected={i === index} onClick={() => pick(i)}>
            <Icon name={!row.id ? "plus" : row.app ? "app" : "doc"} />
            <span>{row.id ? row.title : `Create “${title}”`}</span>{!row.id && <small>Private</small>}
          </div>)}
        </div>
        {(message || !rows.length) && <div role="status">{message || (failed ? "Search failed" : loading ? "Searching…" : "No documents found")}</div>}
      </Popover.Popup>
    </Popover.Positioner></Popover.Portal>
  </Popover.Root>;
}
