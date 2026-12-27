// The item's comment threads: open ones in the order of the text they're on,
// resolved ones folded away. A thread's quote scrolls the body to its text.

import type { Attribution } from "@gunk/shared";
import { useEffect, useRef, useState } from "preact/hooks";
import { actorName, shortAgo } from "../../lib/format";
import { Button } from "../../ui/kit";
import { ComposeForm } from "./Composer";
import type { CommentStore, ThreadView } from "./store";
import "./comments.css";

export function useThreads(store: CommentStore): ThreadView[] {
  const [threads, setThreads] = useState(() => store.threads());
  useEffect(() => {
    setThreads(store.threads());
    const update = () => setThreads(store.threads());
    const unsub = store.subscribe(update);
    // Anchors move with the text: re-read them after edits.
    store.text.observe(update);
    return () => {
      unsub();
      store.text.unobserve(update);
    };
  }, [store]);
  return threads;
}

/** How many threads are open, live; 0 without a store. */
export function useOpenThreads(store: CommentStore | null): number {
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!store) return setN(0);
    const update = () => setN(store.threads().filter((t) => !t.resolved).length);
    update();
    return store.subscribe(update);
  }, [store]);
  return n;
}

const byPosition = (a: ThreadView, b: ThreadView) =>
  (a.at?.from ?? Infinity) - (b.at?.from ?? Infinity) || a.comments[0]!.createdAt.localeCompare(b.comments[0]!.createdAt);

export function CommentsDrawer({ store, by, me, resolveAny }: {
  store: CommentStore;
  /** Who this tab comments as; null when the reader can't comment. */
  by: Attribution | null;
  me: string | null;
  /** May resolve threads others started (write access). */
  resolveAny: boolean;
}) {
  const threads = useThreads(store);
  const open = threads.filter((t) => !t.resolved).sort(byPosition);
  const resolved = threads.filter((t) => t.resolved).sort((a, b) => b.resolved!.at.localeCompare(a.resolved!.at));
  const item = (t: ThreadView) => (
    <Thread key={t.id} t={t} store={store} by={by} me={me} canResolve={!!by && (resolveAny || t.comments[0]?.by.actor === by.actor)} />
  );
  if (threads.length === 0) return <p class="muted">{by ? "No comments yet. Select text in the document to comment on it." : "No comments yet."}</p>;
  return (
    <div class="comments">
      {open.length > 0 ? <ul class="comment-threads">{open.map(item)}</ul> : <p class="muted">No open comments.</p>}
      {resolved.length > 0 && (
        <details class="comments-resolved">
          <summary>Resolved ({resolved.length})</summary>
          <ul class="comment-threads">{resolved.map(item)}</ul>
        </details>
      )}
    </div>
  );
}

function Thread({ t, store, by, me, canResolve }: {
  t: ThreadView;
  store: CommentStore;
  by: Attribution | null;
  me: string | null;
  canResolve: boolean;
}) {
  const [replying, setReplying] = useState(false);
  const el = useRef<HTMLLIElement>(null);
  const active = store.active === t.id;
  useEffect(() => {
    if (active) el.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [active]);
  return (
    <li ref={el} class={`comment-thread${active ? " is-active" : ""}${t.pending ? " is-pending" : ""}`} data-thread={t.id}>
      <button type="button" class="comment-quote" disabled={!t.at} onClick={() => store.reveal(t.id)} title={t.at ? "Show in the document" : undefined}>
        <span>{t.quote}</span>
      </button>
      {!t.at && <small class="muted">Text removed</small>}
      {t.comments.map((c) => (
        <div class="comment" key={c.id}>
          <div class="comment-head">
            <strong>{actorName(c.by.actor, c.by.name, me)}</strong>
            <small class="muted">
              {c.by.harness && c.by.harness !== "web" ? `via ${c.by.harness} · ` : ""}
              <span title={new Date(c.createdAt).toLocaleString()}>{shortAgo(c.createdAt)}</span>
              {c.editedAt ? " · edited" : ""}
            </small>
          </div>
          <p class="comment-text">{c.text}</p>
        </div>
      ))}
      {t.resolved && <small class="muted">Resolved by {actorName(t.resolved.by.actor, t.resolved.by.name, me)}</small>}
      {replying && by ? (
        <ComposeForm
          label="Reply"
          placeholder="Reply…"
          onCancel={() => setReplying(false)}
          onPost={(text) => {
            store.reply(by, t.id, text);
            setReplying(false);
          }}
        />
      ) : (
        by && (
          <div class="row comment-actions">
            {!t.resolved && <Button variant="ghost" onClick={() => setReplying(true)}>Reply</Button>}
            {canResolve && (
              <Button variant="ghost" icon={t.resolved ? undefined : "check"} onClick={() => store.resolve(by, t.id, !t.resolved)}>
                {t.resolved ? "Reopen" : "Resolve"}
              </Button>
            )}
          </div>
        )
      )}
    </li>
  );
}
