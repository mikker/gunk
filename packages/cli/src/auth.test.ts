// The users & teams commands and flags (PLAN-AUTH §4.3), against a scripted API.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { audience, ownerLabel } from "./access";
import { addServer, loadConfig } from "./config";
import { clientName } from "./commands/login";
import { normalizeSession } from "./session";
import { apiError, type MockServer, mockServer, run, tempConfig } from "./testing";

const ADA = { id: "usr_01j9zzzzzzzzzzzzzzzzzzzzzz", name: "Ada Lovelace", email: "ada@example.com", role: "member", status: "active" };
const BOB = { id: "usr_01j9yyyyyyyyyyyyyyyyyyyyyy", name: "Bob", email: "bob@example.com", role: "member", status: "active" };
const DESIGN = { id: "team_01j9xxxxxxxxxxxxxxxxxxxxxx", slug: "design", name: "Design", createdAt: "2026-01-01T00:00:00Z", archivedAt: null };
const INFRA = { id: "team_01j9wwwwwwwwwwwwwwwwwwwwww", slug: "infra", name: "Infra", createdAt: "2026-01-01T00:00:00Z", archivedAt: null };

const meta = (over: Record<string, unknown> = {}) => ({
  id: "01ITEM",
  slug: null,
  title: "Note",
  tags: [],
  linkAccess: "none",
  ownerId: ADA.id,
  teamId: null,
  teamAccess: "none",
  orgAccess: "none",
  pinned: false,
  expiresAt: null,
  textRev: 0,
  dataRev: 0,
  fileCount: 0,
  totalBytes: 0,
  hasIndexHtml: false,
  viewToken: null,
  editToken: null,
  updatedAt: new Date().toISOString(),
  updatedBy: { actor: `user:${ADA.id}` },
  ...over,
});

let api: MockServer;
let env: Record<string, string>;

beforeEach(() => {
  api = mockServer({
    "GET /api/session": () => ({ authenticated: true, user: ADA, admin: false, teams: { [DESIGN.id]: "owner" }, scope: "rw", via: "token" }),
    "GET /api/users": () => ({ users: [ADA, BOB] }),
    "GET /api/teams": () => ({ teams: [DESIGN, INFRA] }),
    "GET /api/teams/design": () => ({ team: DESIGN, members: [] }),
    [`GET /api/teams/${DESIGN.id}`]: () => ({ team: DESIGN, members: [] }),
    "GET /api/teams/nope": () => apiError(404, "not_found", "no such team"),
  });
  env = { GUNK_URL: api.url, GUNK_TOKEN: "gk_test", GUNK_CONFIG: "/nonexistent/config.json" };
});
afterEach(() => api.stop());

const last = (method: string, path: string) => [...api.calls].reverse().find((c) => c.method === method && c.path === path);

describe("whoami", () => {
  test("prints the user, admin bit, teams (slugs filled in) and scope", async () => {
    const r = await run(["whoami"], env);
    expect(r.code).toBe(0);
    expect(r.out).toContain("Ada Lovelace <ada@example.com>");
    expect(r.out).not.toContain("(admin)");
    expect(r.out).toContain("access:  rw via token");
    expect(r.out).toContain("teams:   design (owner)");
    const j = (await run(["whoami", "--json"], env)).json;
    expect(j).toMatchObject({ authenticated: true, admin: false, scope: "rw", user: { id: ADA.id }, teams: [{ id: DESIGN.id, slug: "design", role: "owner" }] });
  });

  test("a server from before teams: the actor stands in for the user", async () => {
    api.on("GET /api/session", () => ({ authenticated: true, actor: "token:ci", scope: "admin", via: "token" }));
    const r = await run(["whoami"], env);
    expect(r.code).toBe(0);
    expect(r.out).toContain("token:ci");
    expect(r.out).toContain("teams:   none");
  });

  test("an unaccepted token is an error with a hint", async () => {
    api.on("GET /api/session", () => ({ authenticated: false }));
    const r = await run(["whoami"], env);
    expect(r.code).toBe(1);
    expect(r.err).toContain("doesn't accept this token");
    expect(r.err).toContain(`gunk login ${api.url}`);
  });

  test("normalizeSession takes teams as a list or a map", () => {
    expect(normalizeSession({ authenticated: true, teams: [{ team: DESIGN, role: "member" }] }).teams).toEqual([{ id: DESIGN.id, slug: "design", name: "Design", role: "member" }]);
    expect(normalizeSession({ authenticated: true, teams: [{ id: "t", slug: "s", role: "owner" }] }).teams[0]).toMatchObject({ slug: "s", role: "owner" });
    expect(normalizeSession({ authenticated: true, user: { ...ADA, role: "admin" } as never }).admin).toBe(true);
  });
});

