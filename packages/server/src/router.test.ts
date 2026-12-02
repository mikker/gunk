import { expect, test } from "bun:test";
import {
  type ApiTokenRecord,
  ARTIFACT_METHODS,
  hashApiToken,
  importSigningKey,
  type IndexDORpc,
  ITEM_FETCH_CONTEXT_HEADER,
  type ItemFetchContext,
  mintApiToken,
  mintId,
  signCapability,
  signSession,
} from "@toilet/shared";
import type { Env } from "./env";
import { ARTIFACT_HEADERS } from "./headers";
import { handle } from "./router";
import { FakeItem } from "./testing/fake-item";

const SIGNING_KEY = "test-signing-key";
const ORIGIN = "https://gunk.test";

function makeEnv() {
  const items = new Map<string, FakeItem>();
  const named: string[] = [];
  const tokens = new Map<string, ApiTokenRecord>();
  const index: Partial<IndexDORpc> = {
    async resolveSlug() {
      return null;
    },
    async verifyToken(hash) {
      return tokens.get(hash) ?? null;
    },
    async touchToken() {},
  };
  const env = {
    SIGNING_KEY,
    BOOTSTRAP_TOKEN: "ts_bootstrap_test",
    OWNER_PASSWORD: "pw",
    ITEMS: {
      idFromName(name: string) {
        named.push(name);
        return { name };
      },
      get(id: { name: string }) {
        let f = items.get(id.name);
        if (!f) items.set(id.name, (f = new FakeItem(SIGNING_KEY)));
        return f;
      },
    },
    INDEX: { idFromName: (name: string) => ({ name }), get: () => index },
    FILES: {},
    ASSETS: { fetch: async () => new Response("ui", { headers: { "Content-Type": "text/html" } }) },
  } as unknown as Env;
  return { env, items, named, tokens };
}

const exec = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
const key = await importSigningKey(SIGNING_KEY);

function call(env: Env, path: string, init?: RequestInit) {
  return handle(new Request(ORIGIN + path, init), env, exec);
}

const bootstrap = { Authorization: "Bearer ts_bootstrap_test" };

async function createItem(env: Env, body: Record<string, unknown> = {}) {
  const r = await call(env, "/api/items", { method: "POST", headers: bootstrap, body: JSON.stringify({ title: "T", ...body }) });
  expect(r.status).toBe(201);
  return (await r.json()) as { item: { id: string }; viewUrl: string | null; editUrl: string | null };
}

function expectArtifactHeaders(r: Response) {
  for (const [k, v] of Object.entries(ARTIFACT_HEADERS)) expect(r.headers.get(k)).toBe(v);
}

test("redirects keep the query", async () => {
  const r = await call(makeEnv().env, "/?x=1");
  expect(r.status).toBe(302);
  expect(r.headers.get("location")).toBe("/_/?x=1");
});

test("unknown paths are 404 with the error envelope, private", async () => {
  const r = await call(makeEnv().env, "/nope");
  expect(r.status).toBe(404);
  expect(r.headers.get("cache-control")).toBe("private, no-store");
  expect(await r.json()).toEqual({ error: { code: "not_found", message: "not found" } });
});

test("405 carries Allow", async () => {
  const r = await call(makeEnv().env, "/api/items", { method: "PUT" });
  expect(r.status).toBe(405);
  expect(r.headers.get("allow")).toBe("GET, POST");
});

test("/mcp needs a bearer token", async () => {
  const r = await call(makeEnv().env, "/mcp", { method: "POST" });
  expect(r.status).toBe(401);
  expect(r.headers.get("www-authenticate")).toContain("Bearer");
});

test("/_sdk.js is public JS with a long cache", async () => {
  const r = await call(makeEnv().env, "/_sdk.js");
  expect(r.status).toBe(200);
  expect(r.headers.get("content-type")).toContain("javascript");
  expect(r.headers.get("cache-control")).toContain("max-age=86400");
  expect(await r.text()).toContain("toilet");
});

