// POST /api/items/:item/fork (fork.ts): what a fork copies and records, who
// owns it, who may fork, and that a failed fork leaves nothing behind.

import { env } from "cloudflare:test";
import { filesPrefix, type FileEntry, LIMITS, type OwnerItemMeta, type ShareResponse } from "@gunk/shared";
import { describe, expect, it } from "vitest";
import { admin, body, call, createItem, newTeam, newUser, post, unique } from "./testing/http";

type Snapshot = { item: OwnerItemMeta; files: FileEntry[]; body: string; data: unknown };

const fork = (id: string, who: Record<string, string>, json: Record<string, unknown> = {}) => post(`/api/items/${id}/fork`, json, who);
const get = async (id: string, who: Record<string, string> = admin) => body<Snapshot>(await call(`/api/items/${id}`, { headers: who }));
const putFile = async (id: string, path: string, content: string, who: Record<string, string> = admin) =>
  body(await call(`/api/items/${id}/files/${path}`, { method: "PUT", headers: who, body: content }));
const tokenOf = async (cookie: Record<string, string>, scope: "rw" | "ro", extra: Record<string, unknown> = {}) => ({
  Authorization: `Bearer ${(await body<{ token: string }>(await post("/api/tokens", { name: unique(scope), scope, ...extra }, cookie), 201)).token}`,
});
const r2Text = async (id: string, path: string) => (await env.FILES.get(`${filesPrefix(id)}${path}`))?.text();

async function allKeys(): Promise<string[]> {
  const keys: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await env.FILES.list({ prefix: "items/", ...(cursor ? { cursor } : {}) });
    keys.push(...page.objects.map((o) => o.key));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return keys.sort();
}

describe("a fork", () => {
  it("copies the body, data, files, icon and tags, records where it came from, and starts private", async () => {
    const src = await createItem(admin, {
      title: "Board",
      body: "# Board\n\nhello",
      data: { todos: { a: { done: false } } },
      tags: ["app", "kanban"],
      linkAccess: "write",
      orgAccess: "read",
      pinned: true,
    });
    await body(await call(`/api/items/${src.id}`, { method: "PATCH", headers: admin, body: JSON.stringify({ icon: { kind: "emoji", value: "🧪" } }) }));
    await putFile(src.id, "index.html", "<h1>app</h1>");
    await putFile(src.id, "img/empty.txt", "");

    const r = await body<ShareResponse>(await fork(src.id, admin), 201);
    const f = r.item;
    expect(f.id).not.toBe(src.id);
    expect(f).toMatchObject({
      title: "Board (fork)",
      forkedFrom: src.id,
      tags: ["app", "kanban"],
      icon: { kind: "emoji", value: "🧪" },
      linkAccess: "none",
      orgAccess: "none",
      teamId: null,
      pinned: false,
      slug: null,
      hasIndexHtml: true,
      fileCount: 2,
      totalBytes: 12,
    });
    expect([r.viewUrl, r.editUrl]).toEqual([null, null]);

    const copy = await get(f.id);
    expect(copy.body).toBe("# Board\n\nhello");
    expect(copy.data).toEqual({ todos: { a: { done: false } } });
    expect(copy.files.map((x) => [x.path, x.size, x.contentType])).toEqual([
      ["img/empty.txt", 0, "text/plain; charset=utf-8"],
      ["index.html", 12, "text/html; charset=utf-8"],
    ]);
    expect(await r2Text(f.id, "index.html")).toBe("<h1>app</h1>");
    expect(await r2Text(f.id, "img/empty.txt")).toBe("");

    // They change apart.
    await body(await call(`/api/items/${f.id}/data/todos/a/done`, { method: "PUT", headers: admin, body: "true" }));
    await putFile(f.id, "index.html", "<h1>mine</h1>");
    expect((await get(src.id)).data).toEqual({ todos: { a: { done: false } } });
    expect(await r2Text(src.id, "index.html")).toBe("<h1>app</h1>");
    // The original doesn't record forks of itself.
    expect((await get(src.id)).item.forkedFrom).toBeUndefined();
  });

  it("takes the fields of a new item: title, link access, ttl", async () => {
    const src = await createItem(admin, { title: "Notes" });
    const r = await body<ShareResponse>(await fork(src.id, admin, { title: "My notes", linkAccess: "read", ttl: "1d" }), 201);
    expect(r.item).toMatchObject({ title: "My notes", linkAccess: "read", pinned: false });
    expect(r.item.expiresAt).not.toBeNull();
    expect(r.viewUrl).toContain("/s/");
    expect(r.editUrl).toBeNull();
    // A fork of a fork isn't "(fork) (fork)".
    expect((await body<ShareResponse>(await fork(r.item.id, admin), 201)).item.title).toBe("My notes (fork)");
    // The suffix fits within the title limit.
    const long = await createItem(admin, { title: "x".repeat(LIMITS.titleMaxLength) });
    const title = (await body<ShareResponse>(await fork(long.id, admin), 201)).item.title;
    expect(title).toHaveLength(LIMITS.titleMaxLength);
    expect(title.endsWith(" (fork)")).toBe(true);
  });
});

