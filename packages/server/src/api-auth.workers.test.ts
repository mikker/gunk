// Users and teams over HTTP (PLAN-AUTH): invites, registration, password and
// GitHub sign-in, the device flow, admin routes, and the access matrix as the
// API exposes it. The real Worker, IndexDO and ItemDO; GitHub is a fake
// (testing/http.ts).

import { env, SELF } from "cloudflare:test";
import { CLOSE, type ListRow, type OwnerItemMeta, type ResolvedAccess, type UserRecord } from "@gunk/shared";
import { afterEach, describe, expect, it } from "vitest";
import {
  admin,
  body,
  browser,
  call,
  cookieOf,
  createItem,
  fakeGitHub,
  githubFlow,
  location,
  newTeam,
  newUser,
  next,
  ORIGIN,
  post,
  restoreFetch,
  status,
  unique,
} from "./testing/http";

afterEach(restoreFetch);

describe("invites, registration and password login", () => {
  it("invite -> register -> session; login by email; wrong password; register twice is gone", async () => {
    const team = await newTeam();
    const email = `${unique("ada")}@example.com`;
    const created = await body<{ invite: { id: string; email: string }; url: string }>(await post("/api/invites", { email, team: team.slug }, admin), 201);
    expect(created.url).toMatch(new RegExp(`^${ORIGIN}/_/invite#inv_`));
    const code = created.url.split("#")[1]!;

    expect(await body(await post("/api/auth/invite", { invite: code }))).toMatchObject({ kind: "join", email, role: "member", teamName: `Team ${team.slug}` });
    expect((await post("/api/auth/register", { invite: code, name: "Ada", password: "short" })).status).toBe(400);
    expect((await post("/api/auth/register", { invite: code, name: "Ada", email: "other@example.com", password: "long enough pass" })).status).toBe(409);

    const reg = await post("/api/auth/register", { invite: code, name: "Ada", password: "long enough pass" });
    const info = await body<{ user: UserRecord; teams: { slug: string; role: string }[]; via: string; admin: boolean; actor: string }>(reg);
    expect(info).toMatchObject({ user: { email, name: "Ada", role: "member" }, teams: [{ slug: team.slug, role: "member" }], via: "session", admin: false });
    expect(info.actor).toBe(`user:${info.user.id}`);
    expect((await post("/api/auth/register", { invite: code, name: "Again", password: "long enough pass" })).status).toBe(410);

    const me = await body<{ user: { id: string } }>(await call("/api/session", { headers: cookieOf(reg) }));
    expect(me.user.id).toBe(info.user.id);

    expect((await post("/api/auth/login", { email, password: "wrong password!" })).status).toBe(401);
    expect((await post("/api/auth/login", { email: "nobody@example.com", password: "wrong password!" })).status).toBe(401);
    const login = await post("/api/auth/login", { email: email.toUpperCase(), password: "long enough pass" });
    expect((await body<{ user: { id: string } }>(login)).user.id).toBe(info.user.id);
    // The legacy owner password still signs in as usr_owner.
    const legacy = await body<{ user: { id: string }; via: string }>(await post("/api/auth/login", { password: env.OWNER_PASSWORD }));
    expect(legacy).toMatchObject({ user: { id: "usr_owner" }, via: "legacy_password" });
  });

  it("PATCH /api/me saves the appearance, the session returns it, and null clears it", async () => {
    const u = await newUser();
    const patch = (json: unknown) => call("/api/me", { method: "PATCH", headers: u.cookie, body: JSON.stringify(json) });
    const saved = await body<{ user: { appearance?: unknown } }>(await patch({ appearance: { accent: "teal", theme: "dark" } }));
    expect(saved.user.appearance).toEqual({ accent: "teal", theme: "dark" });
    const session = await body<{ user: { appearance?: unknown } }>(await call("/api/session", { headers: u.cookie }));
    expect(session.user.appearance).toEqual({ accent: "teal", theme: "dark" });
    // The system theme is the default, so it isn't stored.
    expect((await body<{ user: { appearance?: unknown } }>(await patch({ appearance: { accent: "blue", theme: "system" } }))).user.appearance).toEqual({ accent: "blue" });
    for (const bad of [{ accent: "red" }, { theme: "dim" }, "blue", { accent: "blue", font: "serif" }]) {
      expect((await patch({ appearance: bad })).status).toBe(400);
    }
    const cleared = await body<{ user: { appearance?: unknown } }>(await patch({ appearance: null }));
    expect(cleared.user.appearance).toBeUndefined();
  });

  it("password change keeps this session and logs out the others; log out everywhere", async () => {
    const u = await newUser();
    const other = cookieOf(await post("/api/auth/login", { email: u.email, password: "correct horse battery" }));
    const changed = await call("/api/me", { method: "PATCH", headers: u.cookie, body: JSON.stringify({ name: "Renamed", password: { current: "correct horse battery", next: "a new long password" } }) });
    expect((await body<{ user: { name: string } }>(changed)).user.name).toBe("Renamed");
    const mine = cookieOf(changed);
    expect((await call("/api/items", { headers: mine })).status).toBe(200);
    expect((await call("/api/items", { headers: other })).status).toBe(401);
    expect((await call("/api/me", { method: "PATCH", headers: mine, body: JSON.stringify({ password: { current: "nope nope nope", next: "another long one" } }) })).status).toBe(403);

    expect((await call("/api/session?all=1", { method: "DELETE", headers: mine })).status).toBe(200);
    expect((await call("/api/items", { headers: mine })).status).toBe(401);
  });

  it("an admin's reset link sets a new password", async () => {
    const u = await newUser();
    const reset = await body<{ url: string }>(await post(`/api/users/${u.user.id}/reset`, {}, admin), 201);
    const r = await post("/api/auth/register", { invite: reset.url.split("#")[1], password: "reset to this one" });
    expect((await body<{ user: { id: string } }>(r)).user.id).toBe(u.user.id);
    expect((await call("/api/items", { headers: u.cookie })).status).toBe(401);
    expect((await post("/api/auth/login", { email: u.email, password: "reset to this one" })).status).toBe(200);
  });
});

