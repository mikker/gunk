// Comments on the body (comments.ts) in workerd: anchors through edits, who may
// do what, and the `_ws` broadcast.

import { env, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { describe, expect, test } from "vitest";
import * as Y from "yjs";
import {
  b64urlEncode,
  deriveLinkSecret,
  importSigningKey,
  mintId,
  setItemFetchContext,
  type Caller,
  type CommentThread,
  type CreateItemInput,
  type ItemDORpc,
  type RpcResult,
  type ServerMessage,
} from "@gunk/shared";
import type { ItemDO } from "./item-do";

const key = await importSigningKey(env.SIGNING_KEY);

type Stub = ItemDORpc & DurableObjectStub;
const inDO = runInDurableObject as unknown as <R>(stub: Stub, fn: (i: ItemDO, s: DurableObjectState) => R | Promise<R>) => Promise<R>;

const ALICE = "usr_0aaaaaaaaaaaaaaaaaaaaaaaaa";
const user = (uid: string | null, scope: "rw" | "ro" = "rw", name?: string): Caller => ({
  grant: { kind: "user", uid, admin: false, teams: {}, scope },
  by: { actor: uid ? `user:${uid}` : "token:bot", ...(name ? { name } : {}), harness: "test" },
});
const alice = user(ALICE, "rw", "Alice");
const viewer = user("usr_0vvvvvvvvvvvvvvvvvvvvvvvvv", "rw", "Vi");
const editor = user("usr_0eeeeeeeeeeeeeeeeeeeeeeeee", "rw", "Ed");
const roToken = user(ALICE, "ro");

/** Alice's item: org members view with `orgAccess: "read"` or edit with "write". */
async function newItem(body: string, over: Partial<CreateItemInput> = {}): Promise<{ id: string; stub: Stub }> {
  const id = await mintId(key);
  const stub = env.ITEMS.get(env.ITEMS.idFromName(id)) as unknown as Stub;
  value(
    await stub.create({
      id,
      title: "Comments",
      slug: null,
      tags: [],
      body,
      linkAccess: "none",
      ownerId: ALICE,
      teamId: null,
      teamAccess: "none",
      orgAccess: "read",
      pinned: false,
      expiresAt: null,
      by: alice.by,
      ...over,
    }),
  );
  return { id, stub };
}

function value<T>(r: RpcResult<T>): T {
  if (!r.ok) throw new Error(`expected ok, got ${r.error.code}: ${r.error.message}`);
  return r.value;
}
const code = (r: RpcResult<unknown>) => (r.ok ? "ok" : r.error.code);

/** The text a thread covers now. */
async function covered(stub: Stub, t: CommentThread): Promise<string | null> {
  const thread = value(await stub.listComments(alice)).find((x) => x.id === t.id)!;
  if (!thread.range) return null;
  return value(await stub.getText(alice)).text.slice(thread.range.from, thread.range.to);
}

describe("anchors", () => {
  test("follow edits before, inside and after the range; edges stay outside", async () => {
    const { stub } = await newItem("Hello brave new world");
    const t = value(await stub.addComment(alice, { text: "Too much?", quote: "brave new" }));
    expect(t).toMatchObject({ quote: "brave new", range: { from: 6, to: 15 }, resolved: null, rev: 1 });
    expect(t.comments).toMatchObject([{ text: "Too much?", by: { actor: `user:${ALICE}`, name: "Alice", harness: "test" } }]);

    value(await stub.patchText(alice, { oldText: "Hello", newText: "Well, hello" }));
    expect(await covered(stub, t)).toBe("brave new");
    value(await stub.patchText(alice, { oldText: "brave new", newText: "brave, very new" }));
    expect(await covered(stub, t)).toBe("brave, very new");
    value(await stub.patchText(alice, { oldText: "world", newText: "world!" }));
    expect(await covered(stub, t)).toBe("brave, very new");
    // Typed right against either edge: outside the range.
    value(await stub.patchText(alice, { oldText: "hello brave", newText: "hello Xbrave" }));
    value(await stub.patchText(alice, { oldText: "new world", newText: "newY world" }));
    expect(await covered(stub, t)).toBe("brave, very new");
    // A whole-body PUT diffs in, so characters it keeps keep their anchors.
    const { textRev } = value(await stub.getText(alice));
    value(await stub.putText(alice, { text: "Well, hello Xbrave, very newY world! Bye.", ifRev: textRev }));
    expect(await covered(stub, t)).toBe("brave, very new");
  });

  test("deleting the text detaches the thread; its quote stays", async () => {
    const { stub } = await newItem("keep this gone");
    const t = value(await stub.addComment(alice, { text: "x", quote: "this" }));
    value(await stub.patchText(alice, { oldText: "this ", newText: "" }));
    const [after] = value(await stub.listComments(alice));
    expect(after).toMatchObject({ id: t.id, quote: "this", range: null });
  });

  test("a client's relative positions, also into edits the server doesn't have yet", async () => {
    const { stub } = await newItem("abc def");
    const state = await inDO(stub, (i) => Y.encodeStateAsUpdate(i.item.doc()));
    const client = new Y.Doc();
    Y.applyUpdate(client, state);
    const text = client.getText("body");
    const enc = (i: number, assoc: number) => b64urlEncode(Y.encodeRelativePosition(Y.createRelativePositionFromTypeIndex(text, i, assoc)));
    const t = value(await stub.addComment(alice, { text: "on def", anchor: { start: enc(4, 0), end: enc(7, -1) }, quote: "ignored" }));
    expect(t).toMatchObject({ quote: "def", range: { from: 4, to: 7 } });

    // Typed here, not yet synced: the server can't place it, so the client's quote stands.
    const before = Y.encodeStateVector(client);
    text.insert(7, " ghi");
    const pending = value(await stub.addComment(alice, { text: "on ghi", anchor: { start: enc(8, 0), end: enc(11, -1) }, quote: "ghi" }));
    expect(pending).toMatchObject({ quote: "ghi", range: null });
    const update = Y.encodeStateAsUpdate(client, before);
    await inDO(stub, (i) => value(i.item.applyYUpdate(alice.by, update, null)));
    const ghi = value(await stub.listComments(alice)).find((x) => x.id === pending.id)!;
    expect(ghi.range).toEqual({ from: 8, to: 11 });

    expect(code(await stub.addComment(alice, { text: "x", anchor: { start: "nope", end: "nope" }, quote: "x" }))).toBe("bad_request");
    expect(code(await stub.addComment(alice, { text: "x", quote: "not in the body" }))).toBe("conflict");
  });
});

describe("who may do what", () => {
  test("viewers comment, reply and resolve their own; editors resolve any; edits are the author's", async () => {
    const { stub } = await newItem("one two three");
    const mine = value(await stub.addComment(viewer, { text: "mine", quote: "one" }));
    const hers = value(await stub.addComment(alice, { text: "hers", quote: "two" }));
    expect(code(await stub.updateComment(viewer, hers.id, { kind: "reply", text: "agreed" }))).toBe("ok");
    expect(code(await stub.updateComment(viewer, hers.id, { kind: "resolve", resolved: true }))).toBe("forbidden");
    expect(code(await stub.updateComment(viewer, mine.id, { kind: "resolve", resolved: true }))).toBe("ok");
    expect(code(await stub.updateComment(viewer, hers.id, { kind: "edit", text: "changed" }))).toBe("forbidden");
    const edited = value(await stub.updateComment(viewer, mine.id, { kind: "edit", text: "mine, edited" }));
    expect(edited.comments[0]).toMatchObject({ text: "mine, edited", editedAt: expect.any(String) });
    expect(edited.resolved).toMatchObject({ by: { actor: viewer.by.actor } });

    const { stub: shared } = await newItem("one two", { orgAccess: "write" });
    const t = value(await shared.addComment(alice, { text: "hers", quote: "one" }));
    const resolved = value(await shared.updateComment(editor, t.id, { kind: "resolve", resolved: true }));
    expect(resolved.resolved).toMatchObject({ by: { actor: editor.by.actor, name: "Ed" } });
    const reopened = value(await shared.updateComment(editor, t.id, { kind: "resolve", resolved: false }));
    expect(reopened.resolved).toBeNull();
    expect(reopened.rev).toBeGreaterThan(resolved.rev);
  });

  test("read-only tokens, capabilities, link guests and strangers can't comment; links can read", async () => {
    const { id, stub } = await newItem("text", { linkAccess: "write", orgAccess: "none" });
    const t = value(await stub.addComment(alice, { text: "hi", quote: "text" }));
    expect(code(await stub.addComment(roToken, { text: "x", quote: "text" }))).toBe("read_only");
    expect(code(await stub.updateComment(roToken, t.id, { kind: "resolve", resolved: true }))).toBe("read_only");
    expect(value(await stub.listComments(roToken))).toHaveLength(1);

    const cap: Caller = { grant: { kind: "cap", uid: ALICE, role: "owner", accessVersion: 1, expiresAt: Date.now() + 3600_000 }, by: alice.by };
    expect(code(await stub.addComment(cap, { text: "x", quote: "text" }))).toBe("forbidden");

    for (const kind of ["view", "edit"] as const) {
      const secret = await deriveLinkSecret(key, id, kind, 0);
      const guest: Caller = { grant: { kind: "link", secret }, by: { actor: "guest:abcd" } };
      expect(value(await stub.listComments(guest))).toHaveLength(1);
      expect(code(await stub.addComment(guest, { text: "x", quote: "text" }))).toBe("forbidden");
      expect(code(await stub.updateComment(guest, t.id, { kind: "reply", text: "x" }))).toBe("forbidden");
    }
    expect(code(await stub.listComments(viewer))).toBe("not_found");
    expect(code(await stub.addComment(viewer, { text: "x", quote: "text" }))).toBe("not_found");
  });

  test("a retried id returns the thread; another actor's is a conflict", async () => {
    const { stub } = await newItem("text");
    const a = value(await stub.addComment(alice, { id: "client-0001", text: "hi", quote: "text" }));
    const again = value(await stub.addComment(alice, { id: "client-0001", text: "hi", quote: "text" }));
    expect(again).toEqual(a);
    expect(code(await stub.addComment(viewer, { id: "client-0001", text: "hi", quote: "text" }))).toBe("conflict");
    const r1 = value(await stub.updateComment(alice, a.id, { kind: "reply", id: "reply-0001", text: "more" }));
    const r2 = value(await stub.updateComment(alice, a.id, { kind: "reply", id: "reply-0001", text: "more" }));
    expect(r2.comments).toHaveLength(2);
    expect(r2.rev).toBe(r1.rev);
    expect(value(await stub.listComments(alice))).toHaveLength(1);
  });
});

describe("live and lifecycle", () => {
  async function connect(stub: Stub, id: string, caller: Caller, query: string) {
    const req = new Request(`https://gunk.test/s/x/_ws${query}`, { headers: { Upgrade: "websocket" } });
    const res = await stub.fetch(setItemFetchContext(req, { id, caller, target: { kind: "ws" } }));
    expect(res.status).toBe(101);
    const ws = res.webSocket!;
    const messages: ServerMessage[] = [];
    ws.addEventListener("message", (e) => messages.push(JSON.parse(e.data as string) as ServerMessage));
    ws.accept();
    return { ws, messages };
  }
  async function until<T>(fn: () => T | undefined | null | false): Promise<T> {
    const end = Date.now() + 3000;
    for (;;) {
      const v = fn();
      if (v) return v;
      if (Date.now() > end) throw new Error("timed out");
      await new Promise((r) => setTimeout(r, 10));
    }
  }

  test("comments subscribers get them in hello and each change; others don't", async () => {
    const { id, stub } = await newItem("alpha beta", { linkAccess: "read" });
    const first = value(await stub.addComment(alice, { text: "first", quote: "alpha" }));
    const secret = await deriveLinkSecret(key, id, "view", 0);
    const guest = await connect(stub, id, { grant: { kind: "link", secret }, by: { actor: "guest:abcd" } }, "?subscribe=comments");
    const plain = await connect(stub, id, alice, "");
    const hello = await until(() => guest.messages.find((m) => m.type === "hello"));
    expect(hello.type === "hello" && hello.comments?.map((t) => t.id)).toEqual([first.id]);
    const plainHello = await until(() => plain.messages.find((m) => m.type === "hello"));
    expect(plainHello.type === "hello" && plainHello.comments).toBeUndefined();

    const second = value(await stub.addComment(viewer, { text: "second", quote: "beta" }));
    value(await stub.updateComment(alice, second.id, { kind: "resolve", resolved: true }));
    const frames = await until(() => {
      const c = guest.messages.filter((m) => m.type === "comment");
      return c.length >= 2 && c;
    });
    expect(frames.map((m) => m.type === "comment" && [m.thread.id, m.thread.resolved !== null])).toEqual([
      [second.id, false],
      [second.id, true],
    ]);
    expect(plain.messages.some((m) => m.type === "comment")).toBe(false);
  });

  test("deleting the item deletes them", async () => {
    const { stub } = await newItem("body");
    value(await stub.addComment(alice, { text: "x", quote: "body" }));
    const tables = await inDO(stub, (_i, s) => s.storage.sql.exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'").toArray().map((t) => t.name));
    expect(tables).toContain("comment_threads");
    value(await stub.delete(alice));
    expect(code(await stub.listComments(alice))).toBe("gone");
    // The alarm finishes the deletion (it may also run on its own).
    for (let i = 0; i < 50 && code(await stub.listComments(alice)) !== "not_found"; i++) {
      await runDurableObjectAlarm(stub);
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(code(await stub.listComments(alice))).toBe("not_found");
    const left = await inDO(stub, (_i, s) =>
      s.storage.sql.exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'comment_threads'").toArray(),
    );
    expect(left).toEqual([]);
  });
});
