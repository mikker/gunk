// File path normalization (PLAN §5.1). Every file path, from the API, the CLI or
// an artifact URL, goes through normalizeFilePath before it reaches R2 or the
// manifest.

import { utf8ByteLength } from "./encoding";
import { ID_LENGTH } from "./id";

/**
 * R2 keys are at most 1024 bytes, and a file lives at `items/<id>/files/<path>`
 * (filesKey). Item IDs are always 32 ASCII chars, so the prefix is 45 bytes,
 * leaving 979 for the path: every path that normalizes fits in R2.
 */
export const MAX_FILE_PATH_BYTES = 1024 - "items/".length - ID_LENGTH - "/files/".length;

/**
 * Names handled only at the item root (`<root>/_data`, …; PLAN §4.3). A file
 * path can't start with one, so a file can never shadow them.
 */
export const RESERVED_ROOT_NAMES = ["_data", "_text", "_ws", "_yjs", "_meta", "_manifest", "_icon"] as const;
export type ReservedRootName = (typeof RESERVED_ROOT_NAMES)[number];

export type FilePathResult = { ok: true; path: string } | { ok: false; reason: string };

/**
 * NFC-normalizes and validates a relative POSIX file path like `assets/app.js`.
 *
 * Rejected: empty; NUL or other control characters; a backslash; a leading `/`;
 * empty segments (`a//b`, trailing `/`); `.` and `..` segments; a first segment
 * that is a reserved item-root name (`_data`, `_text`, `_ws`, `_yjs`, `_meta`,
 * `_manifest`, `_icon`);
 * more than MAX_FILE_PATH_BYTES (979) UTF-8 bytes after normalization.
 */
export function normalizeFilePath(input: string): FilePathResult {
  if (typeof input !== "string" || input.length === 0) return { ok: false, reason: "empty path" };
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(input)) return { ok: false, reason: "control character in path" };
  if (input.includes("\\")) return { ok: false, reason: "backslash in path" };
  const path = input.normalize("NFC");
  if (path.startsWith("/")) return { ok: false, reason: "path must be relative" };
  const segments = path.split("/");
  for (const s of segments) {
    if (s === "") return { ok: false, reason: "empty path segment" };
    if (s === "." || s === "..") return { ok: false, reason: `"${s}" segment in path` };
  }
  if ((RESERVED_ROOT_NAMES as readonly string[]).includes(segments[0]!)) {
    return { ok: false, reason: `"${segments[0]}" is reserved` };
  }
  if (utf8ByteLength(path) > MAX_FILE_PATH_BYTES) return { ok: false, reason: `path longer than ${MAX_FILE_PATH_BYTES} bytes` };
  return { ok: true, path };
}

/** Guesses a Content-Type from a file extension. Unknown -> application/octet-stream. */
export function contentTypeFor(path: string): string {
  const dot = path.lastIndexOf(".");
  const ext = dot >= 0 ? path.slice(dot + 1).toLowerCase() : "";
  return CONTENT_TYPES[ext] ?? "application/octet-stream";
}

const CONTENT_TYPES: Record<string, string> = {
  html: "text/html; charset=utf-8",
  htm: "text/html; charset=utf-8",
  css: "text/css; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  mjs: "text/javascript; charset=utf-8",
  json: "application/json; charset=utf-8",
  map: "application/json; charset=utf-8",
  md: "text/markdown; charset=utf-8",
  txt: "text/plain; charset=utf-8",
  csv: "text/csv; charset=utf-8",
  xml: "application/xml",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  ico: "image/x-icon",
  woff: "font/woff",
  woff2: "font/woff2",
  ttf: "font/ttf",
  otf: "font/otf",
  wasm: "application/wasm",
  pdf: "application/pdf",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  ogg: "audio/ogg",
  mp4: "video/mp4",
  webm: "video/webm",
  zip: "application/zip",
};