describe("login", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "gunk-login-"));
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  test("device flow: prints the code and link, polls, saves the token", async () => {
    let polls = 0;
    api.on("POST /api/auth/device", () => ({ deviceCode: "dc_1", userCode: "BCDF-GHJK", verificationUrl: `${api.url}/_/device?code=BCDF-GHJK`, interval: 0, expiresIn: 600 }));
    api.on("POST /api/auth/device/token", () =>
      ++polls < 3 ? apiError(400, "bad_request", "waiting", { reason: "authorization_pending" }) : { token: "gk_device", user: ADA },
    );
    const config = join(dir, "config.json");
    const r = await run(["login", api.url, "--scope", "admin", "--json"], { GUNK_CONFIG: config });
    expect(r.code).toBe(0);
    expect(r.err).toContain("BCDF-GHJK");
    expect(r.err).toContain(`${api.url}/_/device?code=BCDF-GHJK`);
    expect(last("POST", "/api/auth/device")!.body).toEqual({ clientName: clientName(), scope: "admin" });
    expect(polls).toBe(3);
    expect(last("GET", "/api/session")!.headers.get("authorization")).toBe("Bearer gk_device");
    expect(r.json).toMatchObject({ method: "device", user: { name: "Ada Lovelace" }, scope: "rw", default: true, tokenName: clientName() });
    const saved = await loadConfig(config);
    expect(saved.servers[new URL(api.url).host]!.token).toBe("gk_device");
  });

  test("device flow: a denial fails the login and saves nothing", async () => {
    api.on("POST /api/auth/device", () => ({ deviceCode: "d", userCode: "BCDF-GHJK", verificationUrl: `${api.url}/_/device`, interval: 0, expiresIn: 600 }));
    api.on("POST /api/auth/device/token", () => apiError(400, "bad_request", "denied", { reason: "denied" }));
    const config = join(dir, "config.json");
    const r = await run(["login", api.url], { GUNK_CONFIG: config });
    expect(r.code).toBe(1);
    expect(r.err).toContain("denied in the browser");
    expect(await Bun.file(config).exists()).toBe(false);
  });

  test("a server without the device flow falls back to the owner password", async () => {
    api.on("POST /api/auth/device", () => apiError(501, "not_implemented", "later"));
    const r = await run(["login", api.url], { GUNK_CONFIG: join(dir, "c.json") });
    expect(r.err).toContain("no browser login");
    // No terminal here to ask on, so it stops with that.
    expect(r.err).toContain("no terminal");
  });

  test("--password-stdin --email logs in as that user and mints an rw token with the cookie", async () => {
    api.on("POST /api/auth/login", () => new Response("{}", { headers: { "Set-Cookie": "gunk_session=abc; HttpOnly; Path=/" } }));
    api.on("POST /api/tokens", (c) => (c.headers.get("cookie") === "gunk_session=abc" ? { token: "gk_pw", record: {} } : apiError(401, "unauthorized", "no")));
    const r = await run(["login", api.url, "--password-stdin", "--email", "ada@example.com", "--json"], { GUNK_CONFIG: join(dir, "c.json") }, "hunter22hunter\n");
    expect(r.code).toBe(0);
    expect(last("POST", "/api/auth/login")!.body).toEqual({ email: "ada@example.com", password: "hunter22hunter" });
    expect(last("POST", "/api/auth/login")!.headers.get("origin")).toBe(new URL(api.url).origin);
    expect(last("POST", "/api/tokens")!.body).toMatchObject({ scope: "rw" });
    expect(r.json).toMatchObject({ method: "password", user: { email: "ada@example.com" } });
    expect(api.calls.some((c) => c.path === "/api/auth/device")).toBe(false);
  });

  test("GUNK_PASSWORD (no email) keeps the owner-password path and admin scope", async () => {
    api.on("POST /api/session", (c) => new Response("{}", { headers: c.body.password === "pw" ? { "Set-Cookie": "gunk_session=o; Path=/" } : {} }));
    api.on("POST /api/tokens", () => ({ token: "gk_owner" }));
    const r = await run(["login", api.url, "--json"], { GUNK_CONFIG: join(dir, "c.json"), GUNK_PASSWORD: "pw" });
    expect(r.code).toBe(0);
    expect(last("POST", "/api/tokens")!.body).toMatchObject({ scope: "admin" });
  });

  test("flag checks", async () => {
    const e = { GUNK_CONFIG: join(dir, "c.json") };
    expect((await run(["login", api.url, "--scope", "root"], e)).err).toContain("--scope must be");
    expect((await run(["login", api.url, "--token", "x", "--email", "a@b.c"], e)).code).toBe(2);
  });

  test("logging in again keeps the server's default team", () => {
    const c = addServer({ servers: { a: { url: "https://a.test", token: "1", defaultTeam: "design" } } }, "a", { url: "https://a.test", token: "2" });
    expect(c.servers.a).toEqual({ url: "https://a.test", token: "2", defaultTeam: "design" });
    const moved = addServer(c, "a", { url: "https://b.test", token: "3" });
    expect(moved.servers.a!.defaultTeam).toBeUndefined();
  });
});

