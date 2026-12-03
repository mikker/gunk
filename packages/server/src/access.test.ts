import { expect, test } from "bun:test";
import type { Grant, ItemMeta } from "@toilet/shared";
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
const role = (m: ItemMeta, g: Grant) => {
  const r = resolveGrant(m, g, secrets);
  return r.ok ? `${r.value.access.role}:${r.value.access.write}` : r.error.code;
};

test("the rpc.ts table", () => {
  const m = meta();
  expect(role(m, { kind: "owner", scope: "admin" })).toBe("owner:true");
  expect(role(m, { kind: "owner", scope: "rw" })).toBe("owner:true");
  expect(role(m, { kind: "owner", scope: "ro" })).toBe("owner:false");
  expect(role(m, { kind: "cap", role: "write", accessVersion: 3 })).toBe("owner:true");
  expect(role(m, { kind: "cap", role: "read", accessVersion: 3 })).toBe("view:false");
  expect(role(m, { kind: "cap", role: "write", accessVersion: 2 })).toBe("forbidden");
  expect(role(m, { kind: "link", secret: secrets.edit })).toBe("edit:true");
  expect(role(m, { kind: "link", secret: secrets.view })).toBe("view:false");
  expect(role(m, { kind: "link", secret: "x".repeat(43) })).toBe("forbidden");
  expect(role(meta({ linkAccess: "read" }), { kind: "link", secret: secrets.edit })).toBe("forbidden");
  expect(role(meta({ linkAccess: "read" }), { kind: "link", secret: secrets.view })).toBe("view:false");
  expect(role(meta({ linkAccess: "none" }), { kind: "link", secret: secrets.view })).toBe("forbidden");
  expect(role(meta({ deletingAt: "now" }), { kind: "owner", scope: "admin" })).toBe("gone");
  expect(role(meta({ editTokenGen: 1 }), { kind: "link", secret: secrets.edit })).toBe("forbidden");
});

test("sockets: link bases lose access on rotation or access change; owner caps on any access change", () => {
  expect(accessForBasis(meta({ editTokenGen: 1 }), { kind: "link", link: "edit", gen: 0 })).toBeNull();
  expect(accessForBasis(meta({ linkAccess: "read" }), { kind: "link", link: "edit", gen: 0 })).toBeNull();
  expect(accessForBasis(meta({ linkAccess: "read" }), { kind: "link", link: "view", gen: 0 })?.role).toBe("view");
  expect(accessForBasis(meta({ accessVersion: 9 }), { kind: "cap", role: "write", accessVersion: 9 })).toEqual({ role: "owner", write: true, accessVersion: 9 });
  expect(accessForBasis(meta({ accessVersion: 9 }), { kind: "cap", role: "write", accessVersion: 8 })).toBeNull();
  expect(accessForBasis(meta({ accessVersion: 9 }), { kind: "owner", scope: "rw" })?.write).toBe(true);
});
