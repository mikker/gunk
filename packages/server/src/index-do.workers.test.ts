// IndexDO in workerd: the v1 -> v2 migration (PLAN-AUTH §1.2), the people
// store's rules, and visibility-filtered listing (§3.5). Each test uses its own
// IndexDO instance (a fresh name), so they don't see each other's rows.

import { env, runInDurableObject } from "cloudflare:test";
import {
  hashApiToken,
  hashDeviceCode,
  hashInviteSecret,
  type IndexRow,
  LEGACY_OWNER_ID,
  mintDeviceCode,
  mintInvite,
  type RpcResult,
  type Viewer,
} from "@gunk/shared";
import { describe, expect, it } from "vitest";
import { IndexDO } from "./index-do";

let n = 0;
function fresh(): DurableObjectStub<IndexDO> {
  return env.INDEX.get(env.INDEX.idFromName(`index-test-${Date.now()}-${n++}`)) as unknown as DurableObjectStub<IndexDO>;
}

function value<T>(r: RpcResult<T>): T {
  if (!r.ok) throw new Error(`expected ok, got ${r.error.code}: ${r.error.message}`);
  return r.value;
}
function code(r: RpcResult<unknown>): string {
  return r.ok ? "ok" : r.error.code;
}

const LATER = () => new Date(Date.now() + 3_600_000).toISOString();
const user = (ix: DurableObjectStub<IndexDO>, name: string, over: { email?: string | null; role?: "admin" | "member" } = {}) =>
  ix.createUser({ email: over.email === undefined ? `${name.toLowerCase()}@x.io` : over.email, name, role: over.role ?? "member", passwordHash: null }).then(value);

describe("migration from a v1 database", () => {
  it("keeps legacy items, tokens and the owner working", async () => {
    const stub = fresh();
    const token = "gk_" + "L".repeat(43);
    const hash = await hashApiToken(token);
    await runInDurableObject(stub, (_i: IndexDO, state) => {
      const sql = state.storage.sql;
      // Back to the database as it was before PLAN-AUTH: v1 items (with the excerpt) and tokens, nothing else.
      for (const t of ["items", "tokens", "users", "identities", "teams", "team_members", "invites", "device_codes", "settings", "schema_info"]) {
        sql.exec(`DROP TABLE IF EXISTS ${t}`);
      }
      sql.exec(`CREATE TABLE items(id TEXT PRIMARY KEY, slug TEXT, title TEXT NOT NULL, tags_json TEXT NOT NULL,
        link_access TEXT NOT NULL, pinned INTEGER NOT NULL, expires_at TEXT, has_index_html INTEGER NOT NULL,
        file_count INTEGER NOT NULL, total_bytes INTEGER NOT NULL, created_by TEXT NOT NULL, created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL, meta_version INTEGER NOT NULL, excerpt TEXT NOT NULL DEFAULT '')`);
      sql.exec(`CREATE TABLE tokens(id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, token_hash TEXT NOT NULL UNIQUE,
        actor TEXT NOT NULL, scope TEXT NOT NULL, created_at TEXT NOT NULL, last_used_at TEXT)`);
      sql.exec(
        `INSERT INTO items(id, slug, title, tags_json, link_access, pinned, expires_at, has_index_html, file_count,
           total_bytes, created_by, created_at, updated_at, meta_version, excerpt)
         VALUES ('old', 'old-notes', 'Øresund', '["Åland"]', 'read', 0, NULL, 0, 0, 0, 'owner', 't', 't', 1, 'Été')`,
      );
      sql.exec("INSERT INTO tokens VALUES ('tok_old', 'laptop', ?, 'token:laptop', 'admin', '2025-01-01T00:00:00.000Z', NULL)", hash);
    });

    await runInDurableObject(stub, async (_i: IndexDO, state) => {
      const ix = new IndexDO(state, env); // what the next wake runs
      new IndexDO(state, env); // and again: a no-op

      expect(state.storage.sql.exec<{ version: number }>("SELECT version FROM schema_info").one().version).toBe(8);
      // 6: the agent's keys (8 dropped its budget ledger).
      expect(state.storage.sql.exec("SELECT 1 FROM sqlite_master WHERE name = 'agent_keys'").toArray()).toHaveLength(1);
      expect(state.storage.sql.exec("SELECT 1 FROM sqlite_master WHERE name = 'agent_spend'").toArray()).toHaveLength(0);
      // The token is now the legacy owner's, with its actor unchanged.
      expect(await ix.verifyToken(hash)).toMatchObject({
        id: "tok_old",
        name: "laptop",
        scope: "admin",
        actor: "token:laptop",
        userId: LEGACY_OWNER_ID,
        teamId: null,
        createdBy: LEGACY_OWNER_ID,
        expiresAt: null,
      });
      // usr_owner is seeded as an active admin.
      const owner = (await ix.principal(LEGACY_OWNER_ID))!;
      expect(owner.user).toMatchObject({ id: LEGACY_OWNER_ID, name: "Owner", role: "admin", status: "active", email: null, hasPassword: false });
      expect(owner.sessionVersion).toBe(0);
      // The old row reads as the owner's private item; only the owner (and admins via scope=all) list it.
      const ownerView: Viewer = { uid: LEGACY_OWNER_ID, admin: true, teams: {} };
      for (const q of ["øresund", "åland", "été"]) {
        expect((await ix.list({ q }, ownerView)).items.map(r => r.id)).toEqual(["old"]);
      }
      expect((await ix.list({}, ownerView)).items).toMatchObject([
        { id: "old", ownerId: LEGACY_OWNER_ID, teamId: null, teamAccess: "none", orgAccess: "none", ownerName: "Owner", teamSlug: null, excerpt: "Été" },
      ]);
      expect((await ix.list({}, { uid: "usr_0zzzzzzzzzzzzzzzzzzzzzzzzz", admin: false, teams: {} })).items).toEqual([]);
      // Settings defaults.
      expect(await ix.getSettings()).toEqual({
        orgName: "",
        signup: "invite",
        allowedGithubOrgs: [],
        allowedEmailDomains: [],
        defaultOrgAccess: "none",
        membersCreateTeams: false,
      });
      // Names are unique per owner now, not globally.
      const other = value(await ix.createUser({ email: "a@x.io", name: "A", role: "member", passwordHash: null }));
      expect(code(await ix.createToken({ name: "laptop", scope: "rw", userId: other.id, teamId: null, createdBy: other.id }))).toBe("ok");
      expect(code(await ix.createToken({ name: "laptop", scope: "rw", userId: LEGACY_OWNER_ID, teamId: null, createdBy: LEGACY_OWNER_ID }))).toBe("conflict");
      // An outbox row from before PLAN-AUTH (no access fields) still applies, as the legacy owner's.
      const { ownerId: _o, teamId: _t, teamAccess: _a, orgAccess: _g, ...old } = row("old", 2);
      expect(await ix.upsert(old as IndexRow)).toEqual({ applied: true });
      expect((await ix.list({}, ownerView)).items[0]).toMatchObject({ ownerId: LEGACY_OWNER_ID, title: "t2" });
    });
  });
});

