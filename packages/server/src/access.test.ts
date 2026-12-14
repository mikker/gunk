import { describe, expect, test } from "bun:test";
import { LEGACY_OWNER_ID, type Grant, type ItemMeta, type TokenScope } from "@goop/shared";
import { accessForBasis, resolveGrant, userAccess, type LinkSecrets } from "./access";

const FAR = Date.now() + 3_600_000; // a cap expiry; access.ts never reads it

const meta = (over: Partial<ItemMeta> = {}): ItemMeta => ({
  id: "x",
  slug: null,
  title: "t",
  tags: [],
  linkAccess: "write",
  viewTokenGen: 0,
  editTokenGen: 0,
  accessVersion: 3,
  ownerId: LEGACY_OWNER_ID,
  teamId: null,
  teamAccess: "none",
  orgAccess: "none",
  pinned: false,
  expiresAt: null,
  deletingAt: null,
  textRev: 0,
  dataRev: 0,
  metaVersion: 1,
  hasIndexHtml: false,
  fileCount: 0,
  totalBytes: 0,
  createdBy: { actor: "owner" },
  updatedBy: { actor: "owner" },
  createdAt: "",
  updatedAt: "",
  ...over,
});
const secrets: LinkSecrets = { view: "V".repeat(43), viewGen: 0, edit: "E".repeat(43), editGen: 0 };
const owner = (scope: TokenScope): Extract<Grant, { kind: "user" }> => ({ kind: "user", uid: LEGACY_OWNER_ID, admin: true, teams: {}, scope });
const role = (m: ItemMeta, g: Grant) => {
  const r = resolveGrant(m, g, secrets);
  return r.ok ? `${r.value.access.role}:${r.value.access.write}` : r.error.code;
};

test("the rpc.ts table", () => {
  const m = meta();
  expect(role(m, owner("admin"))).toBe("owner:true");
  expect(role(m, owner("rw"))).toBe("owner:true");
  expect(role(m, owner("ro"))).toBe("owner:false");
  expect(role(m, { kind: "cap", uid: LEGACY_OWNER_ID, role: "owner", accessVersion: 3, expiresAt: FAR })).toBe("owner:true");
  expect(role(m, { kind: "cap", uid: LEGACY_OWNER_ID, role: "view", accessVersion: 3, expiresAt: FAR })).toBe("view:false");
  expect(role(m, { kind: "cap", uid: LEGACY_OWNER_ID, role: "owner", accessVersion: 2, expiresAt: FAR })).toBe("forbidden");
  expect(role(m, { kind: "link", secret: secrets.edit })).toBe("edit:true");
  expect(role(m, { kind: "link", secret: secrets.view })).toBe("view:false");
  expect(role(m, { kind: "link", secret: "x".repeat(43) })).toBe("forbidden");
  expect(role(meta({ linkAccess: "read" }), { kind: "link", secret: secrets.edit })).toBe("forbidden");
  expect(role(meta({ linkAccess: "read" }), { kind: "link", secret: secrets.view })).toBe("view:false");
  expect(role(meta({ linkAccess: "none" }), { kind: "link", secret: secrets.view })).toBe("forbidden");
  expect(role(meta({ deletingAt: "now" }), owner("admin"))).toBe("gone");
  expect(role(meta({ editTokenGen: 1 }), { kind: "link", secret: secrets.edit })).toBe("forbidden");
});

