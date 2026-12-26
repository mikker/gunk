// Comment anchors in the browser's copy of the body: the same encoding as the
// server's (server/src/comment-anchors.ts), resolved locally so highlights
// follow every edit as it lands.

import { b64urlDecode, b64urlEncode, type CommentAnchor } from "@gunk/shared";
import * as Y from "yjs";

export function anchorFromRange(text: Y.Text, from: number, to: number): CommentAnchor {
  const enc = (i: number, assoc: number) => b64urlEncode(Y.encodeRelativePosition(Y.createRelativePositionFromTypeIndex(text, i, assoc)));
  return { start: enc(from, 0), end: enc(to, -1) };
}

function decode(s: string): Y.RelativePosition | null {
  const bytes = b64urlDecode(s);
  if (!bytes) return null;
  try {
    return Y.decodeRelativePosition(bytes);
  } catch {
    return null;
  }
}

/** Where the anchor is in `text` now; null when its text is gone or not here yet. */
export function resolveAnchor(text: Y.Text, a: CommentAnchor): { from: number; to: number } | null {
  const s = decode(a.start);
  const e = decode(a.end);
  if (!s || !e || !text.doc) return null;
  const from = Y.createAbsolutePositionFromRelativePosition(s, text.doc);
  const to = Y.createAbsolutePositionFromRelativePosition(e, text.doc);
  if (!from || !to || from.type !== text || to.type !== text || from.index >= to.index) return null;
  return { from: from.index, to: to.index };
}
