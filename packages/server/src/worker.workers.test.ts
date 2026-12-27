// Integration tests in workerd: the real Worker, IndexDO and R2, with the
// ItemDO from the entry vitest.config.ts selects.

import { env, listDurableObjectIds, runInDurableObject, SELF } from "cloudflare:test";
import {
  type Caller,
  type FileEntry,
  filesKey,
  importSigningKey,
  INDEX_DO_NAME,
  type IndexRow,
  mintId,
  signCapability,
  type Viewer,
} from "@gunk/shared";
import { describe, expect, it } from "vitest";
import { writeFile } from "./files";
import { ARTIFACT_HEADERS } from "./headers";
import { IndexDO } from "./index-do";

const ORIGIN = "https://gunk.test";
const admin = { Authorization: `Bearer ${env.BOOTSTRAP_TOKEN}` };
/** The viewer every list ran as before PLAN-AUTH: the single owner, an admin. */
const ADMIN: Viewer = { uid: "usr_owner", admin: true, teams: {} };

function call(path: string, init?: RequestInit): Promise<Response> {
  return SELF.fetch(ORIGIN + path, { redirect: "manual", ...init });
}

async function createItem(body: Record<string, unknown> = {}) {
  const r = await call("/api/items", { method: "POST", headers: admin, body: JSON.stringify({ title: "T", ...body }) });
  expect(r.status).toBe(201);
  return (await r.json()) as { item: { id: string }; viewUrl: string | null; editUrl: string | null };
}

async function openCap(id: string, role: "read" | "write" = "write"): Promise<string> {
  const r = await call(`/api/items/${id}/open`, { method: "POST", headers: admin, body: JSON.stringify({ role }) });
  expect(r.status).toBe(200);
  return new URL(((await r.json()) as { url: string }).url).pathname.replace(/\/$/, "");
}

async function putFile(id: string, path: string, body: string | Uint8Array, headers: Record<string, string> = {}) {
  return call(`/api/items/${id}/files/${path}`, { method: "PUT", headers: { ...admin, ...headers }, body });
}

function expectSandbox(r: Response, what: string) {
  for (const [k, v] of Object.entries(ARTIFACT_HEADERS)) expect([what, k, r.headers.get(k)]).toEqual([what, k, v]);
}

let n = 0;
/** Storage persists across tests in a file: keep IDs unique. */
function uid(p: string): string {
  return `${p}${Date.now().toString(36)}${n++}`;
}

function index() {
  return env.INDEX.get(env.INDEX.idFromName(INDEX_DO_NAME)) as unknown as DurableObjectStub<IndexDO>;
}


describe("D7: forged IDs never touch a Durable Object", () => {
  it("returns 404 for a forged ID on /api, /s and /c, with no ItemDO created", async () => {
    const key = await importSigningKey(env.SIGNING_KEY);
    const real = await mintId(key);
    const forged = real.slice(0, 26) + (real.endsWith("A") ? "BBBBBB" : "AAAAAA");
    const otherKey = await importSigningKey("not-the-key");
    const forgedCap = await signCapability(otherKey, { i: real, r: "owner", v: 0, e: 4e9, u: "usr_owner" });

    expect((await call(`/api/items/${forged}`, { headers: admin })).status).toBe(404);
    expect((await call(`/api/items/${forged}/data`, { headers: admin })).status).toBe(404);
    const s = await call(`/s/${forged}.${"a".repeat(43)}/_meta`);
    expect(s.status).toBe(404);
    expectSandbox(s, "forged link");
    const c = await call(`/c/${forgedCap}/`);
    expect(c.status).toBe(404);
    expectSandbox(c, "forged cap");
    expect(await listDurableObjectIds(env.ITEMS)).toEqual([]);
  });
});

