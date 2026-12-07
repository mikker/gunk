import { expect, test } from "bun:test";
import { parseTeams, toMe } from "./me";

test("a server from before users reads as the legacy owner", () => {
  expect(toMe({ authenticated: false })).toBeNull();
  const me = toMe({ authenticated: true, actor: "owner", scope: "admin", via: "session" })!;
  expect(me).toMatchObject({ uid: "usr_owner", name: "Owner", admin: true, scope: "admin", legacy: true, teams: {} });
});

test("a user session", () => {
  const me = toMe({
    authenticated: true,
    user: { id: "usr_1", name: "Ada Lovelace", email: "ada@x.io", role: "member" },
    teams: { team_a: "owner", team_b: "nonsense" },
    scope: "rw",
    via: "session",
  })!;
  expect(me).toMatchObject({ uid: "usr_1", name: "Ada Lovelace", email: "ada@x.io", admin: false, legacy: false, user: null });
  expect(me.teams).toEqual({ team_a: "owner" });
});

test("admin from the role when the session doesn't say", () => {
  const me = toMe({ authenticated: true, user: { id: "usr_1", name: "A", role: "admin", identities: [] } as never })!;
  expect(me.admin).toBe(true);
  expect(me.scope).toBe("admin");
  expect(me.user).not.toBeNull();
});

test("teams as a list", () => {
  expect(parseTeams([{ id: "team_a", role: "member", slug: "a", name: "A" }, { teamId: "team_b", role: "owner" }, { id: "x" }, null])).toEqual([
    { id: "team_a", role: "member", slug: "a", name: "A" },
    { id: "team_b", role: "owner" },
  ]);
  expect(parseTeams(undefined)).toEqual([]);
});

test("a team service token has no person", () => {
  const me = toMe({ authenticated: true, user: null, teams: [{ id: "team_a", slug: "a", name: "A", role: "member" }], scope: "rw" })!;
  expect(me).toMatchObject({ uid: null, admin: false, legacy: false, teams: { team_a: "member" } });
});