describe("teams", () => {
  test("lists mine by default and every team with --all", async () => {
    const mine = await run(["teams"], env);
    expect(mine.code).toBe(0);
    expect(mine.out).toContain("design");
    expect(mine.out).toContain("owner");
    expect(mine.out).not.toContain("infra");
    const all = await run(["teams", "--all", "--json"], env);
    expect(all.json.teams.map((t: { slug: string }) => t.slug)).toEqual(["design", "infra"]);
  });

  test("create, members, add (by email, --owner), rm", async () => {
    api.on("POST /api/teams", (c) => ({ team: { ...DESIGN, id: "team_new", slug: c.body.slug, name: c.body.name } }));
    const created = await run(["teams", "create", "ops", "--name", "Ops crew"], env);
    expect(created.code).toBe(0);
    expect(last("POST", "/api/teams")!.body).toEqual({ slug: "ops", name: "Ops crew" });
    expect(created.out).toContain("Created team ops (Ops crew)");

    api.on("GET /api/teams/design", () => ({ team: DESIGN, members: [{ teamId: DESIGN.id, userId: ADA.id, role: "owner", addedAt: new Date().toISOString(), name: ADA.name, email: ADA.email }] }));
    const members = await run(["teams", "members", "design"], env);
    expect(members.out).toContain("Ada Lovelace");
    expect(members.out).toContain("ada@example.com");

    const memberPath = `/api/teams/${DESIGN.id}/members/${BOB.id}`;
    api.on(`PUT ${memberPath}`, (c) => ({ member: { teamId: DESIGN.id, userId: BOB.id, role: c.body.role } }));
    const add = await run(["teams", "add", "design", "BOB@example.com", "--owner"], env);
    expect(add.code).toBe(0);
    expect(last("PUT", memberPath)!.body).toEqual({ role: "owner" });
    expect(add.out).toContain("Bob is now an owner of design");
    await run(["teams", "add", "design", BOB.id], env);
    expect(last("PUT", memberPath)!.body).toEqual({ role: "member" });

    api.on(`DELETE ${memberPath}`, () => ({ removed: true }));
    const rmd = await run(["teams", "rm", "design", "Bob"], env);
    expect(rmd.code).toBe(0);
    expect(rmd.out).toContain("Removed Bob from design");
  });

  test("errors: unknown user, unknown team, bad subcommand, wrong arity", async () => {
    expect((await run(["teams", "add", "design", "zed@example.com"], env)).err).toContain("no user with email zed@example.com");
    const noTeam = await run(["teams", "members", "nope"], env);
    expect(noTeam.code).toBe(1);
    expect((await run(["teams", "add", "nope", "bob@example.com"], env)).err).toContain('no team "nope"');
    expect((await run(["teams", "frob"], env)).code).toBe(2);
    expect((await run(["teams", "add", "design"], env)).code).toBe(2);
  });
});

