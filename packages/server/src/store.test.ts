import { expect, test } from "bun:test";
import type { ItemMeta } from "@goop/shared";
import { normalizeMeta } from "./store";

const legacy = {
  id: "x",
  slug: null,
  title: "t",
  tags: [],
  linkAccess: "read",
  viewTokenGen: 0,
  editTokenGen: 0,
  accessVersion: 2,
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
} as const;

test("a meta from before PLAN-AUTH reads as the legacy owner's private item", () => {
  expect(normalizeMeta({ ...legacy, tags: [] })).toEqual({
    ...legacy,
    tags: [],
    ownerId: "usr_owner",
    teamId: null,
    teamAccess: "none",
    orgAccess: "none",
  });
});

test("a current meta is left alone, team-owned included", () => {
  const m: ItemMeta = { ...legacy, tags: [], ownerId: null, teamId: "team_x", teamAccess: "write", orgAccess: "read" };
  expect(normalizeMeta(m)).toBe(m);
});
