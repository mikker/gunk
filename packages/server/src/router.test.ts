import { expect, test } from "bun:test";
import { KIT_CSS, KIT_GUIDE, KIT_VERSION } from "@gunk/kit";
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
  verifyCapability,
} from "@gunk/shared";
import type { Env } from "./env";
import { ARTIFACT_HEADERS } from "./headers";
import { handle } from "./router";
import { FakeItem } from "./testing/fake-item";

const SIGNING_KEY = "test-signing-key";
const ORIGIN = "https://gunk.test";
/** Every token belongs to the legacy owner (PLAN-AUTH Wave 0). */
const LEGACY_TOKEN = { userId: "usr_owner", teamId: null, createdBy: "usr_owner" };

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
    async principal(uid) {
      if (uid !== "usr_owner") return null;
      const user = { id: uid, email: null, name: "Owner", role: "admin", status: "active", hasPassword: false, identities: [], createdAt: "", lastLoginAt: null } as const;
      return { user: { ...user, identities: [] }, teams: {}, sessionVersion: 0 };
    },
    async updateUser() {
      return { ok: false, error: { code: "not_implemented", message: "fake" } };
    },
    async listTeams() {
      return [];
    },
    async getSettings() {
      return { orgName: "", signup: "invite", allowedGithubOrgs: [], allowedEmailDomains: [], defaultOrgAccess: "none", membersCreateTeams: false };
    },
  };
  const env = {
    SIGNING_KEY,
    BOOTSTRAP_TOKEN: "gk_bootstrap_test",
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

const bootstrap = { Authorization: "Bearer gk_bootstrap_test" };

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
  expect(await r.text()).toContain("w.gunk = api");
});

