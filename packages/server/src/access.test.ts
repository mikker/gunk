import { expect, test } from "bun:test";
import { LEGACY_OWNER_ID, type Grant, type ItemMeta, type TokenScope } from "@gunk/shared";
import { accessForBasis, resolveGrant, type LinkSecrets } from "./access";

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
  expect(role(m, { kind: "cap", uid: LEGACY_OWNER_ID, role: "owner", accessVersion: 3 })).toBe("owner:true");
  expect(role(m, { kind: "cap", uid: LEGACY_OWNER_ID, role: "view", accessVersion: 3 })).toBe("view:false");
  expect(role(m, { kind: "cap", uid: LEGACY_OWNER_ID, role: "owner", accessVersion: 2 })).toBe("forbidden");
  expect(role(m, { kind: "link", secret: secrets.edit })).toBe("edit:true");
  expect(role(m, { kind: "link", secret: secrets.view })).toBe("view:false");
  expect(role(m, { kind: "link", secret: "x".repeat(43) })).toBe("forbidden");
  expect(role(meta({ linkAccess: "read" }), { kind: "link", secret: secrets.edit })).toBe("forbidden");
  expect(role(meta({ linkAccess: "read" }), { kind: "link", secret: secrets.view })).toBe("view:false");
  expect(role(meta({ linkAccess: "none" }), { kind: "link", secret: secrets.view })).toBe("forbidden");
  expect(role(meta({ deletingAt: "now" }), owner("admin"))).toBe("gone");
  expect(role(meta({ editTokenGen: 1 }), { kind: "link", secret: secrets.edit })).toBe("forbidden");
});

test("user grants: admin override and ownership only, for now (U1, U2)", () => {
  const user = (uid: string | null, admin: boolean): Grant => ({ kind: "user", uid, admin, teams: {}, scope: "rw" });
  expect(role(meta(), user("usr_someone", true))).toBe("owner:true");
  expect(role(meta({ ownerId: "usr_me" }), user("usr_me", false))).toBe("owner:true");
  expect(role(meta(), user("usr_me", false))).toBe("not_found");
  expect(role(meta({ ownerId: null, teamId: "team_x" }), user(null, false))).toBe("not_found");
  const r = resolveGrant(meta(), owner("rw"), secrets);
  expect(r.ok && r.value.access.member).toBe(true);
  const cap = resolveGrant(meta(), { kind: "cap", uid: LEGACY_OWNER_ID, role: "edit", accessVersion: 3 }, secrets);
  expect(cap.ok && cap.value.access).toEqual({ role: "edit", write: true, member: false, accessVersion: 3 });
});

test("sockets: link bases lose access on rotation or access change; owner caps on any access change", () => {
  expect(accessForBasis(meta({ editTokenGen: 1 }), { kind: "link", link: "edit", gen: 0 })).toBeNull();
  expect(accessForBasis(meta({ linkAccess: "read" }), { kind: "link", link: "edit", gen: 0 })).toBeNull();
  expect(accessForBasis(meta({ linkAccess: "read" }), { kind: "link", link: "view", gen: 0 })?.role).toBe("view");
  expect(accessForBasis(meta({ accessVersion: 9 }), { kind: "cap", role: "owner", accessVersion: 9 })).toEqual({ role: "owner", write: true, member: false, accessVersion: 9 });
  expect(accessForBasis(meta({ accessVersion: 9 }), { kind: "cap", role: "owner", accessVersion: 8 })).toBeNull();
  expect(accessForBasis(meta({ accessVersion: 9 }), owner("rw"))?.write).toBe(true);
});