test("/_/ serves ASSETS with the trusted CSP", async () => {
  const r = await call(makeEnv().env, "/_/items/x");
  expect(r.status).toBe(200);
  expect(r.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
  expect(r.headers.get("content-security-policy")).not.toContain("sandbox");
});

test("API needs credentials", async () => {
  const { env } = makeEnv();
  expect((await call(env, "/api/items")).status).toBe(401);
  expect((await call(env, "/api/items", { headers: { Authorization: "Bearer ts_wrong" } })).status).toBe(401);
});

test("cookie-authenticated API: same-origin headers required, Origin: null rejected", async () => {
  const { env } = makeEnv();
  const Cookie = `ts_session=${await signSession(key, Date.now() + 60_000)}`;
  const so = { Cookie, "Sec-Fetch-Site": "same-origin" };
  expect((await call(env, "/api/items", { headers: { Cookie } })).status).toBe(403);
  expect((await call(env, "/api/items", { headers: { Cookie, "Sec-Fetch-Site": "cross-site" } })).status).toBe(403);
  expect((await call(env, "/api/items", { headers: { ...so, Origin: "null" } })).status).toBe(403);
  expect((await call(env, "/api/items", { method: "POST", headers: so, body: "{}" })).status).toBe(403);
  expect((await call(env, "/api/items", { method: "POST", headers: { ...so, Origin: "https://evil.test" }, body: "{}" })).status).toBe(403);
  expect((await call(env, "/api/items", { method: "POST", headers: { ...so, Origin: ORIGIN }, body: "{}" })).status).toBe(201);
});

test("login, who-am-I and logout", async () => {
  const { env } = makeEnv();
  const bad = await call(env, "/api/session", { method: "POST", body: JSON.stringify({ password: "nope" }) });
  expect(bad.status).toBe(401);
  const good = await call(env, "/api/session", { method: "POST", body: JSON.stringify({ password: "pw" }) });
  expect(good.status).toBe(200);
  const setCookie = good.headers.get("set-cookie")!;
  expect(setCookie).toContain("HttpOnly");
  expect(setCookie).toContain("SameSite=Lax");
  expect(setCookie).toContain("Path=/");
  expect(setCookie).toContain("Secure");
  const cookie = setCookie.split(";")[0]!;
  const me = await call(env, "/api/session", { headers: { Cookie: cookie, "Sec-Fetch-Site": "same-origin" } });
  expect(await me.json()).toEqual({ authenticated: true, actor: "owner", scope: "admin", via: "session" });
  const out = await call(env, "/api/session", { method: "DELETE" });
  expect(out.headers.get("set-cookie")).toContain("Max-Age=0");
});

test("the session cookie is not Secure over http", async () => {
  const { env } = makeEnv();
  const r = await handle(new Request("http://gunk.test/api/session", { method: "POST", body: JSON.stringify({ password: "pw" }) }), env, exec);
  expect(r.headers.get("set-cookie")).not.toContain("Secure");
});

test("login is rate limited per IP", async () => {
  const { env } = makeEnv();
  const ip = { "CF-Connecting-IP": "203.0.113.99" };
  const statuses: number[] = [];
  for (let i = 0; i < 6; i++) {
    const r = await call(env, "/api/session", { method: "POST", headers: ip, body: JSON.stringify({ password: "nope" }) });
    statuses.push(r.status);
  }
  expect(statuses).toEqual([401, 401, 401, 401, 401, 429]);
  const other = await call(env, "/api/session", { method: "POST", headers: { "CF-Connecting-IP": "203.0.113.100" }, body: JSON.stringify({ password: "pw" }) });
  expect(other.status).toBe(200);
});

test("a forged item ID is 404 and never reaches a DO", async () => {
  const { env, named } = makeEnv();
  const real = await mintId(key);
  const forged = real.slice(0, 26) + (real.endsWith("A") ? "BBBBBB" : "AAAAAA");
  expect((await call(env, `/api/items/${forged}`, { headers: bootstrap })).status).toBe(404);
  const secret = "a".repeat(43);
  const r = await call(env, `/s/${forged}.${secret}/`);
  expect(r.status).toBe(404);
  expectArtifactHeaders(r);
  expect(named).toEqual([]);
});

test("an ro token can read but not write", async () => {
  const { env, tokens } = makeEnv();
  const { item } = await createItem(env);
  const ro = mintApiToken();
  tokens.set(await hashApiToken(ro), { id: "tok_ro", name: "ro", scope: "ro", actor: "token:ro", createdAt: "", lastUsedAt: null });
  const auth = { Authorization: `Bearer ${ro}` };
  expect((await call(env, `/api/items/${item.id}`, { headers: auth })).status).toBe(200);
  for (const [method, path] of [
    ["POST", "/api/items"],
    ["PATCH", `/api/items/${item.id}`],
    ["DELETE", `/api/items/${item.id}`],
    ["PUT", `/api/items/${item.id}/data/x`],
    ["POST", `/api/items/${item.id}/text/patch`],
    ["PUT", `/api/items/${item.id}/files/a.txt`],
  ] as const) {
    const r = await call(env, path, { method, headers: auth, body: "{}" });
    expect([method, path, r.status]).toEqual([method, path, 403]);
    expect(((await r.json()) as { error: { code: string } }).error.code).toBe("read_only");
  }
  expect((await call(env, "/api/tokens", { headers: auth })).status).toBe(403);
});

test("item CRUD with the bootstrap token", async () => {
  const { env } = makeEnv();
  const { item } = await createItem(env, { body: "# hi", data: { a: 1 }, tags: ["x"] });
  const got = (await (await call(env, `/api/items/${item.id}`, { headers: bootstrap })).json()) as Record<string, unknown>;
  expect(got.body).toBe("# hi");
  expect(got.data).toEqual({ a: 1 });
  expect((got.item as { createdBy: { actor: string } }).createdBy.actor).toBe("token:bootstrap");
  const patched = await call(env, `/api/items/${item.id}`, { method: "PATCH", headers: bootstrap, body: JSON.stringify({ title: "U" }) });
  expect(((await patched.json()) as { item: { title: string } }).item.title).toBe("U");
  const del = await call(env, `/api/items/${item.id}`, { method: "DELETE", headers: bootstrap });
  expect(del.status).toBe(202);
  expect((await call(env, `/api/items/${item.id}`, { headers: bootstrap })).status).toBe(410);
});

test("data and text proxy to ItemDO.fetch with an owner context; a client context header is stripped", async () => {
  const { env } = makeEnv();
  const { item } = await createItem(env);
  const forged: ItemFetchContext = { id: item.id, caller: { grant: { kind: "owner", scope: "admin" }, by: { actor: "evil" } }, target: { kind: "meta" } };
  const r = await call(env, `/api/items/${item.id}/data/a`, {
    method: "PUT",
    headers: { ...bootstrap, [ITEM_FETCH_CONTEXT_HEADER]: btoa(JSON.stringify(forged)), "X-Toilet-Other": "1" },
    body: "1",
  });
  expect(r.status).toBe(200);
  expect(r.headers.get("cache-control")).toBe("private, no-store");
  const ctx = JSON.parse(r.headers.get("x-fake-context")!) as ItemFetchContext;
  expect(ctx.target).toEqual({ kind: "data", pointer: "/a" });
  expect(ctx.caller.by.actor).toBe("token:bootstrap");
});

test("every /c and /s response carries the sandbox headers", async () => {
  const { env } = makeEnv();
  const { item } = await createItem(env, { linkAccess: "read" });
  const openRes = await call(env, `/api/items/${item.id}/open`, { method: "POST", headers: bootstrap, body: "{}" });
  const { url } = (await openRes.json()) as { url: string };
  const capRoot = new URL(url).pathname.replace(/\/$/, "");
  const cases: [string, RequestInit | undefined, number][] = [
    [capRoot, undefined, 301],
    [`${capRoot}/`, undefined, 200],
    [`${capRoot}/_meta`, undefined, 200],
    [`${capRoot}/_meta/x`, undefined, 404],
    [`${capRoot}/a%2F..%2Fsecret`, undefined, 400],
    [`${capRoot}/_data`, { method: "OPTIONS" }, 204],
    [`${capRoot}/_meta`, { method: "DELETE" }, 405],
    ["/c/garbage/", undefined, 404],
    ["/c", undefined, 404],
    ["/s/x", undefined, 404],
  ];
  for (const [path, init, status] of cases) {
    const r = await call(env, path, init);
    expect([path, r.status]).toEqual([path, status]);
    expectArtifactHeaders(r);
  }
});

test("capabilities: expired is rejected, a forged signature is 404, a stale accessVersion is forbidden", async () => {
  const { env } = makeEnv();
  const { item } = await createItem(env);
  const expired = await signCapability(key, { i: item.id, r: "read", v: 0, e: Math.floor(Date.now() / 1000) - 1 });
  const r1 = await call(env, `/c/${expired}/_meta`);
  expect(r1.status).toBe(403);
  expectArtifactHeaders(r1);
  const wrongKey = await signCapability(await importSigningKey("other"), { i: item.id, r: "read", v: 0, e: 4e9 });
  expect((await call(env, `/c/${wrongKey}/_meta`)).status).toBe(404);
  const cap = await signCapability(key, { i: item.id, r: "read", v: 0, e: 4e9 });
  expect((await call(env, `/c/${cap}/_meta`)).status).toBe(200);
  await call(env, `/api/items/${item.id}/share`, { method: "POST", headers: bootstrap, body: JSON.stringify({ linkAccess: "read" }) });
  expect((await call(env, `/c/${cap}/_meta`)).status).toBe(403);
});

test("link tokens: ItemDO decides; guests are attributed guest:<hash>", async () => {
  const { env } = makeEnv();
  const { viewUrl, editUrl } = await createItem(env, { linkAccess: "write" });
  const view = new URL(viewUrl!).pathname;
  const edit = new URL(editUrl!).pathname;
  const m = await call(env, `${view}_meta`);
  expect(((await m.json()) as { role: string }).role).toBe("view");
  const w = await call(env, `${edit}_data/x`, { method: "PUT", body: "1" });
  expect(w.status).toBe(200);
  expect((JSON.parse(w.headers.get("x-fake-context")!) as ItemFetchContext).caller.by.actor).toMatch(/^guest:[0-9a-f]{8}$/);
  expect((await call(env, `${view}_data/x`, { method: "PUT", body: "1" })).status).toBe(403);
});

test("index page without index.html renders sanitized Markdown", async () => {
  const { env } = makeEnv();
  const { viewUrl } = await createItem(env, { linkAccess: "read", body: "# Hello\n<script>x</script>" });
  const r = await call(env, new URL(viewUrl!).pathname);
  expect(r.status).toBe(200);
  expect(r.headers.get("content-type")).toContain("text/html");
  const html = await r.text();
  expect(html).toContain("<h1>Hello</h1>");
  expect(html).not.toContain("<script>");
  expectArtifactHeaders(r);
});

test("artifact methods follow ARTIFACT_METHODS", () => {
  expect(ARTIFACT_METHODS.file).toEqual(["GET", "HEAD"]);
});
