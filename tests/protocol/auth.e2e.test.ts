// Users & teams over the wire (PLAN-AUTH §7 Wave 1, Lane C): invites,
// registration and login, GitHub OAuth against the fake GitHub, the access
// matrix U1–U7, listing scopes, capability fencing, session revocation, the
// device flow (raw and through the CLI), and the last-admin / last-owner guards.
//
// Gated on the server: until the users & teams routes land, GET
// /api/auth/providers answers 501 and every test here is skipped (with a note
// on stderr). GUNK_E2E_AUTH=1 turns that skip into a failure, for runs that
// must exercise them. The GitHub tests also need the fake GitHub that run.ts
// starts (GUNK_E2E_GITHUB) and a server with GitHub configured.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Api, until, wsUrl } from "../lib/api";
import {
  authProviders,
  clientIpHeaders,
  githubFlow,
  invitePerson,
  inviteCode,
  login,
  loginResponse,
  type Person,
  rand,
  register,
  registerResponse,
  sameOrigin,
  Session,
  teamOf,
} from "../lib/auth";
import { fakeGithubClient } from "../lib/fake-github";
import { SECRETS, type Server, useServer } from "../lib/server";
import { closedWithin, JsonSocket } from "../lib/sockets";

const server: Server = await useServer();
const base = server.base;
const providers = await authProviders(base);
const LANDED = providers.status === 200;
const GITHUB_URL = process.env.GUNK_E2E_GITHUB;
const GITHUB = LANDED && !!GITHUB_URL && providers.body?.github === true;

if (!LANDED) {
  console.warn(
    `auth.e2e: SKIPPED: GET /api/auth/providers -> ${providers.status}; users & teams aren't on this server yet (PLAN-AUTH Wave 1 Lane A).` +
      " Set GUNK_E2E_AUTH=1 to fail instead.",
  );
} else if (!GITHUB) {
  console.warn(`auth.e2e: GitHub tests SKIPPED: ${GITHUB_URL ? "the server reports github: false" : "no fake GitHub (run through run.ts)"}.`);
}

afterAll(async () => {
  await server.stop();
});

test.skipIf(process.env.GUNK_E2E_AUTH !== "1")("users & teams are live on this server (GUNK_E2E_AUTH=1)", () => {
  expect(providers.status).toBe(200);
});

const admin = new Api(base); // the bootstrap token: usr_owner, admin (A7)
const R = rand();
let design: { id: string; slug: string; name: string };
let alice: Person; // design: owner
let bob: Person; //   design: member
let carol: Person; // no team

// ---------------------------------------------------------------------------
// Helpers