describe("admin routes", () => {
  it("guards the last admin; disabling a user cuts their sessions and tokens", async () => {
    const r = await call("/api/users/usr_owner", { method: "PATCH", headers: { ...admin }, body: JSON.stringify({ role: "member" }) });
    // usr_owner may not be the only admin by now (other tests add some); the rule itself is IndexDO's, tested there.
    expect([200, 409]).toContain(r.status);
    if (r.status === 200) await call("/api/users/usr_owner", { method: "PATCH", headers: admin, body: JSON.stringify({ role: "admin" }) });

    const u = await newUser();
    const tok = await body<{ token: string }>(await post("/api/tokens", { name: "mine", scope: "rw" }, u.cookie), 201);
    const bearer = { Authorization: `Bearer ${tok.token}` };
    expect((await call("/api/items", { headers: bearer })).status).toBe(200);
    // Members can't administrate.
    expect((await call(`/api/users/${u.user.id}`, { method: "PATCH", headers: u.cookie, body: JSON.stringify({ role: "admin" }) })).status).toBe(403);
    expect((await call("/api/settings", { headers: u.cookie })).status).toBe(403);
    expect((await body<{ users: object[] }>(await call("/api/users", { headers: u.cookie }))).users[0]).not.toHaveProperty("identities");

    await body(await call(`/api/users/${u.user.id}`, { method: "PATCH", headers: admin, body: JSON.stringify({ status: "disabled" }) }));
    expect((await call("/api/items", { headers: u.cookie })).status).toBe(401);
    expect((await call("/api/items", { headers: bearer })).status).toBe(401);
    expect((await post("/api/auth/login", { email: u.email, password: "correct horse battery" })).status).toBe(403);
  });

  it("teams: owners manage members, the last owner stays, members may leave", async () => {
    const team = await newTeam();
    const lead = await newUser({ team: team.slug, teamRole: "owner" });
    const member = await newUser({ team: team.slug });
    const outsider = await newUser();
    const t = await body<{ members: { userId: string; role: string }[] }>(await call(`/api/teams/${team.slug}`, { headers: lead.cookie }));
    // The admin who created it (usr_owner, via the bootstrap token) owns it too; step back.
    expect(t.members.map((m) => m.role).sort()).toEqual(["member", "owner", "owner"]);
    expect((await call(`/api/teams/${team.id}/members/usr_owner`, { method: "DELETE", headers: admin })).status).toBe(200);

    expect((await call(`/api/teams/${team.id}/members/${outsider.user.id}`, { method: "PUT", headers: member.cookie, body: "{}" })).status).toBe(403);
    expect((await call(`/api/teams/${team.id}/members/${outsider.user.id}`, { method: "PUT", headers: lead.cookie, body: '{"role":"member"}' })).status).toBe(200);
    expect((await call(`/api/teams/${team.id}/members/${lead.user.id}`, { method: "DELETE", headers: lead.cookie })).status).toBe(409);
    expect((await call(`/api/teams/${team.id}/members/${outsider.user.id}`, { method: "DELETE", headers: outsider.cookie })).status).toBe(200);
    expect((await call(`/api/teams/${team.id}`, { method: "PATCH", headers: lead.cookie, body: '{"name":"Renamed"}' })).status).toBe(200);
    expect((await call(`/api/teams/${team.id}`, { method: "PATCH", headers: member.cookie, body: '{"name":"No"}' })).status).toBe(403);

    // Team owners invite into their own team, as members only; admins can see all invites.
    expect((await post("/api/invites", { team: team.slug }, lead.cookie)).status).toBe(201);
    expect((await post("/api/invites", { team: team.slug, role: "admin" }, lead.cookie)).status).toBe(403);
    expect((await post("/api/invites", {}, lead.cookie)).status).toBe(403);
    expect((await call("/api/invites", { headers: member.cookie })).status).toBe(403);
    const mine = await body<{ invites: { id: string; teamId: string }[] }>(await call("/api/invites", { headers: lead.cookie }));
    expect(mine.invites.every((i) => i.teamId === team.id)).toBe(true);
    expect((await call(`/api/invites/${mine.invites[0]!.id}`, { method: "DELETE", headers: lead.cookie })).status).toBe(200);
    // Members can't create teams unless the setting allows it.
    expect((await post("/api/teams", { slug: unique("m"), name: "M" }, member.cookie)).status).toBe(403);
  });
});

