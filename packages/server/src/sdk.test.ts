import { expect, test } from "bun:test";
import { SDK_SOURCE } from "./sdk";

type MemStorage = { getItem(k: string): string | null; setItem(k: string, v: string): void; length: number };
type Sent = Record<string, unknown>;

class FakeSocket {
  static last: FakeSocket | null = null;
  closed = false;
  readyState = 0;
  sent: Sent[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: ((ev: { code: number }) => void) | null = null;
  constructor(readonly url: string) {
    FakeSocket.last = this;
  }
  send(f: string) {
    this.sent.push(JSON.parse(f) as Sent);
  }
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
  close() {
    this.closed = true;
  }
  recv(m: unknown) {
    this.onmessage?.({ data: JSON.stringify(m) });
  }
}

type Fetch = (u: string) => Promise<Response>;

function load(pathname: string, protocol = "https:", fetchImpl?: Fetch) {
  const throwing = {
    get localStorage(): MemStorage {
      throw new Error("SecurityError");
    },
    get sessionStorage(): MemStorage {
      throw new Error("SecurityError");
    },
  };
  const win: Record<string, unknown> = Object.create(throwing);
  const location = { pathname, protocol, host: "gunk.test" };
  const timers: (() => void)[] = [];
  const fetches: string[] = [];
  new Function("window", "location", "WebSocket", "fetch", "setTimeout", "console", SDK_SOURCE)(
    win,
    location,
    FakeSocket,
    (u: string) => {
      fetches.push(u);
      return fetchImpl ? fetchImpl(u) : Promise.resolve(new Response(JSON.stringify({ ok: 1 })));
    },
    (fn: () => void) => timers.push(fn),
    console,
  );
  return { win, timers, fetches, toilet: win.toilet as Record<string, any> }; // eslint-disable-line @typescript-eslint/no-explicit-any -- the SDK's untyped global
}

test("the SDK is small", () => {
  expect(SDK_SOURCE.length).toBeLessThan(10000);
});

test("finds the root from the first two segments and builds absolute URLs", () => {
  const { toilet } = load("/c/abc.def/sub/page.html");
  expect(toilet.root).toBe("/c/abc.def");
  expect(toilet.url("_data")).toBe("https://gunk.test/c/abc.def/_data");
  expect(toilet.wsUrl("_ws")).toBe("wss://gunk.test/c/abc.def/_ws");
  expect(load("/s/tok/", "http:").toilet.wsUrl("_yjs")).toBe("ws://gunk.test/s/tok/_yjs");
});

test("installs an in-memory storage shim when storage throws", () => {
  const { win } = load("/s/tok/");
  const ls = win.localStorage as MemStorage;
  ls.setItem("a", "1");
  expect(ls.getItem("a")).toBe("1");
  expect(ls.length).toBe(1);
  expect((win.sessionStorage as MemStorage).getItem("a")).toBeNull();
});

test("data ops go over _ws, ack on commit, and subscribers see the local copy", async () => {
  const { toilet } = load("/s/tok/");
  const seen: unknown[] = [];
  toilet.data.subscribe((d: unknown) => seen.push(structuredClone(d)));
  const ws = FakeSocket.last!;
  expect(ws.url).toBe("wss://gunk.test/s/tok/_ws?subscribe=data,text,presence");
  const p = toilet.data.set("/todos/a", { done: false });
  ws.open();
  expect(ws.sent[0]).toEqual({ type: "op", id: "c1", op: "set", path: "/todos/a", value: { done: false } });
  ws.recv({ type: "hello", role: "edit", dataRev: 1, textRev: 0, data: { todos: {} }, text: "hi", peers: [] });
  ws.recv({ type: "ack", id: "c1", dataRev: 2 });
  expect(await p).toEqual({ type: "ack", id: "c1", dataRev: 2 });
  ws.recv({ type: "op", dataRev: 2, op: "set", path: "/todos/a", value: { done: false }, actor: "guest:1" });
  ws.recv({ type: "op", dataRev: 3, op: "merge", path: "/todos/a", value: { done: true }, actor: "guest:1" });
  ws.recv({ type: "op", dataRev: 4, op: "push", path: "/log", value: 1, actor: "guest:1" });
  ws.recv({ type: "op", dataRev: 5, op: "del", path: "/todos/a", actor: "guest:1" });
  expect(seen).toEqual([{ todos: {} }, { todos: { a: { done: false } } }, { todos: { a: { done: true } } }, { todos: { a: { done: true } }, log: [1] }, { todos: {}, log: [1] }]);
  expect(toilet.role).toBe("edit");
});

test("ops from peers can't pollute Object.prototype; such keys stay plain data", () => {
  const { toilet } = load("/s/tok/");
  let last: unknown;
  toilet.data.subscribe((d: unknown) => (last = d));
  const ws = FakeSocket.last!;
  ws.open();
  ws.recv({ type: "hello", role: "view", dataRev: 0, textRev: 0, data: {}, text: "", peers: [] });
  const raw = (frame: string) => ws.onmessage?.({ data: frame });
  const op = (rev: number, rest: string) => raw(`{"type":"op","dataRev":${rev},"actor":"guest:1",${rest}}`);
  op(1, '"op":"set","path":"/__proto__/isAdmin","value":true');
  op(2, '"op":"merge","path":"/x","value":{"__proto__":{"polluted":1},"constructor":{"prototype":{"polluted":2}}}');
  op(3, '"op":"merge","path":"","value":{"__proto__":{"polluted":3}}');
  op(4, '"op":"push","path":"/constructor/prototype/list","value":1');
  op(5, '"op":"set","path":"/a/constructor/prototype/polluted","value":4');
  const probe = {} as Record<string, unknown>;
  expect(probe.isAdmin).toBeUndefined();
  expect(probe.polluted).toBeUndefined();
  expect(probe.list).toBeUndefined();
  expect(Object.getPrototypeOf(probe)).toBe(Object.prototype);
  expect(typeof probe.constructor).toBe("function");
  // The keys are kept as ordinary own properties, matching the server's copy.
  const d = last as Record<string, Record<string, unknown>>;
  expect(Object.getOwnPropertyNames(d).sort()).toEqual(["__proto__", "a", "constructor", "x"]);
  expect(JSON.parse(JSON.stringify(d))).toEqual(
    JSON.parse(
      '{"__proto__":{"isAdmin":true,"polluted":3},"x":{"__proto__":{"polluted":1},"constructor":{"prototype":{"polluted":2}}},"constructor":{"prototype":{"list":[1]}},"a":{"constructor":{"prototype":{"polluted":4}}}}',
    ),
  );
  op(6, '"op":"del","path":"/__proto__"');
  expect(Object.getOwnPropertyNames(last as object)).not.toContain("__proto__");
});

test("errors reject, text deltas apply, presence re-sends after reconnect", async () => {
  const { toilet, timers } = load("/s/tok/");
  const texts: string[] = [];
  toilet.text.subscribe((t: string) => texts.push(t));
  const ws = FakeSocket.last!;
  ws.open();
  ws.recv({ type: "hello", role: "view", dataRev: 0, textRev: 1, data: null, text: "hello world", peers: [] });
  ws.recv({ type: "text_delta", textRev: 2, delta: [{ retain: 6 }, { delete: 5 }, { insert: "there" }], actor: "owner" });
  expect(texts).toEqual(["hello world", "hello there"]);

  const p = toilet.data.del("/x");
  ws.recv({ type: "error", id: "c1", code: "read_only", message: "nope" });
  await expect(p).rejects.toMatchObject({ code: "read_only" });

  toilet.presence.set({ name: "M" });
  ws.onclose?.({ code: 1006 });
  expect(timers.length).toBe(1);
  timers[0]!();
  const ws2 = FakeSocket.last!;
  expect(ws2).not.toBe(ws);
  ws2.open();
  expect(ws2.sent[0]).toEqual({ type: "presence", state: { name: "M" } });
});

test("does not reconnect after the item is revoked or deleted", () => {
  const { toilet, timers } = load("/s/tok/");
  toilet.presence.subscribe(() => {});
  FakeSocket.last!.open();
  FakeSocket.last!.onclose?.({ code: 4003 });
  expect(timers.length).toBe(0);
});

test("data.get fetches over HTTP", async () => {
  const { toilet, fetches } = load("/c/cap/");
  expect(await toilet.data.get("todos")).toEqual({ ok: 1 });
  expect(fetches).toEqual(["https://gunk.test/c/cap/_data/todos"]);
});

const hello = { type: "hello", role: "edit", dataRev: 1, textRev: 1, data: {}, text: "", peers: [] };

test("a write rejected by a close is dropped, never sent on the next socket", async () => {
  const { toilet, timers } = load("/s/tok/");
  const p = toilet.data.set("/a", 1);
  const ws = FakeSocket.last!;
  ws.onclose?.({ code: 1006 });
  await expect(p).rejects.toMatchObject({ code: "disconnected" });
  timers[0]!();
  const ws2 = FakeSocket.last!;
  ws2.open();
  expect(ws.sent).toEqual([]);
  expect(ws2.sent).toEqual([]);

  // A sent but unacked write also rejects once, and a late ack for it is ignored.
  const q = toilet.data.set("/b", 2);
  expect(ws2.sent).toEqual([{ type: "op", id: "c2", op: "set", path: "/b", value: 2 }]);
  ws2.onclose?.({ code: 1006 });
  await expect(q).rejects.toMatchObject({ code: "disconnected" });
  ws2.recv({ type: "ack", id: "c2", dataRev: 2 });
});

test("reports status, and rejects writes at once after a final close", async () => {
  for (const [code, final] of [[4003, "revoked"], [4004, "gone"], [1001, "gone"]] as const) {
    const { toilet, timers } = load("/s/tok/");
    const seen: string[] = [];
    toilet.on("status", (s: string) => seen.push(s));
    expect(toilet.status).toBeNull();
    const inflight = toilet.data.set("/a", 1);
    const ws = FakeSocket.last!;
    ws.open();
    ws.recv(hello);
    ws.onclose?.({ code: 1006 });
    await expect(inflight).rejects.toMatchObject({ code: "disconnected" });
    timers[0]!();
    const ws2 = FakeSocket.last!;
    ws2.open();
    ws2.recv(hello);
    const unacked = toilet.data.merge("/a", { b: 1 });
    ws2.onclose?.({ code });
    await expect(unacked).rejects.toMatchObject({ code: final });
    expect(seen).toEqual(["connecting", "connected", "reconnecting", "connected", final]);
    expect(toilet.status).toBe(final);

    const before = FakeSocket.last;
    await expect(toilet.data.set("/b", 2)).rejects.toMatchObject({ code: final });
    await expect(toilet.text.patch("a", "b")).rejects.toMatchObject({ code: final });
    await toilet.presence.set({ name: "M" }); // fire-and-forget: resolves
    expect(FakeSocket.last).toBe(before);
    expect(timers.length).toBe(1);
  }
});

test("merge, push and del take ifRev", () => {
  const { toilet } = load("/s/tok/");
  const ws = FakeSocket.last ?? null;
  toilet.data.merge("/a", { x: 1 }, 3);
  toilet.data.push("/l", 1, 4);
  toilet.data.del("/a", 5);
  toilet.data.del("/b");
  const s = FakeSocket.last!;
  expect(s).not.toBe(ws);
  s.open();
  expect(s.sent).toEqual([
    { type: "op", id: "c1", op: "merge", path: "/a", value: { x: 1 }, ifRev: 3 },
    { type: "op", id: "c2", op: "push", path: "/l", value: 1, ifRev: 4 },
    { type: "op", id: "c3", op: "del", path: "/a", ifRev: 5 },
    { type: "op", id: "c4", op: "del", path: "/b" },
  ]);
});

function deferred() {
  let resolve!: (r: Response) => void;
  const promise = new Promise<Response>((r) => (resolve = r));
  return { promise, resolve };
}

test("tooLarge: holds changes until the HTTP fetch lands, then applies only newer ones", async () => {
  const gets = new Map<string, ReturnType<typeof deferred>>();
  const { toilet } = load("/s/tok/", "https:", (u) => {
    const d = deferred();
    gets.set(u.slice(u.lastIndexOf("/") + 1), d);
    return d.promise;
  });
  const data: unknown[] = [];
  const text: string[] = [];
  toilet.data.subscribe((d: unknown, m: { dataRev: number }) => data.push([structuredClone(d), m.dataRev]));
  toilet.text.subscribe((t: string, m: { textRev: number }) => text.push(`${m.textRev}:${t}`));
  const ws = FakeSocket.last!;
  ws.open();
  ws.recv({ ...hello, dataRev: 4, textRev: 7, data: null, text: null, tooLarge: { data: true, text: true } });
  // Arrive while fetching: rev 5 is already in the fetched copy, 6 is not.
  ws.recv({ type: "op", dataRev: 5, op: "set", path: "/a", value: "stale", actor: "x" });
  ws.recv({ type: "op", dataRev: 6, op: "set", path: "/b", value: 2, actor: "x" });
  ws.recv({ type: "text_delta", textRev: 8, delta: [{ insert: "STALE" }], actor: "x" });
  ws.recv({ type: "text_delta", textRev: 9, delta: [{ retain: 5 }, { insert: "!" }], actor: "x" });
  expect(data).toEqual([]);
  expect(text).toEqual([]);

  gets.get("_data")!.resolve(new Response(JSON.stringify({ a: 1 }), { headers: { ETag: '"d5"' } }));
  gets.get("_text")!.resolve(new Response("hello", { headers: { ETag: '"t8"' } }));
  await new Promise((r) => setTimeout(r, 0));
  expect(data).toEqual([
    [{ a: 1 }, 5],
    [{ a: 1, b: 2 }, 6],
  ]);
  expect(text).toEqual(["8:hello", "9:hello!"]);

  // Later frames apply directly.
  ws.recv({ type: "op", dataRev: 7, op: "set", path: "/c", value: 3, actor: "x" });
  expect(data.at(-1)).toEqual([{ a: 1, b: 2, c: 3 }, 7]);
});

test("tooLarge: a fetch that lands after a reconnect is discarded", async () => {
  const gets: ReturnType<typeof deferred>[] = [];
  const { toilet, timers } = load("/s/tok/", "https:", () => {
    const d = deferred();
    gets.push(d);
    return d.promise;
  });
  const data: unknown[] = [];
  toilet.data.subscribe((d: unknown) => data.push(d));
  const ws = FakeSocket.last!;
  ws.open();
  ws.recv({ ...hello, data: null, tooLarge: { data: true } });
  ws.onclose?.({ code: 1006 });
  timers[0]!();
  const ws2 = FakeSocket.last!;
  ws2.open();
  ws2.recv({ ...hello, dataRev: 9, data: { fresh: true } });
  gets[0]!.resolve(new Response(JSON.stringify({ old: true }), { headers: { ETag: '"d1"' } }));
  await new Promise((r) => setTimeout(r, 0));
  expect(data).toEqual([{ fresh: true }]);
});

test("tooLarge: a failed fetch closes the socket to start over", async () => {
  const { toilet } = load("/s/tok/", "https:", () => Promise.resolve(new Response("{}", { status: 500 })));
  toilet.data.subscribe(() => {});
  const ws = FakeSocket.last!;
  ws.open();
  const err = console.error;
  console.error = () => {};
  ws.recv({ ...hello, data: null, tooLarge: { data: true } });
  await new Promise((r) => setTimeout(r, 0));
  console.error = err;
  expect(ws.closed).toBe(true);
});