describe("owner session cookie", () => {
  async function login(): Promise<string> {
    const r = await call("/api/session", { method: "POST", body: JSON.stringify({ password: env.OWNER_PASSWORD }) });
    expect(r.status).toBe(200);
    const sc = r.headers.get("Set-Cookie")!;
    expect(sc).toMatch(/HttpOnly/);
    expect(sc).toMatch(/SameSite=Lax/);
    expect(sc).toMatch(/Secure/);
    return sc.split(";")[0]!;
  }

  it("rejects cookie API calls without same-origin headers, or with Origin: null", async () => {
    const Cookie = await login();
    const so = { Cookie, "Sec-Fetch-Site": "same-origin" };
    expect((await call("/api/items", { headers: { Cookie, "Sec-Fetch-Site": "cross-site" } })).status).toBe(403);
    expect((await call("/api/items", { headers: { ...so, Origin: "null" } })).status).toBe(403);
    const post = (headers: Record<string, string>) => call("/api/items", { method: "POST", headers, body: "{}" });
    expect((await post(so)).status).toBe(403);
    expect((await post({ Cookie })).status).toBe(403);
    expect((await post({ Cookie, Origin: "null" })).status).toBe(403);
    expect((await post({ ...so, Origin: "null" })).status).toBe(403);
    expect((await post({ ...so, Origin: "https://evil.test" })).status).toBe(403);
    expect((await call("/api/items", { headers: so })).status).toBe(200);
    expect((await post({ ...so, Origin: ORIGIN })).status).toBe(201);
    // Plain HTTP to a non-localhost host: no Sec-Fetch-Site, so Origin decides.
    expect((await call("/api/items", { headers: { Cookie } })).status).toBe(200);
    expect((await post({ Cookie, Origin: ORIGIN })).status).toBe(201);
  });

  it("a wrong password is 401 and a missing cookie is 401", async () => {
    expect((await call("/api/session", { method: "POST", body: JSON.stringify({ password: "x" }) })).status).toBe(401);
    expect((await call("/api/items")).status).toBe(401);
  });
});

describe("artifact header policy", () => {
  it("is on every /c and /s response: 200, 301, 404, 400, 405, 416, preflight", async () => {
    const { item, viewUrl } = await createItem({ linkAccess: "read", body: "# Hi" });
    expect((await putFile(item.id, "a.txt", "hello")).status).toBe(200);
    const cap = await openCap(item.id);
    const link = new URL(viewUrl!).pathname.replace(/\/$/, "");
    const cases: [string, RequestInit | undefined, number][] = [
      [cap, undefined, 301],
      [`${cap}/`, undefined, 200],
      [`${cap}/a.txt`, undefined, 200],
      [`${cap}/a.txt`, { headers: { Range: "bytes=1-2" } }, 206],
      [`${cap}/a.txt`, { headers: { Range: "bytes=99-" } }, 416],
      [`${cap}/missing.txt`, undefined, 404],
      [`${cap}/_meta`, undefined, 200],
      [`${cap}/_meta/x`, undefined, 404],
      [`${cap}/x%2F..%2Fy`, undefined, 400],
      [`${cap}/a.txt`, { method: "PUT", body: "x" }, 405],
      [`${cap}/_data`, { method: "OPTIONS", headers: { Origin: "null", "Access-Control-Request-Method": "PUT" } }, 204],
      [link, undefined, 301],
      [`${link}/`, undefined, 200],
      [`${link}/a.txt`, undefined, 200],
      ["/c/nonsense/", undefined, 404],
      ["/s/nonsense/", undefined, 404],
      ["/c", undefined, 404],
    ];
    for (const [path, init, status] of cases) {
      const r = await call(path, init);
      expect([path, init?.method ?? "GET", r.status]).toEqual([path, init?.method ?? "GET", status]);
      expectSandbox(r, path);
      await r.body?.cancel();
    }
  });

  it("redirects the root without a trailing slash", async () => {
    const { item } = await createItem();
    const cap = await openCap(item.id);
    const r = await call(cap);
    expect(r.status).toBe(301);
    expect(r.headers.get("Location")).toBe(`${cap}/`);
  });
});

describe("owner capabilities", () => {
  it("rejects an expired capability", async () => {
    const { item } = await createItem();
    const key = await importSigningKey(env.SIGNING_KEY);
    const cap = await signCapability(key, { i: item.id, r: "view", v: 0, e: Math.floor(Date.now() / 1000) - 5, u: "usr_owner" });
    const r = await call(`/c/${cap}/_meta`);
    expect(r.status).toBe(403);
    expectSandbox(r, "expired");
  });

  it("stops working when access changes (accessVersion)", async () => {
    const { item } = await createItem();
    const cap = await openCap(item.id, "read");
    expect((await call(`${cap}/_meta`)).status).toBe(200);
    await call(`/api/items/${item.id}/share`, { method: "POST", headers: admin, body: JSON.stringify({ linkAccess: "read" }) });
    expect((await call(`${cap}/_meta`)).status).toBe(403);
  });
});

