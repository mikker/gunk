// The Markdown body: CodeMirror 6 bound to the Yjs text (y-codemirror.next),
// with remote cursors from awareness.

import { defaultKeymap, indentWithTab } from "@codemirror/commands";
import { defineLanguageFacet, HighlightStyle, Language, syntaxHighlighting } from "@codemirror/language";
import { Compartment, EditorState } from "@codemirror/state";
import { Decoration, type DecorationSet, drawSelection, EditorView, keymap, placeholder, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import { tags as t } from "@lezer/highlight";
import { GFM, parser } from "@lezer/markdown";
import { SearchEnabled } from "../lib/documentSearch";
import { completion, openReferencePicker, Picker, type Draft, type Keys } from "./referencePicker";
import { Backlinks, references, ReferencePreview, type Target } from "./references";
import { Icon } from "../ui/icons";
import { useContext, useEffect, useRef, useState } from "preact/hooks";
import { resizeEdit } from "./embedResize";
import { yCollab, yUndoManagerKeymap } from "y-codemirror.next";
import * as Y from "yjs";
import type { Attribution, FileEntry } from "@gunk/shared";
import { liveMarkdown, liveTheme } from "./liveMarkdown";
import "./editor.css";
import { formatting, FormatTools, type Tools } from "./FormatTools";
import { listReturn } from "./listReturn";
import { remoteCursors } from "./cursors";
import { commentMarks } from "./comments/marks";
import { SelectionComment, selectionWatch, type TextRange } from "./comments/Composer";
import type { ItemSession } from "./session";
import { mediaUploads, type UploadProgress } from "./uploads";

// Markdown straight from @lezer/markdown: @codemirror/lang-markdown would pull in
// the HTML, CSS and JavaScript modes for embedded code, tripling the bundle.
const markdown = new Language(defineLanguageFacet({ commentTokens: { block: { open: "<!--", close: "-->" } } }), parser.configure(GFM), [], "markdown");

// Headings step up a little, as in a document; their # marks stay, in grey.
// Colours come from styles.css tokens, which inherit into the shadow root.
const highlight = HighlightStyle.define([
  { tag: t.heading1, fontWeight: "var(--title-weight)", fontSize: "1.33em" },
  { tag: t.heading2, fontWeight: "var(--title-weight)", fontSize: "1.13em" },
  { tag: t.heading3, fontWeight: "var(--title-weight)", fontSize: "1.067em" },
  { tag: [t.heading4, t.heading5, t.heading6], fontWeight: "var(--title-weight)" },
  { tag: t.strong, fontWeight: "var(--title-weight)" },
  { tag: t.emphasis, fontStyle: "italic" },
  { tag: t.strikethrough, textDecoration: "line-through" },
  { tag: [t.link, t.url], color: "var(--accent)" },
  { tag: t.monospace, fontFamily: "var(--mono)" },
  { tag: [t.processingInstruction, t.meta, t.quote, t.contentSeparator], color: "var(--muted)" },
]);

// A calm writing surface: no gutters or borders, and no scroller of its own.
// The document column (.doc-scroll) scrolls, title and all.
const theme = EditorView.theme({
  // Inside the shadow root: these stand in for styles.css.
  "&": { fontSize: "var(--doc-size)", backgroundColor: "transparent", color: "var(--text)" },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": { fontFamily: "var(--font)", lineHeight: "var(--doc-leading)", overflow: "visible", padding: "0" },
  ".cm-content": { padding: "0", caretColor: "var(--accent)" },
  ".cm-line": { padding: "0" },
  ".cm-line.cm-gap": { lineHeight: "0.9" },
  ".cm-cursor": { borderLeftColor: "var(--accent)", borderLeftWidth: "2px" },
  "&.cm-focused .cm-selectionBackground, .cm-selectionBackground": { backgroundColor: "var(--selection) !important" },
  ".cm-placeholder": { color: "var(--muted)" },
});

// Blank lines between paragraphs at half height, so the Markdown source reads
// with a document's paragraph spacing rather than a full empty line.
const gapLine = Decoration.line({ class: "cm-gap" });
function gaps(view: EditorView): DecorationSet {
  const marks = [];
  for (const { from, to } of view.visibleRanges) {
    for (let pos = from; pos <= to; ) {
      const line = view.state.doc.lineAt(pos);
      if (!line.text.trim() && line.number > 1) marks.push(gapLine.range(line.from));
      pos = line.to + 1;
    }
  }
  return Decoration.set(marks);
}
const blankLines = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = gaps(view);
    }
    update(u: ViewUpdate) {
      if (u.docChanged || u.viewportChanged) this.decorations = gaps(u.view);
    }
  },
  { decorations: (v) => v.decorations },
);