describe("the access matrix over HTTP", () => {
  it("private is 404 to members; team and org access; sharing is the owner's", async () => {
    const team = await newTeam();
    const ada = await newUser({ team: team.slug });
    const bo = await newUser({ team: team.slug });
    const lead = await newUser({ team: team.slug, teamRole: "owner" });
    const cy = await newUser();

    const item = await createItem(ada.cookie, { team: team.slug, teamAccess: "none" });
    expect(item).toMatchObject({ ownerId: ada.user.id, teamId: team.id, teamAccess: "none", orgAccess: "none" });
    for (const u of [bo, lead, cy]) expect(await status(`/api/items/${item.id}`, { headers: u.cookie })).toBe(404);
    expect(await status(`/api/items/${item.id}`, { headers: admin })).toBe(200); // admin override

    const share = (who: Record<string, string>, json: unknown) => call(`/api/items/${item.id}/share`, { method: "POST", headers: who, body: JSON.stringify(json) });
    expect((await share(bo.cookie, { orgAccess: "read" })).status).toBe(404);
    await body(await share(ada.cookie, { teamAccess: "read" }));
    const got = await body<{ access: ResolvedAccess; item: OwnerItemMeta }>(await call(`/api/items/${item.id}`, { headers: bo.cookie }));
    expect(got.access).toMatchObject({ role: "view", write: false, member: true });
    expect(got.item.viewToken).toBeNull();
    expect(await status(`/api/items/${item.id}`, { method: "PATCH", headers: bo.cookie, body: '{"title":"x"}' })).toBe(403);
    expect(await status(`/api/items/${item.id}`, { method: "PATCH", headers: bo.cookie, body: JSON.stringify({ icon: { kind: "emoji", value: "😀" } }) })).toBe(403);
    expect((await share(bo.cookie, { orgAccess: "read" })).status).toBe(403);
    expect(await status(`/api/items/${item.id}`, { headers: cy.cookie })).toBe(404);
    // The team owner manages it now (U3).
    await body(await share(lead.cookie, { teamAccess: "write", orgAccess: "read" }));
    expect(await status(`/api/items/${item.id}`, { method: "PATCH", headers: bo.cookie, body: '{"title":"by bo"}' })).toBe(200);
    expect((await body<{ access: ResolvedAccess }>(await call(`/api/items/${item.id}`, { headers: cy.cookie }))).access.role).toBe("view");
    expect(await status(`/api/items/${item.id}`, { method: "DELETE", headers: bo.cookie })).toBe(403);
    // Moving into a team needs membership; transfer needs an active user.
    const other = await newTeam();
    expect((await share(ada.cookie, { team: other.slug })).status).toBe(403);
    expect((await share(ada.cookie, { ownerId: "usr_0zzzzzzzzzzzzzzzzzzzzzzzzz" })).status).toBe(400);
    const handed = await body<{ item: OwnerItemMeta }>(await share(ada.cookie, { ownerId: null }));
    expect(handed.item).toMatchObject({ ownerId: null, teamId: team.id });
  });

  it("listing: visibility, scopes, owner names and team slugs", async () => {
    const team = await newTeam();
    const ada = await newUser({ team: team.slug });
    const bo = await newUser({ team: team.slug });
    const tag = unique("tag");
    const priv = await createItem(ada.cookie, { tags: [tag] });
    const shared = await createItem(ada.cookie, { tags: [tag], team: team.slug });
    const org = await createItem(bo.cookie, { tags: [tag], orgAccess: "read" });
    const list = async (who: Record<string, string>, q = "") =>
      (await body<{ items: ListRow[] }>(await call(`/api/items?tag=${tag}${q}`, { headers: who }))).items;
    // Each item reaches the index through ItemDO's outbox, pushed right after the write.
    expect((await list(ada.cookie)).map((r) => r.id).sort()).toEqual([priv.id, shared.id, org.id].sort());
    expect((await list(bo.cookie)).map((r) => r.id).sort()).toEqual([shared.id, org.id].sort());
    expect((await list(bo.cookie, "&scope=mine")).map((r) => r.id)).toEqual([org.id]);
    expect((await list(bo.cookie, `&team=${team.slug}`)).map((r) => r.id)).toEqual([shared.id]);
    expect((await list(bo.cookie)).find((r) => r.id === shared.id)).toMatchObject({ ownerName: ada.user.name, teamSlug: team.slug, teamAccess: "write" });
    expect((await call("/api/items?scope=all", { headers: bo.cookie })).status).toBe(403);
    expect((await list(admin, "&scope=all")).length).toBe(3);
  });

  it("team service tokens create team-owned items and can't open caps", async () => {
    const team = await newTeam();
    const lead = await newUser({ team: team.slug, teamRole: "owner" });
    const member = await newUser({ team: team.slug });
    expect((await post("/api/tokens", { name: "bot", team: team.slug }, member.cookie)).status).toBe(403);
    const bot = await body<{ token: string; record: { teamId: string; actor: string } }>(await post("/api/tokens", { name: "bot", team: team.slug }, lead.cookie), 201);
    expect(bot.record).toMatchObject({ teamId: team.id, actor: "token:bot" });
    const auth = { Authorization: `Bearer ${bot.token}` };
    const item = await createItem(auth);
    expect(item).toMatchObject({ ownerId: null, teamId: team.id, teamAccess: "write", createdBy: { actor: "token:bot" } });
    expect(await status(`/api/items/${item.id}/open`, { method: "POST", headers: auth, body: "{}" })).toBe(403);
    expect((await body<{ access: ResolvedAccess }>(await call(`/api/items/${item.id}`, { headers: member.cookie }))).access.role).toBe("edit");
    expect((await body<{ access: ResolvedAccess }>(await call(`/api/items/${item.id}`, { headers: lead.cookie }))).access.role).toBe("owner");
    // Its token list shows to the team's owner.
    expect((await body<{ tokens: { name: string }[] }>(await call("/api/tokens", { headers: lead.cookie }))).tokens.map((t) => t.name)).toContain("bot");
  });

  it("caps: member caps are capped at 24 h; an access change fences cap sockets, not link sockets", async () => {
    const team = await newTeam();
    const ada = await newUser({ team: team.slug });
    const bo = await newUser({ team: team.slug });
    const item = await createItem(ada.cookie, { team: team.slug, linkAccess: "read" });
    const open = async (who: Record<string, string>) =>
      body<{ url: string; expiresAt: string }>(await call(`/api/items/${item.id}/open`, { method: "POST", headers: who, body: JSON.stringify({ ttl: "7d" }) }));
    const hours = (iso: string) => (Date.parse(iso) - Date.now()) / 3_600_000;
    expect(hours((await open(ada.cookie)).expiresAt)).toBeGreaterThan(24 * 6);
    const boCap = await open(bo.cookie);
    expect(hours(boCap.expiresAt)).toBeLessThanOrEqual(24);

    const socket = async (url: string) => {
      const res = await SELF.fetch(`${new URL(url).origin}${new URL(url).pathname}_ws`, { headers: { Upgrade: "websocket" } });
      expect(res.status).toBe(101);
      const ws = res.webSocket!;
      ws.accept();
      const closed = new Promise<number>((resolve) => ws.addEventListener("close", (e) => resolve(e.code)));
      return { ws, closed };
    };
    const meta = (await body<{ item: OwnerItemMeta }>(await call(`/api/items/${item.id}`, { headers: ada.cookie }))).item;
    const cap = await socket(boCap.url);
    const link = await socket(`${ORIGIN}/s/${meta.viewToken}/`);
    let linkClosed = false;
    void link.closed.then(() => (linkClosed = true));
    await body(await call(`/api/items/${item.id}/share`, { method: "POST", headers: ada.cookie, body: '{"orgAccess":"read"}' }));
    expect(await cap.closed).toBe(CLOSE.forbidden);
    await new Promise((r) => setTimeout(r, 50));
    expect(linkClosed).toBe(false);
    link.ws.close();
  });
});