describe("files", () => {
  it("streams to R2 and serves byte ranges", async () => {
    const { item } = await createItem();
    const bytes = new Uint8Array(256).map((_, i) => i);
    const put = await putFile(item.id, "media/clip.bin", bytes, { "Content-Type": "video/mp4" });
    expect(put.status).toBe(200);
    expect(((await put.json()) as { file: { size: number } }).file.size).toBe(256);
    const cap = await openCap(item.id, "read");

    const full = await call(`${cap}/media/clip.bin`);
    expect(full.status).toBe(200);
    expect(full.headers.get("Content-Type")).toBe("video/mp4");
    expect(full.headers.get("Accept-Ranges")).toBe("bytes");
    expect(new Uint8Array(await full.arrayBuffer())).toEqual(bytes);

    const mid = await call(`${cap}/media/clip.bin`, { headers: { Range: "bytes=10-19" } });
    expect(mid.status).toBe(206);
    expect(mid.headers.get("Content-Range")).toBe("bytes 10-19/256");
    expect([...new Uint8Array(await mid.arrayBuffer())]).toEqual([10, 11, 12, 13, 14, 15, 16, 17, 18, 19]);

    const tail = await call(`${cap}/media/clip.bin`, { headers: { Range: "bytes=-3" } });
    expect(tail.status).toBe(206);
    expect([...new Uint8Array(await tail.arrayBuffer())]).toEqual([253, 254, 255]);

    const open = await call(`${cap}/media/clip.bin`, { headers: { Range: "bytes=250-" } });
    expect(open.headers.get("Content-Range")).toBe("bytes 250-255/256");
    await open.body?.cancel();

    const bad = await call(`${cap}/media/clip.bin`, { headers: { Range: "bytes=256-" } });
    expect(bad.status).toBe(416);
    expect(bad.headers.get("Content-Range")).toBe("bytes */256");

    const head = await call(`${cap}/media/clip.bin`, { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(head.headers.get("Content-Length")).toBe("256");
  });

  it("rejects path traversal and reserved names", async () => {
    const { item } = await createItem();
    for (const p of ["..%2Fx", "a%2F..%2F..%2Fx", "_data/x", "a%00b", "a%5Cb", "%2Fabs"]) {
      const r = await putFile(item.id, p, "x");
      expect([p, r.status]).toEqual([p, 400]);
    }
    // The URL parser resolves a literal (or %2e) ".." before the Worker sees it,
    // so it can only climb out of /files/ into another API route, never into R2.
    expect((await putFile(item.id, "%2e%2e/x", "x")).status).toBe(404);
    const cap = await openCap(item.id);
    for (const p of ["..%2Fx", "a%2F..%2F..%2Fitems", "a%5Cb", "a%00b"]) {
      const r = await call(`${cap}/${p}`);
      expect([p, r.status]).toEqual([p, 400]);
      expectSandbox(r, p);
    }
  });

  it("enforces the single-file limit and needs Content-Length", async () => {
    const { item } = await createItem();
    const big = await call(`/api/items/${item.id}/files/big.bin`, {
      method: "PUT",
      headers: { ...admin, "Content-Length": String(100 * 1024 * 1024 + 1) },
      body: "x",
    });
    expect(big.status).toBe(413);
    const chunked = await call(`/api/items/${item.id}/files/c.bin`, {
      method: "PUT",
      headers: admin,
      body: new ReadableStream({
        start(c) {
          c.enqueue(new Uint8Array(4));
          c.close();
        },
      }),
      duplex: "half",
    } as RequestInit);
    expect(chunked.status).toBe(400);
  });

  it("serves index.html at the root when present, and deletes files", async () => {
    const { item } = await createItem({ body: "fallback" });
    const cap = await openCap(item.id);
    expect(await (await call(`${cap}/`)).text()).toContain("fallback");
    await putFile(item.id, "index.html", "<h1>app</h1>");
    const r = await call(`${cap}/`);
    expect(r.headers.get("Content-Type")).toContain("text/html");
    // As uploaded, after the home-screen tags (app-routes.ts).
    expect(await r.text()).toMatch(/^<link rel="manifest" [^]*><h1>app<\/h1>$/);
    const del = await call(`/api/items/${item.id}/files/index.html`, { method: "DELETE", headers: admin });
    expect(del.status).toBe(200);
    expect(await (await call(`${cap}/`)).text()).toContain("fallback");
    expect(await env.FILES.head(`items/${item.id}/files/index.html`)).toBeNull();
  });

  it("writes and deletes a file only while it is as If-Match or If-None-Match says", async () => {
    const { item } = await createItem();
    const url = `/api/items/${item.id}/files/app.js`;
    const etagOf = async (r: Response) => ((await r.json()) as { file: { etag: string } }).file.etag;
    // If-None-Match: * creates, once.
    const first = await putFile(item.id, "app.js", "one", { "If-None-Match": "*" });
    expect(first.status).toBe(200);
    const one = await etagOf(first);
    expect((await putFile(item.id, "app.js", "two", { "If-None-Match": "*" })).status).toBe(409);
    // If-Match: only at that etag.
    expect((await putFile(item.id, "app.js", "two", { "If-Match": '"nope"' })).status).toBe(409);
    const second = await putFile(item.id, "app.js", "two", { "If-Match": `"${one}"` });
    expect(second.status).toBe(200);
    const two = await etagOf(second);
    expect((await call(url, { method: "DELETE", headers: { ...admin, "If-Match": `"${one}"` } })).status).toBe(409);
    expect((await putFile(item.id, "app.js", "x", { "If-Match": "*" })).status).toBe(400);
    expect((await call(url, { method: "DELETE", headers: { ...admin, "If-None-Match": "*" } })).status).toBe(400);
    expect((await call(url, { method: "DELETE", headers: { ...admin, "If-Match": `"${two}"` } })).status).toBe(200);
    expect((await putFile(item.id, "app.js", "three", { "If-Match": `"${two}"` })).status).toBe(409);
  });

  it("lets exactly one of two writers with the same precondition win, at R2 too", async () => {
    const { item } = await createItem();
    const key = filesKey(item.id, "app.js");
    const stub = env.ITEMS.get(env.ITEMS.idFromName(item.id));
    const caller: Caller = { grant: { kind: "user", uid: "usr_owner", admin: true, teams: {}, scope: "admin" }, by: { actor: "owner" } };
    const manifestEtag = async () => {
      const files = await stub.listFiles(caller);
      if (!files.ok) throw new Error("listFiles failed");
      return files.value.find((f) => f.path === "app.js")?.etag;
    };
    const one = ((await (await putFile(item.id, "app.js", "one")).json()) as { file: { etag: string } }).file.etag;

    // Two writers race over HTTP with the same If-Match: one lands, the other gets 409, and the
    // manifest names the bytes R2 holds.
    const racers = ["two", "TWO"].map((body) => putFile(item.id, "app.js", body, { "If-Match": `"${one}"` }));
    const [a, b] = await Promise.all(racers);
    expect([a!.status, b!.status].sort()).toEqual([200, 409]);
    const winner = a!.status === 200 ? "two" : "TWO";
    const loser = a!.status === 200 ? b! : a!;
    expect(((await loser.json()) as { error: { code: string } }).error.code).toBe("conflict");
    const obj = await env.FILES.get(key);
    expect(await obj!.text()).toBe(winner);
    expect(await manifestEtag()).toBe(obj!.etag);

    // Both passed the manifest check (as racers can): R2 alone refuses the stale one, writes
    // nothing, and the manifest is left as it was.
    const passes = { checkFileUpload: async () => ({ ok: true as const, value: { ok: true as const } }), putFile: (c: Caller, e: FileEntry) => stub.putFile(c, e), deleteFile: (c: Caller, p: string) => stub.deleteFile(c, p) };
    const write = (text: string, ifMatch: string | null) =>
      writeFile({ bucket: env.FILES, item: passes, id: item.id, path: "app.js", caller, bytes: new TextEncoder().encode(text), contentType: "text/javascript", ifMatch });
    const stale = await write("stale", one);
    expect(stale.ok ? "ok" : stale.error.code).toBe("conflict");
    const exists = await write("new", null);
    expect(exists.ok ? "ok" : exists.error.code).toBe("conflict");
    expect(await (await env.FILES.get(key))!.text()).toBe(winner);
    expect(await manifestEtag()).toBe(obj!.etag);
    // And the right etag still writes.
    expect((await write("three", obj!.etag)).ok).toBe(true);
    expect(await manifestEtag()).toBe((await env.FILES.head(key))!.etag);
  });
});

describe("API tokens", () => {
  it("are admin-only to manage; an ro token can't write", async () => {
    const created = await call("/api/tokens", { method: "POST", headers: admin, body: JSON.stringify({ name: "reader", scope: "ro" }) });
    expect(created.status).toBe(201);
    const { token, record } = (await created.json()) as { token: string; record: { id: string } };
    const ro = { Authorization: `Bearer ${token}` };
    const { item } = await createItem();

    expect((await call(`/api/items/${item.id}`, { headers: ro })).status).toBe(200);
    expect((await call("/api/items", { headers: ro })).status).toBe(200);
    for (const [method, path, body] of [
      ["POST", "/api/items", "{}"],
      ["PATCH", `/api/items/${item.id}`, '{"title":"x"}'],
      ["PUT", `/api/items/${item.id}/data/a`, "1"],
      ["PUT", `/api/items/${item.id}/files/a.txt`, "x"],
      ["DELETE", `/api/items/${item.id}`, undefined],
      ["POST", "/api/tokens", '{"name":"x"}'],
    ] as const) {
      const r = await call(path, { method, headers: ro, ...(body ? { body } : {}) });
      expect([method, path, r.status]).toEqual([method, path, 403]);
    }
    // Any token lists its user's own tokens (PLAN-AUTH §4.1); only admin scope lists every one.
    expect((await call("/api/tokens", { headers: ro })).status).toBe(200);
    expect((await call("/api/tokens?all=1", { headers: ro })).status).toBe(403);

    const rw = await call("/api/tokens", { method: "POST", headers: admin, body: JSON.stringify({ name: "writer", scope: "rw" }) });
    const rwAuth = { Authorization: `Bearer ${((await rw.json()) as { token: string }).token}` };
    expect((await call("/api/tokens?all=1", { headers: rwAuth })).status).toBe(403);
    expect((await call("/api/tokens", { method: "POST", headers: rwAuth, body: JSON.stringify({ name: "esc", scope: "admin" }) })).status).toBe(403);
    expect((await call("/api/items", { method: "POST", headers: rwAuth, body: "{}" })).status).toBe(201);

    const list = (await (await call("/api/tokens", { headers: admin })).json()) as { tokens: { name: string }[] };
    expect(list.tokens.map((t) => t.name).sort()).toEqual(["reader", "writer"]);
    expect((await call(`/api/tokens/${record.id}`, { method: "DELETE", headers: admin })).status).toBe(200);
    expect((await call("/api/items", { headers: ro })).status).toBe(401);
  });

  it("rejects duplicate and reserved names", async () => {
    const mk = (name: string) => call("/api/tokens", { method: "POST", headers: admin, body: JSON.stringify({ name, scope: "rw" }) });
    expect((await mk("dup")).status).toBe(201);
    expect((await mk("dup")).status).toBe(409);
    expect((await mk("bootstrap")).status).toBe(409);
    expect((await mk("bad name")).status).toBe(400);
  });
});

describe("IndexDO", () => {
  const row = (id: string, metaVersion: number, over: Partial<IndexRow> = {}): IndexRow => ({
    id,
    slug: null,
    title: `t${metaVersion}`,
    excerpt: "",
    tags: [],
    linkAccess: "none",
    ownerId: "usr_owner",
    teamId: null,
    teamAccess: "none",
    orgAccess: "none",
    pinned: false,
    expiresAt: null,
    hasIndexHtml: false,
    fileCount: 0,
    totalBytes: 0,
    createdBy: "owner",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    metaVersion,
    ...over,
  });

  it("ignores stale and tombstoned upserts", async () => {
    const ix = index();
    const A = uid("A");
    expect(await ix.upsert(row(A, 2))).toEqual({ applied: true });
    expect(await ix.upsert(row(A, 2, { title: "same" }))).toEqual({ applied: false });
    expect(await ix.upsert(row(A, 1, { title: "older" }))).toEqual({ applied: false });
    expect(await ix.upsert(row(A, 3, { title: "newer" }))).toEqual({ applied: true });
    const own = async () => (await ix.list({}, ADMIN)).items.filter((r) => r.id === A);
    expect((await own()).map((r) => r.title)).toEqual(["newer"]);

    await ix.tombstone(A, "2026-01-02T00:00:00.000Z");
    expect(await ix.isTombstoned(A)).toBe(true);
    expect(await ix.upsert(row(A, 99))).toEqual({ applied: false });
    expect(await own()).toEqual([]);
  });

  it("lists newest first with a cursor, and filters", async () => {
    const ix = index();
    const run = uid("run").toLowerCase();
    const id = (i: number) => `${run}-I${i}`;
    for (let i = 1; i <= 5; i++) {
      await ix.upsert(
        row(id(i), 1, {
          title: i === 3 ? "Grocery 50% list" : `item ${i}`,
          tags: [run, i % 2 ? `odd-${run}` : `even-${run}`],
          pinned: i === 4,
          linkAccess: i === 5 ? "write" : "none",
          updatedAt: `2026-01-0${i}T00:00:00.000Z`,
        }),
      );
    }
    const ids = (p: { items: IndexRow[] }) => p.items.map((r) => r.id);
    const p1 = await ix.list({ tag: run, limit: 2 }, ADMIN);
    expect(ids(p1)).toEqual([id(5), id(4)]);
    const p2 = await ix.list({ tag: run, limit: 2, cursor: p1.cursor! }, ADMIN);
    expect(ids(p2)).toEqual([id(3), id(2)]);
    const p3 = await ix.list({ tag: run, limit: 2, cursor: p2.cursor! }, ADMIN);
    expect(ids(p3)).toEqual([id(1)]);
    expect(p3.cursor).toBeNull();

    expect(ids(await ix.list({ tag: `odd-${run}` }, ADMIN))).toEqual([id(5), id(3), id(1)]);
    expect(ids(await ix.list({ tag: run, pinned: true }, ADMIN))).toEqual([id(4)]);
    expect(ids(await ix.list({ tag: run, linkAccess: "write" }, ADMIN))).toEqual([id(5)]);
    expect(ids(await ix.list({ tag: run, q: "50%" }, ADMIN))).toEqual([id(3)]);
    expect(ids(await ix.list({ tag: run, q: "%" }, ADMIN))).toEqual([id(3)]);
    expect(ids(await ix.list({ q: `EVEN-${run}`.toUpperCase() }, ADMIN))).toEqual([id(4), id(2)]);
  });

  it("stores the excerpt, searches it, and takes rows queued before it existed", async () => {
    const ix = index();
    const [A, B] = [uid("A"), uid("B")];
    const word = uid("zebra").toLowerCase();
    await ix.upsert(row(A, 1, { excerpt: `# Notes\n\nAbout the ${word} crossing.` }));
    const { excerpt: _, ...old } = row(B, 1);
    await ix.upsert(old as IndexRow);
    const own = (await ix.list({}, ADMIN)).items.filter((r) => r.id === A || r.id === B);
    expect(Object.fromEntries(own.map((r) => [r.id, r.excerpt]))).toEqual({ [A]: `# Notes\n\nAbout the ${word} crossing.`, [B]: "" });
    expect((await ix.list({ q: word.toUpperCase() }, ADMIN)).items.map((r) => r.id)).toEqual([A]);
  });

  it("adds the excerpt column to an existing database", async () => {
    const stub = env.INDEX.get(env.INDEX.idFromName(uid("old-index")));
    await runInDurableObject(stub, (_instance: IndexDO, state) => {
      // The table as it was before excerpts, with a row in it.
      state.storage.sql.exec("ALTER TABLE items DROP COLUMN excerpt");
      state.storage.sql.exec(
        `INSERT INTO items(id, slug, title, tags_json, link_access, pinned, expires_at, has_index_html, file_count,
           total_bytes, created_by, created_at, updated_at, meta_version)
         VALUES ('old', NULL, 'Old', '[]', 'none', 0, NULL, 0, 0, 0, 'owner', 't', 't', 1)`,
      );
    });
    await runInDurableObject(stub, async (_instance: IndexDO, state) => {
      const fresh = new IndexDO(state, env); // what the next wake runs
      expect((await fresh.list({}, ADMIN)).items).toMatchObject([{ id: "old", excerpt: "" }]);
      new IndexDO(state, env); // and again: a no-op
      expect(await fresh.upsert(row("old", 2, { excerpt: "new" }))).toEqual({ applied: true });
      expect((await fresh.list({}, ADMIN)).items).toMatchObject([{ id: "old", excerpt: "new" }]);
    });
  });

  it("claims and releases slugs", async () => {
    const ix = index();
    const [A, B, C] = [uid("A"), uid("B"), uid("C")];
    const notes = uid("notes").toLowerCase();
    expect(await ix.claimSlug(notes, A)).toEqual({ ok: true, value: { slug: notes } });
    expect(await ix.claimSlug(notes, A)).toEqual({ ok: true, value: { slug: notes } });
    expect((await ix.claimSlug(notes, B)).ok).toBe(false);
    expect(await ix.resolveSlug(notes)).toBe(A);
    await ix.releaseSlug(notes, B);
    expect(await ix.resolveSlug(notes)).toBe(A);
    await ix.releaseSlug(notes, A);
    expect(await ix.resolveSlug(notes)).toBeNull();
    expect((await ix.claimSlug(notes, B)).ok).toBe(true);
    await ix.tombstone(B, "2026-01-01T00:00:00.000Z");
    expect(await ix.resolveSlug(notes)).toBeNull();
    expect((await ix.claimSlug(notes, C)).ok).toBe(true);
    expect((await ix.claimSlug("Not A Slug", C)).ok).toBe(false);
  });
});

describe("items over the API", () => {
  it("resolves slugs through IndexDO", async () => {
    const { item } = await createItem({ slug: "my-notes" });
    const r = await call("/api/items/my-notes", { headers: admin });
    expect(r.status).toBe(200);
    expect(((await r.json()) as { item: { id: string } }).item.id).toBe(item.id);
    const dup = await call("/api/items", { method: "POST", headers: admin, body: JSON.stringify({ slug: "my-notes" }) });
    expect(dup.status).toBe(409);
    expect((await call("/api/items/no-such-slug", { headers: admin })).status).toBe(404);
  });

  it("DELETE returns 202, and the item is gone", async () => {
    const { item } = await createItem();
    const r = await call(`/api/items/${item.id}`, { method: "DELETE", headers: admin });
    expect(r.status).toBe(202);
    expect((await call(`/api/items/${item.id}`, { headers: admin })).status).toBe(410);
  });

  it("open mints a capability that lasts an hour by default", async () => {
    const { item } = await createItem();
    const r = await call(`/api/items/${item.id}/open`, { method: "POST", headers: admin, body: "{}" });
    const body = (await r.json()) as { url: string; expiresAt: string; role: string };
    expect(body.role).toBe("write");
    const ms = Date.parse(body.expiresAt) - Date.now();
    expect(ms).toBeGreaterThan(59 * 60_000);
    expect(ms).toBeLessThanOrEqual(60 * 60_000);
    expect(body.url).toMatch(/^https:\/\/gunk\.test\/c\/[^/]+\/$/);
  });

  it("proxies data and text to ItemDO with private caching", async () => {
    const { item } = await createItem({ body: "hello", data: { a: 1 } });
    const d = await call(`/api/items/${item.id}/data/a`, { headers: admin });
    expect(d.status).toBe(200);
    expect(await d.json()).toBe(1);
    expect(d.headers.get("Cache-Control")).toBe("private, no-store");
    const t = await call(`/api/items/${item.id}/text`, { headers: admin });
    expect(await t.text()).toBe("hello");
  });
});

describe("misc", () => {
  it("serves the SDK and guards /mcp with a bearer token", async () => {
    const sdk = await call("/_sdk.js");
    expect(sdk.status).toBe(200);
    expect(sdk.headers.get("Content-Type")).toContain("javascript");
    expect((await call("/mcp", { method: "POST" })).status).toBe(401);
  });

  it("serves the UI kit's stylesheet and guide, with ETag revalidation", async () => {
    for (const [path, type, needle] of [
      ["/_kit.css", "text/css", ".toolbar"],
      ["/_kit.md", "text/markdown", '<link rel="stylesheet" href="/_kit.css">'],
    ] as const) {
      const r = await call(path);
      expect(r.status).toBe(200);
      expect(r.headers.get("Content-Type")).toBe(`${type}; charset=utf-8`);
      expect(r.headers.get("Cache-Control")).toContain("public, max-age=86400");
      expect(await r.text()).toContain(needle);
      const again = await call(path, { headers: { "If-None-Match": r.headers.get("ETag")! } });
      expect(again.status).toBe(304);
      await again.body?.cancel();
    }
  });

  it("serves the UI with the trusted CSP", async () => {
    const r = await call("/_/");
    expect(r.status).toBe(200);
    expect(r.headers.get("Content-Security-Policy")).toContain("default-src 'self'");
    await r.body?.cancel();
  });
});
