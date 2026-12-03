import { expect, test } from "bun:test";
import { SDK_SOURCE } from "./sdk";

type MemStorage = { getItem(k: string): string | null; setItem(k: string, v: string): void; length: number };
type Sent = Record<string, unknown>;

class FakeSocket {
  static last: FakeSocket | null = null;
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
  recv(m: unknown) {
    this.onmessage?.({ data: JSON.stringify(m) });
  }
}

function load(pathname: string, protocol = "https:") {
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
    async (u: string) => {
      fetches.push(u);
      return new Response(JSON.stringify({ ok: 1 }));
    },
    (fn: () => void) => timers.push(fn),
    console,
  );
  return { win, timers, fetches, toilet: win.toilet as Record<string, any> }; // eslint-disable-line @typescript-eslint/no-explicit-any -- the SDK's untyped global
}

test("the SDK is small", () => {
  expect(SDK_SOURCE.length).toBeLessThan(9000);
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