describe("migration from a v2 database: verified emails", () => {
  it("adds email_verified, backfilled from email-locked invites and GitHub identities only", async () => {
    const stub = fresh();
    const ids = await runInDurableObject(stub, async (ix: IndexDO, state) => {
      const sql = state.storage.sql;
      const locked = value(await ix.createUser({ email: "locked@x.io", name: "Locked", role: "member", passwordHash: null }));
      const gh = value(await ix.createUser({ email: "gh@x.io", name: "GH", role: "member", passwordHash: null }));
      const typed = value(await ix.createUser({ email: "typed@x.io", name: "Typed", role: "member", passwordHash: null }));
      value(await ix.linkIdentity({ provider: "github", subject: "77", userId: gh.id, login: "gh", email: "GH@x.io" }));
      const at = new Date().toISOString();
      sql.exec(
        `INSERT INTO invites(id, secret_hash, kind, email, role, created_by, created_at, expires_at, used_at, used_by)
         VALUES ('inv_a', 'h1', 'join', 'locked@x.io', 'member', 'usr_owner', ?1, ?1, ?1, ?2),
                ('inv_b', 'h2', 'join', NULL, 'member', 'usr_owner', ?1, ?1, ?1, ?3)`,
        at,
        locked.id,
        typed.id,
      );
      // Back to v2: no email_verified column.
      sql.exec("ALTER TABLE users DROP COLUMN email_verified");
      sql.exec("UPDATE schema_info SET version = 2");
      return { locked: locked.id, gh: gh.id, typed: typed.id };
    });
    await runInDurableObject(stub, async (_i: IndexDO, state) => {
      const ix = new IndexDO(state, env);
      new IndexDO(state, env); // idempotent
      const sql = state.storage.sql;
      expect(sql.exec<{ version: number }>("SELECT version FROM schema_info").one().version).toBe(8);
      const flag = (id: string) => sql.exec<{ v: number }>("SELECT email_verified AS v FROM users WHERE id = ?", id).one().v;
      expect([flag(ids.locked), flag(ids.gh), flag(ids.typed)]).toEqual([1, 1, 0]);
      expect((await ix.verifiedEmailUser("locked@x.io"))?.uid).toBe(ids.locked);
      expect(await ix.verifiedEmailUser("typed@x.io")).toBeNull();
      // A changed email is unverified again; GitHub can vouch for it.
      value(await ix.updateUser(ids.locked, { email: "moved@x.io" }));
      expect(flag(ids.locked)).toBe(0);
      expect(await ix.markEmailVerified(ids.locked, ["other@x.io"])).toBe(false);
      expect(await ix.markEmailVerified(ids.locked, ["MOVED@x.io"])).toBe(true);
      expect(flag(ids.locked)).toBe(1);
    });
  });
});