// The editor lives in a shadow root. CodeMirror injects its styles at runtime; in
// a document that means a <style> element, which the trusted CSP (no inline
// styles) blocks, but in a shadow root it uses adoptedStyleSheets, which CSP allows.
function shadowHost(el: HTMLElement): { parent: HTMLElement; root: ShadowRoot } {
  const root = el.shadowRoot ?? el.attachShadow({ mode: "open" });
  root.replaceChildren();
  const parent = document.createElement("div");
  root.appendChild(parent);
  return { parent, root };
}

// Chromium's native line merge can leave a phantom line break in the DOM
// diff. Only handle plain typing over the selected lines.
const multilineTyping = EditorView.domEventHandlers({
  beforeinput(event, view) {
    const { state } = view;
    if (event.inputType !== "insertText" || !event.data || !event.cancelable || event.isComposing ||
        view.composing || state.readOnly || state.selection.ranges.length !== 1) return false;
    const { from, to } = state.selection.main;
    if (from === to || state.doc.lineAt(from).to >= to) return false;
    // Chromium may supply no target ranges in the shadow root.
    const [target, extra] = event.getTargetRanges();
    if (extra) return false;
    if (target && (view.posAtDOM(target.startContainer, target.startOffset) !== from ||
                   view.posAtDOM(target.endContainer, target.endOffset) !== to)) return false;
    view.dispatch({ ...state.replaceSelection(event.data), userEvent: "input.type", scrollIntoView: true });
    return true;
  },
});

const mode = new Compartment();