describe("invite", () => {
  const INVITE = { id: "inv_abc", kind: "join", email: "carol@example.com", userId: null, role: "member", teamId: DESIGN.id, teamRole: "member", createdBy: ADA.id, createdAt: "2026-01-01T00:00:00Z", expiresAt: new Date(Date.now() + 7 * 864e5).toISOString(), usedAt: null, usedBy: null };

  beforeEach(() => {
    api.on("POST /api/invites", (c) => ({ invite: { ...INVITE, ...c.body }, url: `${api.url}/_/invite#inv_abc.secret` }));
    api.on("GET /api/invites", () => ({ invites: [INVITE, { ...INVITE, id: "inv_old", email: null, usedAt: "2026-01-02T00:00:00Z" }] }));
    api.on("DELETE /api/invites/inv_abc", () => ({ revoked: true }));
  });

  test("create prints the link once, with team, role and ttl", async () => {
    const r = await run(["invite", "create", "carol@example.com", "--team", "design", "--team-owner", "--ttl", "2d"], env);
    expect(r.code).toBe(0);
    expect(last("POST", "/api/invites")!.body).toEqual({ email: "carol@example.com", role: "member", teamId: DESIGN.id, teamRole: "owner", ttl: "2d" });
    expect(r.out).toContain(`Send them: ${api.url}/_/invite#inv_abc.secret`);
    await run(["invite", "create", "--admin"], env);
    expect(last("POST", "/api/invites")!.body).toEqual({ role: "admin" });
    await run(["invite", "dan@example.com"], env);
    expect(last("POST", "/api/invites")!.body).toEqual({ email: "dan@example.com", role: "member" });
  });

  test("ls and rm", async () => {
    const ls = await run(["invite", "ls"], env);
    expect(ls.out).toContain("carol@example.com");
    expect(ls.out).toContain("used");
    expect((await run(["invite"], env)).out).toContain("inv_old");
    const r = await run(["invite", "rm", "inv_abc"], env);
    expect(r.code).toBe(0);
    expect(r.out).toContain("Revoked inv_abc");
  });

  test("usage errors", async () => {
    expect((await run(["invite", "create", "--team-owner"], env)).err).toContain("--team-owner needs --team");
    expect((await run(["invite", "frob"], env)).code).toBe(2);
    expect((await run(["invite", "rm"], env)).code).toBe(2);
  });
});