describe("migration from a v7 database: the agent's budgets and switches", () => {
  it("drops the budget ledger and the removed settings, and keeps the keys", async () => {
    const stub = fresh();
    await runInDurableObject(stub, (_i: IndexDO, state) => {
      const sql = state.storage.sql;
      sql.exec("CREATE TABLE agent_spend(user_id TEXT PRIMARY KEY, month TEXT NOT NULL, org_usd REAL NOT NULL, last_total REAL NOT NULL, last_source TEXT)");
      sql.exec("INSERT INTO agent_spend VALUES ('usr_owner', '2026-05', 1.5, 2, 'org')");
      for (const [k, v] of [["agent.orgKeyForAll", "true"], ["agent.monthlyBudgetUsd", "5"], ["agent.baseUrlHosts", '["proxy.example.com"]'], ["agent.enabled", "false"], ["agent.key", '{"sealed":{}}']]) {
        sql.exec("INSERT OR REPLACE INTO settings(key, value) VALUES (?, ?)", k, v);
      }
      sql.exec(`INSERT INTO agent_keys VALUES ('usr_owner', 'ct', 'iv', 'v2.x', 'ABCD', NULL, NULL, 't')`);
      sql.exec("UPDATE schema_info SET version = 7");
    });
    await runInDurableObject(stub, (_i: IndexDO, state) => {
      new IndexDO(state, env);
      const sql = state.storage.sql;
      expect(sql.exec<{ version: number }>("SELECT version FROM schema_info").one().version).toBe(8);
      expect(sql.exec("SELECT 1 FROM sqlite_master WHERE name = 'agent_spend'").toArray()).toHaveLength(0);
      expect(sql.exec("SELECT key, value FROM settings WHERE key LIKE 'agent.%' ORDER BY key").toArray()).toEqual([
        { key: "agent.enabled", value: "false" },
        { key: "agent.key", value: '{"sealed":{}}' },
      ]);
      expect(sql.exec("SELECT last4 FROM agent_keys").toArray()).toEqual([{ last4: "ABCD" }]);
    });
  });
});

