// Comment anchors (shared/src/comments.ts): a range of the body as two Yjs
// relative positions, so it follows concurrent edits. `start` sticks to the
// range's first character, `end` to its last: text typed at either edge stays
// outside, and deleting the whole range collapses it (the thread is detached).

import * as Y from "yjs";
import { b64urlDecode, b64urlEncode, COMMENT_LIMITS, type CommentAnchor } from "@gunk/shared";
import { BODY_KEY, bodyText } from "./body";

export function anchorFromRange(text: Y.Text, from: number, to: number): CommentAnchor {
  const start = Y.createRelativePositionFromTypeIndex(text, from, 0);
  const end = Y.createRelativePositionFromTypeIndex(text, to, -1);
  return { start: b64urlEncode(Y.encodeRelativePosition(start)), end: b64urlEncode(Y.encodeRelativePosition(end)) };
}

function decode(s: string): Y.RelativePosition | null {
  if (s.length > COMMENT_LIMITS.anchorChars) return null;
  const bytes = b64urlDecode(s);
  if (!bytes) return null;
  try {
    const pos = Y.decodeRelativePosition(bytes);
    // Into the body itself: a character of it (item) or its end (tname), never a nested type.
    if (pos.type !== null) return null;
    if (pos.item === null && pos.tname !== BODY_KEY) return null;
    return pos;
  } catch {
    return null;
  }
}

/** Whether both positions decode and point into the body. */
export function validAnchor(a: CommentAnchor): boolean {
  return decode(a.start) !== null && decode(a.end) !== null;
}

/**
 * Where the anchor is in `doc`'s body now, or null when its text is gone (the
 * range collapsed) or it points to edits this doc doesn't have.
 */
export function resolveAnchor(doc: Y.Doc, a: CommentAnchor): { from: number; to: number } | null {
  const s = decode(a.start);
  const e = decode(a.end);
  if (!s || !e) return null;
  const from = Y.createAbsolutePositionFromRelativePosition(s, doc);
  const to = Y.createAbsolutePositionFromRelativePosition(e, doc);
  if (!from || !to) return null;
  const body = bodyText(doc);
  if (from.type !== body || to.type !== body || from.index >= to.index) return null;
  return { from: from.index, to: to.index };
}