test("/_kit.css and /_kit.md are the kit, public, cached like the SDK, with an ETag", async () => {
  const env = makeEnv().env;
  for (const [path, type, text] of [
    ["/_kit.css", "text/css", KIT_CSS],
    ["/_kit.md", "text/markdown", KIT_GUIDE],
  ] as const) {
    const r = await call(env, path);
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toBe(`${type}; charset=utf-8`);
    expect(r.headers.get("cache-control")).toBe("public, max-age=86400, stale-while-revalidate=604800");
    expect(r.headers.get("access-control-allow-origin")).toBe("*");
    expect(r.headers.get("x-content-type-options")).toBe("nosniff");
    const etag = r.headers.get("etag")!;
    expect(etag).toMatch(new RegExp(`^"kit-${KIT_VERSION.replace(/\./g, "\\.")}-[0-9a-z]+"$`));
    expect(await r.text()).toBe(text);

    const head = await call(env, path, { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(head.headers.get("etag")).toBe(etag);
    expect(await head.text()).toBe("");

    for (const inm of [etag, `W/${etag}`, `"other", ${etag}`]) {
      const again = await call(env, path, { headers: { "If-None-Match": inm } });
      expect(again.status).toBe(304);
      expect(again.headers.get("etag")).toBe(etag);
      expect(again.headers.get("cache-control")).toContain("max-age=86400");
      expect(await again.text()).toBe("");
    }
    expect((await call(env, path, { headers: { "If-None-Match": '"kit-0.0.0-x"' } })).status).toBe(200);
    const post = await call(env, path, { method: "POST" });
    expect(post.status).toBe(405);
    expect(post.headers.get("allow")).toBe("GET, HEAD");
  }
  expect((await call(env, "/_kit.css")).headers.get("etag")).not.toBe((await call(env, "/_kit.md")).headers.get("etag"));
  expect((await call(env, "/_kit.css/x")).status).toBe(404);
});

test("/_/ serves ASSETS with the trusted CSP", async () => {
  const r = await call(makeEnv().env, "/_/items/x");
  expect(r.status).toBe(200);
  expect(r.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
  expect(r.headers.get("content-security-policy")).not.toContain("sandbox");
});

test("/_/ asks ASSETS for index.html by name; extensionless misses fall back to it", async () => {
  // ASSETS as configured (html_handling "none"): exact paths only.
  const files: Record<string, string> = { "/_/index.html": "index", "/_/app.js": "js" };
  const asked: string[] = [];
  const { env } = makeEnv();
  env.ASSETS = {
    fetch: async (req: Request) => {
      const path = new URL(req.url).pathname;
      asked.push(`${req.method} ${path}`);
      const body = files[path];
      return body === undefined ? new Response("nope", { status: 404 }) : new Response(req.method === "HEAD" ? null : body);
    },
  } as unknown as Fetcher;
  const get = async (path: string, method = "GET") => {
    const r = await call(env, path, { method });
    return [r.status, await r.text()];
  };
  expect(await get("/_/")).toEqual([200, "index"]);
  expect(await get("/_/items/x")).toEqual([200, "index"]);
  expect(await get("/_/login")).toEqual([200, "index"]);
  expect(await get("/_/app.js")).toEqual([200, "js"]);
  expect((await get("/_/missing.js"))[0]).toBe(404);
  expect(await get("/_/", "HEAD")).toEqual([200, ""]);
  expect(asked).toEqual([
    "GET /_/index.html",
    "GET /_/items/x", "GET /_/index.html",
    "GET /_/login", "GET /_/index.html",
    "GET /_/app.js",
    "GET /_/missing.js",
    "HEAD /_/index.html",
  ]);
});

test("/_/ PWA files: hashed bundles cached for good, the worker and manifest revalidated", async () => {
  const { env } = makeEnv();
  const files: Record<string, string> = {
    "/_/assets/index-abc123.js": "js",
    "/_/sw.js": "sw",
    "/_/manifest.webmanifest": "{}",
    "/_/icons/icon-192.png": "png",
  };
  env.ASSETS = {
    fetch: async (req: Request) => {
      const body = files[new URL(req.url).pathname];
      return body === undefined
        ? new Response("nope", { status: 404 })
        : new Response(body, { headers: { "Cache-Control": "public, max-age=0, must-revalidate", "Content-Type": "application/octet-stream" } });
    },
  } as unknown as Fetcher;
  const head = async (path: string) => {
    const r = await call(env, path);
    expect(r.headers.get("content-security-policy")).toContain("worker-src 'self'");
    return [r.status, r.headers.get("cache-control"), r.headers.get("content-type")];
  };
  expect(await head("/_/assets/index-abc123.js")).toEqual([200, "public, max-age=31536000, immutable", "application/octet-stream"]);
  expect(await head("/_/sw.js")).toEqual([200, "no-cache", "application/octet-stream"]);
  expect(await head("/_/manifest.webmanifest")).toEqual([200, "no-cache", "application/manifest+json"]);
  expect(await head("/_/icons/icon-192.png")).toEqual([200, "public, max-age=0, must-revalidate", "application/octet-stream"]);
  // A miss isn't cached for good.
  expect(String((await head("/_/assets/missing-1.js"))[1])).not.toContain("immutable");
});

test("the trusted CSP names the manifest and worker sources and nothing wider", async () => {
  const csp = (await call(makeEnv().env, "/_/")).headers.get("content-security-policy") ?? "";
  expect(csp).toContain("manifest-src 'self'");
  expect(csp).toContain("worker-src 'self'");
  expect(csp).not.toMatch(/\*|unsafe|https?:|blob: [^d]/);
});

test("only /_/sw.js may be fetched as a service worker script", async () => {
  const { env } = makeEnv();
  const cap = await signCapability(key, { i: await mintId(key), r: "view", v: 0, e: 4e9, u: "usr_owner" });
  const asWorker = (path: string, h: Record<string, string>) => call(env, path, { headers: h });
  const headers: Record<string, string>[] = [{ "Service-Worker": "script" }, { "Sec-Fetch-Dest": "serviceworker" }];
  for (const h of headers) {
    expect((await asWorker("/_/sw.js", h)).status).toBe(200);
    expect((await asWorker("/_/assets/index-abc.js", h)).status).toBe(403);
    expect((await asWorker("/_sdk.js", h)).status).toBe(403);
    expect((await asWorker("/api/session", h)).status).toBe(403);
    const art = await asWorker(`/c/${cap}/sw.js`, h);
    expect(art.status).toBe(403);
    expect(art.headers.get("content-security-policy")).toStartWith("sandbox");
  }
});

test("API needs credentials", async () => {
  const { env } = makeEnv();
  expect((await call(env, "/api/items")).status).toBe(401);
  expect((await call(env, "/api/items", { headers: { Authorization: "Bearer gk_wrong" } })).status).toBe(401);
});

test("cookie-authenticated API: same-origin headers required, Origin: null rejected", async () => {
  const { env } = makeEnv();
  const Cookie = `gunk_session=${await signSession(key, { uid: "usr_owner", version: 0, expiresAtMs: Date.now() + 60_000 })}`;
  const so = { Cookie, "Sec-Fetch-Site": "same-origin" };
  expect((await call(env, "/api/items", { method: "POST", headers: { Cookie }, body: "{}" })).status).toBe(403);
  expect((await call(env, "/api/items", { headers: { Cookie, "Sec-Fetch-Site": "cross-site" } })).status).toBe(403);
  expect((await call(env, "/api/items", { headers: { Cookie, "Sec-Fetch-Site": "same-site" } })).status).toBe(403);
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
  // A legacy password session is usr_owner's (PLAN-AUTH §2.5).
  expect(await me.json()).toEqual({
    authenticated: true,
    actor: "user:usr_owner",
    user: expect.objectContaining({ id: "usr_owner", name: "Owner", role: "admin" }),
    teams: [],
    admin: true,
    scope: "admin",
    via: "session",
  });
  const out = await call(env, "/api/session", { method: "DELETE" });
  expect(out.headers.get("set-cookie")).toContain("Max-Age=0");
});

test("the session cookie is not Secure over http", async () => {
  const { env } = makeEnv();
  const r = await handle(new Request("http://gunk.test/api/session", { method: "POST", body: JSON.stringify({ password: "pw" }) }), env, exec);
  expect(r.headers.get("set-cookie")).not.toContain("Secure");
});

test("login is rate limited per client, without locking the owner out", async () => {
  const { env } = makeEnv();
  const ip = { "X-Forwarded-For": "198.51.100.7, 203.0.113.99" };
  const login = (password: string, headers: Record<string, string> = ip) =>
    call(env, "/api/session", { method: "POST", headers, body: JSON.stringify({ password }) });
  const statuses: number[] = [];
  for (let i = 0; i < 5; i++) statuses.push((await login("nope")).status);
  expect(statuses).toEqual([401, 401, 401, 401, 401]);
  // Over the limit: one attempt goes through the 2 s slow lane, a concurrent one is refused at once.
  const t0 = Date.now();
  const slow = login("pw");
  const refused = await login("nope");
  expect(refused.status).toBe(429);
  expect(refused.headers.get("retry-after")).toBe("60");
  const owner = await slow;
  expect(owner.status).toBe(200);
  expect(Date.now() - t0).toBeGreaterThanOrEqual(1_900);
  // Another client has its own window.
  expect((await login("pw", { "X-Forwarded-For": "203.0.113.100" })).status).toBe(200);
});

test("off Cloudflare, a client-sent CF-Connecting-IP doesn't pick the rate-limit key", async () => {
  const { env } = makeEnv();
  const xff = "203.0.113.150";
  const statuses: number[] = [];
  for (let i = 0; i < 6; i++) {
    const headers = { "CF-Connecting-IP": `192.0.2.${i}`, "X-Forwarded-For": xff };
    const r = call(env, "/api/session", { method: "POST", headers, body: JSON.stringify({ password: "nope" }) });
    // The 6th is over the limit and waits in the slow lane; don't hold the test for it.
    if (i < 5) statuses.push((await r).status);
    else void r;
  }
  expect(statuses).toEqual([401, 401, 401, 401, 401]);
  const blocked = await call(env, "/api/session", {
    method: "POST",
    headers: { "CF-Connecting-IP": "192.0.2.99", "X-Forwarded-For": xff },
    body: JSON.stringify({ password: "nope" }),
  });
  expect(blocked.status).toBe(429);
});

test("plain HTTP to a LAN host: cookie writes work with an exact Origin and no Sec-Fetch-Site", async () => {
  const { env } = makeEnv();
  const plain = "http://gunk.lan:8080";
  const login = await handle(new Request(plain + "/api/session", { method: "POST", headers: { Origin: plain }, body: JSON.stringify({ password: "pw" }) }), env, exec);
  expect(login.status).toBe(200);
  expect(login.headers.get("set-cookie")).not.toContain("Secure");
  const Cookie = login.headers.get("set-cookie")!.split(";")[0]!;
  const me = await handle(new Request(plain + "/api/session", { headers: { Cookie } }), env, exec);
  expect(((await me.json()) as { authenticated: boolean }).authenticated).toBe(true);
  const noOrigin = await handle(new Request(plain + "/api/items", { method: "POST", headers: { Cookie }, body: "{}" }), env, exec);
  expect(noOrigin.status).toBe(403);
  const opaque = await handle(new Request(plain + "/api/items", { method: "POST", headers: { Cookie, Origin: "null" }, body: "{}" }), env, exec);
  expect(opaque.status).toBe(403);
  const ok = await handle(
    new Request(plain + "/api/items", { method: "POST", headers: { Cookie, Origin: plain }, body: JSON.stringify({ linkAccess: "read" }) }),
    env,
    exec,
  );
  expect(ok.status).toBe(201);
  const created = (await ok.json()) as { viewUrl: string };
  expect(created.viewUrl).toStartWith(plain + "/s/");
});

test("behind a TLS proxy celld doesn't trust, PUBLIC_ORIGIN sets the Origin check, Secure and handed-out URLs", async () => {
  const { env } = makeEnv();
  const pub = "https://gunk.work";
  const e = { ...env, PUBLIC_ORIGIN: pub } as Env;
  // celld sees http://127.0.0.1:8080; the browser is on https://gunk.work.
  const inner = "http://127.0.0.1:8080";
  const so = { "Sec-Fetch-Site": "same-origin", Origin: pub };
  const login = await handle(new Request(inner + "/api/session", { method: "POST", headers: so, body: JSON.stringify({ password: "pw" }) }), e, exec);
  expect(login.status).toBe(200);
  expect(login.headers.get("set-cookie")).toContain("Secure");
  const Cookie = login.headers.get("set-cookie")!.split(";")[0]!;
  const created = await handle(
    new Request(inner + "/api/items", { method: "POST", headers: { ...so, Cookie }, body: JSON.stringify({ linkAccess: "write" }) }),
    e,
    exec,
  );
  expect(created.status).toBe(201);
  const body = (await created.json()) as { item: { id: string }; viewUrl: string; editUrl: string };
  expect(body.viewUrl).toStartWith(pub + "/s/");
  expect(body.editUrl).toStartWith(pub + "/s/");
  const open = await handle(
    new Request(inner + `/api/items/${body.item.id}/open`, { method: "POST", headers: { ...so, Cookie }, body: "{}" }),
    e,
    exec,
  );
  expect(((await open.json()) as { url: string }).url).toStartWith(pub + "/c/");
  // The request URL's own origin no longer passes.
  const wrong = await handle(
    new Request(inner + "/api/items", { method: "POST", headers: { "Sec-Fetch-Site": "same-origin", Origin: inner, Cookie }, body: "{}" }),
    e,
    exec,
  );
  expect(wrong.status).toBe(403);
});

test("a malformed PUBLIC_ORIGIN fails loudly", async () => {
  const { env } = makeEnv();
  const r = await handle(new Request(ORIGIN + "/api/session"), { ...env, PUBLIC_ORIGIN: "gunk.work" } as Env, exec);
  expect(r.status).toBe(500);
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
  tokens.set(await hashApiToken(ro), { id: "tok_ro", name: "ro", scope: "ro", actor: "token:ro", ...LEGACY_TOKEN, createdAt: "", expiresAt: null, lastUsedAt: null });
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
  expect((await call(env, "/api/tokens", { method: "POST", headers: auth, body: '{"name":"x"}' })).status).toBe(403);
});

test("an ro token can open a read capability, never a write one", async () => {
  const { env, tokens } = makeEnv();
  const { item } = await createItem(env);
  const ro = mintApiToken();
  tokens.set(await hashApiToken(ro), { id: "tok_ro2", name: "ro2", scope: "ro", actor: "token:ro2", ...LEGACY_TOKEN, createdAt: "", expiresAt: null, lastUsedAt: null });
  const open = (body: unknown) =>
    call(env, `/api/items/${item.id}/open`, { method: "POST", headers: { Authorization: `Bearer ${ro}` }, body: JSON.stringify(body) });
  const byDefault = await open({});
  expect(byDefault.status).toBe(200);
  const got = (await byDefault.json()) as { url: string; role: string };
  expect(got.role).toBe("read");
  expect(got.url).toStartWith(`${ORIGIN}/c/`);
  expect((await open({ role: "read", ttl: "10m" })).status).toBe(200);
  const write = await open({ role: "write" });
  expect(write.status).toBe(403);
  expect(((await write.json()) as { error: { code: string } }).error.code).toBe("read_only");
  // The capability reads but can't write.
  const root = new URL(got.url).pathname;
  expect((await call(env, `${root}_data`)).status).toBe(200);
  expect((await call(env, `${root}_data/x`, { method: "PUT", body: "1" })).status).toBe(403);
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
  const forged: ItemFetchContext = { id: item.id, caller: { grant: { kind: "user", uid: "usr_owner", admin: true, teams: {}, scope: "admin" }, by: { actor: "evil" } }, target: { kind: "meta" } };
  const r = await call(env, `/api/items/${item.id}/data/a`, {
    method: "PUT",
    headers: { ...bootstrap, [ITEM_FETCH_CONTEXT_HEADER]: btoa(JSON.stringify(forged)), "X-Gunk-Other": "1" },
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
  const expired = await signCapability(key, { i: item.id, r: "view", v: 0, e: Math.floor(Date.now() / 1000) - 1, u: "usr_owner" });
  const r1 = await call(env, `/c/${expired}/_meta`);
  expect(r1.status).toBe(403);
  expectArtifactHeaders(r1);
  const wrongKey = await signCapability(await importSigningKey("other"), { i: item.id, r: "view", v: 0, e: 4e9, u: "usr_owner" });
  expect((await call(env, `/c/${wrongKey}/_meta`)).status).toBe(404);
  const cap = await signCapability(key, { i: item.id, r: "view", v: 0, e: 4e9, u: "usr_owner" });
  expect((await call(env, `/c/${cap}/_meta`)).status).toBe(200);
  await call(env, `/api/items/${item.id}/share`, { method: "POST", headers: bootstrap, body: JSON.stringify({ linkAccess: "read" }) });
  expect((await call(env, `/c/${cap}/_meta`)).status).toBe(403);
});

// ---------------------------------------------------------------------------
// Relaunching an app from a private link that stopped working (open.ts)

const NAV = { "Sec-Fetch-Dest": "document", "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Site": "none", Accept: "text/html" };
const pastCap = (id: string, v = 0) => signCapability(key, { i: id, r: "owner", v, e: Math.floor(Date.now() / 1000) - 60, u: "usr_owner" });

async function sessionCookie(): Promise<string> {
  return `gunk_session=${await signSession(key, { uid: "usr_owner", version: 0, expiresAtMs: Date.now() + 60_000 })}`;
}

test("a page navigation to an expired capability goes to the relaunch page, keeping its sub-path and query", async () => {
  const { env } = makeEnv();
  const { item } = await createItem(env);
  const cap = await pastCap(item.id);
  const r = await call(env, `/c/${cap}/`, { headers: NAV, redirect: "manual" });
  expect(r.status).toBe(302);
  expect(r.headers.get("Location")).toBe(`/_/open/${item.id}`);
  expectArtifactHeaders(r);
  const deep = await call(env, `/c/${cap}/games/level%201.html?x=1&y=2`, { headers: NAV });
  expect(deep.headers.get("Location")).toBe(`/_/open/${item.id}?path=${encodeURIComponent("/games/level%201.html?x=1&y=2")}`);
  // Without Fetch Metadata, a GET that accepts HTML counts as a page load.
  const old = await call(env, `/c/${cap}/`, { headers: { Accept: "text/html,*/*" } });
  expect(old.status).toBe(302);
});

test("everything but a page navigation keeps the expired capability's 403", async () => {
  const { env } = makeEnv();
  const { item } = await createItem(env);
  const cap = await pastCap(item.id);
  const cases: [string, Record<string, string>, RequestInit?][] = [
    ["/", { "Sec-Fetch-Dest": "empty", "Sec-Fetch-Mode": "cors", Accept: "text/html" }], // fetch()
    ["/", { "Sec-Fetch-Dest": "iframe", "Sec-Fetch-Mode": "navigate", Accept: "text/html" }], // a frame (dashboard preview)
    ["/", {}], // no Accept: a script or CLI
    ["/app.js", { "Sec-Fetch-Dest": "script" }],
    ["/_data", NAV],
    ["/_meta", NAV],
    ["/_manifest", NAV],
    ["/_icon/180", NAV],
    ["/_ws", { ...NAV, Upgrade: "websocket" }],
    ["/", NAV, { method: "HEAD" }],
    ["/_data", NAV, { method: "POST", body: "{}" }],
  ];
  for (const [sub, headers, init] of cases) {
    const r = await call(env, `/c/${cap}${sub}`, { ...init, headers });
    expect([sub, r.status]).toEqual([sub, 403]);
    expect(r.headers.get("Location")).toBeNull();
  }
});

test("a forged or malformed capability never relaunches", async () => {
  const { env } = makeEnv();
  const { item } = await createItem(env);
  const forged = await signCapability(await importSigningKey("other"), { i: item.id, r: "owner", v: 0, e: 1, u: "usr_owner" });
  expect((await call(env, `/c/${forged}/`, { headers: NAV })).status).toBe(404);
  const cap = await pastCap(item.id);
  const tampered = cap.slice(0, -2) + (cap.endsWith("AA") ? "BB" : "AA");
  expect((await call(env, `/c/${tampered}/`, { headers: NAV })).status).toBe(404);
  expect((await call(env, `/c/not-a-cap/`, { headers: NAV })).status).toBe(404);
});

test("a capability fenced by an access change relaunches on navigation too", async () => {
  const { env } = makeEnv();
  const { item } = await createItem(env);
  const cap = await signCapability(key, { i: item.id, r: "owner", v: 0, e: 4e9, u: "usr_owner" });
  await call(env, `/api/items/${item.id}/share`, { method: "POST", headers: bootstrap, body: JSON.stringify({ linkAccess: "read" }) });
  const r = await call(env, `/c/${cap}/a.html`, { headers: NAV });
  expect([r.status, r.headers.get("Location")]).toEqual([302, `/_/open/${item.id}?path=%2Fa.html`]);
  expect((await call(env, `/c/${cap}/a.html`)).status).toBe(403);
});

test("/_/open/<id> with a session: one 302 to the same sub-path under a fresh 30-day capability", async () => {
  const { env } = makeEnv();
  const { item } = await createItem(env);
  const cookie = await sessionCookie();
  // Cross-site too: an OAuth return, or a home-screen launch, carries no same-origin proof.
  for (const site of ["none", "same-origin", "cross-site"]) {
    const r = await call(env, `/_/open/${item.id}?path=${encodeURIComponent("/games/x.html?level=2")}`, {
      headers: { ...NAV, "Sec-Fetch-Site": site, Cookie: cookie },
    });
    expect(r.status).toBe(302);
    expect(r.headers.get("Cache-Control")).toBe("private, no-store");
    expect(r.headers.get("Content-Security-Policy")).toContain("default-src 'self'");
    const m = /^\/c\/([^/]+)\/games\/x\.html\?level=2$/.exec(r.headers.get("Location")!);
    expect(m).not.toBeNull();
    const v = await verifyCapability(key, m![1]!);
    expect(v.ok && v.payload).toMatchObject({ i: item.id, r: "owner", u: "usr_owner" });
    const days = v.ok ? (v.payload.e * 1000 - Date.now()) / 86_400_000 : 0;
    expect(days).toBeGreaterThan(29.9);
    expect((await call(env, r.headers.get("Location")!.replace(/games.*/, "_meta"))).status).toBe(200);
  }
});

test("/_/open/<id> never leaves the item's root", async () => {
  const { env } = makeEnv();
  const { item } = await createItem(env);
  const cookie = await sessionCookie();
  for (const path of ["/../../api/items", "//evil.example/", "https://evil.example/", "/%2e%2e/%2e%2e/_/settings", "/\\evil.example"]) {
    const r = await call(env, `/_/open/${item.id}?path=${encodeURIComponent(path)}`, { headers: { Cookie: cookie } });
    expect(r.status).toBe(302);
    expect(r.headers.get("Location")).toMatch(/^\/c\/[^/]+\/$/);
  }
});

test("/_/open/<id> is the web UI without a session, for a forged ID, or for someone without access", async () => {
  const { env, named } = makeEnv();
  const { item } = await createItem(env);
  const ui = async (path: string, headers: Record<string, string> = {}) => {
    const r = await call(env, path, { headers });
    return [r.status, r.headers.get("Location"), await r.text()];
  };
  expect(await ui(`/_/open/${item.id}`)).toEqual([200, null, "ui"]);
  const before = named.length;
  const cookie = await sessionCookie();
  const forged = (await mintId(await importSigningKey("other"))).slice(0, 26) + "AAAAAA";
  expect(await ui(`/_/open/${forged}`, { Cookie: cookie })).toEqual([200, null, "ui"]);
  expect(named.length).toBe(before); // a forged ID touches no DO
  // A stale session cookie, or a deleted item: the UI says what's wrong.
  expect(await ui(`/_/open/${item.id}`, { Cookie: "gunk_session=x.y" })).toEqual([200, null, "ui"]);
  await call(env, `/api/items/${item.id}`, { method: "DELETE", headers: bootstrap });
  expect(await ui(`/_/open/${item.id}`, { Cookie: cookie })).toEqual([200, null, "ui"]);
});

test("a manifest under a capability starts at the relaunch page; under a share link, at the root", async () => {
  const { env } = makeEnv();
  const { item, viewUrl } = await createItem(env, { linkAccess: "read" });
  const cap = await signCapability(key, { i: item.id, r: "owner", v: 1, e: 4e9, u: "usr_owner" });
  const m = await (await call(env, `/c/${cap}/_manifest`)).json();
  expect(m).toMatchObject({ id: `/_/open/${item.id}`, start_url: `/_/open/${item.id}`, scope: "/" });
  const l = (await (await call(env, `${new URL(viewUrl!).pathname}_manifest`)).json()) as Record<string, unknown>;
  expect(l).toMatchObject({ start_url: "./", scope: "./" });
  expect(l.id).toBeUndefined();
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

test("index page without index.html: view gets the static page, edit and owner the live editor", async () => {
  const { env, items } = makeEnv();
  const { item, viewUrl, editUrl } = await createItem(env, { linkAccess: "write", body: "# Hello\n</textarea><script>x</script>" });
  const page = async (path: string) => {
    const r = await call(env, path);
    expect(r.status).toBe(200);
    expectArtifactHeaders(r);
    return r.text();
  };
  const isStatic = (html: string) => {
    expect(html).toContain("<h1>Hello</h1>");
    expect(html).not.toContain("<textarea");
    expect(html).not.toContain("<script");
  };
  const isEditor = (html: string) => {
    expect(html).toContain('<textarea id="src"');
    expect(html).toContain('<script src="/_sdk.js"></script>');
    expect(html.includes("g.text.patch(")).toBe(true);
    // The body is escaped inside the textarea, so it can't close it.
    expect(html).toContain("&#60;/textarea&#62;&#60;script&#62;x&#60;/script&#62;");
    expect(html.match(/<\/textarea>/g)).toHaveLength(1);
  };
  isStatic(await page(new URL(viewUrl!).pathname));
  isEditor(await page(new URL(editUrl!).pathname));
  const cap = (r: "view" | "edit" | "owner") => signCapability(key, { i: item.id, r, v: items.get(item.id)!.meta!.accessVersion, e: 4e9, u: "usr_owner" });
  isStatic(await page(`/c/${await cap("view")}/`));
  isEditor(await page(`/c/${await cap("edit")}/`));
  isEditor(await page(`/c/${await cap("owner")}/`));
});

test("artifact methods follow ARTIFACT_METHODS", () => {
  expect(ARTIFACT_METHODS.file).toEqual(["GET", "HEAD"]);
});

test("second domain uses its own HTTPS origin for password login, writes and links, never GitHub", async () => {
  const second = "https://two.test";
  const env = { ...makeEnv().env, PUBLIC_ORIGIN: ORIGIN, SECONDARY_ORIGIN: second, GITHUB_CLIENT_ID: "test" } as Env;
  const get = (host: string, path: string) => handle(new Request(host + "/api/auth/" + path), env, exec);
  const post = (host: string, Origin: string, Cookie = "", site = "same-origin") =>
    handle(new Request(host + (Cookie ? "/api/items" : "/api/auth/login"), {
      method: "POST", headers: { Origin, Cookie, "Sec-Fetch-Site": site, "X-Forwarded-For": "192.0.2.79" },
      body: JSON.stringify(Cookie ? { linkAccess: "read" } : { password: "pw" }),
    }), env, exec);
  const login = await post(second, second);
  expect(login.status).toBe(200);
  expect(login.headers.get("set-cookie")).toContain("Secure");
  const cookie = login.headers.get("set-cookie")!.split(";")[0]!;
  for (const host of [second, ORIGIN, "http://two.test", "https://two.test:444", "https://two.test.other.test"]) {
    const expected = host === second ? second : ORIGIN;
    const created = await post(host, expected, cookie);
    expect(created.status).toBe(201);
    expect(((await created.json()) as { viewUrl: string }).viewUrl).toStartWith(expected + "/s/");
    const wrong = host === second ? ORIGIN : second;
    expect((await post(host, wrong)).status).toBe(403);
    expect((await post(host, wrong, cookie)).status).toBe(403);
  }
  expect((await post(second, second, cookie, "cross-site")).status).toBe(403);
  expect(await (await get(second, "providers")).json()).toMatchObject({ github: false, password: true });
  expect((await get(second, "github")).status).toBe(404);
  expect((await get(second, "github/callback")).status).toBe(404);
  expect(await (await get(ORIGIN, "providers")).json()).toMatchObject({ github: true });
  expect((await get(ORIGIN, "github")).status).toBe(302);
});
