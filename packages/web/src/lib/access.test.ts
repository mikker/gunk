import { describe, expect, test } from "bun:test";
import { audience, canEditMeta, canManage, rowAccess, rowRole } from "./access";

const me = { uid: "usr_a", admin: false, teams: { team_x: "member" as const, team_o: "owner" as const }, scope: "rw" as const };
const row = (r: Partial<{ ownerId: string | null; teamId: string | null; teamAccess: "none" | "read" | "write"; orgAccess: "none" | "read" | "write" }>) => ({
  ownerId: "usr_b",
  teamId: null,
  teamAccess: "none" as const,
  orgAccess: "none" as const,
  ...r,
});

describe("rowRole", () => {
  test("owner and admin", () => {
    expect(rowRole(row({ ownerId: "usr_a" }), me)).toBe("owner");
    expect(rowRole(row({}), { ...me, admin: true })).toBe("owner");
    expect(rowRole(row({}), me)).toBeNull();
  });
  test("team rules", () => {
    expect(rowRole(row({ teamId: "team_x", teamAccess: "read" }), me)).toBe("view");
    expect(rowRole(row({ teamId: "team_x", teamAccess: "write" }), me)).toBe("edit");
    expect(rowRole(row({ teamId: "team_x", teamAccess: "none" }), me)).toBeNull();
    // A team owner manages team-owned items and shared ones, not members' private ones.
    expect(rowRole(row({ ownerId: null, teamId: "team_o" }), me)).toBe("owner");
    expect(rowRole(row({ teamId: "team_o", teamAccess: "read" }), me)).toBe("owner");
    expect(rowRole(row({ teamId: "team_o", teamAccess: "none" }), me)).toBeNull();
  });
  test("org rules take the highest", () => {
    expect(rowRole(row({ orgAccess: "read" }), me)).toBe("view");
    expect(rowRole(row({ orgAccess: "write", teamId: "team_x", teamAccess: "read" }), me)).toBe("edit");
    expect(rowRole(row({ orgAccess: "write" }), { ...me, uid: null })).toBeNull();
  });
});

test("rowAccess: ro scope never writes", () => {
  expect(rowAccess(row({ ownerId: "usr_a" }), { ...me, scope: "ro" })).toMatchObject({ role: "owner", write: false });
  expect(rowAccess(row({ orgAccess: "read" }), me)).toMatchObject({ role: "view", write: false, member: true });
});

test("canManage and canEditMeta", () => {
  expect(canManage({ role: "owner", write: true })).toBe(true);
  expect(canManage({ role: "edit", write: true })).toBe(false);
  expect(canManage({ role: "owner", write: false })).toBe(false);
  expect(canEditMeta({ member: true, write: true })).toBe(true);
  expect(canEditMeta({ member: false, write: true })).toBe(false);
});

test("audience: the widest one", () => {
  const base = { linkAccess: "none" as const, teamId: null, teamAccess: "none" as const, orgAccess: "none" as const };
  expect(audience(base)).toBe("private");
  expect(audience({ ...base, teamId: "t", teamAccess: "read" })).toBe("team");
  expect(audience({ ...base, teamId: "t", teamAccess: "read", orgAccess: "read" })).toBe("org");
  expect(audience({ ...base, orgAccess: "read", linkAccess: "read" })).toBe("link");
});

test("teamChange", async () => {
  const { teamChange } = await import("./access");
  expect(teamChange({ teamId: null, teamAccess: "none" }, "team_1")).toEqual({ teamId: "team_1", teamAccess: "write" });
  expect(teamChange({ teamId: "team_0", teamAccess: "read" }, "team_1")).toEqual({ teamId: "team_1", teamAccess: "read" });
  expect(teamChange({ teamId: "team_0", teamAccess: "read" }, null)).toEqual({ teamId: null, teamAccess: "none" });
});

test("teamChoices", async () => {
  const { teamChoices } = await import("./access");
  const teams = [{ id: "a" }, { id: "b" }, { id: "c" }];
  expect(teamChoices(teams, { admin: false, teams: { a: "member" } }, "c").map((t) => t.id)).toEqual(["a", "c"]);
  expect(teamChoices(teams, { admin: true, teams: {} }, null)).toHaveLength(3);
});
