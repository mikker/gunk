import type { SessionInfo, UserRecord } from "@gunk/shared";
import { expect, test } from "bun:test";
import { toMe } from "./me";

const ADA: UserRecord = {
  id: "usr_1",
  name: "Ada Lovelace",
  email: "ada@x.io",
  role: "member",
  status: "active",
  hasPassword: true,
  identities: [],
  createdAt: "2026-01-01T00:00:00Z",
  lastLoginAt: null,
};
const session = (s: Partial<SessionInfo>): SessionInfo => ({
  authenticated: true,
  actor: "user:usr_1",
  user: ADA,
  teams: [],
  admin: false,
  scope: "rw",
  via: "session",
  ...s,
});

test("signed out", () => {
  expect(toMe({ authenticated: false })).toBeNull();
});

test("a user session", () => {
  const me = toMe(session({ teams: [{ id: "team_a", slug: "a", name: "A", role: "owner" }] }))!;
  expect(me).toMatchObject({ uid: "usr_1", name: "Ada Lovelace", email: "ada@x.io", admin: false, scope: "rw", user: ADA });
  expect(me.teams).toEqual({ team_a: "owner" });
  expect(me.teamList).toEqual([{ id: "team_a", slug: "a", name: "A", role: "owner" }]);
});

test("a user without a name goes by their email", () => {
  expect(toMe(session({ user: { ...ADA, name: "" } }))!.name).toBe("ada@x.io");
});

test("a team service token has no person", () => {
  const me = toMe(session({ actor: "token:ci", user: null, teams: [{ id: "team_a", slug: "a", name: "A", role: "member" }], via: "token" }))!;
  expect(me).toMatchObject({ uid: null, name: "Team token", admin: false, teams: { team_a: "member" } });
});
