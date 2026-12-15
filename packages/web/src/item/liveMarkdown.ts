import { syntaxTree } from "@codemirror/language";
import type { Range } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, ViewPlugin, type ViewUpdate, WidgetType } from "@codemirror/view";

export type ToggleTask = (from: number, checked: boolean, snapshot?: string) => boolean;

class TaskBox extends WidgetType {
  constructor(readonly checked: boolean, readonly disabled: boolean, readonly label: string, readonly toggle: ToggleTask) { super(); }
  override eq(other: TaskBox) {
    return this.checked === other.checked && this.disabled === other.disabled && this.label === other.label;
  }
  toDOM(view: EditorView) {
    const label = document.createElement("label");
    label.className = "md-task";
    const box = label.appendChild(document.createElement("input"));
    box.type = "checkbox";
    box.checked = this.checked;
    box.disabled = this.disabled;
    box.setAttribute("aria-label", this.label || "Task");
    label.onmousedown = e => e.preventDefault();
    box.onchange = () => {
      // Resolve the position at activation, not when the widget was created:
      // another writer may have inserted text above us.
      if (!label.isConnected || !this.toggle(view.posAtDOM(label), box.checked)) box.checked = this.checked;
    };
    return label;
  }
}

class Picture extends WidgetType {
  constructor(readonly src: string, readonly alt: string) { super(); }
  override eq(other: Picture) { return this.src === other.src && this.alt === other.alt; }
  toDOM(view: EditorView) {
    const img = document.createElement("img");
    img.className = "md-picture";
    img.alt = this.alt;
    img.onload = img.onerror = () => view.requestMeasure();
    img.src = this.src;
    return img;
  }
  override ignoreEvent() { return false; }
}

const hidden = Decoration.replace({});
const code = Decoration.mark({ class: "md-code" });
const quote = Decoration.line({ class: "md-quote" });
const bullet = Decoration.mark({ class: "md-bullet" });

function link(href: string) {
  return Decoration.mark({ tagName: "a", attributes: {
    href, target: "_blank", rel: "noopener noreferrer", class: "md-link",
  } });
}

const external = /^(https?:\/\/|mailto:)/i;

function render(view: EditorView, root: string | null, toggle: ToggleTask): DecorationSet {
  const { state } = view;
  const { doc, readOnly } = state;
  const active = !readOnly && view.hasFocus ? state.selection.ranges.map(r => ({
    from: doc.lineAt(r.from).from, to: doc.lineAt(r.to).to,
  })) : [];
  const marks: Range<Decoration>[] = [];
  const tree = syntaxTree(state);
  for (const range of view.visibleRanges) {
    tree.iterate({ ...range, enter(ref) {
      const { name, from, to } = ref;
      if (name === "CodeText" || name === "InlineCode") marks.push(code.range(from, to));
      if (name === "QuoteMark") marks.push(quote.range(doc.lineAt(from).from));
      if (from < range.from || to > range.to || from === to) return;
      // Keep the box while editing the label. Expose source only when the
      // caret or selection enters the replaced prefix itself.
      if (name === "ListMark") {
        const task = ref.node.nextSibling?.firstChild;
        if (task?.name === "TaskMarker" && task.to <= doc.lineAt(from).to) {
          if (active.length && state.selection.ranges.some(r => r.from < task.to && r.to >= from)) return;
          const checked = state.sliceDoc(task.from + 1, task.from + 2) !== " ";
          const label = state.sliceDoc(task.to, Math.min(doc.lineAt(from).to, task.to + 100)).trim();
          marks.push(hidden.range(from, task.from));
          marks.push(Decoration.replace({ widget: new TaskBox(checked, readOnly, label, toggle) }).range(task.from, task.to));
          return;
        }
      }
      if (active.some(r => from <= r.to && to >= r.from)) return;
      if (name === "EmphasisMark" || name === "StrikethroughMark" || name === "CodeMark" || name === "CodeInfo") {
        marks.push(hidden.range(from, to));
      } else if (name === "HeaderMark" || name === "QuoteMark") {
        marks.push(hidden.range(from, to + Number(state.sliceDoc(to, to + 1) === " ")));
      } else if (name === "ListMark" && to - from === 1) {
        marks.push(bullet.range(from, to));
      } else if (name === "URL") {
        const parent = ref.node.parent?.name;
        if (parent === "Link" || parent === "Image" || parent === "LinkReference") return;
        const href = state.sliceDoc(from, to);
        if (!external.test(href)) return;
        if (parent === "Autolink") marks.push(hidden.range(from - 1, from), hidden.range(to, to + 1));
        marks.push(link(href).range(from, to));
      } else if ((name === "Link" || name === "Image") && to <= doc.lineAt(from).to) {
        const url = ref.node.getChild("URL");
        if (!url) return;
        const href = state.sliceDoc(url.from, url.to);
        const media = root && /^\.\/media\/[\w-][\w.-]*$/.test(href) ? root + href.slice(2) : null;
        const end = url.from - 2;
        if (end <= from || state.sliceDoc(end, url.from) !== "](") return;
        if (name === "Image") {
          if (media) marks.push(Decoration.replace({ widget: new Picture(media, state.sliceDoc(from + 2, end)) }).range(from, to));
          return false;
        }
        const target = media ?? (external.test(href) ? href : null);
        if (!target || end <= from + 1) return false;
        marks.push(hidden.range(from, from + 1), hidden.range(end, to));
        marks.push(link(target).range(from + 1, end));
      }
    } });
  }
  return Decoration.set(marks, true);
}

export function liveMarkdown(root: string | null, toggle: ToggleTask) {
  return ViewPlugin.fromClass(class {
    decorations: DecorationSet;
    constructor(view: EditorView) { this.decorations = render(view, root, toggle); }
    update(u: ViewUpdate) {
      if (u.docChanged || u.viewportChanged || u.focusChanged || u.selectionSet || syntaxTree(u.state) !== syntaxTree(u.startState))
        this.decorations = render(u.view, root, toggle);
    }
  }, {
    decorations: v => v.decorations,
    eventHandlers: {
      // Don't move the caret (and remove the anchor) before click fires.
      mousedown(event) {
        if (!(event.target instanceof Element && event.target.closest("a.md-link"))) return false;
        event.preventDefault();
        return true;
      },
      click(event) {
        const link = event.target instanceof Element && event.target.closest<HTMLAnchorElement>("a.md-link");
        if (!link) return false;
        event.preventDefault();
        window.open(link.href, "_blank", "noopener,noreferrer");
        return true;
      },
    },
  });
}

export const liveTheme = EditorView.theme({
  "@media (pointer: coarse)": { "&": { fontSize: "16px" }, ".cm-scroller": { lineHeight: "1.65" } },
  ".md-code": { fontFamily: "var(--mono)", background: "var(--hover)", borderRadius: "4px" },
  ".cm-line.md-quote": { paddingLeft: "1em", fontStyle: "italic", color: "var(--muted)" },
  ".md-bullet": { fontSize: "0" },
  ".md-bullet::before": { content: "'•'", fontSize: "1rem", color: "var(--muted)" },
  ".md-link": { textDecoration: "underline", textUnderlineOffset: "3px", cursor: "pointer", color: "inherit" },
  ".md-picture": { maxWidth: "100%", maxHeight: "45vh", borderRadius: "var(--radius-lg)", verticalAlign: "middle" },
  ".md-task": { display: "inline-flex", padding: "5px", margin: "0 -2px 0 -5px", verticalAlign: "middle", cursor: "pointer" },
  ".md-task input": { width: "18px", height: "18px", margin: "0", accentColor: "var(--accent)", cursor: "inherit" },
});
