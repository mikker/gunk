// The item's comment threads in the browser: the server's copies, from the JSON
// socket's hello and `comment` frames (newest rev wins), with this tab's own
// changes laid over them until the server has them. Changes go out over HTTP
// one at a time, in order, with IDs minted here, so a retry after a dropped
// connection is idempotent: nothing typed is lost to a reconnect.

import {
  b64urlEncode,
  type Attribution,
  type Comment,
  type CommentAnchor,
  type CommentThread,
  type ServerMessage,
} from "@gunk/shared";
import type * as Y from "yjs";
import { resolveAnchor } from "./anchors";

/** A change this tab made that the server hasn't confirmed. */
export type Change =
  | { kind: "add"; thread: CommentThread }
  | { kind: "reply"; thread: string; comment: Comment }
  | { kind: "resolve"; thread: string; resolved: boolean; by: Attribution };

/** Sends one change; resolves with the server's thread. */
export type Send = (change: Change) => Promise<CommentThread>;

/** A thread as the page shows it: with where it is in this tab's body now. */
export type ThreadView = CommentThread & { pending: boolean; at: { from: number; to: number } | null };

const RETRY_MAX_MS = 10_000;

export function newCommentId(): string {
  return b64urlEncode(crypto.getRandomValues(new Uint8Array(12)));
}

export class CommentStore {
  private server = new Map<string, CommentThread>();
  private queue: Change[] = [];
  private sending = false;
  private attempts = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private listeners = new Set<() => void>();
  private stopped = false;
  /** The thread the reader is on (highlighted in the text, open in the list). */
  active: string | null = null;
  /** Set by the page: show the list (and `id` in it). */
  onOpen: ((id: string) => void) | null = null;
  /** Set by the editor: scroll the body to a thread's text. */
  onReveal: ((range: { from: number; to: number }) => void) | null = null;
  /** Set by the editor: open the composer on the selection; false when nothing is selected. */
  compose: (() => boolean) | null = null;

  constructor(
    readonly text: Y.Text,
    private readonly send: Send,
    /** Whether an error is worth retrying (offline, 5xx, 429) rather than giving up. */
    private readonly retryable: (e: unknown) => boolean,
    private readonly failed: (e: unknown) => void,
  ) {}

  subscribe(f: () => void): () => void {
    this.listeners.add(f);
    return () => void this.listeners.delete(f);
  }

  private emit(): void {
    for (const l of this.listeners) l();
  }

  /** Frames from the JSON socket. A hello (every reconnect) also sends what is waiting. */
  receive(msg: ServerMessage): void {
    if (msg.type === "hello") {
      for (const t of msg.comments ?? []) this.take(t);
      this.emit();
      this.kick();
    } else if (msg.type === "comment") {
      this.take(msg.thread);
      this.emit();
    }
  }

  private take(t: CommentThread): void {
    const cur = this.server.get(t.id);
    if (!cur || t.rev >= cur.rev) this.server.set(t.id, t);
  }

  /** Every thread, this tab's pending changes applied. */
  threads(): ThreadView[] {
    const all = new Map<string, ThreadView>();
    for (const t of this.server.values()) all.set(t.id, { ...t, pending: false, at: null });
    for (const c of this.queue) {
      if (c.kind === "add") {
        if (!all.has(c.thread.id)) all.set(c.thread.id, { ...c.thread, pending: true, at: null });
        continue;
      }
      const t = all.get(c.thread);
      if (!t) continue;
      if (c.kind === "reply" && !t.comments.some((x) => x.id === c.comment.id)) {
        all.set(t.id, { ...t, comments: [...t.comments, c.comment], pending: true });
      } else if (c.kind === "resolve") {
        all.set(t.id, { ...t, resolved: c.resolved ? (t.resolved ?? { by: c.by, at: new Date().toISOString() }) : null, pending: true });
      }
    }
    for (const t of all.values()) t.at = resolveAnchor(this.text, t.anchor);
    return [...all.values()];
  }

  /** Whether changes are waiting for the server. */
  pending(): boolean {
    return this.queue.length > 0;
  }

  add(by: Attribution, anchor: CommentAnchor, quote: string, text: string): string {
    const id = newCommentId();
    const now = new Date().toISOString();
    this.enqueue({
      kind: "add",
      thread: { id, anchor, quote, comments: [{ id: newCommentId(), by, text, createdAt: now }], resolved: null, rev: 0, range: null },
    });
    return id;
  }

  reply(by: Attribution, thread: string, text: string): void {
    this.enqueue({ kind: "reply", thread, comment: { id: newCommentId(), by, text, createdAt: new Date().toISOString() } });
  }

  resolve(by: Attribution, thread: string, resolved: boolean): void {
    this.enqueue({ kind: "resolve", thread, resolved, by });
  }

  open(id: string): void {
    this.setActive(id);
    this.onOpen?.(id);
  }

  setActive(id: string | null): void {
    if (this.active === id) return;
    this.active = id;
    this.emit();
  }

  reveal(id: string): void {
    this.setActive(id);
    const t = this.threads().find((x) => x.id === id);
    if (t?.at) this.onReveal?.(t.at);
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.listeners.clear();
  }

  private enqueue(c: Change): void {
    this.queue.push(c);
    this.emit();
    this.kick();
  }

  /** Sends the queue's head, then the next; on a retryable failure, waits and tries again. */
  private kick(): void {
    if (this.sending || this.stopped || this.queue.length === 0) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const head = this.queue[0]!;
    this.sending = true;
    this.send(head).then(
      (t) => {
        this.sending = false;
        this.attempts = 0;
        this.take(t);
        this.queue.shift();
        this.emit();
        this.kick();
      },
      (e: unknown) => {
        this.sending = false;
        if (this.stopped) return;
        if (this.retryable(e)) {
          this.attempts++;
          this.timer = setTimeout(() => this.kick(), Math.min(500 * 2 ** this.attempts, RETRY_MAX_MS));
          return;
        }
        this.queue.shift();
        this.emit();
        this.failed(e);
        this.kick();
      },
    );
  }
}
