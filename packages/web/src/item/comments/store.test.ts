import { describe, expect, test } from "bun:test";
import type { CommentThread } from "@gunk/shared";
import * as Y from "yjs";
import { anchorFromRange } from "./anchors";
import { type Change, CommentStore } from "./store";

const me = { actor: "user:usr_1", name: "Ada", harness: "web" };

function setup(send: (c: Change) => Promise<CommentThread>, retryable = (_e: unknown) => true) {
  const doc = new Y.Doc();
  const text = doc.getText("body");
  text.insert(0, "hello brave world");
  const failed: unknown[] = [];
  const store = new CommentStore(text, send, retryable, (e) => failed.push(e));
  return { text, store, failed };
}

/** What the server would answer: the thread, confirmed, at `rev`. */
function confirmed(c: Change, rev: number, base?: CommentThread): CommentThread {
  if (c.kind === "add") return { ...c.thread, rev };
  if (c.kind === "reply") return { ...base!, comments: [...base!.comments, c.comment], rev };
  return { ...base!, resolved: c.resolved ? { by: c.by, at: "now" } : null, rev };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

describe("CommentStore", () => {
  test("shows its own thread at once, sends it, then holds the server's copy", async () => {
    const sent: Change[] = [];
    let answer: (t: CommentThread) => void = () => {};
    const { store, text } = setup((c) => {
      sent.push(c);
      return new Promise((r) => (answer = r));
    });
    const id = store.add(me, anchorFromRange(text, 6, 11), "brave", "Why?");
    expect(store.pending()).toBe(true);
    const [t] = store.threads();
    expect(t).toMatchObject({ id, pending: true, at: { from: 6, to: 11 }, quote: "brave" });
    // Edits move it, before the server has said anything.
    text.insert(0, ">> ");
    expect(store.threads()[0]!.at).toEqual({ from: 9, to: 14 });
    answer(confirmed(sent[0]!, 1));
    await tick();
    expect(store.pending()).toBe(false);
    expect(store.threads()[0]).toMatchObject({ id, pending: false, rev: 1 });
  });

  test("keeps the newest rev of a thread, whichever way it came", () => {
    const { store, text } = setup(() => new Promise(() => {}));
    const base: CommentThread = { id: "t1aaaaaa", anchor: anchorFromRange(text, 0, 5), quote: "hello", comments: [], resolved: null, rev: 3, range: null };
    store.receive({ type: "comment", thread: base });
    store.receive({ type: "comment", thread: { ...base, rev: 2, quote: "old" } });
    expect(store.threads()[0]!.quote).toBe("hello");
    store.receive({ type: "hello", role: "edit", dataRev: 0, textRev: 0, data: null, text: null, peers: [], comments: [{ ...base, rev: 4, resolved: { by: me, at: "x" } }] });
    expect(store.threads()[0]!.resolved).not.toBeNull();
  });

  test("retries what failed for want of a connection, in order; drops what was refused", async () => {
    let fail: unknown = new TypeError("offline");
    const sent: Change["kind"][] = [];
    const server = new Map<string, CommentThread>();
    const { store, text, failed } = setup(async (c) => {
      sent.push(c.kind);
      if (fail) throw fail;
      const id = c.kind === "add" ? c.thread.id : c.thread;
      const t = confirmed(c, sent.length, server.get(id));
      server.set(id, t);
      return t;
    }, (e) => e instanceof TypeError);
    const id = store.add(me, anchorFromRange(text, 0, 5), "hello", "a");
    store.reply(me, id, "b");
    await tick();
    expect(sent).toEqual(["add"]);
    fail = null;
    // A reconnect's hello sends what's waiting right away.
    store.receive({ type: "hello", role: "edit", dataRev: 0, textRev: 0, data: null, text: null, peers: [], comments: [] });
    await tick();
    await tick();
    expect(sent).toEqual(["add", "add", "reply"]);
    expect(store.threads()[0]!.comments.map((c) => c.text)).toEqual(["a", "b"]);

    fail = new Error("forbidden");
    store.resolve(me, id, true);
    await tick();
    expect(failed).toHaveLength(1);
    expect(store.pending()).toBe(false);
    expect(store.threads()[0]!.resolved).toBeNull();
  });
});