/** Status of a request, body discarded. */
async function status(api: Api | Session, method: string, path: string, body?: unknown): Promise<number> {
  const res = await api.fetch(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  await res.arrayBuffer();
  return res.status;
}

/** The error code of a failed request. */
async function errorCode(api: Api | Session, method: string, path: string, body?: unknown): Promise<{ status: number; code: string | null; reason: unknown }> {
  const res = await api.fetch(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const j = (await res.json().catch(() => null)) as { error?: { code: string; details?: { reason?: unknown } } } | null;
  return { status: res.status, code: j?.error?.code ?? null, reason: j?.error?.details?.reason };
}

const item = (id: string) => `/api/items/${id}`;

/** Runs the CLI from source as `token`, with its config in `work`. */
function cliAs(work: string, token: string): (args: string[]) => Promise<{ out: string; err: string; code: number }> {
  const cli = join(import.meta.dir, "../../packages/cli/src/main.ts");
  const env = { ...process.env, GUNK_CONFIG: join(work, "config.json"), GUNK_NO_UPDATE_NOTICE: "1", GUNK_URL: base, GUNK_TOKEN: token };
  return async (args) => {
    const p = Bun.spawn(["bun", cli, ...args], { env, stdout: "pipe", stderr: "pipe" });
    const timer = setTimeout(() => p.kill(9), 30_000);
    const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
    clearTimeout(timer);
    return { out, err, code };
  };
}
const writeData = (api: Api, id: string) => status(api, "PUT", `${item(id)}/data/n`, 1);

async function create(api: Api, input: Record<string, unknown>): Promise<any> {
  // any: the created item's meta is probed field by field
  return (await api.create({ title: `auth ${R}`, ...input })).item;
}

async function list(api: Api, query: Record<string, string> = {}): Promise<any[]> {
  // any: rows are probed field by field
  const q = new URLSearchParams({ limit: "200", ...query });
  return (await api.json<{ items: any[] }>("GET", `/api/items?${q}`)).items;
}

beforeAll(async () => {
  if (!LANDED) return;
  design = teamOf(await admin.json("POST", "/api/teams", { slug: `design-${R}`, name: "Design" }));
  alice = await invitePerson(admin, { name: "Alice", teamId: design.id, teamRole: "owner" });
  bob = await invitePerson(admin, { name: "Bob", teamId: design.id, teamRole: "member" });
  carol = await invitePerson(admin, { name: "Carol" });
}, 120_000);

// ---------------------------------------------------------------------------

test.skipIf(!LANDED)("links bound live reads and page directions independently", async () => {
  const targets: string[] = [];
  for (let i = 0; i < 11; i++) targets.push((await create(alice.api, {})).id);
  targets.sort();
  const root = await create(alice.api, { body: targets.map(id => `[x](gunk:${id})`).join(" ") });
  const sources: string[] = [];
  for (let i = 0; i < 2; i++) sources.push((await create(alice.api, { body: `[x](gunk:${root.id})` })).id);
  sources.sort();
  const url = `${item(root.id)}/links`;
  const get = (q = "") => alice.api.json<import("@gunk/shared").ItemLinks>("GET", url + q);
  expect((await get()).outgoing.map(x => x.id)).toEqual(targets.slice(0, 10));
  expect((await get("?limit=20")).outgoing).toHaveLength(11);
  const first = await get("?limit=1");
  expect(first.outgoing.map(x => x.id)).toEqual(targets.slice(0, 1));
  expect(first.backlinks.map(x => x.id)).toEqual(sources.slice(0, 1));
  const forwards = await get(`?outgoingCursor=${first.outgoingCursor}`);
  expect(forwards.outgoing.map(x => x.id)).toEqual(targets.slice(1));
  expect(forwards.backlinks).toEqual([]);
  expect(forwards.outgoingCursor).toBeUndefined();
  const backwards = await get(`?backlinksCursor=${first.backlinksCursor}`);
  expect(backwards.outgoing).toEqual([]);
  expect(backwards.backlinks.map(x => x.id)).toEqual(sources.slice(1));
  for (const invalid of ["limit=", "limit=0", "limit=1.5", "limit=21", "outgoingCursor=bad", `backlinksCursor=${first.outgoingCursor}`]) {
    expect(await status(alice.api, "GET", `${url}?${invalid}`)).toBe(400);
  }
}, 15000);

test.skipIf(!LANDED)("links respect both endpoints and converge after removal, restore and deletion", async () => {
  const target = await create(alice.api, { title: "private destination", linkAccess: "read", body: "excerpt" });
  const body = `See [here](gunk:${target.id}) ![again](gunk:${target.id}#app)`;
  const source = await create(alice.api, { body, orgAccess: "read" });
  const hidden = await create(alice.api, { body });
  const links = (api: Api, id: string) => api.json<import("@gunk/shared").ItemLinks>("GET", `${item(id)}/links`);
  expect(await links(bob.api, source.id)).toEqual({ outgoing: [], backlinks: [] });
  expect(await status(bob.api, "GET", `${item(target.id)}/links`)).toBe(404);
  await alice.api.json("POST", `${item(target.id)}/share`, { orgAccess: "read" });
  expect((await links(bob.api, source.id)).outgoing).toMatchObject([{ id: target.id, title: target.title, excerpt: "excerpt" }]);
  expect((await links(bob.api, target.id)).backlinks.map(x => x.id)).toEqual([source.id]);
  expect((await links(alice.api, target.id)).backlinks.map(x => x.id)).toContain(hidden.id);
  const path = `${item(source.id)}/text`;
  const etag = (await alice.api.fetch(path)).headers.get("etag")!;
  expect((await alice.api.fetch(path, { method: "PUT", body: "removed", headers: { "If-Match": etag, "Content-Type": "text/markdown" } })).ok).toBe(true);
  await until(async () => !(await links(bob.api, target.id)).backlinks.length, 12000);
  expect((await links(bob.api, source.id)).outgoing).toEqual([]);
  const history = await alice.api.json<{ id: string }[]>("GET", `${item(source.id)}/history`);
  await alice.api.json("POST", `${item(source.id)}/restore`, { historyId: history[0]!.id });
  await until(async () => (await links(bob.api, target.id)).backlinks.length === 1, 12000);
  await alice.api.json("POST", `${item(target.id)}/share`, { orgAccess: "none" });
  expect((await links(bob.api, source.id)).outgoing).toEqual([]);
  await alice.api.json("DELETE", item(target.id));
  expect((await links(alice.api, source.id)).outgoing).toEqual([]);
}, 35000);

describe.skipIf(!LANDED)("invite, register, log in", () => {
  test("an invite previews, locks its email, works once, and adds the team", async () => {
    const email = `dave-${R}@e2e.test`;
    const inv = await admin.json<{ url: string; invite: { id: string } }>("POST", "/api/invites", { email, teamId: design.id, teamRole: "member" });
    expect(inv.url).toStartWith(`${base}/_/invite#`);
    const code = inviteCode(inv.url);

    const preview = await fetch(`${base}/api/auth/invite`, {
      method: "POST",
      headers: { ...sameOrigin(base), "Content-Type": "application/json" },
      body: JSON.stringify({ invite: code }),
    });
    expect(preview.status).toBe(200);
    expect(await preview.json()).toMatchObject({ email, kind: "join", teamName: "Design" });

    const wrong = await registerResponse(base, { invite: code, name: "Dave", email: `other-${R}@e2e.test`, password: "long-enough-pw" });
    expect(wrong.status).toBe(409);
    const dave = await register(base, { invite: code, name: "Dave", email, password: "long-enough-pw" });
    const me = await dave.whoami();
    expect(me).toMatchObject({ authenticated: true, user: { email, name: "Dave", role: "member" } });
    expect(JSON.stringify(me.teams)).toContain(design.id);

    const again = await registerResponse(base, { invite: code, name: "Dave 2", email: `dave2-${R}@e2e.test`, password: "long-enough-pw" });
    expect([404, 409, 410]).toContain(again.status);
    // The list shows open invites only; a used one can't be revoked either.
    const open = (await admin.json<{ invites: { id: string }[] }>("GET", "/api/invites")).invites.map((i) => i.id);
    expect(open).not.toContain(inv.invite.id);
    expect([409, 410]).toContain(await status(admin, "DELETE", `/api/invites/${inv.invite.id}`));
  });

  test("short passwords are refused", async () => {
    const inv = await admin.json<{ url: string }>("POST", "/api/invites", {});
    const r = await registerResponse(base, { invite: inviteCode(inv.url), name: "Shorty", email: `short-${R}@e2e.test`, password: "short" });
    expect(r.status).toBe(400);
  });

  test("email + password login, case-insensitive email; wrong password is 401", async () => {
    const s = await login(base, alice.email.toUpperCase(), alice.password);
    expect((await s.whoami()).user.id).toBe(alice.id);
    expect((await loginResponse(base, alice.email, "not-the-password")).status).toBe(401);
    expect((await loginResponse(base, `nobody-${R}@e2e.test`, "not-the-password")).status).toBe(401);
  });

  test("the owner password still logs in as usr_owner, through both routes", async () => {
    const res = await loginResponse(base, undefined, SECRETS.OWNER_PASSWORD);
    expect(res.status).toBe(200);
    const legacy = await fetch(`${base}/api/session`, {
      method: "POST",
      headers: { ...sameOrigin(base), ...clientIpHeaders(), "Content-Type": "application/json" },
      body: JSON.stringify({ password: SECRETS.OWNER_PASSWORD }),
    });
    expect(legacy.status).toBe(200);
    const cookie = legacy.headers.getSetCookie().find((c) => c.startsWith("gunk_session="))!.split(";")[0]!;
    const me = await new Session(base, cookie).whoami();
    expect(me).toMatchObject({ authenticated: true, admin: true, user: { id: "usr_owner" } });
  });

  test("who may invite: admins anyone; team owners members of their team; members nobody", async () => {
    expect(await status(bob.api, "POST", "/api/invites", {})).toBe(403);
    expect(await status(alice.api, "POST", "/api/invites", { teamId: design.id, teamRole: "member" })).toBeLessThan(300);
    expect(await status(alice.api, "POST", "/api/invites", { role: "admin", teamId: design.id })).toBe(403);
    expect(await status(alice.api, "POST", "/api/invites", {})).toBe(403);
  });

  test("the bootstrap token is usr_owner, an admin", async () => {
    expect(await admin.json("GET", "/api/session")).toMatchObject({ authenticated: true, admin: true, user: { id: "usr_owner" } });
  });
});

describe.skipIf(!LANDED)("the access matrix over HTTP (U1–U7)", () => {
  let alicePrivate: any;
  let teamRead: any;
  let teamWrite: any;
  let bobPersonalInTeam: any;
  let bobTeamRead: any;
  let orgRead: any;
  let orgWrite: any;

  beforeAll(async () => {
    if (!LANDED) return;
    alicePrivate = await create(alice.api, { title: `alice private ${R}` });
    teamRead = await create(alice.api, { title: `team read ${R}`, teamId: design.id, teamAccess: "read" });
    teamWrite = await create(alice.api, { title: `team write ${R}`, teamId: design.id, teamAccess: "write" });
    bobPersonalInTeam = await create(bob.api, { title: `bob personal ${R}`, teamId: design.id, teamAccess: "none" });
    bobTeamRead = await create(bob.api, { title: `bob team read ${R}`, teamId: design.id, teamAccess: "read" });
    orgRead = await create(carol.api, { title: `org read ${R}`, orgAccess: "read" });
    orgWrite = await create(carol.api, { title: `org write ${R}`, orgAccess: "write" });
  });

  test("created items carry their owner and access", () => {
    expect(alicePrivate).toMatchObject({ ownerId: alice.id, teamId: null, teamAccess: "none", orgAccess: "none", linkAccess: "none" });
    expect(teamRead).toMatchObject({ ownerId: alice.id, teamId: design.id, teamAccess: "read" });
    expect(orgRead).toMatchObject({ ownerId: carol.id, orgAccess: "read" });
  });

  test("a --team item defaults to team write", async () => {
    expect(await create(alice.api, { teamId: design.id })).toMatchObject({ teamId: design.id, teamAccess: "write" });
  });

  test("private: only the owner and admins; everyone else gets 404, like a missing item", async () => {
    expect(await status(alice.api, "GET", item(alicePrivate.id))).toBe(200);
    expect(await errorCode(bob.api, "GET", item(alicePrivate.id))).toMatchObject({ status: 404, code: "not_found" });
    expect(await errorCode(carol.api, "GET", item(alicePrivate.id))).toMatchObject({ status: 404, code: "not_found" });
    // Not even writes or shares tell it apart from nothing.
    expect(await status(bob.api, "POST", `${item(alicePrivate.id)}/share`, { orgAccess: "read" })).toBe(404);
    expect(await status(bob.api, "DELETE", item(alicePrivate.id))).toBe(404);
    expect(await status(bob.api, "POST", `${item(alicePrivate.id)}/open`, { role: "read" })).toBe(404);
  });

  test("U1: admins reach every item as owner", async () => {
    const snap = await admin.json("GET", `${item(alicePrivate.id)}?body=0&data=0`);
    expect(snap.access).toMatchObject({ role: "owner", write: true, member: true });
  });

  test("U1 needs admin scope: an admin's rw and ro tokens are plain members", async () => {
    // usr_owner (an admin) mints its own tokens with the bootstrap token: no sign-up, so the login limiter is spared.
    const token = async (scope: "rw" | "ro" | "admin") =>
      new Api(base, (await admin.json<{ token: string }>("POST", "/api/tokens", { name: `u1-${scope}-${rand()}`, scope })).token);
    for (const scope of ["rw", "ro"] as const) {
      const t = await token(scope);
      expect(await errorCode(t, "GET", item(alicePrivate.id))).toMatchObject({ status: 404, code: "not_found" });
      expect(await status(t, "GET", "/api/items?scope=all")).toBe(403);
    }
    expect(await status(await token("rw"), "DELETE", item(alicePrivate.id))).toBe(404);
    expect(await status(await token("admin"), "GET", item(alicePrivate.id))).toBe(200);
  });

  test("U5 team read: members view; can't write; outsiders 404", async () => {
    const snap = await bob.api.json("GET", `${item(teamRead.id)}?body=0&data=0`);
    expect(snap.access).toMatchObject({ role: "view", write: false });
    expect(await writeData(bob.api, teamRead.id)).toBe(403);
    expect(await status(carol.api, "GET", item(teamRead.id))).toBe(404);
  });

  test("U4 team write: members edit data, files and title, but don't share or delete", async () => {
    const snap = await bob.api.json("GET", `${item(teamWrite.id)}?body=0&data=0`);
    expect(snap.access).toMatchObject({ role: "edit", write: true, member: true });
    expect(await writeData(bob.api, teamWrite.id)).toBe(200);
    expect(await status(bob.api, "PUT", `${item(teamWrite.id)}/files/bob.txt`, "hi")).toBeLessThan(300);
    expect(await status(bob.api, "PATCH", item(teamWrite.id), { title: `team write ${R} (bob)` })).toBe(200);
    expect(await status(bob.api, "POST", `${item(teamWrite.id)}/share`, { orgAccess: "read" })).toBe(403);
    expect(await status(bob.api, "DELETE", item(teamWrite.id))).toBe(403);
    const after = await alice.api.json("GET", `${item(teamWrite.id)}?body=0&data=0`);
    expect(after.item.updatedBy).toMatchObject({ actor: `user:${bob.id}` });
  });

  test("U3: team owners manage the team's shared items, but not members' personal ones", async () => {
    const snap = await alice.api.json("GET", `${item(bobTeamRead.id)}?body=0&data=0`);
    expect(snap.access.role).toBe("owner");
    expect(await status(alice.api, "POST", `${item(bobTeamRead.id)}/share`, { teamAccess: "write" })).toBe(200);
    expect(await status(alice.api, "GET", item(bobPersonalInTeam.id))).toBe(404);
  });

  test("U6/U7 org access: every user reads or edits; nobody else shares", async () => {
    expect((await bob.api.json("GET", `${item(orgRead.id)}?body=0&data=0`)).access.role).toBe("view");
    expect(await writeData(bob.api, orgRead.id)).toBe(403);
    expect((await bob.api.json("GET", `${item(orgWrite.id)}?body=0&data=0`)).access.role).toBe("edit");
    expect(await writeData(alice.api, orgWrite.id)).toBe(200);
    expect(await status(alice.api, "POST", `${item(orgWrite.id)}/share`, { orgAccess: "none" })).toBe(403);
  });

  test("ro tokens read but never write", async () => {
    const ro = await alice.session.token("ro");
    expect(await status(ro, "GET", item(teamWrite.id))).toBe(200);
    expect(await writeData(ro, teamWrite.id)).toBe(403);
    expect(await status(ro, "POST", "/api/items", { title: "nope" })).toBe(403);
    expect((await ro.json("GET", `${item(alicePrivate.id)}?body=0&data=0`)).access).toMatchObject({ role: "owner", write: false });
  });

  test("tokens are capped by their user: members can't mint admin tokens", async () => {
    expect(await status(bob.session, "POST", "/api/tokens", { name: `x-${R}`, scope: "admin" })).toBe(403);
  });

  test("team service tokens: team-owned items, team-only reach, no capabilities", async () => {
    const svc = await alice.session.token("rw", { teamId: design.id });
    const made = await create(svc, { title: `bot ${R}` });
    expect(made).toMatchObject({ ownerId: null, teamId: design.id });
    expect(made.createdBy.actor).toStartWith("token:");
    // Its team's owners manage it; members get the team access.
    expect((await alice.api.json("GET", `${item(made.id)}?body=0&data=0`)).access.role).toBe("owner");
    expect(await status(bob.api, "GET", item(made.id))).toBe(200);
    expect(await status(carol.api, "GET", item(made.id))).toBe(404);
    // No org reach (U6/U7 need a uid), and no capabilities.
    expect(await status(svc, "GET", item(orgRead.id))).toBe(404);
    expect(await status(svc, "POST", `${item(made.id)}/open`, { role: "read" })).toBe(403);
    // Members can't make one.
    expect(await status(bob.session, "POST", "/api/tokens", { name: `svc-${R}`, scope: "rw", teamId: design.id })).toBe(403);
  });

  test("team service tokens: no unreachable items; archiving the team stops them", async () => {
    const t = teamOf(await admin.json("POST", "/api/teams", { slug: `bots-${R}`, name: "Bots" }));
    expect(await status(admin, "PUT", `/api/teams/${t.id}/members/${alice.id}`, { role: "owner" })).toBe(200);
    const svc = await alice.session.token("rw", { teamId: t.id });
    expect(await errorCode(svc, "POST", "/api/items", { title: "x", teamAccess: "none" })).toMatchObject({ status: 400, code: "bad_request" });
    expect(await create(svc, { teamAccess: "read" })).toMatchObject({ ownerId: null, teamId: t.id, teamAccess: "read" });
    expect(await status(alice.session, "PATCH", `/api/teams/${t.id}`, { archived: true })).toBe(200);
    // Within principalCacheMs (15 s) on every isolate; at once on the one that archived it.
    await until(async () => (await status(svc, "GET", "/api/items")) === 401, 20_000, "the team token to stop");
    expect(await status(svc, "POST", "/api/items", { title: "x" })).toBe(401);
  }, 30_000);

  test("`gunk push` and `gunk new --template` with a team token: done, without an owner link", async () => {
    const svc = await alice.session.token("rw", { teamId: design.id });
    const work = await mkdtemp(join(tmpdir(), "gunk-team-push-"));
    const gunk = cliAs(work, svc.token);
    try {
      await Bun.write(join(work, "site", "index.html"), "<!doctype html><title>bot</title>");
      const pushed = await gunk(["push", join(work, "site"), "--json"]);
      expect(pushed.code, pushed.err).toBe(0);
      const p = JSON.parse(pushed.out);
      expect(p).toMatchObject({ created: true, ownerUrl: null, item: { ownerId: null, teamId: design.id } });
      const human = await gunk(["push", join(work, "site"), "--id", p.id]);
      expect(human.code, human.err).toBe(0);
      expect(human.out).toContain(p.id);
      expect(human.out).not.toContain("open:");
      const made = await gunk(["new", "--template", "canvas", `bot canvas ${R}`, "--json"]);
      expect(made.code, made.err).toBe(0);
      expect(JSON.parse(made.out)).toMatchObject({ template: "canvas", ownerUrl: null, item: { teamId: design.id } });
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  }, 60_000);

  test("team service tokens share their team's items by link, and only those", async () => {
    const svc = await alice.session.token("rw", { teamId: design.id });
    const work = await mkdtemp(join(tmpdir(), "gunk-team-share-"));
    const gunk = cliAs(work, svc.token);
    try {
      await Bun.write(join(work, "site", "index.html"), "<!doctype html><title>bot</title>");
      // push --write: the links come back, so nothing says it isn't shared.
      const pushed = await gunk(["push", join(work, "site"), "--write", "--json"]);
      expect(pushed.code, pushed.err).toBe(0);
      const p = JSON.parse(pushed.out);
      expect(p.item).toMatchObject({ ownerId: null, teamId: design.id, linkAccess: "write" });
      expect(p.viewUrl).toStartWith(base);
      expect(p.editUrl).toStartWith(base);
      const page = await fetch(p.viewUrl);
      expect(page.status).toBe(200);
      await page.arrayBuffer();
      const human = await gunk(["push", join(work, "site"), "--id", p.id, "--read"]);
      expect(human.code, human.err).toBe(0);
      expect(human.out).toContain("view: ");
      expect(human.out).not.toContain("not shared");
      // gunk share, on an item it made private.
      const made = await gunk(["push", join(work, "site"), "--json"]);
      const id = JSON.parse(made.out).id;
      const shared = await gunk(["share", id, "--read"]);
      expect(shared.code, shared.err).toBe(0);
      expect(shared.out).toContain("view: ");
      // Links only: not the team's or the org's access, the owner, or delete.
      expect(await errorCode(svc, "POST", `${item(id)}/share`, { orgAccess: "read" })).toMatchObject({ status: 403, code: "forbidden" });
      expect(await errorCode(svc, "POST", `${item(id)}/share`, { teamAccess: "read" })).toMatchObject({ status: 403, code: "forbidden" });
      expect(await status(svc, "DELETE", item(id))).toBe(403);
      // A member's item shared with the team is the member's to share.
      expect(await errorCode(svc, "POST", `${item(teamWrite.id)}/share`, { linkAccess: "read" })).toMatchObject({ status: 403, code: "forbidden" });
      const theirs = await gunk(["share", teamWrite.id, "--read"]);
      expect(theirs.code).not.toBe(0);
      expect(theirs.err).toContain("team token");
      // Another team's token doesn't reach it; a read-only one can't change it.
      const t = teamOf(await admin.json("POST", "/api/teams", { slug: `other-${R}`, name: "Other" }));
      expect(await status(admin, "PUT", `/api/teams/${t.id}/members/${alice.id}`, { role: "owner" })).toBe(200);
      const otherSvc = await alice.session.token("rw", { teamId: t.id });
      expect(await status(otherSvc, "POST", `${item(id)}/share`, { linkAccess: "write" })).toBe(404);
      const ro = await alice.session.token("ro", { teamId: design.id });
      expect(await errorCode(ro, "POST", `${item(id)}/share`, { linkAccess: "write" })).toMatchObject({ status: 403, code: "read_only" });
      expect((await svc.json("GET", `${item(id)}?body=0&data=0`)).item.linkAccess).toBe("read");
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  }, 60_000);

  test("moving items: to a team the caller is in, to its team, to another user", async () => {
    const it = await create(carol.api, { title: `move ${R}` });
    // Carol isn't in design.
    expect(await status(carol.api, "POST", `${item(it.id)}/share`, { teamId: design.id })).toBe(403);
    const mine = await create(alice.api, { title: `move ${R}` });
    const toTeam = await alice.api.json("POST", `${item(mine.id)}/share`, { teamId: design.id, ownerId: null, teamAccess: "read" });
    expect(toTeam.item).toMatchObject({ ownerId: null, teamId: design.id, teamAccess: "read" });
    const other = await create(alice.api, { title: `give ${R}` });
    const given = await alice.api.json("POST", `${item(other.id)}/share`, { ownerId: bob.id });
    expect(given.item.ownerId).toBe(bob.id);
    expect(await status(alice.api, "GET", item(other.id))).toBe(404);
  });

  test("a team owner manages a member's team-shared item but can't take it over", async () => {
    const it = await create(bob.api, { title: `bob's ${R}`, teamId: design.id, teamAccess: "read" });
    expect(await status(alice.api, "POST", `${item(it.id)}/share`, { teamAccess: "write" })).toBe(200);
    expect(await errorCode(alice.api, "POST", `${item(it.id)}/share`, { ownerId: alice.id })).toMatchObject({ status: 403 });
    expect(await errorCode(alice.api, "POST", `${item(it.id)}/share`, { ownerId: null })).toMatchObject({ status: 403 });
    expect((await admin.json("POST", `${item(it.id)}/share`, { ownerId: alice.id })).item.ownerId).toBe(alice.id);
  });

  describe("listing", () => {
    test("default: everything visible, not admin-override items", async () => {
      const ids = await until(async () => {
        const rows = await list(bob.api);
        const ids = new Set(rows.map((r) => r.id));
        return ids.has(teamRead.id) && ids.has(orgRead.id) ? ids : null;
      }, 10_000, "bob's list to show the team and org items");
      expect(ids.has(teamWrite.id)).toBe(true);
      expect(ids.has(bobPersonalInTeam.id)).toBe(true);
      expect(ids.has(alicePrivate.id)).toBe(false);
      const adminIds = new Set((await list(admin)).map((r) => r.id));
      expect(adminIds.has(alicePrivate.id)).toBe(false);
      const all = new Set((await list(admin, { scope: "all" })).map((r) => r.id));
      expect(all.has(alicePrivate.id)).toBe(true);
    });

    test("scopes: mine, team, org; rows carry owner names and team slugs", async () => {
      const mine = await list(bob.api, { scope: "mine" });
      expect(mine.length).toBeGreaterThan(0);
      expect(mine.every((r) => r.ownerId === bob.id)).toBe(true);
      const team = await list(bob.api, { team: design.slug });
      expect(team.every((r) => r.teamId === design.id)).toBe(true);
      expect(team.map((r) => r.id)).toContain(teamRead.id);
      expect(team.map((r) => r.id)).not.toContain(orgRead.id);
      const row = team.find((r) => r.id === teamRead.id);
      expect(row).toMatchObject({ ownerName: "Alice", teamSlug: design.slug, teamAccess: "read" });
      const org = await list(bob.api, { scope: "org" });
      expect(org.every((r) => r.orgAccess !== "none")).toBe(true);
      expect(org.map((r) => r.id)).toContain(orgRead.id);
    });

    test("scope=all is for admins only", async () => {
      const res = await bob.api.fetch("/api/items?scope=all&limit=200");
      if (res.status === 200) expect(((await res.json()) as { items: { id: string }[] }).items.map((r) => r.id)).not.toContain(alicePrivate.id);
      else expect(res.status).toBe(403);
    });
  });

  describe("capabilities", () => {
    test("a cap carries the role it was opened with; private items can't be opened by others", async () => {
      const cap = (await bob.api.json<{ url: string }>("POST", `${item(teamWrite.id)}/open`, { role: "write" })).url;
      const ws = await JsonSocket.open(wsUrl(cap, "_ws"));
      try {
        expect((await ws.next((m) => m.type === "hello")).role).toBe("edit");
      } finally {
        ws.close();
      }
      // A write cap needs write access; a viewer gets a read cap, with role view.
      expect(await errorCode(bob.api, "POST", `${item(teamRead.id)}/open`, { role: "write" })).toMatchObject({ status: 403 });
      const view = (await bob.api.json<{ url: string }>("POST", `${item(teamRead.id)}/open`, { role: "read" })).url;
      expect((await (await fetch(view + "_meta")).json()) as object).toMatchObject({ role: "view" });
      expect(await status(bob.api, "POST", `${item(alicePrivate.id)}/open`, { role: "write" })).toBe(404);
    });

    test("an access change fences cap sockets (4003) while link sockets stay", async () => {
      const made = await alice.api.create({ title: `fence ${R}`, teamId: design.id, teamAccess: "write", linkAccess: "read" });
      const it = made.item;
      const viewUrl = made.viewUrl!;
      expect(viewUrl).toStartWith(`${base}/s/`);
      const cap = (await bob.api.json<{ url: string }>("POST", `${item(it.id)}/open`, { role: "write" })).url;
      const capWs = await JsonSocket.open(wsUrl(cap, "_ws"));
      const linkWs = await JsonSocket.open(wsUrl(viewUrl, "_ws"));
      try {
        await capWs.next((m) => m.type === "hello");
        await linkWs.next((m) => m.type === "hello");
        await alice.api.json("POST", `${item(it.id)}/share`, { orgAccess: "read" });
        expect((await closedWithin(capWs)).code).toBe(4003);
        expect((await fetch(cap + "_text")).status).toBe(403);
        await Bun.sleep(1000);
        expect(linkWs.ws.readyState).toBe(1);
        expect((await fetch(viewUrl + "_text")).status).toBe(200);
        // Bob reopens and gets a cap for his new role.
        const again = (await bob.api.json<{ url: string }>("POST", `${item(it.id)}/open`, { role: "write" })).url;
        expect((await fetch(again + "_text")).status).toBe(200);
      } finally {
        capWs.close();
        linkWs.close();
      }
    });
  });
});

describe.skipIf(!LANDED)("teams and guards", () => {
  test("teams: list, get with members, and who may change them", async () => {
    const teams = await bob.api.json("GET", "/api/teams");
    expect(JSON.stringify(teams)).toContain(design.slug);
    const got = await bob.api.json("GET", `/api/teams/${design.slug}`);
    expect(teamOf(got).id).toBe(design.id);
    const ids = got.members.map((m: { userId: string }) => m.userId);
    expect(ids).toContain(alice.id);
    expect(ids).toContain(bob.id);
    // A member can't add people; the team's owner can.
    expect(await status(bob.api, "PUT", `/api/teams/${design.id}/members/${carol.id}`, { role: "member" })).toBe(403);
    expect(await status(alice.api, "PUT", `/api/teams/${design.id}/members/${carol.id}`, { role: "member" })).toBe(200);
    expect(await status(carol.api, "GET", `/api/teams/${design.id}`)).toBe(200);
    // Leaving is always allowed.
    expect(await status(carol.api, "DELETE", `/api/teams/${design.id}/members/${carol.id}`)).toBe(200);
    // Members can't create teams by default.
    expect(await status(bob.api, "POST", "/api/teams", { slug: `bobs-${R}`, name: "Bob's" })).toBe(403);
  });

  test("a team always keeps an owner", async () => {
    const t = teamOf(await admin.json("POST", "/api/teams", { slug: `guard-${R}`, name: "Guard" }));
    const members = (await admin.json("GET", `/api/teams/${t.id}`)).members as { userId: string; role: string }[];
    const owners = members.filter((m) => m.role === "owner").map((m) => m.userId);
    expect(owners).toEqual(["usr_owner"]);
    expect(await status(admin, "PUT", `/api/teams/${t.id}/members/${alice.id}`, { role: "owner" })).toBe(200);
    expect(await status(admin, "DELETE", `/api/teams/${t.id}/members/usr_owner`)).toBe(200);
    expect((await errorCode(admin, "DELETE", `/api/teams/${t.id}/members/${alice.id}`)).status).toBe(409);
    expect((await errorCode(admin, "PUT", `/api/teams/${t.id}/members/${alice.id}`, { role: "member" })).status).toBe(409);
  });

  test("the last active admin can't be demoted or disabled", async () => {
    const users = (await admin.json("GET", "/api/users")).users as { id: string; role: string; status: string }[];
    const admins = users.filter((u) => u.role === "admin" && u.status === "active");
    expect(admins.map((u) => u.id)).toContain("usr_owner");
    if (admins.length === 1) {
      expect((await errorCode(admin, "PATCH", "/api/users/usr_owner", { role: "member" })).status).toBe(409);
      expect((await errorCode(admin, "PATCH", "/api/users/usr_owner", { status: "disabled" })).status).toBe(409);
    }
    // Members can't change roles at all.
    expect(await status(bob.api, "PATCH", `/api/users/${bob.id}`, { role: "admin" })).toBe(403);
  });
});

/** A member who moved their email to a new hire's address (PATCH /api/me): the GitHub tests check it captures nothing. */
let squatter: Person | null = null;
const newhire = `newhire-${R}@corp.test`;

describe.skipIf(!LANDED)("PATCH /api/me", () => {
  test("a token renames, but email and password changes need the browser (and the current password)", async () => {
    const p = await invitePerson(admin, { name: "Mia" });
    expect(await status(p.api, "PATCH", "/api/me", { name: "Mia T" })).toBe(200);
    const moved = newhire;
    expect(await errorCode(p.api, "PATCH", "/api/me", { email: moved, currentPassword: p.password })).toMatchObject({ status: 403 });
    expect(await errorCode(p.api, "PATCH", "/api/me", { password: { current: p.password, next: "a token's password" } })).toMatchObject({ status: 403 });
    expect(await status(p.session, "PATCH", "/api/me", { email: moved })).toBe(403);
    expect((await p.session.json("PATCH", "/api/me", { email: moved, currentPassword: p.password })).user.email).toBe(moved);
    squatter = p;
  });
});

describe.skipIf(!LANDED)("the device flow", () => {
  async function start(): Promise<{ deviceCode: string; userCode: string; verificationUrl: string; interval: number; expiresIn: number }> {
    const res = await fetch(`${base}/api/auth/device`, {
      method: "POST",
      headers: { ...sameOrigin(base), ...clientIpHeaders(), "Content-Type": "application/json" },
      body: JSON.stringify({ clientName: `e2e ${R}` }),
    });
    expect(res.status).toBe(200);
    return (await res.json()) as any; // any: probed below
  }
  const poll = (deviceCode: string) =>
    fetch(`${base}/api/auth/device/token`, {
      method: "POST",
      headers: { ...sameOrigin(base), "Content-Type": "application/json" },
      body: JSON.stringify({ deviceCode }),
    });
  const reason = async (res: Response) => ((await res.json()) as { error?: { details?: { reason?: string } } }).error?.details?.reason;

  test("approve: pending until approved, then the token exactly once", async () => {
    const d = await start();
    expect(d.userCode).toMatch(/^[BCDFGHJKLMNPQRSTVWXZ]{4}-[BCDFGHJKLMNPQRSTVWXZ]{4}$/);
    expect(d.verificationUrl).toBe(`${base}/_/device?code=${d.userCode}`);
    expect(d.expiresIn).toBe(600);
    const pending = await poll(d.deviceCode);
    expect(pending.status).toBe(400);
    expect(await reason(pending)).toBe("authorization_pending");

    // Without `approve` it's a peek, for the approval page.
    const peek = await bob.session.json("POST", "/api/auth/device/approve", { userCode: d.userCode.toLowerCase() });
    expect(peek.device).toMatchObject({ userCode: d.userCode, clientName: `e2e ${R}`, status: "pending" });
    // Tokens can't approve (or even peek): only a browser session mints a token.
    for (const scope of ["rw", "ro"] as const) {
      const token = await bob.session.token(scope);
      expect(await errorCode(token, "POST", "/api/auth/device/approve", { userCode: d.userCode })).toMatchObject({ status: 403 });
      expect(await errorCode(token, "POST", "/api/auth/device/approve", { userCode: d.userCode, approve: true })).toMatchObject({ status: 403 });
    }
    expect(await status(bob.session, "POST", "/api/auth/device/approve", { userCode: d.userCode, approve: true })).toBe(200);
    // Wait out a possible slow_down from polling twice within the interval.
    const done = await until(async () => {
      const res = await poll(d.deviceCode);
      return res.status === 200 ? ((await res.json()) as { token: string; user: { id: string } }) : null;
    }, 15_000, "the device token");
    expect(done.user.id).toBe(bob.id);
    expect(await new Api(base, done.token).json("GET", "/api/session")).toMatchObject({ authenticated: true, user: { id: bob.id } });
    const second = await poll(d.deviceCode);
    expect(second.status).not.toBe(200);
  });

  test("deny", async () => {
    const d = await start();
    expect(await status(alice.session, "POST", "/api/auth/device/approve", { userCode: d.userCode, approve: false })).toBe(200);
    const r = await until(async () => {
      const res = await poll(d.deviceCode);
      const why = res.status === 200 ? "token!" : await reason(res);
      return why === "denied" || why === "token!" ? why : null;
    }, 15_000, "a denial");
    expect(r).toBe("denied");
  });

  test("`gunk login` with no token: prints the code, waits for approval, saves the token; then whoami, teams, new --team, ls --team", async () => {
    const work = await mkdtemp(join(tmpdir(), "gunk-auth-cli-"));
    const cli = join(import.meta.dir, "../../packages/cli/src/main.ts");
    const env = { ...process.env, GUNK_CONFIG: join(work, "config.json"), GUNK_NO_UPDATE_NOTICE: "1", GUNK_URL: "", GUNK_TOKEN: "" };
    const gunk = async (args: string[]) => {
      const p = Bun.spawn(["bun", cli, ...args], { env, stdout: "pipe", stderr: "pipe" });
      const timer = setTimeout(() => p.kill(9), 30_000);
      const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
      clearTimeout(timer);
      if (code !== 0) throw new Error(`gunk ${args.join(" ")} -> ${code}\n${err}\n${out}`);
      return JSON.parse(out);
    };
    try {
      const p = Bun.spawn(["bun", cli, "login", base, "--json", "--no-browser"], { env, stdout: "pipe", stderr: "pipe" });
      const timer = setTimeout(() => p.kill(9), 45_000);
      let err = "";
      const dec = new TextDecoder();
      const reader = (p.stderr as ReadableStream<Uint8Array>).getReader();
      let userCode: string | null = null;
      while (!userCode) {
        const { value, done } = await reader.read();
        if (done) throw new Error(`gunk login ended before printing a code:\n${err}`);
        err += dec.decode(value);
        userCode = /code ([A-Z]{4}-[A-Z]{4})/.exec(err)?.[1] ?? null;
      }
      expect(err).toContain(`${base}/_/device?code=${userCode}`);
      expect(await status(alice.session, "POST", "/api/auth/device/approve", { userCode, approve: true })).toBe(200);
      const [out, code] = await Promise.all([new Response(p.stdout).text(), p.exited]);
      clearTimeout(timer);
      reader.releaseLock();
      expect(code).toBe(0);
      expect(JSON.parse(out)).toMatchObject({ method: "device", user: { id: alice.id }, default: true });

      expect(await gunk(["whoami", "--json"])).toMatchObject({ user: { id: alice.id }, admin: false });
      const teams = await gunk(["teams", "--json"]);
      expect(teams.teams.map((t: { slug: string }) => t.slug)).toContain(design.slug);
      const made = await gunk(["new", `cli team ${R}`, "--team", design.slug, "--team-access", "read", "--json"]);
      expect(made.item).toMatchObject({ teamId: design.id, teamAccess: "read", ownerId: alice.id });
      const listed = await until(async () => {
        const r = await gunk(["ls", "--team", design.slug, "--json"]);
        return r.items.some((i: { id: string }) => i.id === made.item.id) ? r : null;
      }, 10_000, "gunk ls --team to show the new item");
      expect(listed.items.every((i: { teamId: string }) => i.teamId === design.id)).toBe(true);
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  }, 90_000);
});

describe.skipIf(!GITHUB)("GitHub sign-in (fake GitHub)", () => {
  const gh = fakeGithubClient(GITHUB_URL ?? "http://127.0.0.1:1");
  let ghId = 900_000 + Math.floor(Math.random() * 90_000);
  const ghUser = async (login: string, emails: { email: string; verified: boolean }[], orgs: Record<string, "active" | "pending"> = {}) => {
    const u = { id: ++ghId, login: `${login}-${R}`, name: login, emails: emails.map((e, i) => ({ ...e, primary: i === 0 })), orgs };
    await gh.addUser(u);
    return u.login;
  };
  const errorOf = (location: string) => new URL(location, base).searchParams.get("error");
  let carolLogin = "";

  test("a stranger isn't let in", async () => {
    const login = await ghUser("stranger", [{ email: `stranger-${R}@e2e.test`, verified: true }]);
    const r = await githubFlow(base, login);
    expect(r.session).toBeNull();
    expect(new URL(r.location, base).pathname).toBe("/_/login");
    expect(errorOf(r.location)).toBe("not_invited");
  });

  test("an invite redeemed through GitHub creates the user; GitHub logs them in after", async () => {
    const login = await ghUser("invitee", [{ email: `invitee-${R}@e2e.test`, verified: true }]);
    const inv = await admin.json<{ url: string }>("POST", "/api/invites", { teamId: design.id, teamRole: "member" });
    const first = await githubFlow(base, login, { query: { invite: inviteCode(inv.url), return: "/_/items/x" } });
    expect(first.session).not.toBeNull();
    expect(new URL(first.location, base).pathname).toBe("/_/items/x");
    const me = await first.session!.whoami();
    expect(me.user).toMatchObject({ email: `invitee-${R}@e2e.test`, role: "member" });
    expect(JSON.stringify(me.teams)).toContain(design.id);
    const again = await githubFlow(base, login);
    expect((await again.session!.whoami()).user.id).toBe(me.user.id);
  });

  test("a verified email matching a user links and logs in; an unverified one doesn't", async () => {
    const match = (carolLogin = await ghUser("carol-gh", [{ email: carol.email, verified: true }]));
    const r = await githubFlow(base, match);
    expect((await r.session!.whoami()).user.id).toBe(carol.id);
    const sneaky = await ghUser("sneaky", [
      { email: `sneaky-${R}@e2e.test`, verified: true },
      { email: bob.email, verified: false },
    ]);
    const s = await githubFlow(base, sneaky);
    expect(s.session).toBeNull();
    expect(errorOf(s.location)).toBe("not_invited");
  });

  test("a passwordless (GitHub) user's token can't set an email or a password", async () => {
    const email = `nopw-${R}@e2e.test`;
    const login = await ghUser("nopw", [{ email, verified: true }]);
    const inv = await admin.json<{ url: string }>("POST", "/api/invites", {});
    const r = await githubFlow(base, login, { query: { invite: inviteCode(inv.url) } });
    const token = await r.session!.token("rw");
    expect(await errorCode(token, "PATCH", "/api/me", { email: `taken-${R}@e2e.test` })).toMatchObject({ status: 403 });
    expect(await errorCode(token, "PATCH", "/api/me", { password: { next: "set by a token!" } })).toMatchObject({ status: 403 });
    expect((await r.session!.whoami()).user).toMatchObject({ email, hasPassword: false });
  });

  test("an email a member typed in doesn't capture that person's GitHub sign-in", async () => {
    if (!squatter) throw new Error("needs the PATCH /api/me test, which moves a member to the new hire's email");
    const login = await ghUser("newhire", [{ email: newhire, verified: true }]);
    const r = await githubFlow(base, login);
    expect(r.session).toBeNull();
    expect(errorOf(r.location)).toBe("not_invited");
    expect((await squatter.session.whoami()).user).toMatchObject({ email: newhire, identities: [] });
  });

  test("mode=link attaches GitHub to the signed-in user", async () => {
    const login = await ghUser("bob-gh", [{ email: `bob-gh-${R}@e2e.test`, verified: true }]);
    const linked = await githubFlow(base, login, { query: { mode: "link", return: "/_/settings" }, cookie: bob.session.cookie });
    expect(errorOf(linked.location)).toBeNull();
    const r = await githubFlow(base, login);
    expect((await r.session!.whoami()).user.id).toBe(bob.id);
  });

  test("allowlist: active members of an allowed org and allowed email domains are provisioned", async () => {
    const org = `acme-${R}`;
    const domain = `jit-${R}.test`;
    await admin.json("PATCH", "/api/settings", { signup: "allowlist", allowedGithubOrgs: [org], allowedEmailDomains: [domain] });
    try {
      const member = await ghUser("orgmember", [{ email: `orgmember-${R}@elsewhere.test`, verified: true }], { [org]: "active" });
      const r = await githubFlow(base, member);
      expect((await r.session!.whoami()).user).toMatchObject({ role: "member" });
      const pending = await ghUser("orgpending", [{ email: `orgpending-${R}@elsewhere.test`, verified: true }], { [org]: "pending" });
      expect(errorOf((await githubFlow(base, pending)).location)).toBe("not_invited");
      const byDomain = await ghUser("bydomain", [{ email: `x@${domain}`, verified: true }]);
      expect((await githubFlow(base, byDomain)).session).not.toBeNull();
      const unverifiedDomain = await ghUser("unverifieddomain", [{ email: `y@${domain}`, verified: false }]);
      expect((await githubFlow(base, unverifiedDomain)).session).toBeNull();
    } finally {
      await admin.json("PATCH", "/api/settings", { signup: "invite", allowedGithubOrgs: [], allowedEmailDomains: [] });
    }
  });

  test("a tampered state is refused, and return only goes to /_/", async () => {
    const login = carolLogin || (await ghUser("tamper", [{ email: carol.email, verified: true }]));
    const r = await githubFlow(base, login, { tamper: (cb) => cb.searchParams.set("state", "forged") });
    expect(r.session).toBeNull();
    expect(errorOf(r.location)).toBeTruthy();
    const evil = await githubFlow(base, login, { query: { return: "https://evil.example/" } });
    expect(new URL(evil.location, base).href).toBe(`${base}/_/`);
  });
});

describe.skipIf(!LANDED)("revocation", () => {
  test("log out everywhere ends every session of that user within 15 s; their tokens keep working", async () => {
    const other = await login(base, carol.email, carol.password);
    expect((await carol.session.whoami()).authenticated).toBe(true);
    expect(await status(other, "DELETE", "/api/session?all=1")).toBeLessThan(300);
    await until(async () => (await carol.session.whoami()).authenticated === false, 20_000, "carol's other session to end");
    expect((await carol.api.json("GET", "/api/session")).authenticated).toBe(true);
  }, 30_000);

  test("disabling a user rejects their tokens within 15 s; enabling lets them back", async () => {
    expect(await status(admin, "PATCH", `/api/users/${carol.id}`, { status: "disabled" })).toBe(200);
    try {
      await until(async () => (await status(carol.api, "GET", "/api/items")) === 401, 20_000, "carol's token to stop working");
      expect((await loginResponse(base, carol.email, carol.password)).status).toBeGreaterThanOrEqual(400);
    } finally {
      await admin.json("PATCH", `/api/users/${carol.id}`, { status: "active" });
    }
    await until(async () => (await status(carol.api, "GET", "/api/items")) === 200, 20_000, "carol's token to work again");
  }, 45_000);
});
