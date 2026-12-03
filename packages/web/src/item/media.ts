// Pure helpers for files dropped or pasted into the editor: where they go
// (`media/<safe-name>`), the Markdown that links them, and the placeholder that
// stands in for them while they upload.

import { encodePath } from "../lib/api";

export const MEDIA_DIR = "media";

const clean = (s: string) =>
  s
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "") // the accents NFKD split off
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^[-._]+|[-._]+$/g, "");

/** Splits `name.ext` at the last dot; a leading dot (`.env`) isn't an extension. */
export function splitExt(name: string): { stem: string; ext: string } {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? { stem: name.slice(0, dot), ext: name.slice(dot + 1) } : { stem: name, ext: "" };
}

/** `Ångström Plot (v2).PNG` -> `angstrom-plot-v2.png`: lowercase, [a-z0-9._-], the extension kept. */
export function sanitizeName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? "";
  const { stem, ext } = splitExt(base);
  const s = clean(stem).slice(0, 80).replace(/[-._]+$/, "") || "file";
  const e = clean(ext).replace(/[^a-z0-9]/g, "").slice(0, 10);
  return e ? `${s}.${e}` : s;
}

/** `media/<name>`, or `media/<stem>-2.<ext>`, `-3`, … when taken. */
export function uniquePath(name: string, taken: ReadonlySet<string>, dir = MEDIA_DIR): string {
  const { stem, ext } = splitExt(name);
  const dot = ext ? `.${ext}` : "";
  let path = `${dir}/${name}`;
  for (let n = 2; taken.has(path); n++) path = `${dir}/${stem}-${n}${dot}`;
  return path;
}

const EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/avif": "avif",
  "image/svg+xml": "svg",
  "image/bmp": "bmp",
  "image/tiff": "tif",
};

/** The extension for a MIME type: `image/jpeg` -> `jpg`. */
export function extFor(type: string): string {
  const t = type.toLowerCase().split(";")[0]!.trim();
  return EXT[t] ?? (t.split("/")[1]?.replace(/[^a-z0-9]/g, "").slice(0, 10) || "bin");
}

/** Clipboard images come as `image.png` (or nameless): those get a timestamp instead. */
export function isGenericPasteName(name: string): boolean {
  return /^(?:image|blob|untitled)?(?:\.[a-z0-9]+)?$/i.test(name.trim());
}

const pad = (n: number) => String(n).padStart(2, "0");

/** `paste-20261203-101530.png`, in local time. */
export function pasteName(type: string, now: Date = new Date()): string {
  const d = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`;
  const t = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `paste-${d}-${t}.${extFor(type)}`;
}

/** Link text: no brackets or line breaks to end it early. */
function label(s: string): string {
  return s.replace(/[\r\n]+/g, " ").replace(/[\\[\]]/g, "\\$&").trim();
}

export const isImage = (type: string) => type.toLowerCase().startsWith("image/");

/** `![alt](./media/x.png)` for an image, `[x.pdf](./media/x.pdf)` for anything else. */
export function markdownFor(path: string, name: string, type: string): string {
  const url = "./" + encodePath(path);
  return isImage(type) ? `![${label(splitExt(name).stem)}](${url})` : `[${label(name)}](${url})`;
}

/**
 * Where an image goes, given the text before and after the insertion point on
 * its line: in a paragraph of its own, so it doesn't run into text (or become part
 * of a heading). In the middle of a line it moves to the line's end rather than
 * split a sentence; `toEnd` says so. Links to other files can sit in a sentence.
 */
export function blockSpot(textBefore: string, textAfter: string, block: boolean): { toEnd: boolean; before: string; after: string } {
  if (!block) return { toEnd: false, before: "", after: "" };
  const b = !!textBefore.trim();
  const a = !!textAfter.trim();
  // A blank line, not just a break: else Markdown runs the image into the paragraph.
  if (b && a) return { toEnd: true, before: "\n\n", after: "" };
  return { toEnd: false, before: b ? "\n\n" : "", after: a ? "\n\n" : "" };
}

export function placeholderFor(name: string): string {
  return `![Uploading ${label(name)}…]()`;
}

export type Range = { from: number; to: number };

/**
 * Where `text` is in `doc` now: at `hint` (a range mapped through every change
 * since it was inserted) if it's still there, else the occurrence nearest to it.
 * Null once it's gone (someone deleted it).
 */
export function locate(doc: string, text: string, hint: Range | null): Range | null {
  if (hint && doc.slice(hint.from, hint.to) === text) return hint;
  let best: Range | null = null;
  for (let i = doc.indexOf(text); i >= 0; i = doc.indexOf(text, i + 1)) {
    if (!best || !hint || Math.abs(i - hint.from) < Math.abs(best.from - hint.from)) best = { from: i, to: i + text.length };
    if (!hint) break;
  }
  return best;
}

/** The change that swaps the placeholder for `insert` ("" to remove it), or null if it's gone. */
export function replacement(doc: string, text: string, hint: Range | null, insert: string): (Range & { insert: string }) | null {
  const at = locate(doc, text, hint);
  return at && { ...at, insert };
}