describe("who may fork", () => {
  it("anyone who can read it; the fork is theirs to edit, the original stays read-only to them", async () => {
    const owner = await newUser();
    const reader = await newUser();
    const src = await createItem(owner.cookie, { title: "Shared", body: "text", orgAccess: "read" });
    expect((await call(`/api/items/${src.id}/text`, { method: "PUT", headers: { ...reader.cookie, "If-Match": '"t0"' }, body: "x" })).status).toBe(403);

    const f = (await body<ShareResponse>(await fork(src.id, reader.cookie), 201)).item;
    expect(f).toMatchObject({ ownerId: reader.user.id, orgAccess: "none", forkedFrom: src.id });
    expect((await call(`/api/items/${f.id}/text`, { method: "PUT", headers: { ...reader.cookie, "If-Match": '"t0"' }, body: "mine" })).status).toBe(200);
    // The original's owner can't see the private fork.
    expect((await call(`/api/items/${f.id}`, { headers: owner.cookie })).status).toBe(404);
  });

  it("not someone who can't read it, nor a read-only token", async () => {
    const owner = await newUser();
    const stranger = await newUser();
    const src = await createItem(owner.cookie, { title: "Private" });
    await putFile(src.id, "a.txt", "secret", owner.cookie);
    const before = await allKeys();
    expect((await fork(src.id, stranger.cookie)).status).toBe(404);
    expect((await fork(src.id, await tokenOf(owner.cookie, "ro"))).status).toBe(403);
    expect(await allKeys()).toEqual(before);
    const mine = await body<{ items: { id: string }[] }>(await call("/api/items?scope=mine", { headers: stranger.cookie }));
    expect(mine.items).toEqual([]);
  });

  it("a team token: the fork is its team's", async () => {
    const team = await newTeam();
    const lead = await newUser({ team: team.slug, teamRole: "owner" });
    const bot = await tokenOf(lead.cookie, "rw", { team: team.slug });
    const src = await createItem(lead.cookie, { title: "Team doc", team: team.slug, teamAccess: "read" });
    const f = (await body<ShareResponse>(await fork(src.id, bot), 201)).item;
    expect(f).toMatchObject({ ownerId: null, teamId: team.id, teamAccess: "write", orgAccess: "none" });
  });

  it("into a team the forker belongs to", async () => {
    const team = await newTeam();
    const member = await newUser({ team: team.slug });
    const src = await createItem(admin, { title: "Org doc", orgAccess: "read" });
    const f = (await body<ShareResponse>(await fork(src.id, member.cookie, { team: team.slug }), 201)).item;
    expect(f).toMatchObject({ ownerId: member.user.id, teamId: team.id, teamAccess: "write" });
    expect((await fork(src.id, member.cookie, { team: (await newTeam()).slug })).status).toBe(403);
  });
});

describe("a failed fork", () => {
  it("leaves no item and no copied files", async () => {
    const taken = unique("taken");
    await createItem(admin, { title: "Has the slug", slug: taken });
    const src = await createItem(admin, { title: "Src" });
    await putFile(src.id, "a.txt", "one");
    await putFile(src.id, "b.txt", "two");
    const before = await allKeys();
    const listed = (await body<{ items: unknown[] }>(await call("/api/items?scope=all&limit=200", { headers: admin }))).items.length;

    const r = await fork(src.id, admin, { slug: taken });
    expect(r.status).toBe(409);
    expect(await allKeys()).toEqual(before);
    expect((await body<{ items: unknown[] }>(await call("/api/items?scope=all&limit=200", { headers: admin }))).items.length).toBe(listed);
  });
});
