// Remote cursors and selections from Yjs awareness, for CodeMirror.
//
// y-codemirror.next ships its own, but it colours them with inline `style`
// attributes, which the trusted CSP (no 'unsafe-inline' styles) blocks. This is
// the same plugin with colours as classes (`tc0`…`tc7`, the same palette as the
// avatars in styles.css).

import { type Extension, RangeSet, type Range } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, ViewPlugin, type ViewUpdate, WidgetType } from "@codemirror/view";
import type { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";

export type AwarenessUser = { name: string; color: number };

class Caret extends WidgetType {
  constructor(
    readonly color: number,
    readonly name: string,
  ) {
    super();
  }
  toDOM(): HTMLElement {
    const caret = document.createElement("span");
    caret.className = `cm-rcaret tc${this.color}`;
    const label = document.createElement("span");
    label.className = "cm-rcaret-name";
    label.textContent = this.name;
    caret.appendChild(label);
    return caret;
  }
  override eq(w: Caret): boolean {
    return w.color === this.color && w.name === this.name;
  }
  override get estimatedHeight(): number {
    return -1;
  }
  override ignoreEvent(): boolean {
    return true;
  }
}

const CURSOR_INTERVAL_MS = 100;

const PALETTE = ["#e0645c", "#e39b2f", "#4caf6a", "#2fa7b8", "#4f7be8", "#8f62e0", "#d659a6", "#8a8172"];

// The editor sits in a shadow root, so styles.css doesn't reach in: the cursor
// styles come with the extension.
const cursorTheme = EditorView.baseTheme({
  ...Object.fromEntries(PALETTE.map((c, i) => [`.tc${i}`, { "--c": c }])),
  ".cm-rsel": { backgroundColor: "color-mix(in srgb, var(--c) 22%, transparent)" },
  ".cm-rcaret": { position: "relative", borderLeft: "2px solid var(--c)", marginLeft: "-1px", marginRight: "-1px" },
  ".cm-rcaret-name": {
    position: "absolute",
    bottom: "100%",
    left: "-2px",
    padding: "0 5px",
    borderRadius: "4px 4px 4px 0",
    backgroundColor: "var(--c)",
    color: "#fff",
    fontFamily: "var(--font)",
    fontSize: "11px",
    lineHeight: "16px",
    whiteSpace: "nowrap",
    pointerEvents: "none",
    userSelect: "none",
  },
});

export function remoteCursors(ytext: Y.Text, awareness: Awareness): Extension {
  const doc = ytext.doc!;
  const plugin = ViewPlugin.fromClass(
    class {
      decorations: DecorationSet = RangeSet.of([]);
      private pending: { anchor: number; head: number } | null = null;
      private timer: ReturnType<typeof setTimeout> | null = null;
      private listener: (ch: { added: number[]; updated: number[]; removed: number[] }) => void;

      constructor(view: EditorView) {
        this.listener = ({ added, updated, removed }) => {
          if ([...added, ...updated, ...removed].some((id) => id !== doc.clientID)) view.dispatch({});
        };
        awareness.on("change", this.listener);
      }

      destroy(): void {
        if (this.timer) clearTimeout(this.timer);
        awareness.off("change", this.listener);
      }

      update(u: ViewUpdate): void {
        this.publishLocal(u);
        const decos: Range<Decoration>[] = [];
        awareness.getStates().forEach((state, client) => {
          if (client === doc.clientID) return;
          const cursor = state.cursor as { anchor: unknown; head: unknown } | null | undefined;
          if (!cursor?.anchor || !cursor.head) return;
          const anchor = Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromJSON(cursor.anchor), doc);
          const head = Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromJSON(cursor.head), doc);
          if (!anchor || !head || anchor.type !== ytext || head.type !== ytext) return;
          const user = (state.user ?? {}) as Partial<AwarenessUser>;
          const color = typeof user.color === "number" ? user.color % 8 : 0;
          const name = typeof user.name === "string" ? user.name : "Someone";
          const len = u.state.doc.length;
          const from = Math.min(anchor.index, head.index, len);
          const to = Math.min(Math.max(anchor.index, head.index), len);
          if (from < to) decos.push(Decoration.mark({ class: `cm-rsel tc${color}` }).range(from, to));
          decos.push(
            Decoration.widget({ side: head.index - anchor.index > 0 ? -1 : 1, widget: new Caret(color, name) }).range(
              Math.min(head.index, len),
            ),
          );
        });
        this.decorations = Decoration.set(decos, true);
      }

      private publishLocal(u: ViewUpdate): void {
        if (!awareness.getLocalState()) return;
        const focused = u.view.hasFocus && u.view.dom.ownerDocument.hasFocus();
        if (!focused) return;
        this.pending = { anchor: u.state.selection.main.anchor, head: u.state.selection.main.head };
        // The server drops awareness frames past 20/s per socket; fast typing
        // would lose the last cursor move, so send at most one per 100 ms.
        if (this.timer) return;
        this.flush();
        this.timer = setTimeout(() => {
          this.timer = null;
          this.flush();
        }, CURSOR_INTERVAL_MS);
      }

      private flush(): void {
        const sel = this.pending;
        this.pending = null;
        const local = awareness.getLocalState();
        if (!sel || !local) return;
        const anchor = Y.createRelativePositionFromTypeIndex(ytext, sel.anchor);
        const head = Y.createRelativePositionFromTypeIndex(ytext, sel.head);
        const cur = local.cursor as { anchor: unknown; head: unknown } | null | undefined;
        if (
          cur &&
          Y.compareRelativePositions(Y.createRelativePositionFromJSON(cur.anchor), anchor) &&
          Y.compareRelativePositions(Y.createRelativePositionFromJSON(cur.head), head)
        ) {
          return;
        }
        awareness.setLocalStateField("cursor", { anchor, head });
      }
    },
    { decorations: (v) => v.decorations },
  );
  return [plugin, cursorTheme];
}