describe("users", () => {
  it("normalizes and dedupes emails, and keeps one active admin", async () => {
    const ix = fresh();
    const a = await user(ix, "Ada", { email: "  Ada@X.io " });
    expect(a.email).toBe("ada@x.io");
    expect(code(await ix.createUser({ email: "ADA@x.io", name: "Dup", role: "member", passwordHash: null }))).toBe("conflict");
    expect(code(await ix.createUser({ email: "not an email", name: "Bad", role: "member", passwordHash: null }))).toBe("bad_request");
    expect((await ix.loginLookup(" ADA@x.io"))?.uid).toBe(a.id);

    // usr_owner is the only admin: it can't be demoted or disabled.
    expect(code(await ix.updateUser(LEGACY_OWNER_ID, { role: "member" }))).toBe("conflict");
    expect(code(await ix.updateUser(LEGACY_OWNER_ID, { status: "disabled" }))).toBe("conflict");
    value(await ix.updateUser(a.id, { role: "admin" }));
    expect(value(await ix.updateUser(LEGACY_OWNER_ID, { role: "member" })).role).toBe("member");
    expect(code(await ix.updateUser(a.id, { status: "disabled" }))).toBe("conflict");

    // Role and status changes, and revokeSessions, bump the session version; a disabled user has no principal.
    const before = (await ix.principal(a.id))!.sessionVersion;
    value(await ix.updateUser(a.id, { revokeSessions: true }));
    expect((await ix.principal(a.id))!.sessionVersion).toBe(before + 1);
    const b = await user(ix, "Bo");
    value(await ix.updateUser(b.id, { status: "disabled" }));
    expect(await ix.principal(b.id)).toBeNull();
    expect(value(await ix.setPassword(a.id, "pbkdf2-sha256$1$c2FsdA$x")).sessionVersion).toBe(before + 2);
    expect((await ix.listUsers()).map((u) => u.name)).toEqual(["Owner", "Ada", "Bo"]);
  });

  it("links identities once, and won't unlink the only way in", async () => {
    const ix = fresh();
    const a = await user(ix, "Ada");
    const b = await user(ix, "Bo");
    value(await ix.linkIdentity({ provider: "github", subject: "1", userId: a.id, login: "ada", email: "ada@x.io" }));
    value(await ix.linkIdentity({ provider: "github", subject: "1", userId: a.id, login: "ada2", email: null })); // idempotent, refreshed
    expect(code(await ix.linkIdentity({ provider: "github", subject: "1", userId: b.id, login: "x", email: null }))).toBe("conflict");
    expect(code(await ix.linkIdentity({ provider: "github", subject: "2", userId: a.id, login: "x", email: null }))).toBe("conflict");
    expect(await ix.findIdentity("github", "1")).toMatchObject({ userId: a.id, login: "ada2" });
    expect((await ix.principal(a.id))!.user.identities).toEqual([{ provider: "github", login: "ada2" }]);
    expect(code(await ix.unlinkIdentity(a.id, "github"))).toBe("conflict");
    value(await ix.setPassword(a.id, "pbkdf2-sha256$1$c2FsdA$x"));
    value(await ix.unlinkIdentity(a.id, "github"));
    expect(await ix.findIdentity("github", "1")).toBeNull();
  });
});

describe("teams", () => {
  it("keeps slugs unique and an owner in every team", async () => {
    const ix = fresh();
    const a = await user(ix, "Ada");
    const b = await user(ix, "Bo");
    const t = value(await ix.createTeam({ slug: "eng", name: "Engineering", ownerId: a.id }));
    expect(code(await ix.createTeam({ slug: "eng", name: "Again", ownerId: b.id }))).toBe("conflict");
    expect((await ix.principal(a.id))!.teams).toEqual({ [t.id]: "owner" });

    value(await ix.setMember(t.id, b.id, "member"));
    expect(code(await ix.setMember(t.id, a.id, "member"))).toBe("conflict");
    expect(code(await ix.removeMember(t.id, a.id))).toBe("conflict");
    value(await ix.setMember(t.id, b.id, "owner"));
    value(await ix.removeMember(t.id, a.id));
    expect(value(await ix.getTeam("eng")).members.map((m) => [m.name, m.role])).toEqual([["Bo", "owner"]]);

    // Archived teams keep their slug, drop out of lists and principals.
    value(await ix.updateTeam(t.id, { archived: true, name: "Old eng" }));
    expect(await ix.listTeams({})).toEqual([]);
    expect((await ix.listTeams({ archived: true })).map((x) => x.name)).toEqual(["Old eng"]);
    expect((await ix.principal(b.id))!.teams).toEqual({});
    expect(code(await ix.createTeam({ slug: "eng", name: "New", ownerId: b.id }))).toBe("conflict");
    expect(code(await ix.setMember(t.id, a.id, "member"))).toBe("conflict");
  });
});