describe("tokens", () => {
  const TOK = { id: "tok_1", name: "ci", scope: "rw", actor: `user:${ADA.id}`, userId: ADA.id, teamId: null, createdBy: ADA.id, createdAt: "2026-01-01T00:00:00Z", expiresAt: null, lastUsedAt: null };
  beforeEach(() => {
    api.on("GET /api/tokens", () => ({ tokens: [TOK, { ...TOK, id: "tok_2", name: "bot", userId: null, teamId: DESIGN.id }] }));
    api.on("POST /api/tokens", (c) => ({ token: "gk_secret", record: { ...TOK, id: "tok_3", ...c.body } }));
    api.on("DELETE /api/tokens/tok_1", () => ({ deleted: true }));
    api.on("DELETE /api/tokens/tok_2", () => ({ deleted: true }));
  });

  test("ls, ls --all", async () => {
    const r = await run(["tokens"], env);
    expect(r.out).toContain("ci");
    expect(r.out).toContain(`team ${DESIGN.id}`);
    await run(["tokens", "ls", "--all"], env);
    expect(last("GET", "/api/tokens")!.query.get("all")).toBe("1");
  });

  test("create a team service token with scope and ttl; the token is printed", async () => {
    const r = await run(["tokens", "create", "bot", "--team", "design", "--scope", "ro", "--ttl", "90d"], env);
    expect(r.code).toBe(0);
    expect(last("POST", "/api/tokens")!.body).toEqual({ name: "bot", scope: "ro", teamId: DESIGN.id, ttl: "90d" });
    expect(r.out.split("\n")[0]).toBe("gk_secret");
    await run(["tokens", "create", "plain"], env);
    expect(last("POST", "/api/tokens")!.body).toEqual({ name: "plain" });
    expect((await run(["tokens", "create", "x", "--scope", "root"], env)).code).toBe(2);
  });

  test("rm by ID or by name", async () => {
    expect((await run(["tokens", "rm", "tok_1"], env)).code).toBe(0);
    const byName = await run(["tokens", "rm", "bot"], env);
    expect(byName.out).toContain("Revoked tok_2 (bot)");
    expect((await run(["tokens", "rm", "nobody"], env)).err).toContain('no token named "nobody"');
  });
});

