// Drop or paste files into the editor: each uploads to `media/<name>`, with a
// placeholder at the drop point (or cursor) that becomes the Markdown link once
// the file is in, or goes away if the upload fails.
//
// Placeholders are tracked by a range mapped through every change the view sees,
// remote Yjs edits included (y-codemirror applies them as transactions), and
// checked against the text before replacing; if they moved some other way, the
// nearest copy of the text is used.

import type { FileEntry } from "@gunk/shared";
import type { Extension } from "@codemirror/state";
import { dropCursor, EditorView } from "@codemirror/view";
import { uploadFile } from "../lib/api";
import { guardUnsaved } from "../lib/unsaved";
import { toast } from "../ui/kit";
import { blockSpot, isGenericPasteName, isImage, markdownFor, pasteName, placeholderFor, type Range, replacement, sanitizeName, uniquePath } from "./media";

export type UploadProgress = { count: number; loaded: number; total: number };

export type UploadOptions = {
  itemId: string;
  canWrite: () => boolean;
  /** The item's files as last listed, to dedupe names against. */
  files: () => readonly FileEntry[];
  onProgress: (p: UploadProgress | null) => void;
  /** A file is in: list the files again. */
  onUploaded: () => void;
};

type Pending = Range & { text: string };

const hasFiles = (dt: DataTransfer | null) => !!dt && [...dt.types].includes("Files");

/**
 * A paste with files is an upload, except when it also carries rich text
 * (spreadsheet cells and documents come with a picture of themselves).
 */
export function pastedFiles(dt: DataTransfer | null): File[] {
  if (!dt?.files.length) return [];
  const types = [...dt.types];
  if (types.includes("text/plain") && types.includes("text/html")) return [];
  return [...dt.files];
}

