import { DocumentIconView } from "../ui/DocumentIcon";
import { Popover } from "@base-ui/react/popover";
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import { Facet, Prec } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { formatReference, LIMITS, type ReferenceMode } from "@gunk/shared";
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { Api } from "../lib/api";
import { useDocumentSearch } from "../lib/documentSearch";
import { Icon } from "../ui/icons";
import { toast } from "../ui/kit";
import { formattingRange } from "./formatting";

type Range = { from: number; to: number };
const opener = Facet.define<(view: EditorView, range: Range | undefined, mode: ReferenceMode) => boolean>();

/** Toolbar command. Pass the slash command range to replace it. */
export function openReferencePicker(view: EditorView, range?: Range, mode: ReferenceMode = "inline") {
  return view.state.facet(opener)[0]?.(view, range, mode) ?? false;
}

export type Draft = Range & {
  view: EditorView;
  query: string;
  mode: ReferenceMode;
  search?: (query: string, mode?: ReferenceMode) => void;
  accept: (id: string, title: string) => boolean;
};
export type Keys = { current: ((event: KeyboardEvent) => boolean) | null };

function canLink(view: EditorView, from: number, accepting = false) {
  const { state } = view;
  if (/[!\\]/.test(state.sliceDoc(Math.max(0, from - 1), from))) return false;
  // Don't force a parse per keystroke. At commit, a remote edit may have
  // invalidated the tree all the way back to an opening fence.
  const tree = accepting ? ensureSyntaxTree(state, Math.min(from + 1, state.doc.length), 100) : syntaxTree(state);
  if (!tree) return false;
  for (let n = tree.resolveInner(from, 1); ; ) {
    if (/^(InlineCode|FencedCode|CodeBlock|URL|Image|Link)$/.test(n.name)) return false;
    if (!n.parent) return true;
    n = n.parent;
  }
}