describe("CLI device flow", () => {
  it("start, approve in the browser, poll once for the token", async () => {
    const u = await newUser();
    const start = await body<{ deviceCode: string; userCode: string; verificationUrl: string; interval: number; expiresIn: number }>(
      await post("/api/auth/device", { clientName: "gunk cli on test" }),
    );
    expect(start).toMatchObject({ interval: 5, expiresIn: 600 });
    expect(start.verificationUrl).toBe(`${ORIGIN}/_/device?code=${start.userCode}`);
    const poll = () => post("/api/auth/device/token", { deviceCode: start.deviceCode });
    expect((await body<{ error: { details: { reason: string } } }>(await poll(), 400)).error.details.reason).toBe("authorization_pending");

    const peek = await body<{ device: { clientName: string; status: string } }>(await post("/api/auth/device/approve", { userCode: start.userCode.toLowerCase() }, u.cookie));
    expect(peek.device).toMatchObject({ clientName: "gunk cli on test", status: "pending" });
    expect((await post("/api/auth/device/approve", { userCode: start.userCode, approve: true })).status).toBe(401);
    await body(await post("/api/auth/device/approve", { userCode: start.userCode, approve: true }, u.cookie));

    const done = await body<{ token: string; user: { id: string } }>(await poll());
    expect(done.user.id).toBe(u.user.id);
    expect((await body<{ error: { details: { reason: string } } }>(await poll(), 400)).error.details.reason).toBe("expired");
    const who = await body<{ user: { id: string }; scope: string; via: string }>(await call("/api/session", { headers: { Authorization: `Bearer ${done.token}` } }));
    expect(who).toMatchObject({ user: { id: u.user.id }, scope: "rw", via: "token" });
  });
});