describe("invites", () => {
  it("join: peek, redeem once, honour the email lock and the team", async () => {
    const ix = fresh();
    const a = await user(ix, "Ada");
    const t = value(await ix.createTeam({ slug: "eng", name: "Engineering", ownerId: a.id }));
    const inv = mintInvite();
    const secretHash = await hashInviteSecret(inv.secret);
    value(await ix.createInvite({ id: inv.id, secretHash, kind: "join", email: "Cy@x.io", userId: null, role: "member", teamId: t.id, teamRole: "member", createdBy: a.id, expiresAt: LATER() }));
    expect(code(await ix.peekInvite(inv.id, "wrong"))).toBe("not_found");
    expect(value(await ix.peekInvite(inv.id, secretHash))).toMatchObject({ invite: { email: "cy@x.io", teamId: t.id }, teamName: "Engineering" });
    expect((await ix.listInvites({ teamId: t.id })).map((i) => i.id)).toEqual([inv.id]);

    const redeem = (email: string | null) =>
      ix.redeemInvite({ id: inv.id, secretHash, user: { email, name: "Cy", role: "admin", passwordHash: "h" }, now: new Date().toISOString() });
    expect(code(await redeem("other@x.io"))).toBe("conflict");
    const r = value(await redeem(null));
    // The invite's role wins over what the caller asked for; the lock gives the email.
    expect(r.user).toMatchObject({ email: "cy@x.io", role: "member", hasPassword: true });
    expect((await ix.principal(r.user.id))!.teams).toEqual({ [t.id]: "member" });
    expect(code(await redeem(null))).toBe("gone");
    expect(await ix.listInvites({})).toEqual([]);
  });

  it("a failed redeem leaves nothing behind; reset sets the password and logs out", async () => {
    const ix = fresh();
    const a = await user(ix, "Ada");
    const inv = mintInvite();
    const secretHash = await hashInviteSecret(inv.secret);
    value(await ix.createInvite({ id: inv.id, secretHash, kind: "join", email: null, userId: null, role: "member", teamId: null, teamRole: null, createdBy: a.id, expiresAt: LATER() }));
    value(await ix.linkIdentity({ provider: "github", subject: "7", userId: a.id, login: "ada", email: null }));
    const now = new Date().toISOString();
    const taken = await ix.redeemInvite({ id: inv.id, secretHash, user: { email: "new@x.io", name: "New", role: "member", passwordHash: null }, identity: { provider: "github", subject: "7", login: "ada", email: null }, now });
    expect(code(taken)).toBe("conflict");
    expect(await ix.loginLookup("new@x.io")).toBeNull();
    value(await ix.revokeInvite(inv.id));
    expect(code(await ix.peekInvite(inv.id, secretHash))).toBe("gone");

    const reset = mintInvite();
    const resetHash = await hashInviteSecret(reset.secret);
    value(await ix.createInvite({ id: reset.id, secretHash: resetHash, kind: "reset", email: null, userId: a.id, role: "member", teamId: null, teamRole: null, createdBy: LEGACY_OWNER_ID, expiresAt: LATER() }));
    const v = (await ix.principal(a.id))!.sessionVersion;
    const r = value(await ix.redeemInvite({ id: reset.id, secretHash: resetHash, passwordHash: "h2", now }));
    expect(r).toMatchObject({ user: { id: a.id, hasPassword: true }, sessionVersion: v + 1 });
    expect((await ix.loginLookup("ada@x.io"))?.passwordHash).toBe("h2");
    const expired = mintInvite();
    expect(code(await ix.createInvite({ id: expired.id, secretHash: "x", kind: "join", email: null, userId: null, role: "member", teamId: null, teamRole: null, createdBy: a.id, expiresAt: new Date(0).toISOString() }))).toBe("bad_request");
  });
});

describe("device codes", () => {
  it("approve mints a token handed out exactly once; admin scope only for admins", async () => {
    const ix = fresh();
    const a = await user(ix, "Ada");
    const deviceCode = mintDeviceCode();
    const deviceHash = await hashDeviceCode(deviceCode);
    value(await ix.createDevice({ deviceHash, userCode: "BCDF-GHJK", clientName: "gunk cli on mbp", scope: "admin", ip: "1.2.3.4", expiresAt: LATER() }));
    expect(code(await ix.createDevice({ deviceHash: "other", userCode: "BCDF-GHJK", clientName: "x", scope: "rw", ip: null, expiresAt: LATER() }))).toBe("conflict");
    expect(value(await ix.peekDevice("BCDF-GHJK"))).toMatchObject({ clientName: "gunk cli on mbp", ip: "1.2.3.4", status: "pending" });
    expect(value(await ix.pollDevice(deviceHash))).toEqual({ status: "pending" });
    expect(value(await ix.pollDevice(deviceHash))).toEqual({ status: "slow_down" });

    expect(value(await ix.approveDevice("BCDF-GHJK", { approve: true, uid: a.id, admin: false }))).toMatchObject({ status: "approved", scope: "rw" });
    expect(code(await ix.approveDevice("BCDF-GHJK", { approve: false }))).toBe("conflict");
    const done = value(await ix.pollDevice(deviceHash));
    expect(done).toMatchObject({ status: "done", user: { id: a.id } });
    expect(value(await ix.pollDevice(deviceHash))).toEqual({ status: "expired" });
    const token = (done as { token: string }).token;
    expect(await ix.verifyToken(await hashApiToken(token))).toMatchObject({ name: "gunk-cli-on-mbp", scope: "rw", userId: a.id, actor: `user:${a.id}` });

    // A second device with the same client name gets a numbered token name; a denied one gets nothing.
    const d2 = await hashDeviceCode(mintDeviceCode());
    value(await ix.createDevice({ deviceHash: d2, userCode: "CCCC-DDDD", clientName: "gunk cli on mbp", scope: "rw", ip: null, expiresAt: LATER() }));
    value(await ix.approveDevice("CCCC-DDDD", { approve: true, uid: a.id, admin: false }));
    expect((await ix.listTokens({ userId: a.id })).map((t) => t.name)).toEqual(["gunk-cli-on-mbp", "gunk-cli-on-mbp-2"]);
    const d3 = await hashDeviceCode(mintDeviceCode());
    value(await ix.createDevice({ deviceHash: d3, userCode: "FFFF-GGGG", clientName: "x", scope: "rw", ip: null, expiresAt: LATER() }));
    value(await ix.approveDevice("FFFF-GGGG", { approve: false }));
    expect(value(await ix.pollDevice(d3))).toEqual({ status: "denied" });
    expect(code(await ix.peekDevice("ZZZZ-ZZZZ"))).toBe("not_found");
  });
});