export function completion(show: (draft: Draft | null) => void, keys: Keys, enabled: () => boolean, boundary: () => void) {
  let current: Draft | null = null;
  function close() {
    if (current) show(current = null);
  }
  // Each query owns its acceptance callback, including while create is in flight.
  function begin(view: EditorView, { from, to }: Range, query: string, label?: string, mode: ReferenceMode = "inline") {
    const original = view.state.sliceDoc(from, to);
    const draft: Draft = {
      from, to, view, query, mode,
      search: label === undefined ? undefined : (value, next = mode) => {
        if (current === draft) begin(view, draft, value, label, next);
      },
      accept(id, title) {
        if (current !== draft) return false;
        const { from, to } = draft;
        close();
        if (!enabled() || (!draft.search && !view.hasFocus) || view.composing ||
            view.state.sliceDoc(from, to) !== original || !canLink(view, from, true)) return false;
        const insert = formatReference(id, label || title || "Untitled", mode);
        boundary();
        view.dispatch({ changes: { from, to, insert }, selection: { anchor: from + insert.length }, userEvent: "input.complete", scrollIntoView: true });
        boundary();
        view.focus();
        return true;
      },
    };
    show(current = draft);
  }
  function refresh(view: EditorView) {
    const { selection, doc } = view.state;
    const end = selection.main.head;
    if (!selection.main.empty || selection.ranges.length !== 1) return close();
    const match = /\[\[([^\[\]\r\n]*)$/.exec(doc.sliceString(Math.max(0, end - LIMITS.titleMaxLength - 2), end));
    if (!match) return close();
    const from = end - match[0].length;
    if (!canLink(view, from)) return close();
    begin(view, { from, to: end }, match[1]!);
  }
  return { close, extension: [
    opener.of((view, range, mode) => {
      if (!enabled() || view.composing) return false;
      const { from, to } = formattingRange(view.state, range);
      const label = range ? "" : view.state.sliceDoc(from, to);
      if (/[\r\n]/.test(label)) {
        toast("Select text on one line to add a link.");
        return false;
      }
      if (!canLink(view, from)) return false;
      view.dispatch({ effects: EditorView.scrollIntoView(view.state.selection.main.head) });
      begin(view, { from, to }, "", label, mode);
      return true;
    }),
    EditorView.updateListener.of(u => {
      if (!enabled() || (!current?.search && !u.view.hasFocus)) return close();
      if (u.docChanged && u.transactions.some(t => t.isUserEvent("input") || t.isUserEvent("delete"))) refresh(u.view);
      else if (current && u.docChanged) {
        const { from, to } = current;
        let changed = false;
        u.changes.iterChangedRanges((a,b) => { if (a < to && b > from) changed = true; });
        current.from = u.changes.mapPos(from, 1);
        current.to = u.changes.mapPos(to, from === to ? 1 : -1);
        if (changed || (!current.search && u.state.selection.main.head !== current.to)) close();
      } else if (u.selectionSet) close();
    }),
    Prec.highest(EditorView.domEventHandlers({ keydown(event, view) {
      if (!current || view.composing || event.isComposing || event.keyCode === 229) return false;
      if (event.key === "Escape") { close(); return true; }
      return keys.current?.(event) ?? false;
    } })),
  ] };
}

// Base UI defers initial focus to the next frame. Until then a fast query
// would edit the document and dismiss the picker. Focus on portal mount.
function focusSearch(input: HTMLInputElement | null) {
  input?.focus({ preventScroll: true });
}

export function Picker({ draft, keys, id, close }: { draft: Draft; keys: Keys; id: string; close: () => void }) {
  const { view, query, mode } = draft;
  const apps = mode === "app";
  const { hits, loading, failed } = useDocumentSearch(query, id, 8, apps);
  const title = query.trim();
  const rows = hits.map(h => ({ id: h.id, title: h.title || "Untitled", app: h.hasIndexHtml, icon: h.icon }));
  if (!apps && title && !loading && !failed && !hits.some(h => h.title.toLowerCase() === title.toLowerCase())) rows.push({id:"", title, app:false, icon:undefined});
  const [active, select] = useState<string>();
  useLayoutEffect(() => select(undefined), [query, mode]);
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
      if (!draft.accept(item.id, item.title)) toast(`Created “${item.title}” but didn’t insert the link.`, "error");
      status("");
    } catch { status("Couldn’t create document"); }
    finally { busy.current = false; }
  }
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const option = list.current?.children[index];
    const revealOption = () => option?.scrollIntoView({block:"nearest"});
    revealOption();
    const panel = list.current?.parentElement;
    const resize = new ResizeObserver(revealOption);
    if (panel) resize.observe(panel);
    keys.current = e => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return false;
      if (e.key === "Enter") { void pick(index); return true; }
      if (!rows.length || !["ArrowUp", "ArrowDown"].includes(e.key)) return false;
      select(rows[(index + rows.length + (e.key === "ArrowDown" ? 1 : -1)) % rows.length]!.id);
      return true;
    };
    return () => { resize.disconnect(); keys.current = null; };
  });
  // A mobile keyboard shrinks the visual viewport, not necessarily the page.
  // Keep the caret in that viewport; Base UI flips/clamps the panel around it.
  useLayoutEffect(() => {
    const viewport = window.visualViewport;
    const scroll = (view.root instanceof ShadowRoot ? view.root.host : view.dom).closest<HTMLElement>(".doc-scroll");
    if (!viewport || !scroll) return;
    const padding = scroll.style.paddingBottom;
    const reveal = () => {
      const edge = viewport.offsetTop + viewport.height;
      const bottom = edge - 12;
      scroll.style.paddingBottom = `${Math.max(0, scroll.getBoundingClientRect().bottom - edge)}px`;
      const r = view.coordsAtPos(view.state.selection.main.head);
      if (!r) return;
      if (r.top < viewport.offsetTop) scroll.scrollTop += r.top - viewport.offsetTop;
      else if (r.bottom > bottom) scroll.scrollTop += r.bottom - bottom;
    };
    reveal();
    viewport.addEventListener("resize", reveal);
    viewport.addEventListener("scroll", reveal);
    return () => {
      viewport.removeEventListener("resize", reveal);
      viewport.removeEventListener("scroll", reveal);
      scroll.style.paddingBottom = padding;
    };
  }, [view]);
  const anchor = {contextElement: view.contentDOM, getBoundingClientRect() {
    const r = view.coordsAtPos(view.state.selection.main.head);
    return r ? new DOMRect(r.left, r.top, 1, r.bottom - r.top) : view.dom.getBoundingClientRect();
  }};
  return <Popover.Root open onOpenChange={open => { if (!open) close(); }}>
    <Popover.Portal><Popover.Positioner className="floating" anchor={anchor} align="start" sideOffset={5} collisionPadding={8}>
      <Popover.Popup className="ref-panel" initialFocus={false} finalFocus={false} onMouseDown={e => { if (!(e.target instanceof HTMLInputElement)) e.preventDefault(); }}>
        {draft.search && <input ref={focusSearch} aria-label="Search documents" placeholder="Search documents" value={query}
          maxLength={LIMITS.titleMaxLength} onInput={e => draft.search?.(e.currentTarget.value)}
          onKeyDown={e => {
            if (e.isComposing || e.keyCode === 229) return;
            if (e.key === "Escape") { close(); view.focus(); }
            else if (keys.current?.(e)) e.preventDefault();
          }} />}
        {draft.search && <div class="tabs ref-modes" role="group" aria-label="Insert as">
          {(["inline", "preview", "embed", "app"] as const).map(value =>
            <button type="button" key={value} aria-pressed={mode === value}
              onClick={() => { if (mode !== value) draft.search?.(query, value); }}>
              {{inline:"Link", preview:"Preview", embed:"Embed", app:"App"}[value]}
            </button>)}
        </div>}
        <div ref={list} role="listbox" aria-label="Link document">
          {rows.map((row,i) => <div key={row.id} role="option" aria-selected={i === index} onClick={() => pick(i)}>
            {row.id ? <DocumentIconView icon={row.icon} hasIndexHtml={row.app} /> : <Icon name="plus" />}
            <span>{row.id ? row.title : `Create “${title}”`}</span>{!row.id && <small>Private</small>}
          </div>)}
        </div>
        {(message || !rows.length) && <div role="status">{message || (failed ? "Search failed" : loading ? "Searching…" : apps ? "No apps found" : "No documents found")}</div>}
      </Popover.Popup>
    </Popover.Positioner></Popover.Portal>
  </Popover.Root>;
}
