// Commenting on a selection: a small "Comment" button by the selected text,
// then a composer in its place. ⌘⌥M opens the composer directly.

import { Popover } from "@base-ui/react/popover";
import type { Attribution, CommentAnchor } from "@gunk/shared";
import type { EditorView } from "@codemirror/view";
import { EditorView as View, ViewPlugin } from "@codemirror/view";
import type { ComponentChildren } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { formatKeys, isMac } from "../../actions/keys";
import { Icon } from "../../ui/icons";
import { anchorFromRange, resolveAnchor } from "./anchors";
import type { CommentStore } from "./store";
import "../../ui/effects";
import "./comments.css";

export type TextRange = { from: number; to: number };

/**
 * Reports the editor's selection: a non-empty one, or null. A read-only editor
 * can't take focus, but CodeMirror still follows a selection made in it; it
 * doesn't hear one made elsewhere, so that is watched here.
 */
export function selectionWatch(report: (s: TextRange | null) => void) {
  const read = (view: EditorView) => {
    const r = view.state.selection.main;
    const live = view.state.facet(View.editable) ? view.hasFocus : selectedIn(view);
    report(r.empty || !live ? null : { from: r.from, to: r.to });
  };
  return [
    View.updateListener.of((u) => {
      if (u.selectionSet || u.focusChanged || u.docChanged) read(u.view);
    }),
    ViewPlugin.fromClass(
      class {
        private readonly listener = () => {
          if (!this.view.state.facet(View.editable)) read(this.view);
        };
        constructor(private readonly view: EditorView) {
          document.addEventListener("selectionchange", this.listener);
        }
        destroy() {
          document.removeEventListener("selectionchange", this.listener);
        }
      },
    ),
  ];
}

/** Whether the page's selection is a range inside the editor. */
function selectedIn(view: EditorView): boolean {
  const root = view.root as Document | (ShadowRoot & { getSelection?: () => Selection | null });
  const sel = root.getSelection?.() ?? document.getSelection();
  if (!sel || sel.isCollapsed || !sel.anchorNode) return false;
  return view.contentDOM.contains(sel.anchorNode) || sel.anchorNode === (view.root as ShadowRoot).host;
}

/** The selection being commented on, anchored when the composer opens: it follows edits made while the comment is typed. */
type Draft = { anchor: CommentAnchor; quote: string; to: number };

export function SelectionComment({ view, store, sel, by }: { view: EditorView; store: CommentStore; sel: TextRange | null; by: Attribution }) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const begin = (s: TextRange | null) => {
    if (!s) return false;
    setDraft({ anchor: anchorFromRange(store.text, s.from, s.to), quote: view.state.sliceDoc(s.from, s.to), to: s.to });
    return true;
  };
  const current = useRef(sel);
  current.current = sel;
  useEffect(() => {
    store.compose = () => begin(current.current);
    return () => void (store.compose = null);
  }, [store, view]);

  if (draft) {
    const end = () => resolveAnchor(store.text, draft.anchor)?.to ?? draft.to;
    const post = (text: string) => {
      const id = store.add(by, draft.anchor, draft.quote, text);
      setDraft(null);
      view.dispatch({ selection: { anchor: Math.min(end(), view.state.doc.length) } });
      store.open(id);
    };
    return (
      <Floating view={view} at={end} className="comment-composer" onClose={() => setDraft(null)}>
        <ComposeForm onPost={post} onCancel={() => setDraft(null)} />
      </Floating>
    );
  }
  if (!sel) return null;
  return (
    <Floating view={view} at={() => sel.to} className="comment-chip">
      <button type="button" class="ghost" onMouseDown={(e) => e.preventDefault()} onClick={() => begin(sel)} title={`Comment (${formatKeys("mod+alt+m", isMac)})`}>
        <Icon name="comment" />
        Comment
      </button>
    </Floating>
  );
}

export function ComposeForm({ onPost, onCancel, label = "Comment", placeholder = "Comment…" }: {
  onPost: (text: string) => void;
  onCancel: () => void;
  label?: string;
  placeholder?: string;
}) {
  const [text, setText] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  // Focus as it mounts, in the commit of the click that opened it: a key pressed
  // right after lands here, not in the editor. Scroll it into view on the next
  // frame, once its popover is positioned.
  useLayoutEffect(() => {
    const el = input.current;
    el?.focus({ preventScroll: true });
    const frame = requestAnimationFrame(() => el?.scrollIntoView({ block: "nearest" }));
    return () => cancelAnimationFrame(frame);
  }, []);
  const submit = () => {
    if (text.trim()) onPost(text.trim());
  };
  return (
    <form
      class="stack"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <textarea
        ref={input}
        rows={3}
        value={text}
        placeholder={placeholder}
        aria-label={label}
        onInput={(e) => setText(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
            e.preventDefault();
            submit();
          } else if (e.key === "Escape") {
            e.preventDefault();
            onCancel();
          }
        }}
      />
      <div class="row comment-actions">
        <button type="button" class="ghost" onClick={onCancel}>Cancel</button>
        <button type="submit" class="primary" disabled={!text.trim()}>{label}</button>
      </div>
    </form>
  );
}

/** Anchored below the text position `at()`, following it as the page scrolls. */
function Floating({ view, at, className, children, onClose }: {
  view: EditorView;
  at: () => number;
  className: string;
  children: ComponentChildren;
  onClose?: () => void;
}) {
  const anchor = {
    contextElement: view.contentDOM,
    getBoundingClientRect() {
      const r = view.coordsAtPos(Math.min(at(), view.state.doc.length), -1);
      return r ? new DOMRect(r.left, r.top, 1, r.bottom - r.top) : view.dom.getBoundingClientRect();
    },
  };
  return (
    <Popover.Root open onOpenChange={(open) => { if (!open) onClose?.(); }}>
      <Popover.Portal>
        <Popover.Positioner className="floating" anchor={anchor} side="bottom" align="center" sideOffset={8} collisionPadding={8}>
          <Popover.Popup className={`popover ${className}`} initialFocus={false} finalFocus={false}>
            {children}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
