// Comment threads on an item's body (shared/src/comments.ts). One row per
// thread in ItemDO's SQLite, its JSON rewritten on each change, plus the
// item-wide revision that orders copies. Synchronous, like Item: each write is
// stored and broadcast in the caller's turn (D2). Not in history snapshots or
// exports; deleteAll() takes it with the item.
//
// ItemDO checks who may comment (a member, not a read-only token) before
// calling in; the per-thread rules (own comments, resolving) are here.

import type * as Y from "yjs";
import {
  COMMENT_LIMITS,
  err,
  ok,
  ulid,
  type Attribution,
  type Comment,
  type CommentChange,
  type CommentThread,
  type NewComment,
  type RpcResult,
} from "@gunk/shared";
import { bodyText } from "./body";
import { anchorFromRange, resolveAnchor, validAnchor } from "./comment-anchors";

/** Where committed threads go (sockets), inside the write's turn. */
export type CommentSink = { comment(thread: CommentThread): void };

type Stored = Omit<CommentThread, "range">;
type Row = { json: string };

const TABLE = "comment_threads";

export class Comments {
  constructor(
    private readonly sql: SqlStorage,
    private readonly doc: () => Y.Doc,
    private readonly out: CommentSink,
  ) {}

  /** Every thread, oldest first, with its range now. Writes nothing (D7). */
  list(): CommentThread[] {
    if (!this.exists()) return [];
    const doc = this.doc();
    return this.sql
      .exec<Row>(`SELECT json FROM ${TABLE} ORDER BY created_at, id`)
      .toArray()
      .map((r) => withRange(JSON.parse(r.json) as Stored, doc));
  }

  add(by: Attribution, input: NewComment, now: number): RpcResult<CommentThread> {
    const id = input.id ?? ulid(now);
    const existing = this.get(id);
    if (existing) {
      // A retry of the same post (the client didn't hear back) gets the thread; another's ID is taken.
      if (existing.comments[0]?.by.actor !== by.actor) return err("conflict", "a thread with this id exists");
      return ok(withRange(existing, this.doc()));
    }
    if (this.count() >= COMMENT_LIMITS.threadsPerItem) return err("too_large", `an item holds at most ${COMMENT_LIMITS.threadsPerItem} comment threads`);

    const doc = this.doc();
    const text = bodyText(doc);
    let anchor = input.anchor;
    let quote = input.quote ?? "";
    if (anchor) {
      if (!validAnchor(anchor)) return err("bad_request", "anchor doesn't point into the body");
      const range = resolveAnchor(doc, anchor);
      // A client's anchor may point into edits that haven't reached us yet: then its quote stands.
      if (range) quote = text.toString().slice(range.from, range.to);
      else if (!quote.trim()) return err("bad_request", "anchor points to no text in the body; give its quote");
    } else {
      const body = text.toString();
      let from = body.indexOf(quote);
      if (from < 0 && quote.trim() !== quote) {
        quote = quote.trim();
        from = body.indexOf(quote);
      }
      if (from < 0) return err("conflict", "quote isn't in the body", { quote: input.quote });
      anchor = anchorFromRange(text, from, from + quote.length);
    }

    const iso = new Date(now).toISOString();
    const thread: Stored = {
      id,
      anchor,
      quote: clip(quote),
      comments: [{ id: ulid(now), by, text: input.text, createdAt: iso }],
      resolved: null,
      rev: 0,
    };
    return this.save(thread, now, true);
  }

  /** `resolveAny`: the caller may resolve threads it didn't start (write access). */
  change(by: Attribution, resolveAny: boolean, id: string, change: CommentChange, now: number): RpcResult<CommentThread> {
    const t = this.get(id);
    if (!t) return err("not_found", "no such comment thread");
    const iso = new Date(now).toISOString();
    const doc = this.doc();
    switch (change.kind) {
      case "reply": {
        const same = change.id === undefined ? undefined : t.comments.find((c) => c.id === change.id);
        if (same) return same.by.actor === by.actor ? ok(withRange(t, doc)) : err("conflict", "a comment with this id exists");
        if (t.comments.length >= COMMENT_LIMITS.commentsPerThread) {
          return err("too_large", `a thread holds at most ${COMMENT_LIMITS.commentsPerThread} comments`);
        }
        const c: Comment = { id: change.id ?? ulid(now), by, text: change.text, createdAt: iso };
        return this.save({ ...t, comments: [...t.comments, c] }, now);
      }
      case "resolve": {
        if (!resolveAny && t.comments[0]?.by.actor !== by.actor) {
          return err("forbidden", "only the thread's author or an editor can resolve it");
        }
        if ((t.resolved !== null) === change.resolved) return ok(withRange(t, doc));
        return this.save({ ...t, resolved: change.resolved ? { by, at: iso } : null }, now);
      }
      case "edit": {
        const target = change.comment ?? t.comments[0]?.id;
        const i = t.comments.findIndex((c) => c.id === target);
        const c = t.comments[i];
        if (!c) return err("not_found", "no such comment in this thread");
        if (c.by.actor !== by.actor) return err("forbidden", "only its author can edit a comment");
        if (c.text === change.text) return ok(withRange(t, doc));
        const comments = t.comments.slice();
        comments[i] = { ...c, text: change.text, editedAt: iso };
        return this.save({ ...t, comments }, now);
      }
    }
  }

  private save(t: Stored, now: number, created = false): RpcResult<CommentThread> {
    this.sql.exec(
      `CREATE TABLE IF NOT EXISTS ${TABLE} (id TEXT PRIMARY KEY, created_at INTEGER NOT NULL, rev INTEGER NOT NULL, json TEXT NOT NULL)`,
    );
    const rev = (this.sql.exec<{ r: number }>(`SELECT COALESCE(MAX(rev), 0) AS r FROM ${TABLE}`).one().r ?? 0) + 1;
    const json = JSON.stringify({ ...t, rev });
    const others = this.sql.exec<{ n: number }>(`SELECT COALESCE(SUM(LENGTH(json)), 0) AS n FROM ${TABLE} WHERE id != ?`, t.id).one().n;
    if (others + json.length > COMMENT_LIMITS.itemBytes) return err("too_large", "this item's comments are over the size limit");
    if (created) this.sql.exec(`INSERT INTO ${TABLE} (id, created_at, rev, json) VALUES (?, ?, ?, ?)`, t.id, now, rev, json);
    else this.sql.exec(`UPDATE ${TABLE} SET rev = ?, json = ? WHERE id = ?`, rev, json, t.id);
    const thread = withRange({ ...t, rev }, this.doc());
    this.out.comment(thread);
    return ok(thread);
  }

  private get(id: string): Stored | null {
    if (!this.exists()) return null;
    const row = this.sql.exec<Row>(`SELECT json FROM ${TABLE} WHERE id = ?`, id).toArray()[0];
    return row ? (JSON.parse(row.json) as Stored) : null;
  }

  private count(): number {
    return this.exists() ? this.sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM ${TABLE}`).one().n : 0;
  }

  private exists(): boolean {
    return this.sql.exec(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`, TABLE).toArray().length > 0;
  }
}

function withRange(t: Stored, doc: Y.Doc): CommentThread {
  return { ...t, range: resolveAnchor(doc, t.anchor) };
}

function clip(quote: string): string {
  return quote.length <= COMMENT_LIMITS.quoteChars ? quote : `${quote.slice(0, COMMENT_LIMITS.quoteChars - 1)}…`;
}