// PLAN-AUTH §3.2: every cell of the matrix. Columns are the grants below; a
// cell is "<role>:<write>" or the error code.
const A = "usr_a"; // the item's owner
const T = "team_t";
const grants: Record<string, Grant> = {
  admin: { kind: "user", uid: "usr_admin", admin: true, teams: {}, scope: "rw" },
  owner: { kind: "user", uid: A, admin: false, teams: {}, scope: "rw" },
  tOwner: { kind: "user", uid: "usr_o", admin: false, teams: { [T]: "owner" }, scope: "rw" },
  tMember: { kind: "user", uid: "usr_m", admin: false, teams: { [T]: "member" }, scope: "rw" },
  other: { kind: "user", uid: "usr_z", admin: false, teams: { team_other: "owner" }, scope: "rw" },
  tToken: { kind: "user", uid: null, admin: false, teams: { [T]: "member" }, scope: "rw" },
  xToken: { kind: "user", uid: null, admin: false, teams: { team_other: "member" }, scope: "rw" },
};
const N = "not_found";
const matrix: [string, Partial<ItemMeta>, Record<keyof typeof grants, string>][] = [
  ["private", { ownerId: A }, { admin: "owner:true", owner: "owner:true", tOwner: N, tMember: N, other: N, tToken: N, xToken: N }],
  ["personal, filed in a team with no access", { ownerId: A, teamId: T, teamAccess: "none" }, { admin: "owner:true", owner: "owner:true", tOwner: N, tMember: N, other: N, tToken: N, xToken: N }],
  ["personal, team read", { ownerId: A, teamId: T, teamAccess: "read" }, { admin: "owner:true", owner: "owner:true", tOwner: "owner:true", tMember: "view:false", other: N, tToken: "view:false", xToken: N }],
  ["personal, team write", { ownerId: A, teamId: T, teamAccess: "write" }, { admin: "owner:true", owner: "owner:true", tOwner: "owner:true", tMember: "edit:true", other: N, tToken: "edit:true", xToken: N }],
  ["team-owned, no member access", { ownerId: null, teamId: T, teamAccess: "none" }, { admin: "owner:true", owner: N, tOwner: "owner:true", tMember: N, other: N, tToken: N, xToken: N }],
  ["team-owned, team read", { ownerId: null, teamId: T, teamAccess: "read" }, { admin: "owner:true", owner: N, tOwner: "owner:true", tMember: "view:false", other: N, tToken: "view:false", xToken: N }],
  ["team-owned, team write", { ownerId: null, teamId: T, teamAccess: "write" }, { admin: "owner:true", owner: N, tOwner: "owner:true", tMember: "edit:true", other: N, tToken: "edit:true", xToken: N }],
  ["org read", { ownerId: A, orgAccess: "read" }, { admin: "owner:true", owner: "owner:true", tOwner: "view:false", tMember: "view:false", other: "view:false", tToken: N, xToken: N }],
  ["org write", { ownerId: A, orgAccess: "write" }, { admin: "owner:true", owner: "owner:true", tOwner: "edit:true", tMember: "edit:true", other: "edit:true", tToken: N, xToken: N }],
  ["team read + org write: the highest wins", { ownerId: A, teamId: T, teamAccess: "read", orgAccess: "write" }, { admin: "owner:true", owner: "owner:true", tOwner: "owner:true", tMember: "edit:true", other: "edit:true", tToken: "view:false", xToken: N }],
  ["team write + org read", { ownerId: null, teamId: T, teamAccess: "write", orgAccess: "read" }, { admin: "owner:true", owner: "view:false", tOwner: "owner:true", tMember: "edit:true", other: "view:false", tToken: "edit:true", xToken: N }],
];

