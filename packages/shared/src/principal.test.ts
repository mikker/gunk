import { describe, expect, test } from "bun:test";
import {
  actorUserId,
  hashDeviceCode,
  hashInviteSecret,
  initials,
  isInviteId,
  isTeamId,
  isUserId,
  isValidEmail,
  LEGACY_OWNER_ID,
  mintDeviceCode,
  mintInvite,
  mintTeamId,
  mintUserCode,
  mintUserId,
  normalizeEmail,
  normalizeUserCode,
  parseInviteCode,
  tokenActor,
  userActor,
} from "./principal";
import { looksLikeId } from "./id";

describe("IDs", () => {
  test("users and teams are prefixed lowercase ULIDs", () => {
    const u = mintUserId(1_700_000_000_000);
    const t = mintTeamId();
    expect(u).toMatch(/^usr_[0-9a-z]{26}$/);
    expect(t).toMatch(/^team_[0-9a-z]{26}$/);
    expect(isUserId(u) && isTeamId(t)).toBe(true);
    expect(isUserId(t) || isTeamId(u)).toBe(false);
    expect(mintUserId()).not.toBe(mintUserId());
    expect(looksLikeId(u.slice(4))).toBe(false);
  });
  test("usr_owner is a user ID", () => {
    expect(LEGACY_OWNER_ID).toBe("usr_owner");
    expect(isUserId(LEGACY_OWNER_ID)).toBe(true);
    expect(isUserId("usr_other")).toBe(false);
    expect(isUserId("usr_" + "A".repeat(26))).toBe(false);
  });
  test("actors", () => {
    expect(userActor("usr_owner")).toBe("user:usr_owner");
    expect(tokenActor("ci")).toBe("token:ci");
    expect(actorUserId("user:usr_owner")).toBe("usr_owner");
    expect(actorUserId("owner")).toBeNull();
    expect(actorUserId("token:ci")).toBeNull();
    expect(actorUserId("user:nope")).toBeNull();
  });
});

describe("invites", () => {
  test("mint, parse and hash", async () => {
    const inv = mintInvite();
    expect(isInviteId(inv.id)).toBe(true);
    expect(inv.code).toBe(`${inv.id}.${inv.secret}`);
    expect(parseInviteCode(inv.code)).toEqual({ id: inv.id, secret: inv.secret });
    expect(await hashInviteSecret(inv.secret)).toHaveLength(43);
    expect(await hashInviteSecret(inv.secret)).not.toBe(await hashDeviceCode(inv.secret));
  });
  test("parse rejects other shapes", () => {
    const inv = mintInvite();
    for (const bad of ["", inv.id, `${inv.id}.`, `inv_x.${inv.secret}`, `${inv.id}.${inv.secret}x`, `usr_owner.${inv.secret}`]) {
      expect(parseInviteCode(bad)).toBeNull();
    }
  });
});

describe("device flow", () => {
  test("codes", async () => {
    expect(mintDeviceCode()).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(await hashDeviceCode("x")).toHaveLength(43);
    for (let i = 0; i < 50; i++) expect(mintUserCode()).toMatch(/^[BCDFGHJKLMNPQRSTVWXZ]{4}-[BCDFGHJKLMNPQRSTVWXZ]{4}$/);
  });
  test("normalizeUserCode", () => {
    expect(normalizeUserCode("bcdf-ghjk")).toBe("BCDF-GHJK");
    expect(normalizeUserCode(" BCDF GHJK ")).toBe("BCDF-GHJK");
    expect(normalizeUserCode("BCDFGHJK")).toBe("BCDF-GHJK");
    expect(normalizeUserCode("ABCD-EFGH")).toBeNull();
    expect(normalizeUserCode("BCDF-GHJ")).toBeNull();
  });
});

test("emails and initials", () => {
  expect(normalizeEmail("  Ada@Example.COM ")).toBe("ada@example.com");
  expect(isValidEmail("ada@example.com")).toBe(true);
  for (const bad of ["ada", "ada@", "@x.io", "a b@x.io", "ada@localhost"]) expect(isValidEmail(bad)).toBe(false);
  expect(initials("Ada Lovelace")).toBe("AL");
  expect(initials("ada")).toBe("A");
  expect(initials("ada@x.io")).toBe("A");
  expect(initials("  ")).toBe("?");
  expect(initials("Émile Zola Jr")).toBe("ÉJ");
});