describe("new, push, share, ls: --team and access flags", () => {
  beforeEach(() => {
    api.on("POST /api/items", (c) => ({ item: meta({ title: c.body.title, ...c.body }), viewUrl: null, editUrl: null }));
  });

  test("new --team --team-access --org-access", async () => {
    const r = await run(["new", "Plan", "--team", "design", "--team-access", "read", "--org-access", "read"], env);
    expect(r.code).toBe(0);
    expect(last("POST", "/api/items")!.body).toEqual({ title: "Plan", teamId: DESIGN.id, teamAccess: "read", orgAccess: "read" });
    expect(r.out).toContain("(org:read team:read)");
    await run(["new", "X", "--team", DESIGN.id, "--org", "write"], env);
    expect(last("POST", "/api/items")!.body).toEqual({ title: "X", teamId: DESIGN.id, orgAccess: "write" });
  });

  test("the default team applies unless --team or --private says otherwise", async () => {
    const cfg = await tempConfig(api.url, { defaultTeam: "design" });
    try {
      const e = { GUNK_CONFIG: cfg.path };
      await run(["new", "A"], e);
      expect(last("POST", "/api/items")!.body).toEqual({ title: "A", teamId: DESIGN.id });
      api.on("GET /api/teams/infra", () => ({ team: INFRA, members: [] }));
      await run(["new", "B", "--team", "infra"], e);
      expect(last("POST", "/api/items")!.body.teamId).toBe(INFRA.id);
      const p = await run(["new", "C", "--private"], e);
      expect(p.code).toBe(0);
      expect(last("POST", "/api/items")!.body).toEqual({ title: "C", teamAccess: "none", orgAccess: "none" });
      expect(p.out).toContain("(private)");
    } finally {
      await cfg.cleanup();
    }
  });

  test("flag conflicts are usage errors", async () => {
    expect((await run(["new", "A", "--private", "--team", "design"], env)).code).toBe(2);
    expect((await run(["new", "A", "--private", "--write"], env)).code).toBe(2);
    expect((await run(["new", "A", "--team-access", "read"], env)).err).toContain("--team-access needs --team");
    expect((await run(["new", "A", "--org", "read", "--org-access", "read"], env)).code).toBe(2);
    expect((await run(["new", "A", "--org-access", "everyone"], env)).err).toContain("must be none, read or write");
    expect((await run(["new", "A", "--team", "nope"], env)).err).toContain('no team "nope"');
  });

  test("new --template canvas --team still uploads the app", async () => {
    api.on("PUT /api/items/01ITEM/files/index.html", () => ({ file: { path: "index.html" } }));
    api.on("POST /api/items/01ITEM/open", () => ({ url: `${api.url}/c/cap/`, expiresAt: new Date().toISOString(), role: "write" }));
    const r = await run(["new", "Board", "--template", "canvas", "--team", "design", "--team-access", "write", "--json"], env);
    expect(r.code).toBe(0);
    expect(last("POST", "/api/items")!.body).toMatchObject({ title: "Board", teamId: DESIGN.id, teamAccess: "write" });
    expect(r.json.template).toBe("canvas");
    expect(api.calls.some((c) => c.method === "PUT" && c.path.endsWith("/files/index.html"))).toBe(true);
  });

  test("push creates in a team; push --id changes access through share", async () => {
    const dir = await mkdtemp(join(tmpdir(), "gunk-push-"));
    try {
      await Bun.write(join(dir, "index.html"), "<h1>hi</h1>");
      api.on("PUT /api/items/01ITEM/files/index.html", () => ({ file: { path: "index.html" } }));
      api.on("POST /api/items/01ITEM/open", () => ({ url: `${api.url}/c/cap/`, expiresAt: new Date().toISOString(), role: "write" }));
      api.on("GET /api/items/01ITEM", () => ({ item: meta({ teamId: DESIGN.id, teamAccess: "write" }), files: [] }));
      api.on("POST /api/items/01ITEM/share", (c) => ({ item: meta({ ...c.body }), viewUrl: null, editUrl: null }));
      const created = await run(["push", dir, "--team", "design"], env);
      expect(created.code).toBe(0);
      expect(last("POST", "/api/items")!.body).toMatchObject({ teamId: DESIGN.id, linkAccess: "none" });
      expect(created.out).toContain("(team:write)");

      await run(["push", dir, "--id", "01ITEM", "--org-access", "read"], env);
      expect(last("POST", "/api/items/01ITEM/share")!.body).toEqual({ orgAccess: "read" });
      await run(["push", dir, "--id", "01ITEM", "--read"], env);
      expect(last("POST", "/api/items/01ITEM/share")!.body).toEqual({ linkAccess: "read" });
      expect((await run(["push", dir, "--id", "01ITEM", "--private"], env)).code).toBe(2);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("share: member access alone leaves link access alone; --owner and --to-team", async () => {
    api.on("GET /api/items/01ITEM", () => ({ item: meta({ linkAccess: "read" }), files: [] }));
    api.on("POST /api/items/01ITEM/share", (c) => ({ item: meta({ ...c.body }), viewUrl: null, editUrl: null }));
    const r = await run(["share", "01ITEM", "--team", "design", "--team-access", "write", "--org-access", "read"], env);
    expect(r.code).toBe(0);
    expect(last("POST", "/api/items/01ITEM/share")!.body).toEqual({ teamId: DESIGN.id, teamAccess: "write", orgAccess: "read" });
    expect(r.out).toContain("shared with the org (read), its team (write)");

    await run(["share", "01ITEM"], env);
    expect(last("POST", "/api/items/01ITEM/share")!.body).toEqual({ linkAccess: "read" });
    await run(["share", "01ITEM", "--rotate", "view"], env);
    expect(last("POST", "/api/items/01ITEM/share")!.body).toEqual({ linkAccess: "read", rotate: "view" });
    await run(["share", "01ITEM", "--write", "--org", "none"], env);
    expect(last("POST", "/api/items/01ITEM/share")!.body).toEqual({ orgAccess: "none", linkAccess: "write" });
    await run(["share", "01ITEM", "--owner", "bob@example.com"], env);
    expect(last("POST", "/api/items/01ITEM/share")!.body).toEqual({ ownerId: BOB.id });
    await run(["share", "01ITEM", "--to-team"], env);
    expect(last("POST", "/api/items/01ITEM/share")!.body).toEqual({ ownerId: null });
    await run(["share", "01ITEM", "--no-team"], env);
    expect(last("POST", "/api/items/01ITEM/share")!.body).toEqual({ teamId: null });
    expect((await run(["share", "01ITEM", "--owner", "bob@example.com", "--to-team"], env)).code).toBe(2);
    expect((await run(["share", "01ITEM", "--team", "design", "--no-team"], env)).code).toBe(2);
  });

  test("ls: scopes, team filter, and the owner/team/shared columns", async () => {
    api.on("GET /api/items", () => ({
      items: [
        { ...meta({ title: "Team doc", teamId: DESIGN.id, teamAccess: "write", orgAccess: "read" }), ownerName: "Ada Lovelace", teamSlug: "design", excerpt: "", createdBy: "", createdAt: "", metaVersion: 1 },
        { ...meta({ title: "Bot doc", ownerId: null, teamId: DESIGN.id, teamAccess: "read", linkAccess: "read" }), ownerName: null, teamSlug: "design", excerpt: "", createdBy: "", createdAt: "", metaVersion: 1 },
      ],
      cursor: null,
    }));
    const r = await run(["ls"], env);
    expect(r.out).toContain("OWNER");
    expect(r.out).toContain("Ada Lovelace");
    expect(r.out).toContain("(team)");
    expect(r.out).toContain("org:read team:write");
    expect(r.out).toContain("team:read link:read");
    expect(last("GET", "/api/items")!.query.has("scope")).toBe(false);

    await run(["ls", "--mine"], env);
    expect(last("GET", "/api/items")!.query.get("scope")).toBe("mine");
    await run(["ls", "--team", "design"], env);
    expect(last("GET", "/api/items")!.query.get("team")).toBe("design");
    await run(["ls", "--scope", "org"], env);
    expect(last("GET", "/api/items")!.query.get("scope")).toBe("org");
    await run(["ls", "--all"], env);
    expect(last("GET", "/api/items")!.query.get("scope")).toBe("all");
    expect((await run(["ls", "--scope", "everything"], env)).code).toBe(2);
    expect((await run(["ls", "--mine", "--scope", "team"], env)).code).toBe(2);
    expect((await run(["ls", "--mine", "--org"], env)).code).toBe(2);
  });

  test("ls against a server from before teams keeps the ACCESS column", async () => {
    api.on("GET /api/items", () => ({ items: [{ id: "01OLD", slug: null, title: "Old", tags: [], linkAccess: "read", pinned: true, expiresAt: null, fileCount: 0, totalBytes: 0, updatedAt: new Date().toISOString() }], cursor: null }));
    const r = await run(["ls"], env);
    expect(r.out).toContain("ACCESS");
    expect(r.out).not.toContain("OWNER");
  });

  test("audience and ownerLabel", () => {
    expect(audience({ linkAccess: "none" })).toBe("private");
    expect(audience({ linkAccess: "none", teamId: null, teamAccess: "write" })).toBe("private");
    expect(audience({ linkAccess: "write", teamId: "t", teamAccess: "read", orgAccess: "write" })).toBe("org:write team:read link:write");
    expect(ownerLabel({ linkAccess: "none", ownerId: null })).toBe("(team)");
    expect(ownerLabel({ linkAccess: "none", ownerId: "usr_x", ownerName: "X" })).toBe("X");
  });
});

describe("config team", () => {
  test("sets, shows and unsets the default team of the server in use", async () => {
    const cfg = await tempConfig(api.url);
    try {
      const e = { GUNK_CONFIG: cfg.path };
      const set = await run(["config", "team", "design"], e);
      expect(set.code).toBe(0);
      expect((await loadConfig(cfg.path)).servers.test!.defaultTeam).toBe("design");
      expect((await run(["config"], e)).out).toContain("default team: design");
      // An ID is stored as the team's slug, for readability.
      await run(["config", "team", DESIGN.id], e);
      expect((await loadConfig(cfg.path)).servers.test!.defaultTeam).toBe("design");
      expect((await run(["config", "team", "nope"], e)).code).toBe(1);
      expect((await run(["config", "team", "--unset"], e)).code).toBe(0);
      expect((await loadConfig(cfg.path)).servers.test!.defaultTeam).toBeUndefined();
      expect((await run(["config", "team"], e)).code).toBe(2);
      expect((await run(["config", "colour", "red"], e)).code).toBe(2);
    } finally {
      await cfg.cleanup();
    }
  });

  test("needs a saved server", async () => {
    const r = await run(["config", "team", "design"], env);
    expect(r.code).toBe(2);
    expect(r.err).toContain("isn't a saved server");
  });
});
