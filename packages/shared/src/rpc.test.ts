import { expect, test } from "bun:test";
import { INTERNAL_HEADER_PREFIX } from "./http";
import {
  AGENT_FETCH_CONTEXT_HEADER,
  err,
  getAgentFetchContext,
  getItemFetchContext,
  ITEM_FETCH_CONTEXT_HEADER,
  ok,
  setAgentFetchContext,
  setItemFetchContext,
  type ItemFetchContext,
} from "./rpc";

test("ok / err", () => {
  expect(ok(1)).toEqual({ ok: true, value: 1 });
  expect(err("gone", "deleted")).toEqual({ ok: false, error: { code: "gone", message: "deleted" } });
  expect(err("conflict", "x", { rev: 1 })).toEqual({ ok: false, error: { code: "conflict", message: "x", details: { rev: 1 } } });
});

test("item fetch context round-trips through a header, unicode included", () => {
  const ctx: ItemFetchContext = {
    id: "01JDQ6Z5X8K2M3N4P5Q6R7S8T9Ab3_-Z",
    caller: { grant: { kind: "link", secret: "s" }, by: { actor: "guest:4f2a", thread: "tråd ✓" } },
    target: { kind: "data", pointer: "/todos" },
  };
  const req = setItemFetchContext(new Request("https://x/s/t/_data/todos", { method: "PUT", body: "{}" }), ctx);
  expect(req.method).toBe("PUT");
  expect(req.headers.get(ITEM_FETCH_CONTEXT_HEADER)).toMatch(/^[A-Za-z0-9_-]+$/);
  expect(getItemFetchContext(req)).toEqual(ctx);
  expect(getItemFetchContext(new Request("https://x/"))).toBeNull();
});

test("agent fetch context round-trips through an internal header", () => {
  expect(AGENT_FETCH_CONTEXT_HEADER.startsWith(INTERNAL_HEADER_PREFIX)).toBe(true);
  const req = setAgentFetchContext(new Request("https://x/api/agent/ws", { headers: { Upgrade: "websocket" } }), { uid: "usr_1", scope: "rw" });
  expect(req.headers.get("Upgrade")).toBe("websocket");
  expect(getAgentFetchContext(req)).toEqual({ uid: "usr_1", scope: "rw" });
  expect(getAgentFetchContext(new Request("https://x/"))).toBeNull();
  expect(getAgentFetchContext(new Request("https://x/", { headers: { [AGENT_FETCH_CONTEXT_HEADER]: "!!" } }))).toBeNull();
});