describe("tokens", () => {
  it("belong to a user or a team, expire, and filter per owner", async () => {
    const ix = fresh();
    const a = await user(ix, "Ada");
    const t = value(await ix.createTeam({ slug: "eng", name: "Eng", ownerId: a.id }));
    const mine = value(await ix.createToken({ name: "laptop", scope: "rw", userId: a.id, teamId: null, createdBy: a.id }));
    expect(mine.record.actor).toBe(`user:${a.id}`);
    const bot = value(await ix.createToken({ name: "bot", scope: "rw", userId: null, teamId: t.id, createdBy: a.id }));
    expect(bot.record).toMatchObject({ actor: "token:bot", teamId: t.id, userId: null });
    expect(code(await ix.createToken({ name: "x", scope: "rw", userId: a.id, teamId: t.id, createdBy: a.id }))).toBe("bad_request");
    expect(code(await ix.createToken({ name: "x", scope: "rw", userId: null, teamId: "team_nope", createdBy: a.id }))).toBe("not_found");
    expect((await ix.listTokens({ userId: a.id })).map((r) => r.name)).toEqual(["laptop"]);
    expect((await ix.listTokens({ userId: a.id, teamIds: [t.id] })).map((r) => r.name)).toEqual(["laptop", "bot"]);
    expect((await ix.listTokens({ all: true })).length).toBe(2);

    const soon = value(await ix.createToken({ name: "soon", scope: "ro", userId: a.id, teamId: null, createdBy: a.id, expiresAt: new Date(Date.now() + 50).toISOString() }));
    const h = await hashApiToken(soon.token);
    expect(await ix.verifyToken(h)).not.toBeNull();
    await new Promise((r) => setTimeout(r, 80));
    expect(await ix.verifyToken(h)).toBeNull();
  });
});

describe("settings", () => {
  it("validates and normalizes", async () => {
    const ix = fresh();
    expect(code(await ix.patchSettings({ signup: "open" as never }))).toBe("bad_request");
    expect(code(await ix.patchSettings({ allowedEmailDomains: ["not a domain"] }))).toBe("bad_request");
    const s = value(await ix.patchSettings({ orgName: " Acme ", signup: "allowlist", allowedEmailDomains: ["Acme.COM", "acme.com"], allowedGithubOrgs: ["acme-inc"], defaultOrgAccess: "read", membersCreateTeams: true }));
    expect(s).toEqual({ orgName: "Acme", signup: "allowlist", allowedEmailDomains: ["acme.com"], allowedGithubOrgs: ["acme-inc"], defaultOrgAccess: "read", membersCreateTeams: true });
    expect(await ix.getSettings()).toEqual(s);
  });
});

function row(id: string, metaVersion: number, over: Partial<IndexRow> = {}): IndexRow {
  return {
    id,
    slug: null,
    title: `t${metaVersion}`,
    excerpt: "",
    tags: [],
    linkAccess: "none",
    ownerId: LEGACY_OWNER_ID,
    teamId: null,
    teamAccess: "none",
    orgAccess: "none",
    pinned: false,
    expiresAt: null,
    hasIndexHtml: false,
    fileCount: 0,
    totalBytes: 0,
    createdBy: "owner",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: `2026-01-01T00:00:${String(metaVersion).padStart(2, "0")}.000Z`,
    metaVersion,
    ...over,
  };
}