describe("the user matrix (U1–U7)", () => {
  for (const [name, over, want] of matrix) {
    test(name, () => {
      const m = meta(over);
      const got = Object.fromEntries(Object.entries(grants).map(([g, grant]) => [g, role(m, grant)]));
      expect(got).toEqual(want);
    });
  }

  test("an ro scope never writes, whatever the role", () => {
    for (const [, over] of matrix) {
      for (const grant of Object.values(grants)) {
        const r = resolveGrant(meta(over), { ...grant, scope: "ro" } as Grant, secrets);
        if (r.ok) expect(r.value.access.write).toBe(false);
      }
    }
  });

  test("user grants are members; caps and links are not", () => {
    const r = resolveGrant(meta(), owner("rw"), secrets);
    expect(r.ok && r.value.access.member).toBe(true);
    const cap = resolveGrant(meta(), { kind: "cap", uid: LEGACY_OWNER_ID, role: "edit", accessVersion: 3, expiresAt: FAR }, secrets);
    expect(cap.ok && cap.value.access).toEqual({ role: "edit", write: true, member: false, accessVersion: 3 });
    const link = resolveGrant(meta(), { kind: "link", secret: secrets.edit }, secrets);
    expect(link.ok && link.value.access.member).toBe(false);
  });

  test("userAccess names the rule, preferring the admin override and ownership", () => {
    expect(userAccess(meta({ ownerId: A }), grants.owner as never)?.rule).toBe("owner");
    expect(userAccess(meta({ ownerId: A }), { uid: A, admin: true, teams: {} })?.rule).toBe("admin");
    expect(userAccess(meta({ ownerId: null, teamId: T }), grants.tOwner as never)?.rule).toBe("team_owner");
    expect(userAccess(meta({ ownerId: A, teamId: T, teamAccess: "write" }), grants.tMember as never)?.rule).toBe("team");
    expect(userAccess(meta({ ownerId: A, orgAccess: "read" }), grants.other as never)?.rule).toBe("org");
    expect(userAccess(meta({ ownerId: A }), grants.other as never)).toBeNull();
  });
});

describe("caps", () => {
  test("new caps carry their role; any accessVersion change fences them", () => {
    for (const r of ["owner", "edit", "view"] as const) {
      expect(role(meta(), { kind: "cap", uid: "usr_m", role: r, accessVersion: 3, expiresAt: FAR })).toBe(`${r}:${r !== "view"}`);
      expect(role(meta(), { kind: "cap", uid: "usr_m", role: r, accessVersion: 4, expiresAt: FAR })).toBe("forbidden");
    }
  });

  test("legacy caps resolve through the same path once parsed (read -> view, write -> owner)", () => {
    // parseCapability maps them; the grant the Worker builds is an ordinary cap grant.
    expect(role(meta(), { kind: "cap", uid: LEGACY_OWNER_ID, role: "view", accessVersion: 3, expiresAt: FAR })).toBe("view:false");
    expect(role(meta(), { kind: "cap", uid: LEGACY_OWNER_ID, role: "owner", accessVersion: 3, expiresAt: FAR })).toBe("owner:true");
  });

  test("a deleted item is gone for every grant", () => {
    for (const g of [...Object.values(grants), { kind: "cap", uid: A, role: "owner", accessVersion: 3, expiresAt: FAR } as Grant]) {
      expect(role(meta({ deletingAt: "now" }), g)).toBe("gone");
    }
  });
});

test("sockets: link bases lose access on rotation or access change; owner caps on any access change", () => {
  expect(accessForBasis(meta({ editTokenGen: 1 }), { kind: "link", link: "edit", gen: 0 })).toBeNull();
  expect(accessForBasis(meta({ linkAccess: "read" }), { kind: "link", link: "edit", gen: 0 })).toBeNull();
  expect(accessForBasis(meta({ linkAccess: "read" }), { kind: "link", link: "view", gen: 0 })?.role).toBe("view");
  expect(accessForBasis(meta({ accessVersion: 9 }), { kind: "cap", role: "owner", accessVersion: 9 })).toEqual({ role: "owner", write: true, member: false, accessVersion: 9 });
  expect(accessForBasis(meta({ accessVersion: 9 }), { kind: "cap", role: "owner", accessVersion: 8 })).toBeNull();
  expect(accessForBasis(meta({ accessVersion: 9 }), owner("rw"))?.write).toBe(true);
  // A user basis re-resolves through the matrix: a member who lost team access loses the socket.
  const member = grants.tMember as Extract<Grant, { kind: "user" }>;
  expect(accessForBasis(meta({ ownerId: A, teamId: T, teamAccess: "write" }), member)?.role).toBe("edit");
  expect(accessForBasis(meta({ ownerId: A, teamId: T, teamAccess: "none" }), member)).toBeNull();
});