export function mediaUploads(opts: UploadOptions): { extension: Extension; attach(view: EditorView, host: HTMLElement): () => void } {
  const pending = new Set<Pending>();
  /** Paths handed out but not yet in the listing. */
  const reserved = new Set<string>();
  const progress = new Map<object, { loaded: number; total: number }>();
  let destroyed = false;

  const report = () => {
    if (!progress.size) return opts.onProgress(null);
    let loaded = 0;
    let total = 0;
    for (const p of progress.values()) (loaded += p.loaded), (total += p.total);
    opts.onProgress({ count: progress.size, loaded, total });
  };

  const extension = [
    dropCursor(),
    EditorView.updateListener.of((u) => {
      if (!u.docChanged) return;
      for (const p of pending) {
        p.from = u.changes.mapPos(p.from, 1);
        p.to = Math.max(p.from, u.changes.mapPos(p.to, -1));
      }
    }),
  ];

  const settle = (view: EditorView, p: Pending, insert: string) => {
    pending.delete(p);
    if (destroyed) return;
    const change = replacement(view.state.doc.toString(), p.text, p, insert);
    if (change) view.dispatch({ changes: change, userEvent: "input.upload" });
  };

  // No size check here: the limit is per deployment (MAX_FILE_BYTES), and the
  // server's too_large error names the one in force.
  function upload(view: EditorView, files: File[], pos: number | null, pasted: boolean): void {
    if (!files.length) return;

    const sel = view.state.selection.main;
    let at = pos ?? sel.from;
    let to = pos === null ? sel.to : at;
    const { doc } = view.state;
    const first = doc.lineAt(at);
    const last = doc.lineAt(to);
    const pad = blockSpot(doc.sliceString(first.from, at), doc.sliceString(to, last.to), files.some((f) => isImage(f.type)));
    // Mid-line: to the line's end; over a selection, in its place on a line of its own.
    if (pad.toEnd && at === to) at = to = last.to;
    else if (pad.toEnd) pad.after = "\n\n";

    const taken = new Set([...opts.files().map((f) => f.path), ...reserved]);
    const jobs = files.map((file, i) => {
      const name = pasted && isGenericPasteName(file.name) ? pasteName(file.type) : file.name || pasteName(file.type);
      const path = uniquePath(sanitizeName(name), taken);
      taken.add(path);
      reserved.add(path);
      // Several files go on separate lines; each owns the line break before it,
      // and the first and last any padding, so a failed one leaves no trace.
      const before = i ? "\n" : pad.before;
      const after = i === files.length - 1 ? pad.after : "";
      return { file, name, path, before, after, text: before + placeholderFor(name) + after };
    });
    const insert = jobs.map((j) => j.text).join("");
    view.dispatch({
      changes: { from: at, to, insert },
      selection: { anchor: at + insert.length },
      userEvent: pasted ? "input.paste" : "input.drop",
      scrollIntoView: true,
    });
    view.focus();

    let offset = at;
    for (const j of jobs) {
      const p: Pending = { from: offset, to: offset + j.text.length, text: j.text };
      offset = p.to;
      pending.add(p);
      const key = {};
      progress.set(key, { loaded: 0, total: j.file.size });
      report();
      uploadFile(opts.itemId, j.path, j.file, (loaded, total) => {
        progress.set(key, { loaded, total });
        report();
      })
        .then(
          () => {
            settle(view, p, j.before + markdownFor(j.path, j.name, j.file.type) + j.after);
            if (!destroyed) opts.onUploaded();
          },
          (e: unknown) => {
            settle(view, p, "");
            toast(`Couldn't upload ${j.name}: ${e instanceof Error ? e.message : String(e)}`, "error");
          },
        )
        .finally(() => {
          // Kept until the listing has caught up, so a quick second drop doesn't reuse it.
          setTimeout(() => reserved.delete(j.path), 10_000);
          progress.delete(key);
          if (!destroyed) report();
        });
    }
  }

  function attach(view: EditorView, host: HTMLElement): () => void {
    // On the host, in the capture phase: ahead of CodeMirror's own handlers, which
    // skip a prevented event (else they'd insert a dropped file's text), and over
    // the margins around the text too. Its observers (the drop cursor) still run.
    // A synced placeholder still needs this view until settlement dispatches its edit.
    const unguard = guardUnsaved(() => progress.size > 0);
    let clear: ReturnType<typeof setTimeout> | undefined;
    const highlight = (on: boolean) => {
      clearTimeout(clear);
      host.classList.toggle("drop-target", on);
      // dragover repeats every few hundred ms while over the editor; when it stops, the drag left.
      if (on) clear = setTimeout(() => highlight(false), 400);
    };
    const onDragOver = (e: DragEvent) => {
      if (!hasFiles(e.dataTransfer)) return; // text dragged within the editor: CodeMirror's
      e.preventDefault();
      const write = opts.canWrite();
      e.dataTransfer!.dropEffect = write ? "copy" : "none";
      if (write) highlight(true);
    };
    const onDrop = (e: DragEvent) => {
      if (!hasFiles(e.dataTransfer)) return;
      e.preventDefault();
      highlight(false);
      if (!opts.canWrite()) return;
      const files = [...e.dataTransfer!.files];
      if (files.length) upload(view, files, view.posAtCoords({ x: e.clientX, y: e.clientY }, false), false);
    };
    const onPaste = (e: ClipboardEvent) => {
      const files = pastedFiles(e.clipboardData);
      if (!files.length) return;
      e.preventDefault();
      if (opts.canWrite()) upload(view, files, null, true);
    };
    host.addEventListener("dragover", onDragOver, true);
    host.addEventListener("drop", onDrop, true);
    host.addEventListener("paste", onPaste, true);
    return () => {
      destroyed = true;
      unguard();
      clearTimeout(clear);
      host.classList.remove("drop-target");
      host.removeEventListener("dragover", onDragOver, true);
      host.removeEventListener("drop", onDrop, true);
      host.removeEventListener("paste", onPaste, true);
      pending.clear();
      progress.clear();
      opts.onProgress(null);
    };
  }

  return { extension, attach };
}