// ---------------------------------------------------------------------------
// GitHub, faked

describe("GitHub sign-in", () => {
  it("not invited by default; an invite signs up with the identity; then it signs in", async () => {
    const id = 1000 + next();
    const email = `${unique("gh")}@example.com`;
    fakeGitHub({ id, login: `octo${id}`, name: "Octo Cat", emails: [{ email, verified: true, primary: true }] });
    const refused = await githubFlow("return=/_/items");
    expect(location(refused)).toBe("/_/login?error=not_invited");
    expect(refused.headers.get("set-cookie")).toContain("gunk_oauth=;");

    const inv = await body<{ url: string }>(await post("/api/invites", { email }, admin), 201);
    const joined = await githubFlow(`return=/_/items&invite=${encodeURIComponent(inv.url.split("#")[1]!)}`);
    expect(location(joined)).toBe("/_/items");
    const session = joined.headers.getSetCookie().find((c) => c.startsWith("gunk_session="))!;
    const me = await body<{ user: UserRecord }>(await call("/api/session", { headers: { Cookie: session.split(";")[0]!, ...browser } }));
    expect(me.user).toMatchObject({ email, name: "Octo Cat", identities: [{ provider: "github", login: `octo${id}` }] });

    const again = await githubFlow("return=/_/");
    expect(location(again)).toBe("/_/");
    expect(again.headers.getSetCookie().some((c) => c.startsWith("gunk_session="))).toBe(true);
  });

  it("a verified email links to an existing user; unverified doesn't", async () => {
    const u = await newUser();
    const id = 2000 + next();
    fakeGitHub({ id, login: `x${id}`, name: "X", emails: [{ email: u.email, verified: false, primary: true }] });
    expect(location(await githubFlow("return=/_/"))).toBe("/_/login?error=not_invited");
    fakeGitHub({ id, login: `x${id}`, name: "X", emails: [{ email: "Other@Example.com", verified: true, primary: true }, { email: u.email.toUpperCase(), verified: true, primary: false }] });
    expect(location(await githubFlow("return=/_/"))).toBe("/_/");
    const users = await body<{ users: UserRecord[] }>(await call("/api/users", { headers: admin }));
    expect(users.users.find((x) => x.id === u.user.id)!.identities).toEqual([{ provider: "github", login: `x${id}` }]);
  });

  it("allowlist: JIT for an allowed domain or org; link mode; state and code checks", async () => {
    const domain = `${unique("acme")}.com`;
    await body(await call("/api/settings", { method: "PATCH", headers: admin, body: JSON.stringify({ signup: "allowlist", allowedEmailDomains: [domain], allowedGithubOrgs: ["acme-org"] }) }));
    try {
      const id = 3000 + next();
      fakeGitHub({ id, login: `j${id}`, name: "", emails: [{ email: `j${id}@${domain}`, verified: true, primary: true }] });
      expect(location(await githubFlow("return=/_/"))).toBe("/_/");
      const byOrg = 4000 + next();
      fakeGitHub({ id: byOrg, login: `o${byOrg}`, name: "Org Person", emails: [], orgs: ["acme-org"] });
      const start = await call("/api/auth/github", { headers: { "Sec-Fetch-Site": "same-origin" } });
      expect(new URL(location(start)).searchParams.get("scope")).toContain("read:org");
      expect(location(await githubFlow("return=/_/"))).toBe("/_/");
      const users = (await body<{ users: UserRecord[] }>(await call("/api/users", { headers: admin }))).users;
      expect(users.find((x) => x.email === `j${id}@${domain}`)).toMatchObject({ name: `j${id}`, role: "member" });
      expect(users.find((x) => x.name === "Org Person")).toMatchObject({ email: null });
    } finally {
      await call("/api/settings", { method: "PATCH", headers: admin, body: JSON.stringify({ signup: "invite", allowedEmailDomains: [], allowedGithubOrgs: [] }) });
    }

    // Link mode attaches to the signed-in user, and lands back on `return`.
    const u = await newUser();
    const id = 5000 + next();
    fakeGitHub({ id, login: `l${id}`, name: "L", emails: [] });
    const linked = await githubFlow("return=/_/settings&mode=link", { Cookie: u.cookie.Cookie! });
    expect(location(linked)).toBe("/_/settings");
    const me = await body<{ user: UserRecord }>(await call("/api/session", { headers: u.cookie }));
    expect(me.user.identities).toEqual([{ provider: "github", login: `l${id}` }]);

    // A bad code or a forged state never signs anyone in.
    expect(location(await githubFlow("return=/_/", {}, "bad-code"))).toBe("/_/login?error=github");
    const start = await call("/api/auth/github", { headers: { "Sec-Fetch-Site": "same-origin" } });
    const cookie = start.headers.get("set-cookie")!.split(";")[0]!;
    const forged = await call("/api/auth/github/callback?code=good-code&state=forged", { headers: { Cookie: cookie } });
    expect(location(forged)).toBe("/_/login?error=state");
    expect(location(await call("/api/auth/github/callback?code=good-code&state=x"))).toBe("/_/login?error=state");
    // An unsafe return is replaced.
    const evil = await call("/api/auth/github?return=//evil.test/", { headers: { "Sec-Fetch-Site": "same-origin" } });
    expect(evil.status).toBe(302);
  });
});

