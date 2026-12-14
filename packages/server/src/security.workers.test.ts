// The Wave 2 security review's fixes, over HTTP: what only a browser session
// may do (device approval, email and password changes), GitHub auto-linking
// only to verified emails, admin powers only with admin scope, team service
// tokens and archived teams, and who may change an item's owner. Its own file,
// so its sign-ups have their own isolate's login limiter.

import type { OwnerItemMeta, UserRecord } from "@goop/shared";
import { afterEach, describe, expect, it } from "vitest";
import {
  admin,
  body,
  browser,
  call,
  createItem,
  fakeGitHub,
  githubFlow,
  location,
  newTeam,
  newUser,
  next,
  post,
  restoreFetch,
  status,
  unique,
} from "./testing/http";

afterEach(restoreFetch);

/** A user who signed up through GitHub with an invite: no password. Their cookie, record and an rw token. */
async function githubOnlyUser() {
  const id = 7000 + next();
  const email = `${unique("gho")}@example.com`;
  fakeGitHub({ id, login: `g${id}`, name: "GitHub Only", emails: [{ email, verified: true, primary: true }] });
  const inv = await body<{ url: string }>(await post("/api/invites", {}, admin), 201);
  const r = await githubFlow(`return=/_/&invite=${encodeURIComponent(inv.url.split("#")[1]!)}`);
  const session = r.headers.getSetCookie().find((c) => c.startsWith("goop_session="))!;
  const cookie = { Cookie: session.split(";")[0]!, ...browser };
  const user = (await body<{ user: UserRecord }>(await call("/api/session", { headers: cookie }))).user;
  const tok = await body<{ token: string }>(await post("/api/tokens", { name: unique("rw"), scope: "rw" }, cookie), 201);
  return { email, cookie, user, bearer: { Authorization: `Bearer ${tok.token}` } };
}

const tokenOf = async (cookie: Record<string, string>, scope: "rw" | "ro" | "admin", extra: Record<string, unknown> = {}) =>
  ({ Authorization: `Bearer ${(await body<{ token: string }>(await post("/api/tokens", { name: unique(scope), scope, ...extra }, cookie), 201)).token}` });

describe("tokens can't do what only the browser may", () => {
  it("device approval takes a cookie session; rw and ro tokens are refused, peek included", async () => {
    const u = await newUser();
    const start = await body<{ userCode: string; deviceCode: string }>(await post("/api/auth/device", { clientName: "cli", scope: "admin" }));
    for (const scope of ["rw", "ro"] as const) {
      const t = await tokenOf(u.cookie, scope);
      expect((await post("/api/auth/device/approve", { userCode: start.userCode }, t)).status).toBe(403);
      expect((await post("/api/auth/device/approve", { userCode: start.userCode, approve: true }, t)).status).toBe(403);
    }
    // An admin's rw token can't either; their browser session can, and gets the admin scope asked for.
    const boss = await newUser({ role: "admin" });
    expect((await post("/api/auth/device/approve", { userCode: start.userCode, approve: true }, await tokenOf(boss.cookie, "rw"))).status).toBe(403);
    expect((await body<{ device: { scope: string } }>(await post("/api/auth/device/approve", { userCode: start.userCode, approve: true }, boss.cookie))).device.scope).toBe("admin");
  });

  it("PATCH /api/me: a token may rename, but not change the email or set a password", async () => {
    const g = await githubOnlyUser();
    expect(g.user.hasPassword).toBe(false);
    const patch = (who: Record<string, string>, json: unknown) => call("/api/me", { method: "PATCH", headers: who, body: JSON.stringify(json) });
    expect((await body<{ user: UserRecord }>(await patch(g.bearer, { name: "Via Token" }))).user.name).toBe("Via Token");
    expect((await patch(g.bearer, { email: "attacker@example.com" })).status).toBe(403);
    expect((await patch(g.bearer, { password: { next: "taken over by a token" } })).status).toBe(403);
    // Sending the email unchanged isn't a change.
    expect((await patch(g.bearer, { name: "Again", email: g.email })).status).toBe(200);
    const after = (await body<{ user: UserRecord }>(await call("/api/session", { headers: g.cookie }))).user;
    expect(after).toMatchObject({ email: g.email, hasPassword: false });
    // The browser can set one (no current password to give).
    expect((await patch(g.cookie, { password: { next: "a password at last" } })).status).toBe(200);
  });

  it("a new email needs the current password when there is one", async () => {
    const u = await newUser();
    const patch = (json: unknown) => call("/api/me", { method: "PATCH", headers: u.cookie, body: JSON.stringify(json) });
    const next = `${unique("moved")}@example.com`;
    expect((await patch({ email: next })).status).toBe(403);
    expect((await patch({ email: next, currentPassword: "wrong wrong wrong" })).status).toBe(403);
    expect((await body<{ user: UserRecord }>(await patch({ email: next, currentPassword: "correct horse battery" }))).user.email).toBe(next);
  });
});