describe("listing (PLAN-AUTH §3.5)", () => {
  it("filters to what the viewer may see, per scope and team", async () => {
    const ix = fresh();
    const a = await user(ix, "Ada");
    const b = await user(ix, "Bo");
    const lead = await user(ix, "Lee");
    const t = value(await ix.createTeam({ slug: "eng", name: "Eng", ownerId: lead.id }));
    value(await ix.setMember(t.id, b.id, "member"));
    const rows: IndexRow[] = [
      row("a-private", 1, { ownerId: a.id }),
      row("a-in-team-none", 2, { ownerId: a.id, teamId: t.id }),
      row("a-team-read", 3, { ownerId: a.id, teamId: t.id, teamAccess: "read" }),
      row("team-owned", 4, { ownerId: null, teamId: t.id }),
      row("a-org", 5, { ownerId: a.id, orgAccess: "read" }),
      row("b-private", 6, { ownerId: b.id }),
    ];
    for (const r of rows) await ix.upsert(r);
    const p = async (uid: string) => (await ix.principal(uid))!;
    const viewer = async (uid: string): Promise<Viewer> => ({ uid, admin: false, teams: (await p(uid)).teams });
    const ids = async (q: Parameters<IndexDO["list"]>[0], v: Viewer) => (await ix.list(q, v)).items.map((r) => r.id).sort();

    expect(await ids({}, await viewer(a.id))).toEqual(["a-in-team-none", "a-org", "a-private", "a-team-read"]);
    expect(await ids({}, await viewer(b.id))).toEqual(["a-org", "a-team-read", "b-private"]);
    expect(await ids({}, await viewer(lead.id))).toEqual(["a-org", "a-team-read", "team-owned"]);
    expect(await ids({ scope: "mine" }, await viewer(b.id))).toEqual(["b-private"]);
    expect(await ids({ scope: "team" }, await viewer(lead.id))).toEqual(["a-team-read", "team-owned"]);
    expect(await ids({ scope: "org" }, await viewer(b.id))).toEqual(["a-org"]);
    expect(await ids({ team: "eng" }, await viewer(b.id))).toEqual(["a-team-read"]);
    expect(await ids({ team: t.id }, await viewer(a.id))).toEqual(["a-in-team-none", "a-team-read"]);
    // A team token sees its team's items, never org ones.
    expect(await ids({}, { uid: null, admin: false, teams: { [t.id]: "member" } })).toEqual(["a-team-read"]);
    // Admins: the default list excludes the override; scope=all is everything. Non-admins asking for all get visible.
    const admin: Viewer = { uid: LEGACY_OWNER_ID, admin: true, teams: {} };
    expect(await ids({}, admin)).toEqual(["a-org"]);
    expect((await ids({ scope: "all" }, admin)).length).toBe(6);
    expect(await ids({ scope: "all", team: "eng" }, admin)).toEqual(["a-in-team-none", "a-team-read", "team-owned"]);
    expect(await ids({ scope: "all" }, await viewer(b.id))).toEqual(["a-org", "a-team-read", "b-private"]);
    // Display fields, and filters combine with visibility.
    const listed = (await ix.list({ q: "t3" }, await viewer(b.id))).items;
    expect(listed).toMatchObject([{ id: "a-team-read", ownerName: "Ada", teamSlug: "eng" }]);
    expect((await ix.list({ limit: 1 }, await viewer(b.id))).cursor).not.toBeNull();
  });
});

it("stale pushes cannot revive removed edges or tombstones", async () => {
  const ix = fresh();
  const viewer = { uid: LEGACY_OWNER_ID, admin: true, teams: {} };
  await ix.upsert(row("a", 1), ["b", "missing"]);
  await ix.upsert(row("b", 1));
  expect((await ix.links("a", viewer, "")).outgoing.map(r => r.id)).toEqual(["b"]);
  await ix.upsert(row("a", 3), []);
  await ix.upsert(row("a", 2), ["b"]);
  expect((await ix.links("b", viewer, "")).backlinks).toEqual([]);
  await ix.upsert(row("a", 4), ["b"]);
  await ix.tombstone("a", new Date().toISOString());
  await ix.upsert(row("a", 5), ["b"]);
  expect((await ix.links("b", viewer, "")).backlinks).toEqual([]);
});

