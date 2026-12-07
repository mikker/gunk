import { afterEach, expect, test } from "bun:test";
import { Api, openBest, setUnauthorizedHandler, unwrapKey } from "./api";

type Call = { url: string; method: string; body: unknown };
const realFetch = globalThis.fetch;
let calls: Call[] = [];

function mockFetch(reply: (c: Call) => { status: number; body: unknown }) {
  calls = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    const c: Call = { url, method: init.method ?? "GET", body: init.body ? JSON.parse(String(init.body)) : null };
    calls.push(c);
    const r = reply(c);
    return new Response(JSON.stringify(r.body), { status: r.status });
  }) as typeof fetch;
}

afterEach(() => {
  globalThis.fetch = realFetch;
  setUnauthorizedHandler(() => {});
});

test("unwrapKey reads a wrapped or a bare value", () => {
  expect(unwrapKey<number[]>({ users: [1] }, "users")).toEqual([1]);
  expect(unwrapKey<number[]>([1], "users")).toEqual([1]);
});

test("openBest falls back to a read capability for viewers", async () => {
  mockFetch((c) =>
    (c.body as { role: string }).role === "write"
      ? { status: 403, body: { error: { code: "forbidden", message: "no" } } }
      : { status: 200, body: { url: "http://x/c/cap/", expiresAt: "2030-01-01T00:00:00Z", role: "view" } },
  );
  const r = await openBest("abc");
  expect(r.role).toBe("view");
  expect(calls.map((c) => (c.body as { role: string }).role)).toEqual(["write", "read"]);
});

test("openBest doesn't hide other errors", async () => {
  mockFetch(() => ({ status: 404, body: { error: { code: "not_found", message: "gone" } } }));
  await expect(openBest("abc")).rejects.toMatchObject({ status: 404 });
  expect(calls).toHaveLength(1);
});

test("a wrong password isn't an expired session", async () => {
  let expired = 0;
  setUnauthorizedHandler(() => expired++);
  mockFetch(() => ({ status: 401, body: { error: { code: "unauthorized", message: "wrong" } } }));
  await expect(Api.signIn("pw", "a@b.co")).rejects.toMatchObject({ code: "unauthorized" });
  expect(calls[0]).toMatchObject({ url: "/api/auth/login", method: "POST", body: { email: "a@b.co", password: "pw" } });
  await expect(Api.signIn("pw")).rejects.toThrow();
  expect(calls[1]!.body).toEqual({ password: "pw" });
  expect(expired).toBe(0);
  await expect(Api.users()).rejects.toThrow();
  expect(expired).toBe(1);
});

test("share sends one change", async () => {
  mockFetch(() => ({ status: 200, body: { item: {}, viewUrl: null, editUrl: null } }));
  await Api.share("abc", { teamId: "team_1", teamAccess: "write" });
  expect(calls[0]).toMatchObject({ url: "/api/items/abc/share", body: { teamId: "team_1", teamAccess: "write" } });
});
