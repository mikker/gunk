// What the agent's file tools (agent-files.ts) decide without I/O: which files
// count as text, how many lines an edit added and removed (the drawer's
// "+3 −1"), and the Undo of a file write or delete. Pure.
//
// Files aren't in the item's history (D8 snapshots hold the body and data), so
// a file edit's Undo carries the text before it whole: up to
// MAX_UNDO_FILE_BYTES, past which the edit has no Undo.

import { type AgentFileChange, type AgentUndo, utf8ByteLength } from "@gunk/shared";

/** The biggest file the agent reads, edits or writes, in UTF-8 bytes. */
export const MAX_AGENT_FILE_BYTES = 1024 * 1024;
/** The biggest text before an edit that its Undo keeps (it travels in the transcript). */
export const MAX_UNDO_FILE_BYTES = 256 * 1024;

const TEXT_APPLICATION = new Set(["application/json", "application/javascript", "application/xml", "application/x-ndjson", "application/toml", "application/yaml"]);

/** Whether a file of this content type is text the agent may read and change: text/*, JSON, JavaScript, XML, SVG… */
export function isTextType(contentType: string): boolean {
  const base = contentType.split(";")[0]!.trim().toLowerCase();
  return base.startsWith("text/") || TEXT_APPLICATION.has(base) || base.endsWith("+json") || base.endsWith("+xml");
}

const lines = (s: string): string[] => (s === "" ? [] : s.replace(/\n$/, "").split("\n"));

/** Lines added and removed going from `before` to `after`: what's left of each once their common first and last lines are set aside. */
export function lineChange(before: string, after: string): { added: number; removed: number } {
  const a = lines(before);
  const b = lines(after);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  return { added: b.length - start - end, removed: a.length - start - end };
}

/** What a write or delete did to `path`, for the drawer. `before`/`after` null: the file wasn't there before / isn't after. */
export function fileChange(path: string, before: string | null, after: string | null): AgentFileChange {
  return {
    path,
    ...lineChange(before ?? "", after ?? ""),
    ...(before === null ? { created: true as const } : {}),
    ...(after === null ? { deleted: true as const } : {}),
  };
}

/**
 * The Undo of a write or delete of `path`: `etag` the file's as the agent left it (null: it deleted it),
 * `before` its text before (null: there was none). Null when there's no way back: the text before is
 * unknown (`undefined`: too big to read) or over MAX_UNDO_FILE_BYTES.
 */
export function fileUndo(path: string, etag: string | null, before: string | null | undefined): Extract<AgentUndo, { kind: "file" }> | null {
  if (before === undefined || (before !== null && utf8ByteLength(before) > MAX_UNDO_FILE_BYTES)) return null;
  if (etag === null && before === null) return null;
  return { kind: "file", path, ...(etag !== null ? { etag } : {}), ...(before !== null ? { before: { text: before } } : {}) };
}

/** `text` with its one `oldText` replaced by `newText`; how many there were when not exactly one. */
export function replaceOnce(text: string, oldText: string, newText: string): string | { found: number } {
  const at = text.indexOf(oldText);
  if (at === -1) return { found: 0 };
  if (text.indexOf(oldText, at + 1) !== -1) return { found: 2 };
  return text.slice(0, at) + newText + text.slice(at + oldText.length);
}
