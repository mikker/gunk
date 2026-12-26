// Comment highlights in the editor: open threads' text tinted (CSS classes, as
// the trusted CSP wants), the active one more so. Ranges map through each edit
// at once and are re-read from the Yjs anchors right after, so they track
// concurrent edits exactly. A click on highlighted text opens its thread.

import { type Extension, StateEffect, StateField } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, ViewPlugin } from "@codemirror/view";
import type { CommentStore } from "./store";

type Mark = { id: string; from: number; to: number; active: boolean };

const setMarks = StateEffect.define<Mark[]>();

const marks = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(deco, tr) {
    deco = deco.map(tr.changes);
    for (const e of tr.effects) {
      if (!e.is(setMarks)) continue;
      const len = tr.state.doc.length;
      deco = Decoration.set(
        e.value
          .filter((m) => m.to <= len)
          .map((m) =>
            Decoration.mark({ class: m.active ? "cm-comment cm-comment-active" : "cm-comment", attributes: { "data-thread": m.id } }).range(m.from, m.to),
          ),
        true,
      );
    }
    return deco;
  },
  provide: (f) => EditorView.decorations.from(f),
});

// In the editor's shadow root: styles.css doesn't reach in.
const theme = EditorView.baseTheme({
  ".cm-comment": { backgroundColor: "var(--comment-mark)", borderRadius: "2px", cursor: "pointer" },
  ".cm-comment-active": { backgroundColor: "var(--comment-mark-active)" },
});

/** The thread under a position: the innermost (shortest) highlight. */
export function threadAt(view: EditorView, pos: number): string | null {
  let best: { id: string; len: number } | null = null;
  view.state.field(marks).between(pos, pos, (from, to, d) => {
    const id = d.spec.attributes?.["data-thread"] as string | undefined;
    if (id && from <= pos && pos <= to && (!best || to - from < best.len)) best = { id, len: to - from };
  });
  return (best as { id: string } | null)?.id ?? null;
}

export function commentMarks(store: CommentStore): Extension {
  const sync = ViewPlugin.fromClass(
    class {
      private queued = false;
      private dead = false;
      private readonly unsubscribe: () => void;
      private readonly observe = () => this.schedule();
      constructor(private readonly view: EditorView) {
        this.unsubscribe = store.subscribe(this.observe);
        store.text.observe(this.observe);
        this.schedule();
      }
      // Y.Text observers can run inside a CodeMirror update (our own typing): dispatch after it.
      schedule(): void {
        if (this.queued) return;
        this.queued = true;
        queueMicrotask(() => {
          this.queued = false;
          if (this.dead) return;
          const list: Mark[] = [];
          for (const t of store.threads()) {
            if (!t.resolved && t.at) list.push({ id: t.id, ...t.at, active: t.id === store.active });
          }
          this.view.dispatch({ effects: setMarks.of(list) });
        });
      }
      destroy(): void {
        this.unsubscribe();
        store.text.unobserve(this.observe);
        this.dead = true;
      }
    },
  );
  const click = EditorView.domEventHandlers({
    click(e, view) {
      if (e.button !== 0 || !view.state.selection.main.empty) return false;
      const pos = view.posAtCoords({ x: e.clientX, y: e.clientY });
      const id = pos === null ? null : threadAt(view, pos);
      if (id) store.open(id);
      else if (store.active) store.setActive(null);
      return false;
    },
  });
  return [marks, theme, sync, click];
}
