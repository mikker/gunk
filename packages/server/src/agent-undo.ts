// How an agent edit can be taken back (the drawer's Undo, PLAN-AGENT G5).
// History snapshots are taken at most every ten minutes and a restore puts back
// the body and data whole, so Undo doesn't restore: it reverses just the one
// edit, and only while that edit is still there.
//
// - Body: the edit's new span with at least eight characters of context on
//   each side (fewer only at the body's start or end), more until it is
//   unique, and whether that context reached the body's start or end. So
//   typing near it counts as a change, and a span that's a single common
//   character plus a neighbour can't match the wrong place after a reload. The
//   client replaces it with the old span only while it is still there exactly
//   once (web/src/agent/undo.ts).
// - Data: the value at the op's path before and after. The client puts `before`
//   back only while the value there is still `after`.
//
// Pure: agent-tools.ts computes these around each write.

import { type AgentUndo, applyDataOp, type DataOp, getAt, type Json, jsonByteLength } from "@gunk/shared";

/** Context sizes tried around a text edit, in characters, until its span is unique. */
const CONTEXT = [8, 16, 32, 64, 128, 256];
type TextUndo = Extract<AgentUndo, { kind: "text" }>;

/** Undo data for a value bigger than this isn't kept in the transcript: use History. */
export const MAX_UNDO_VALUE_BYTES = 32 * 1024;

const count = (text: string, part: string) => {
  let n = 0;
  for (let i = text.indexOf(part); i !== -1 && n < 2; i = text.indexOf(part, i + 1)) n++;
  return n;
};

/** The reverse patch of replacing the one `oldText` in `before` by `newText`, or null when there's none. */
export function bodyUndo(before: string, oldText: string, newText: string): TextUndo | null {
  const at = before.indexOf(oldText);
  if (oldText === "" || at === -1 || count(before, oldText) !== 1) return null;
  const after = before.slice(0, at) + newText + before.slice(at + oldText.length);
  const end = at + newText.length;
  for (const k of CONTEXT) {
    const left = after.slice(Math.max(0, at - k), at);
    const right = after.slice(end, end + k);
    const span = left + newText + right;
    if (span === "" || count(after, span) !== 1) continue;
    return {
      kind: "text",
      oldText: span,
      newText: left + oldText + right,
      ...(at - left.length === 0 ? { atStart: true as const } : {}),
      ...(end + right.length === after.length ? { atEnd: true as const } : {}),
    };
  }
  return null;
}

/**
 * The Undo of an edit_body write, from the body read just before it: only when nothing else
 * wrote between that read and the write (`textRev` went up by exactly one), so `before` is exact.
 */
export function bodyEditUndo(before: { body: string; textRev: number } | null, textRev: number, oldText: string, newText: string): TextUndo | null {
  if (!before || before.textRev + 1 !== textRev) return null;
  return bodyUndo(before.body, oldText, newText);
}

/** The values at the op's path around applying it to `before`, or null when too big or it fails. */
export function dataUndo(before: Json, op: DataOp): Extract<AgentUndo, { kind: "data" }> | null {
  let after: Json;
  try {
    after = applyDataOp(structuredClone(before), op).root;
  } catch {
    return null;
  }
  const at = (root: Json) => {
    try {
      const v = getAt(root, op.path);
      return v === undefined ? undefined : { value: v };
    } catch {
      return undefined;
    }
  };
  const b = at(before);
  const a = at(after);
  if ((b && jsonByteLength(b.value) > MAX_UNDO_VALUE_BYTES) || (a && jsonByteLength(a.value) > MAX_UNDO_VALUE_BYTES)) return null;
  return { kind: "data", path: op.path, ...(b ? { before: b } : {}), ...(a ? { after: a } : {}) };
}