export function Editor({ session, files, readOnly = false, commentAs = null, onUploaded, onProgress, onFocusReady }: {
  session: ItemSession;
  files: readonly FileEntry[];
  /** Who comments from here; null when the reader can't comment. */
  commentAs?: Attribution | null;
  /** View only: the caller may not write the body. Fixed for the editor's life (remount to change it). */
  readOnly?: boolean;
  onUploaded: () => void;
  onProgress: (p: UploadProgress | null) => void;
  /** Enter in the title, including text typed before the editor mounted. */
  onFocusReady?: (focus: ((text?: string, focus?: boolean) => boolean) | null) => void;
}) {
  const [source, setSource] = useState(false);
  const [tools, setTools] = useState<Tools | null>(null);
  const formatter = useRef<ReturnType<typeof formatting> | null>(null);
  const enabled = useContext(SearchEnabled);
  const [draft, show] = useState<Draft | null>(null);
  const [target, setTarget] = useState<Target | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const preview = (t: Target | null, delay = 0) => {
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setTarget(t?.anchor.isConnected ? t : null), delay);
  };
  const keys: Keys = useRef(null);
  const picker = useRef<ReturnType<typeof completion> | undefined>(undefined);
  const picking = useRef(false);
  picking.current = enabled && !source && !readOnly;
  const editor = useRef<EditorView | null>(null);
  const [view, setView] = useState<EditorView | null>(null);
  const [selection, setSelection] = useState<TextRange | null>(null);
  const host = useRef<HTMLDivElement>(null);
  // The view lives as long as the session; these change under it.
  const latest = useRef({ files, onUploaded, onProgress });
  latest.current = { files, onUploaded, onProgress };

  useEffect(() => {
    const provider = session.provider;
    if (!host.current || !provider) return;
    const undo = new Y.UndoManager(session.text);
    const { parent, root } = shadowHost(host.current);
    const uploads = mediaUploads({
      itemId: session.id,
      canWrite: () => !readOnly && session.cap.state?.role !== "read",
      files: () => latest.current.files,
      onUploaded: () => latest.current.onUploaded(),
      onProgress: (p) => latest.current.onProgress(p),
    });
    const controller = picker.current = completion(show, keys,
      () => picking.current && !session.gone && session.cap.state?.role === "write", () => undo.stopCapturing());
    const writable = () => !readOnly && !session.gone && session.cap.state?.role === "write";
    const controls = formatter.current = formatting(setTools, writable, () => picking.current, () => undo.stopCapturing());
    const enterList = (view: EditorView) => {
      if (!writable() || view.compositionStarted || enter?.isComposing || enter?.keyCode === 229) return false;
      const edit = listReturn(view.state);
      if (!edit) return false;
      undo.stopCapturing();
      view.dispatch({ ...edit, userEvent: "input.type", scrollIntoView: true });
      undo.stopCapturing();
      return true;
    };
    // CodeMirror queues some native Enter keys on iOS and Android before
    // extension handlers see them. Only supply a missing key for IMEs that
    // send insertParagraph alone (or after an unidentified keyCode 229).
    let enter: KeyboardEvent | undefined;
    const trackEnter = (e: KeyboardEvent) => {
      enter = e.type === "keydown" && (e.key === "Enter" || e.keyCode === 13) ? e : undefined;
    };
    const view = new EditorView({
      parent,
      root,
      state: EditorState.create({
        doc: session.text.toString(),
        extensions: [
          // Keep CR as a code unit in both initial text and incoming Yjs deltas.
          EditorState.lineSeparator.of("\n"),
          multilineTyping,
          controller.extension,
          EditorView.domEventHandlers({ beforeinput(e, view) {
            if (e.inputType !== "insertParagraph" || !e.cancelable || e.isComposing || view.compositionStarted) return false;
            const key = enter;
            enter = undefined;
            if (key && key.keyCode !== 229) return key.defaultPrevented;
            if (!writable()) return false;
            if (keys.current) return keys.current(new KeyboardEvent("keydown", { key: "Enter" }));
            return controls.accept() || enterList(view);
          } }),
          keymap.of([...yUndoManagerKeymap, indentWithTab, { key: "Enter", run: enterList }, ...defaultKeymap]),
          drawSelection(),
          EditorView.lineWrapping,
          markdown,
          syntaxHighlighting(highlight),
          blankLines,
          placeholder(readOnly ? "Empty" : "Write something…"),
          EditorState.readOnly.of(readOnly),
          EditorView.editable.of(!readOnly),
          theme,
          liveTheme,
          mode.of([]),
          resizeEdit.of(edit => {
            if (!writable() || view.compositionStarted) return;
            undo.stopCapturing();
            edit();
            undo.stopCapturing();
          }),
          yCollab(session.text, null, { undoManager: undo }),
          remoteCursors(session.text, provider.awareness),
          commentMarks(session.comments),
          selectionWatch(setSelection),
          uploads.extension,
          EditorView.contentAttributes.of({ "aria-label": "Body", spellcheck: "true" }),
        ],
      }),
    });
    view.contentDOM.addEventListener("keydown", trackEnter, true);
    view.contentDOM.addEventListener("keyup", trackEnter, true);
    editor.current = view;
    setView(view);
    session.comments.onReveal = ({ from }) => view.dispatch({ effects: EditorView.scrollIntoView(from, { y: "center" }) });
    session.toggleTask = (from, checked, snapshot) => {
      if (!writable() || view.compositionStarted || from < 0 || from + 3 > view.state.doc.length) return false;
      if (snapshot !== undefined && snapshot !== view.state.sliceDoc()) return false;
      const marker = view.state.sliceDoc(from, from + 3);
      if (checked ? marker !== "[ ]" : !/^\[[xX]\]$/.test(marker)) return false;
      undo.stopCapturing();
      view.dispatch({ changes: { from: from + 1, to: from + 2, insert: checked ? "x" : " " }, userEvent: "input.task" });
      undo.stopCapturing();
      return true;
    };
    const detach = uploads.attach(view, host.current);
    const scroller = host.current.closest<HTMLElement>(".doc-scroll");
    const onBlankClick = (e: MouseEvent) => {
      if (readOnly || e.defaultPrevented || e.button !== 0 || !host.current) return;
      if (
        e.target !== scroller &&
        e.target !== host.current.parentElement &&
        !(e.target instanceof HTMLElement && e.target.classList.contains("backlinks"))
      ) return;
      if (e.clientY < host.current.getBoundingClientRect().bottom) return;
      if (scroller) {
        const sr = scroller.getBoundingClientRect();
        if (e.clientX >= sr.left + scroller.clientWidth || e.clientY >= sr.top + scroller.clientHeight) return;
      }
      const sel = window.getSelection();
      if (sel && !sel.isCollapsed) return;
      view.focus();
      view.dispatch({ selection: { anchor: view.state.doc.length }, scrollIntoView: true });
    };
    scroller?.addEventListener("click", onBlankClick);
    onFocusReady?.((text, focus = true) => {
      if (text && !writable()) return false;
      // A blur cancels the keyboard handoff, not the edit.
      if (focus) view.focus();
      if (text) {
        view.dispatch({ changes: { from: 0, insert: text }, selection: { anchor: text.length }, userEvent: "input.type" });
      } else if (focus) view.dispatch({ selection: { anchor: 0 }, scrollIntoView: true });
      return true;
    });
    return () => {
      onFocusReady?.(null);
      scroller?.removeEventListener("click", onBlankClick);
      controls.reset();
      controller.close();
      clearTimeout(timer.current);
      session.toggleTask = undefined;
      session.comments.onReveal = null;
      editor.current = null;
      setView(null);
      setSelection(null);
      detach();
      view.contentDOM.removeEventListener("keydown", trackEnter, true);
      view.contentDOM.removeEventListener("keyup", trackEnter, true);
      view.destroy();
      undo.destroy();
    };
  }, [session]);

  useEffect(() => {
    const refresh = () => {
      formatter.current?.reset();
      picker.current?.close();
      clearTimeout(timer.current);
      setTarget(null);
      editor.current?.dispatch({ effects: mode.reconfigure(source ? [] : [readOnly ? [] : formatter.current!.extension, liveMarkdown(session.cap.root, session.toggleTask!), enabled ? references(preview) : []]) });
    };
    refresh();
    return session.cap.onChange(refresh);
  }, [session, source, enabled]);

  return <>
    <button type="button" class="ghost markdown-mode" aria-pressed={source} onClick={() => setSource(!source)}>Source</button>
    {picking.current && <button class="ghost icon insert-ref" type="button" aria-label="Link document" title="Link document ([[)"
      onMouseDown={e => e.preventDefault()} onClick={() => editor.current && openReferencePicker(editor.current)}><Icon name="link" /></button>}
    <div class="editor" ref={host} />
    {!readOnly && <aside class="format-guide" aria-label="Formatting">
      <strong>Formatting</strong>
      <code># Heading</code>
      <code>**Bold**</code>
      <code>_Italic_</code>
      <code>~~Strikethrough~~</code>
      <code>`Code`</code>
      <code>&gt; Quote</code>
      <code>- Bullet</code>
      <code>1. Numbered item</code>
      <code>- [ ] To do</code>
      <code>- [x] Done</code>
      {!source && <div class="format-shortcuts">
        <kbd>/</kbd><span>Commands (new line)</span>
        {picking.current && <><kbd>[[</kbd><span>Link document</span></>}
      </div>}
    </aside>}
    {tools && !source && <FormatTools tools={tools} links={picking.current} picking={!!draft} />}
    {view && commentAs && <SelectionComment view={view} store={session.comments} sel={selection} by={commentAs} />}
    {enabled && <Backlinks key={session.id} id={session.id} />}
    {draft && picking.current && <Picker draft={draft} keys={keys} id={session.id} close={() => picker.current?.close()} />}
    {target && enabled && !source && <ReferencePreview key={target.id} target={target} preview={preview} />}
  </>;
}
