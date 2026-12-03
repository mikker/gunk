// The Markdown body: CodeMirror 6 bound to the Yjs text (y-codemirror.next),
// with remote cursors from awareness.

import { defaultKeymap, indentWithTab } from "@codemirror/commands";
import { defineLanguageFacet, HighlightStyle, Language, syntaxHighlighting } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { drawSelection, EditorView, keymap, placeholder } from "@codemirror/view";
import { tags as t } from "@lezer/highlight";
import { GFM, parser } from "@lezer/markdown";
import { useEffect, useRef } from "preact/hooks";
import { yCollab, yUndoManagerKeymap } from "y-codemirror.next";
import * as Y from "yjs";
import type { FileEntry } from "@gunk/shared";
import { remoteCursors } from "./cursors";
import type { ItemSession } from "./session";
import { mediaUploads, type UploadProgress } from "./uploads";

// Markdown straight from @lezer/markdown: @codemirror/lang-markdown would pull in
// the HTML, CSS and JavaScript modes for embedded code, tripling the bundle.
const markdown = new Language(defineLanguageFacet({ commentTokens: { block: { open: "<!--", close: "-->" } } }), parser.configure(GFM), [], "markdown");

// Sizes and faces come from styles.css tokens (they inherit into the shadow root),
// so the editor and the preview set headings alike.
const highlight = HighlightStyle.define([
  { tag: t.heading1, fontSize: "var(--h1-size)", fontWeight: "var(--heading-weight)", fontFamily: "var(--heading-font)" },
  { tag: t.heading2, fontSize: "var(--h2-size)", fontWeight: "var(--heading-weight)", fontFamily: "var(--heading-font)" },
  { tag: [t.heading3, t.heading4, t.heading5, t.heading6], fontWeight: "var(--heading-weight)", fontFamily: "var(--heading-font)" },
  { tag: t.strong, fontWeight: "var(--heading-weight)" },
  { tag: t.emphasis, fontStyle: "italic" },
  { tag: t.strikethrough, textDecoration: "line-through" },
  { tag: [t.link, t.url], color: "var(--accent)" },
  { tag: t.monospace, fontFamily: "var(--mono)", color: "var(--code)" },
  { tag: [t.processingInstruction, t.meta, t.quote, t.contentSeparator], color: "var(--muted)" },
]);

const theme = EditorView.theme({
  // Inside the shadow root: these stand in for styles.css.
  "&": { height: "100%", fontSize: "var(--doc-size)", backgroundColor: "transparent", color: "var(--text)" },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": { fontFamily: "var(--doc-font)", lineHeight: "var(--doc-leading)", padding: "24px 0 40vh" },
  ".cm-content": { maxWidth: "var(--measure)", margin: "0 auto", padding: "0 28px", caretColor: "var(--accent)" },
  ".cm-cursor": { borderLeftColor: "var(--accent)", borderLeftWidth: "2px" },
  "&.cm-focused .cm-selectionBackground, .cm-selectionBackground": { backgroundColor: "var(--selection) !important" },
  ".cm-placeholder": { color: "var(--muted)" },
});

// The editor lives in a shadow root. CodeMirror injects its styles at runtime; in
// a document that means a <style> element, which the trusted CSP (no inline
// styles) blocks, but in a shadow root it uses adoptedStyleSheets, which CSP allows.
function shadowHost(el: HTMLElement): { parent: HTMLElement; root: ShadowRoot } {
  const root = el.shadowRoot ?? el.attachShadow({ mode: "open" });
  root.replaceChildren();
  const parent = document.createElement("div");
  parent.style.height = "100%"; // CSSOM, which CSP allows
  root.appendChild(parent);
  return { parent, root };
}

export function Editor({ session, files, onUploaded, onProgress }: {
  session: ItemSession;
  files: readonly FileEntry[];
  onUploaded: () => void;
  onProgress: (p: UploadProgress | null) => void;
}) {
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
      canWrite: () => session.cap.state?.role !== "read",
      files: () => latest.current.files,
      onUploaded: () => latest.current.onUploaded(),
      onProgress: (p) => latest.current.onProgress(p),
    });
    const view = new EditorView({
      parent,
      root,
      state: EditorState.create({
        doc: session.text.toString(),
        extensions: [
          keymap.of([...yUndoManagerKeymap, indentWithTab, ...defaultKeymap]),
          drawSelection(),
          EditorView.lineWrapping,
          markdown,
          syntaxHighlighting(highlight),
          placeholder("Write something…"),
          theme,
          yCollab(session.text, null, { undoManager: undo }),
          remoteCursors(session.text, provider.awareness),
          uploads.extension,
          EditorView.contentAttributes.of({ "aria-label": "Body", spellcheck: "true" }),
        ],
      }),
    });
    const detach = uploads.attach(view, host.current);
    return () => {
      detach();
      view.destroy();
      undo.destroy();
    };
  }, [session]);

  return <div class="editor" ref={host} />;
}