it("ranks visible titles before limiting and seeks across ranks and ties", async () => {
  const ix = fresh();
  const viewer = { uid: LEGACY_OWNER_ID, admin: false, teams: {} };
  const q = "needle";
  await ix.upsert(row("exact", 1, { title: "Needle" }));
  await ix.upsert(row("prefix", 2, { title: "Needles" }));
  await ix.upsert(row("partial", 3, { title: "a needle" }));
  await ix.upsert(row("hidden", 5, { title: q, ownerId: "other" }));
  const newer = Array.from({ length: 55 }, (_, i) => `excerpt-${i}`);
  for (const id of newer) await ix.upsert(row(id, 4, { excerpt: q }));
  const recent = await ix.list({}, viewer);
  expect(recent.items[0]?.id).toBe("excerpt-9");
  // Old search cursors had the same shape and order as a non-search list.
  const legacy = await ix.list({ q, cursor: recent.cursor!, limit: 5 }, viewer);
  expect(legacy.items.map(r => r.id)).toEqual([...newer].sort().reverse().slice(50));
  expect((await ix.list({ q, cursor: legacy.cursor! }, viewer)).items.map(r => r.id))
    .toEqual(["partial", "prefix", "exact"]);
  expect((await ix.list({ q }, viewer)).items[0]?.id).toBe("exact");
  const ids: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await ix.list({ q, cursor, limit: ids.length < 3 ? 1 : 11 }, viewer);
    ids.push(...page.items.map(r => r.id));
    cursor = page.cursor ?? undefined;
  } while (cursor && ids.length < 60);
  expect(ids).toEqual(["exact", "prefix", "partial", ...newer.sort().reverse()]);
});

it("retains unchanged edge rows on full snapshots and writes only differences", async () => {
  const ix = fresh();
  const targets = Array.from({ length: 4096 }, (_, i) => String(i).padStart(32, "0"));
  await ix.upsert(row("source", 1), targets);
  // Keep a higher rowid allocated so a delete/reinsert cannot reuse old ids.
  await ix.upsert(row("sentinel", 1), ["other"]);
  const retained = () => runInDurableObject(ix, (_i: IndexDO, state) =>
    state.storage.sql.exec(`SELECT count(*) AS n FROM item_links WHERE source = 'source'
      AND rowid < (SELECT rowid FROM item_links WHERE source = 'sentinel')`).one().n);
  await ix.upsert(row("source", 2), targets);
  expect(await retained()).toBe(4096);
  await ix.upsert(row("source", 3), [...targets.slice(1), "new"]);
  expect(await retained()).toBe(4095);
});

it("folds Unicode before visibility-filtered ranking and cursor seeks", async () => {
  const ix = fresh();
  const viewer = { uid: LEGACY_OWNER_ID, admin: false, teams: {} };
  await ix.upsert(row("exact", 1, { title: "Øresund" }));
  await ix.upsert(row("prefix", 2, { title: "Øresund bridge" }));
  await ix.upsert(row("partial", 3, { title: "Cross ØRESUND" }));
  await ix.upsert(row("other", 4, { tags: ["Åland"], excerpt: "Øresund" }));
  await ix.upsert(row("hidden", 5, { title: "Øresund", ownerId: "other" }));
  const first = await ix.list({ q: "øresund", limit: 2 }, viewer);
  expect(first.items.map(r => r.id)).toEqual(["exact", "prefix"]);
  const next = await ix.list({ q: "ØRESUND", cursor: first.cursor! }, viewer);
  expect(next.items.map(r => r.id)).toEqual(["partial", "other"]);
  expect((await ix.list({ q: "åland" }, viewer)).items.map(r => r.id)).toEqual(["other"]);
});

it("projects icons in both link directions and ignores stale icons after clearing", async () => {
  const ix = fresh();
  const viewer = { uid: LEGACY_OWNER_ID, admin: true, teams: {} };
  const icon = { kind: "emoji", value: "⭐" } as const;
  await ix.upsert({ ...row("a", 1), icon }, ["b"]);
  await ix.upsert({ ...row("b", 1), icon });
  expect((await ix.links("b", viewer, "")).backlinks[0]?.icon).toEqual(icon);
  expect((await ix.links("a", viewer, "")).outgoing[0]?.icon).toEqual(icon);
  await ix.upsert(row("b", 2));
  await ix.upsert({ ...row("b", 1), icon });
  expect((await ix.links("a", viewer, "")).outgoing[0]).not.toHaveProperty("icon");
});