describe("GitHub auto-link needs a verified email", () => {
  it("an email typed into PATCH /api/me doesn't capture that person's GitHub sign-in", async () => {
    const squatter = await newUser();
    const victim = `${unique("newhire")}@corp.example`;
    await body(await call("/api/me", { method: "PATCH", headers: squatter.cookie, body: JSON.stringify({ email: victim, currentPassword: "correct horse battery" }) }));
    const id = 8000 + next();
    fakeGitHub({ id, login: `nh${id}`, name: "New Hire", emails: [{ email: victim, verified: true, primary: true }] });
    expect(location(await githubFlow("return=/_/"))).toBe("/_/login?error=not_invited");
    const users = (await body<{ users: UserRecord[] }>(await call("/api/users", { headers: admin }))).users;
    expect(users.find((x) => x.id === squatter.user.id)!.identities).toEqual([]);
  });

  it("nor does an email chosen on an open invite; an email-locked invite's does link", async () => {
    const victim = `${unique("newhire")}@corp.example`;
    const open = await body<{ url: string }>(await post("/api/invites", {}, admin), 201);
    const reg = await post("/api/auth/register", { invite: open.url.split("#")[1], name: "Squatter", email: victim, password: "correct horse battery" });
    const squatter = (await body<{ user: UserRecord }>(reg)).user;
    const id = 8500 + next();
    fakeGitHub({ id, login: `nh${id}`, name: "New Hire", emails: [{ email: victim, verified: true, primary: true }] });
    expect(location(await githubFlow("return=/_/"))).toBe("/_/login?error=not_invited");
    const users = (await body<{ users: UserRecord[] }>(await call("/api/users", { headers: admin }))).users;
    expect(users.find((x) => x.id === squatter.id)!.identities).toEqual([]);

    // The address an invite locked is the person's: GitHub links to it.
    const real = await newUser();
    const other = 8600 + next();
    fakeGitHub({ id: other, login: `r${other}`, name: "Real", emails: [{ email: real.email, verified: true, primary: true }] });
    expect(location(await githubFlow("return=/_/"))).toBe("/_/");
  });
});

describe("admin powers need admin scope", () => {
  it("an admin's rw and ro tokens don't reach another user's private item or list everything", async () => {
    const owner = await newUser();
    const item = await createItem(owner.cookie);
    const boss = await newUser({ role: "admin" });
    for (const scope of ["rw", "ro"] as const) {
      const t = await tokenOf(boss.cookie, scope);
      expect(await status(`/api/items/${item.id}`, { headers: t })).toBe(404);
      // (An ro token is refused any write before the item is looked at.)
      expect(await status(`/api/items/${item.id}`, { method: "DELETE", headers: t })).toBe(scope === "ro" ? 403 : 404);
      expect(await status("/api/items?scope=all", { headers: t })).toBe(403);
    }
    expect(await status(`/api/items/${item.id}`, { headers: await tokenOf(boss.cookie, "admin") })).toBe(200);
    expect(await status(`/api/items/${item.id}`, { headers: boss.cookie })).toBe(200);
  });
});

describe("team service tokens", () => {
  it("can't create items no one can reach, and stop when their team is archived", async () => {
    const team = await newTeam();
    const lead = await newUser({ team: team.slug, teamRole: "owner" });
    const bot = await tokenOf(lead.cookie, "rw", { team: team.slug });
    expect((await post("/api/items", { title: "x", teamAccess: "none" }, bot)).status).toBe(400);
    expect((await createItem(bot, { teamAccess: "read" })).teamAccess).toBe("read");

    await body(await call(`/api/teams/${team.id}`, { method: "PATCH", headers: lead.cookie, body: '{"archived":true}' }));
    expect(await status("/api/items", { headers: bot })).toBe(401);
    expect((await post("/api/items", { title: "x" }, bot)).status).toBe(401);
    await body(await call(`/api/teams/${team.id}`, { method: "PATCH", headers: admin, body: '{"archived":false}' }));
    expect(await status("/api/items", { headers: bot })).toBe(200);
  });
});

describe("changing an item's owner", () => {
  it("is the owner's or an admin's, not a team owner's", async () => {
    const team = await newTeam();
    const lead = await newUser({ team: team.slug, teamRole: "owner" });
    const member = await newUser({ team: team.slug });
    const item = await createItem(member.cookie, { team: team.slug, teamAccess: "read" });
    const share = (who: Record<string, string>, json: unknown) => call(`/api/items/${item.id}/share`, { method: "POST", headers: who, body: JSON.stringify(json) });
    // The team owner manages it (U3), but can't take it or give it away.
    expect((await share(lead.cookie, { teamAccess: "write" })).status).toBe(200);
    expect((await share(lead.cookie, { ownerId: lead.user.id })).status).toBe(403);
    expect((await share(lead.cookie, { ownerId: null })).status).toBe(403);
    // The owner can hand it to the team; then the team owner may give it to someone.
    expect((await share(member.cookie, { ownerId: null })).status).toBe(200);
    expect((await body<{ item: OwnerItemMeta }>(await share(lead.cookie, { ownerId: lead.user.id }))).item.ownerId).toBe(lead.user.id);
    expect((await body<{ item: OwnerItemMeta }>(await share(admin, { ownerId: member.user.id }))).item.ownerId).toBe(member.user.id);
  });
});