describe("providers", () => {
  it("says what the login page offers", async () => {
    expect(await body(await call("/api/auth/providers"))).toEqual({ github: true, githubAuthorizeUrl: "https://github.test/login/oauth/authorize", password: true, legacyPassword: true, orgName: expect.any(String) });
  });
});

it("validates document icons and mirrors icon-only changes and clears", async () => {
  const tag = `icon-${next()}`;
  const item = await createItem(admin, { tags: [tag] });
  const path = `/api/items/${item.id}`;
  const patch = (icon: unknown) => call(path, { method: "PATCH", headers: admin, body: JSON.stringify({ icon }) });
  const listed = async () => (await body<{ items: ListRow[] }>(await call(`/api/items?tag=${tag}`, { headers: admin }))).items[0]!;
  for (const icon of [false, {}, { kind: "url", value: "x" }, { kind: "phosphor", value: "Book--Open" },
    { kind: "emoji", value: "⭐\uFE0F\uFE0F" }, { kind: "emoji", value: "1\uFE0F" },
    { kind: "emoji", value: "a" }, { kind: "emoji", value: "😀😀" }, { kind: "image", value: "https://example.org/icon.webp" },
    { kind: "image", value: "data:image/webp;base64,YWJj" }, { kind: "image", value: "data:image/webp;base64,UklGRiIAAABXRUJQVlA4" + "A".repeat(8192) }]) {
    expect((await patch(icon)).status).toBe(400);
  }
  let version = item.metaVersion;
  for (const icon of [
    { kind: "phosphor", value: "book-open" },
    { kind: "emoji", value: "👩🏽‍💻" },
    { kind: "emoji", value: "🇩🇰" },
    { kind: "image", value: "data:image/webp;base64,UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA" },
    null,
  ]) {
    const changed = (await body<{ item: OwnerItemMeta }>(await patch(icon))).item;
    expect(changed.metaVersion).toBe(++version);
    expect(changed.icon).toEqual(icon ?? undefined);
    expect((await listed()).icon).toEqual(icon ?? undefined);
    expect((await body<{ item: OwnerItemMeta }>(await call(path, { headers: admin }))).item.icon).toEqual(icon ?? undefined);
  }
});
