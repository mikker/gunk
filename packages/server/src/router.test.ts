import { expect, test } from "bun:test";
import type { Env } from "./env";
import { handle } from "./router";

const env = {} as Env;
const ctx = {} as ExecutionContext;
const get = (path: string, init?: RequestInit) => handle(new Request(`https://gunk.test${path}`, init), env, ctx);

test("redirects keep the query", async () => {
  const r = await get("/?x=1");
  expect(r.status).toBe(302);
  expect(r.headers.get("location")).toBe("/_/?x=1");
});

test("unknown paths are 404 with the error envelope", async () => {
  const r = await get("/nope");
  expect(r.status).toBe(404);
  expect(await r.json()).toEqual({ error: { code: "not_found", message: "not found" } });
});

test("matched routes are 501 until implemented", async () => {
  for (const p of ["/api/items", "/mcp", "/_/", "/_sdk.js"]) expect((await get(p)).status).toBe(501);
});

test("405 carries Allow", async () => {
  const r = await get("/api/items", { method: "PUT" });
  expect(r.status).toBe(405);
  expect(r.headers.get("allow")).toBe("GET, POST");
});
