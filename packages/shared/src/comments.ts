// Comments on selected text in an item's body: threads anchored to a range of
// the body, with replies, resolvable. FROZEN like the rest of shared: changing
// a type needs the Lead's sign-off.
//
// An anchor is a pair of Yjs relative positions (Y.encodeRelativePosition,
// base64url) into the body's Y.Text: `start` at the first character (assoc 0),
// `end` at the last (assoc -1), so the range follows concurrent edits and
// typing at either edge stays outside it. When the text between them is
// deleted, the range collapses and the thread shows its `quote` as detached.

import type { Attribution } from "./types";

export type CommentAnchor = { start: string; end: string };

export type Comment = {
  id: string;
  by: Attribution;
  text: string;
  createdAt: string;
  editedAt?: string;
};

export type CommentThread = {
  id: string;
  anchor: CommentAnchor;
  /** The text the thread was made on, as it was then. */
  quote: string;
  /** The opening comment, then the replies, oldest first. */
  comments: Comment[];
  resolved: { by: Attribution; at: string } | null;
  /** The item's comment revision at the thread's last change: of two copies, the higher is newer. */
  rev: number;
  /**
   * Where the anchor is in the body now (UTF-16 offsets, `from` < `to`), as the
   * server resolved it when it sent the thread; null when its text is gone.
   */
  range: { from: number; to: number } | null;
};

/**
 * POST /api/items/:item/comments. Anchor it with exactly one of `anchor`
 * (relative positions from a client's copy of the body) or `quote` (the
 * first occurrence of that text in the body). `id` makes a retry idempotent.
 */
export type NewComment = {
  id?: string;
  text: string;
  anchor?: CommentAnchor;
  /** With `anchor`: the selected text, used until the server has the edits it points into. */
  quote?: string;
};

/** PATCH /api/items/:item/comments/:thread: exactly one change. */
export type CommentChange =
  | { kind: "reply"; id?: string; text: string }
  | { kind: "resolve"; resolved: boolean }
  /** Edits one of the caller's own comments (default: the opening one). */
  | { kind: "edit"; comment?: string; text: string };

/** GET /api/items/:item/comments */
export type CommentsResponse = { threads: CommentThread[] };

export const COMMENT_LIMITS = {
  /** Characters in one comment. */
  textChars: 4000,
  /** Characters of the quote kept with a thread. */
  quoteChars: 500,
  /** Bytes of one encoded relative position. */
  anchorChars: 200,
  threadsPerItem: 500,
  commentsPerThread: 200,
  /** All of an item's threads, as stored JSON. */
  itemBytes: 1024 * 1024,
} as const;

const ID_RE = /^[A-Za-z0-9_-]{8,64}$/;

/** A client-chosen comment or thread ID. */
export function isCommentId(s: unknown): s is string {
  return typeof s === "string" && ID_RE.test(s);
}

type Parsed<T> = { ok: true; value: T } | { ok: false; message: string };

function text(v: unknown): Parsed<string> {
  if (typeof v !== "string") return { ok: false, message: "text must be a string" };
  const t = v.trim();
  if (!t) return { ok: false, message: "text must not be empty" };
  if (t.length > COMMENT_LIMITS.textChars) return { ok: false, message: `text is over ${COMMENT_LIMITS.textChars} characters` };
  return { ok: true, value: t };
}

/** Validates a POST body. */
export function parseNewComment(v: Record<string, unknown>): Parsed<NewComment> {
  const t = text(v.text);
  if (!t.ok) return t;
  const out: NewComment = { text: t.value };
  if (v.id !== undefined) {
    if (!isCommentId(v.id)) return { ok: false, message: "id must be 8-64 characters of A-Z, a-z, 0-9, _ and -" };
    out.id = v.id;
  }
  if (v.quote !== undefined) {
    if (typeof v.quote !== "string" || !v.quote.trim()) return { ok: false, message: "quote must be non-empty text" };
    out.quote = v.quote;
  }
  if (v.anchor !== undefined) {
    const a = v.anchor as Partial<CommentAnchor> | null;
    const good = (s: unknown) => typeof s === "string" && s.length > 0 && s.length <= COMMENT_LIMITS.anchorChars;
    if (typeof a !== "object" || a === null || !good(a.start) || !good(a.end)) return { ok: false, message: "anchor must be { start, end }" };
    out.anchor = { start: a.start!, end: a.end! };
  } else if (out.quote === undefined) {
    return { ok: false, message: "give quote (text in the body to comment on) or anchor" };
  }
  return { ok: true, value: out };
}

/** Validates a PATCH body: `{ reply, id? }`, `{ resolved }` or `{ text, comment? }`. */
export function parseCommentChange(v: Record<string, unknown>): Parsed<CommentChange> {
  const given = ["reply", "resolved", "text"].filter((k) => v[k] !== undefined);
  if (given.length !== 1) return { ok: false, message: "give exactly one of reply, resolved or text" };
  if (v.resolved !== undefined) {
    if (typeof v.resolved !== "boolean") return { ok: false, message: "resolved must be true or false" };
    return { ok: true, value: { kind: "resolve", resolved: v.resolved } };
  }
  if (v.reply !== undefined) {
    const t = text(v.reply);
    if (!t.ok) return t;
    if (v.id !== undefined && !isCommentId(v.id)) return { ok: false, message: "id must be 8-64 characters of A-Z, a-z, 0-9, _ and -" };
    return { ok: true, value: { kind: "reply", text: t.value, ...(v.id !== undefined ? { id: v.id as string } : {}) } };
  }
  const t = text(v.text);
  if (!t.ok) return t;
  if (v.comment !== undefined && !isCommentId(v.comment)) return { ok: false, message: "comment must be a comment ID" };
  return { ok: true, value: { kind: "edit", text: t.value, ...(v.comment !== undefined ? { comment: v.comment as string } : {}) } };
}
