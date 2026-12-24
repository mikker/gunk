// IndexDO: the global catalog (PLAN §3.2) and the people store (PLAN-AUTH
// §1.2). A single instance (env.INDEX.idFromName(INDEX_DO_NAME)). Never on the
// artifact path: the Worker asks it to list/search, resolve slugs, verify API
// tokens (cached for 60 s), resolve principals (cached for 15 s) and manage
// users, teams, invites, device codes and settings.
//
// Tables (index-schema.ts has the DDL and the migration):
//   items(…)                 mirror of each live item's indexed fields (IndexRow),
//                            with owner_id, team_id, team_access, org_access
//   tombstones(id, …)        deleted IDs; upserts for them are ignored forever
//   tokens(…)                API tokens, by SHA-256 hash; each a user's or a team's
//   slugs(slug PK, id, …)    slug claims. Separate from items because a slug is
//                            claimed before the item exists (create) and before
//                            ItemDO's outbox reports the change (patch). This
//                            table, not items.slug, is what makes slugs unique.
//   users, identities, teams, team_members, invites, device_codes, settings
//                            directory.ts
//   agent_keys, agent_spend  the agent's keys and budget ledger: agent-key-store.ts

import { DurableObject } from "cloudflare:workers";
import {
  type AgentBudget,
  type AgentKey,
  type AgentKeyInfo,
  type AgentKeyInput,
  type AgentKeyOwner,
  type AgentKeyStatus,
  type AgentKeyView,
  type AgentSecretUse,
  type AgentSettingsPatchInput,
  type AgentSettingsView,
  type ApiTokenRecord,
  b64urlDecode,
  b64urlEncode,
  type CreateDeviceInput,
  type CreateInviteInput,
  type CreateTokenInput,
  type CreateUserInput,
  type DevicePeek,
  type DevicePoll,
  err,
  fromUtf8,
  hashApiToken,
  type IdentityRecord,
  type IndexDORpc,
  type IndexRow,
  type ItemLinks,
  type LinkBounds,
  type LinkedItem,
  type InviteRecord,
  isValidSlug,
  LEGACY_OWNER_ID,
  type LinkAccess,
  type ListPage,
  type ListQuery,
  type ListRow,
  type MemberAccess,
  mintApiToken,
  ok,
  type OrgSettings,
  type PrincipalRecord,
  randomBytes,
  type RedeemInviteInput,
  type RpcResult,
  type TeamMember,
  type TeamRecord,
  type TeamRole,
  type TokenFilter,
  type TokenScope,
  type UserPatch,
  type UserRecord,
  type UserStatus,
  userActor,
  utf8,
  type Viewer,
} from "@gunk/shared";
import { cleanBaseUrlHosts, cleanBudget, cleanKeyInput, last4, monthOf, userEndpointAllowed } from "./agent-key-input";
import * as keys from "./agent-key-store";
import { NO_AGENT_KEY, ownerTag, type StoredKey } from "./agent-key-store";
import { type Binding, type Keyring, keyring, MIN_SECRET_LENGTH, needsReseal, parseKid, seal, unseal } from "./agent-secrets";
import * as dir from "./directory";
import type { Env } from "./env";
import { migrate, SCHEMA, searchKey } from "./index-schema";

/** A claim whose item never appeared (create failed mid-way) can be taken over after this long. */
const STALE_CLAIM_MS = 10 * 60 * 1000;

const TOKEN_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const SCOPES: readonly TokenScope[] = ["admin", "rw", "ro"];
const ACCESS: readonly MemberAccess[] = ["none", "read", "write"];

type ItemSqlRow = {
  id: string;
  slug: string | null;
  title: string;
  icon_json: string | null;
  excerpt: string;
  tags_json: string;
  link_access: string;
  owner_id: string | null;
  team_id: string | null;
  team_access: string;
  org_access: string;
  pinned: number;
  expires_at: string | null;
  has_index_html: number;
  file_count: number;
  total_bytes: number;
  created_by: string;
  created_at: string;
  updated_at: string;
  meta_version: number;
  owner_name: string | null;
  team_slug: string | null;
};

type TokenSqlRow = {
  id: string;
  name: string;
  token_hash: string;
  actor: string;
  scope: string;
  user_id: string | null;
  team_id: string | null;
  created_by: string;
  created_at: string;
  expires_at: string | null;
  last_used_at: string | null;
};

const now = () => new Date().toISOString();

export class IndexDO extends DurableObject<Env> implements IndexDORpc {
  private readonly sql: SqlStorage;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(SCHEMA);
    migrate(this.sql, (fn) => ctx.storage.transactionSync(fn));
  }

  /** Runs `fn` in one transaction (every check and the write it guards, in one turn). */
  private tx<T>(fn: () => T): T {
    return this.ctx.storage.transactionSync(fn);
  }

  // -------------------------------------------------------------------------
  // Index sync

  async upsert(row: IndexRow, targets?: string[]): Promise<{ applied: boolean }> {
    return this.tx(() => {
      if (this.tombstoned(row.id)) return { applied: false };
      const cur = this.sql
        .exec<{ meta_version: number }>("SELECT meta_version FROM items WHERE id = ?", row.id)
        .toArray()[0];
      if (cur && cur.meta_version >= row.metaVersion) return { applied: false };
      if (targets) {
        // Outbox entries are complete snapshots, not deltas: even a metadata
        // push can supersede a failed body push. Reconcile only changed edges.
        const snapshot = JSON.stringify(targets);
        this.sql.exec(
          `DELETE FROM item_links WHERE source = ?1
           AND target NOT IN (SELECT value FROM json_each(?2))`,
          row.id, snapshot,
        );
        this.sql.exec(
          `INSERT OR IGNORE INTO item_links(source, target)
           SELECT ?1, value FROM json_each(?2) WHERE value <> ?1
             AND NOT EXISTS (SELECT 1 FROM tombstones WHERE id = value)`,
          row.id, snapshot,
        );
      }
      // A row queued before PLAN-AUTH (an old outbox payload) has no access fields: the legacy owner's private item.
      const excerpt = typeof row.excerpt === "string" ? row.excerpt : "";
      const tags = JSON.stringify(row.tags);
      const legacy = row.ownerId === undefined;
      this.sql
        .exec(
          `INSERT OR REPLACE INTO items(id, slug, title, excerpt, tags_json, link_access, owner_id, team_id, team_access,
             org_access, pinned, expires_at, has_index_html, file_count, total_bytes, created_by, created_at, updated_at,
             meta_version, search_title, search_excerpt, search_tags, icon_json)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          row.id,
          row.slug,
          row.title,
          excerpt,
          tags,
          row.linkAccess,
          legacy ? LEGACY_OWNER_ID : row.ownerId,
          legacy ? null : (row.teamId ?? null),
          legacy ? "none" : accessOr(row.teamAccess),
          legacy ? "none" : accessOr(row.orgAccess),
          row.pinned ? 1 : 0,
          row.expiresAt,
          row.hasIndexHtml ? 1 : 0,
          row.fileCount,
          row.totalBytes,
          row.createdBy,
          row.createdAt,
          row.updatedAt,
          row.metaVersion,
          searchKey(row.title), searchKey(excerpt), searchKey(tags),
          row.icon ? JSON.stringify(row.icon) : null,
        )
        .toArray();
      // Keep the claim in place (a no-op when the Worker claimed it already).
      if (row.slug) {
        this.sql.exec("INSERT OR IGNORE INTO slugs(slug, id, claimed_at) VALUES (?, ?, ?)", row.slug, row.id, row.updatedAt).toArray();
      }
      return { applied: true };
    });
  }

  async tombstone(id: string, deletedAt: string): Promise<void> {
    this.tx(() => {
      this.sql.exec("DELETE FROM item_links WHERE source = ?1 OR target = ?1", id);
      this.sql.exec("DELETE FROM items WHERE id = ?", id).toArray();
      this.sql.exec("DELETE FROM slugs WHERE id = ?", id).toArray();
      this.sql.exec("INSERT OR IGNORE INTO tombstones(id, deleted_at) VALUES (?, ?)", id, deletedAt).toArray();
    });
  }

  async isTombstoned(id: string): Promise<boolean> {
    return this.tombstoned(id);
  }

  private tombstoned(id: string): boolean {
    return this.sql.exec("SELECT 1 FROM tombstones WHERE id = ?", id).toArray().length > 0;
  }

  // -------------------------------------------------------------------------
  // List and search (PLAN-AUTH §3.5)

  async links(id: string, viewer: Viewer, after: string | LinkBounds): Promise<ItemLinks> {
    const { outgoing, backlinks, limit } = typeof after === "string"
      ? { outgoing: after, backlinks: after, limit: 10 }
      : after;
    const { visible, bound } = visibility(viewer);
    const read = (side: "source" | "target", start: string | null) => {
      if (start === null) return [];
      const other = side === "source" ? "target" : "source";
      // Drive both reads from the matching covering index, not the catalog.
      return this.sql.exec<Omit<LinkedItem, "hasIndexHtml" | "icon"> & { hasApp: number; icon_json: string | null }>(
        `SELECT id, title, icon_json, excerpt, has_index_html AS hasApp, file_count AS fileCount, updated_at AS updatedAt
         FROM item_links CROSS JOIN items ON items.id = item_links.${other}
         WHERE ${side} = ?4 AND ${other} > ?5 AND (?6 OR ${visible})
           AND (expires_at IS NULL OR expires_at > ?7)
         ORDER BY ${other} LIMIT ?8`,
        ...bound, id, start, Number(viewer.admin), now(), limit,
      ).toArray().map(({ hasApp, icon_json, ...row }) => ({
        ...row, ...iconFields(icon_json), hasIndexHtml: !!hasApp,
      }));
    };
    return { outgoing: read("source", outgoing), backlinks: read("target", backlinks) };
  }

  async list(query: ListQuery, viewer: Viewer): Promise<ListPage> {
    const limit = Math.max(1, Math.min(200, Math.floor(query.limit ?? 50) || 50));
    const where: string[] = [];
    const args: (string | number | null)[] = [];

    const { visible, bound: accessArgs } = visibility(viewer);
    // ?1..?3 are bound first, below; the rest are positional after them.
    const scope = query.scope === "all" && !viewer.admin ? "visible" : (query.scope ?? "visible");
    switch (scope) {
      case "visible":
        where.push(visible);
        break;
      case "mine":
        where.push("items.owner_id = ?1");
        break;
      case "team":
        where.push("items.team_id IN (SELECT value FROM json_each(?2))", visible);
        break;
      case "org":
        where.push("(?1 IS NOT NULL AND items.org_access <> 'none')");
        break;
      case "all":
        break;
    }
    if (query.team) {
      where.push("items.team_id = (SELECT id FROM teams WHERE id = ? OR slug = ?)");
      args.push(query.team, query.team);
      if (scope === "all") {
        // An admin asking for one team: every item in it.
      } else if (!where.includes(visible)) {
        where.push(visible);
      }
    }
    const title = "coalesce(items.search_title, lower(items.title))";
    const needle = query.q?.toLowerCase();
    if (needle) {
      // Slugs are lowercase ASCII. instr matches literal substrings like JS includes.
      where.push(`(instr(${title}, ?) OR instr(items.slug, ?)
        OR instr(coalesce(items.search_tags, lower(items.tags_json)), ?)
        OR instr(coalesce(items.search_excerpt, lower(items.excerpt)), ?))`);
      args.push(needle, needle, needle, needle);
    }
    if (query.tag) {
      where.push("EXISTS (SELECT 1 FROM json_each(items.tags_json) WHERE json_each.value = ?)");
      args.push(query.tag);
    }
    if (query.linkAccess) {
      where.push("items.link_access = ?");
      args.push(query.linkAccess);
    }
    if (query.pinned !== undefined) {
      where.push("items.pinned = ?");
      args.push(query.pinned ? 1 : 0);
    }
    if (query.hasIndexHtml !== undefined) {
      where.push("items.has_index_html = ?");
      args.push(query.hasIndexHtml ? 1 : 0);
    }
    // Match the document picker before cutting a page. SQLite allows a
    // SELECT alias in WHERE; the seek tuple mirrors the descending order.
    // Finish a pre-ranking search in recency order: switching midway would
    // reintroduce newer rows on the next ranked page.
    const c = query.cursor ? decodeCursor(query.cursor) : null;
    const term = c && c.rank === undefined ? undefined : needle;
    const rank = term ? `CASE instr(${title}, ?)
      WHEN 0 THEN 0 WHEN 1 THEN CASE WHEN ${title} = ? THEN 3 ELSE 2 END
      ELSE 1 END` : "0";
    if (term) args.unshift(term, term);
    if (c) {
      if (term && c.rank !== undefined) {
        where.push("(search_rank, items.updated_at, items.id) < (?, ?, ?)");
        args.push(c.rank, c.updatedAt, c.id);
      } else {
        where.push("(items.updated_at, items.id) < (?, ?)");
        args.push(c.updatedAt, c.id);
      }
    }

    const sql = `SELECT items.*, ${rank} AS search_rank, users.name AS owner_name, teams.slug AS team_slug
                 FROM items LEFT JOIN users ON users.id = items.owner_id LEFT JOIN teams ON teams.id = items.team_id
                 ${where.length ? "WHERE " + where.join(" AND ") : ""}
                 ORDER BY ${term ? "search_rank DESC, " : ""}items.updated_at DESC, items.id DESC LIMIT ?`;
    const bound = [...accessArgs, ...args, limit + 1];
    const rows = this.sql.exec<ItemSqlRow & { search_rank: number }>(numbered(sql), ...bound).toArray();
    const page = rows.slice(0, limit).map(toListRow);
    const last = rows[limit - 1];
    const cursor = rows.length > limit && last
      ? encodeCursor(last.updated_at, last.id, term ? last.search_rank : undefined)
      : null;
    return { items: page, cursor };
  }

  // -------------------------------------------------------------------------
  // Slugs

  async resolveSlug(slug: string): Promise<string | null> {
    const row = this.sql
      .exec<{ id: string }>("SELECT id FROM slugs WHERE slug = ? AND id NOT IN (SELECT id FROM tombstones)", slug)
      .toArray()[0];
    return row?.id ?? null;
  }

  async claimSlug(slug: string, id: string): Promise<RpcResult<{ slug: string }>> {
    if (!isValidSlug(slug)) return err("bad_request", "invalid slug");
    return this.tx(() => {
      if (this.tombstoned(id)) return err<{ slug: string }>("gone", "item is deleted");
      const held = this.sql
        .exec<{ id: string; claimed_at: string }>("SELECT id, claimed_at FROM slugs WHERE slug = ?", slug)
        .toArray()[0];
      if (held && held.id !== id && !this.claimIsDead(held.id, held.claimed_at)) {
        return err<{ slug: string }>("conflict", `slug "${slug}" is taken`);
      }
      this.sql.exec("INSERT OR REPLACE INTO slugs(slug, id, claimed_at) VALUES (?, ?, ?)", slug, id, now()).toArray();
      return ok({ slug });
    });
  }

  /** A claim is dead when its item was deleted, or never appeared in the index within STALE_CLAIM_MS. */
  private claimIsDead(id: string, claimedAt: string): boolean {
    if (this.tombstoned(id)) return true;
    const live = this.sql.exec("SELECT 1 FROM items WHERE id = ?", id).toArray().length > 0;
    return !live && Date.now() - Date.parse(claimedAt) > STALE_CLAIM_MS;
  }

  async releaseSlug(slug: string, id: string): Promise<void> {
    this.sql.exec("DELETE FROM slugs WHERE slug = ? AND id = ?", slug, id).toArray();
  }

  // -------------------------------------------------------------------------
  // API tokens

  async createToken(input: CreateTokenInput): Promise<RpcResult<{ token: string; record: ApiTokenRecord }>> {
    const token = mintApiToken();
    const tokenHash = await hashApiToken(token);
    // No await from here on: the checks and the insert happen in one turn.
    return this.tx(() => this.insertToken(input, token, tokenHash));
  }

  private insertToken(input: CreateTokenInput, token: string, tokenHash: string): RpcResult<{ token: string; record: ApiTokenRecord }> {
    const { name, scope } = input;
    if (typeof name !== "string" || !TOKEN_NAME_RE.test(name)) {
      return err("bad_request", "name must be 1-64 chars of [A-Za-z0-9._-], starting with a letter or digit");
    }
    if (name.toLowerCase() === "bootstrap") return err("conflict", `token name "${name}" is reserved`);
    if (!SCOPES.includes(scope)) return err("bad_request", "scope must be admin, rw or ro");
    if ((input.userId === null) === (input.teamId === null)) return err("bad_request", "a token belongs to exactly one user or team");
    if (input.userId !== null && !dir.getUser(this.sql, input.userId)) return err("not_found", "no such user");
    if (input.teamId !== null) {
      const t = dir.teamById(this.sql, input.teamId);
      if (!t || t.archived_at) return err("not_found", "no such team");
    }
    const expiresAt = input.expiresAt ?? null;
    if (expiresAt !== null && !(Date.parse(expiresAt) > Date.now())) return err("bad_request", "expiresAt must be in the future");
    const owner = input.userId ?? input.teamId;
    if (this.sql.exec("SELECT 1 FROM tokens WHERE coalesce(user_id, team_id) = ? AND name = ?", owner, name).toArray().length > 0) {
      return err("conflict", `a token named "${name}" exists`);
    }
    const record: ApiTokenRecord = {
      id: "tok_" + b64urlEncode(randomBytes(12)),
      name,
      scope,
      actor: input.userId !== null ? userActor(input.userId) : `token:${name}`,
      userId: input.userId,
      teamId: input.teamId,
      createdBy: input.createdBy,
      createdAt: now(),
      expiresAt,
      lastUsedAt: null,
    };
    this.sql
      .exec(
        `INSERT INTO tokens(id, name, token_hash, actor, scope, user_id, team_id, created_by, created_at, expires_at, last_used_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
        record.id,
        name,
        tokenHash,
        record.actor,
        scope,
        record.userId,
        record.teamId,
        record.createdBy,
        record.createdAt,
        expiresAt,
      )
      .toArray();
    return ok({ token, record });
  }

  async listTokens(filter: TokenFilter): Promise<ApiTokenRecord[]> {
    if ("all" in filter) {
      return this.sql.exec<TokenSqlRow>("SELECT * FROM tokens ORDER BY created_at, rowid").toArray().map(toTokenRecord);
    }
    return this.sql
      .exec<TokenSqlRow>(
        "SELECT * FROM tokens WHERE user_id = ? OR team_id IN (SELECT value FROM json_each(?)) ORDER BY created_at, rowid",
        filter.userId,
        JSON.stringify(filter.teamIds ?? []),
      )
      .toArray()
      .map(toTokenRecord);
  }

  /** Not in IndexDORpc: one token by ID, for the Worker's ownership check before a delete. */
  async getToken(id: string): Promise<ApiTokenRecord | null> {
    const row = this.sql.exec<TokenSqlRow>("SELECT * FROM tokens WHERE id = ?", id).toArray()[0];
    return row ? toTokenRecord(row) : null;
  }

  async deleteToken(id: string): Promise<RpcResult<{ deleted: true }>> {
    const c = this.sql.exec("DELETE FROM tokens WHERE id = ?", id);
    c.toArray();
    return c.rowsWritten > 0 ? ok({ deleted: true }) : err("not_found", "no such token");
  }

  async verifyToken(tokenHash: string): Promise<ApiTokenRecord | null> {
    const row = this.sql.exec<TokenSqlRow>("SELECT * FROM tokens WHERE token_hash = ?", tokenHash).toArray()[0];
    if (!row) return null;
    if (row.expires_at !== null && Date.parse(row.expires_at) <= Date.now()) return null;
    return toTokenRecord(row);
  }

  async touchToken(id: string, at: string): Promise<void> {
    this.sql.exec("UPDATE tokens SET last_used_at = ? WHERE id = ?", at, id).toArray();
  }

  // -------------------------------------------------------------------------
  // Users (PLAN-AUTH §2)

  async principal(uid: string): Promise<PrincipalRecord | null> {
    return dir.principal(this.sql, uid);
  }

  async loginLookup(email: string): Promise<{ uid: string; passwordHash: string | null; status: UserStatus } | null> {
    return dir.loginLookup(this.sql, email);
  }

  /** Not in IndexDORpc: the user whose verified email this is (GitHub auto-link, oauth.ts). */
  async verifiedEmailUser(email: string): Promise<{ uid: string; status: UserStatus } | null> {
    return dir.verifiedEmailUser(this.sql, email);
  }

  /** Not in IndexDORpc: marks the user's email verified when GitHub verified it (one of `emails`). */
  async markEmailVerified(uid: string, emails: string[]): Promise<boolean> {
    return this.tx(() => dir.markEmailVerified(this.sql, uid, emails));
  }

  /** Not in IndexDORpc: whether a team exists and isn't archived (team service tokens). */
  async teamLive(teamId: string): Promise<boolean> {
    const t = dir.teamById(this.sql, teamId);
    return !!t && !t.archived_at;
  }

  /** Not in IndexDORpc: the stored hash, to check the current password before a change. */
  async passwordHashOf(uid: string): Promise<string | null> {
    return dir.passwordHashOf(this.sql, uid);
  }

  async setPassword(uid: string, passwordHash: string | null): Promise<RpcResult<{ sessionVersion: number }>> {
    return this.tx(() => dir.setPassword(this.sql, uid, passwordHash));
  }

  async createUser(input: CreateUserInput): Promise<RpcResult<UserRecord>> {
    return this.tx(() => dir.createUser(this.sql, input, now()));
  }

  async updateUser(uid: string, patch: UserPatch): Promise<RpcResult<UserRecord>> {
    return this.tx(() => dir.updateUser(this.sql, uid, patch));
  }

  async listUsers(): Promise<UserRecord[]> {
    return dir.listUsers(this.sql);
  }

  async findIdentity(provider: string, subject: string): Promise<IdentityRecord | null> {
    return dir.findIdentity(this.sql, provider, subject);
  }

  async linkIdentity(input: Omit<IdentityRecord, "createdAt">): Promise<RpcResult<IdentityRecord>> {
    return this.tx(() => dir.linkIdentity(this.sql, input, now()));
  }

  async unlinkIdentity(uid: string, provider: string): Promise<RpcResult<{ unlinked: true }>> {
    return this.tx(() => dir.unlinkIdentity(this.sql, uid, provider));
  }

  // -------------------------------------------------------------------------
  // Invites

  async createInvite(input: CreateInviteInput): Promise<RpcResult<InviteRecord>> {
    return this.tx(() => dir.createInvite(this.sql, input, now()));
  }

  /** Not in IndexDORpc: one invite by ID (no secret), for the Worker's check before a revoke. */
  async getInvite(id: string): Promise<InviteRecord | null> {
    return dir.getInvite(this.sql, id);
  }

  async peekInvite(id: string, secretHash: string): Promise<RpcResult<{ invite: InviteRecord; teamName: string | null }>> {
    return dir.peekInvite(this.sql, id, secretHash, now());
  }

  async redeemInvite(input: RedeemInviteInput): Promise<RpcResult<{ user: UserRecord; sessionVersion: number }>> {
    // A failed step rolls back what came before it (the user, the membership).
    return this.atomic(() => dir.redeemInvite(this.sql, input));
  }

  async listInvites(filter: { teamId?: string }): Promise<InviteRecord[]> {
    return dir.listInvites(this.sql, filter, now());
  }

  async revokeInvite(id: string): Promise<RpcResult<{ revoked: true }>> {
    return this.tx(() => dir.revokeInvite(this.sql, id, now()));
  }

  // -------------------------------------------------------------------------
  // Teams

  async createTeam(input: { slug: string; name: string; ownerId: string }): Promise<RpcResult<TeamRecord>> {
    return this.tx(() => dir.createTeam(this.sql, input, now()));
  }

  async updateTeam(teamId: string, patch: { name?: string; slug?: string; archived?: boolean }): Promise<RpcResult<TeamRecord>> {
    return this.tx(() => dir.updateTeam(this.sql, teamId, patch, now()));
  }

  async listTeams(opts: { archived?: boolean }): Promise<TeamRecord[]> {
    return dir.listTeams(this.sql, opts);
  }

  async getTeam(idOrSlug: string): Promise<RpcResult<{ team: TeamRecord; members: TeamMember[] }>> {
    return dir.getTeam(this.sql, idOrSlug);
  }

  async setMember(teamId: string, uid: string, role: TeamRole): Promise<RpcResult<TeamMember>> {
    return this.tx(() => dir.setMember(this.sql, teamId, uid, role, now()));
  }

  async removeMember(teamId: string, uid: string): Promise<RpcResult<{ removed: true }>> {
    return this.tx(() => dir.removeMember(this.sql, teamId, uid));
  }

  // -------------------------------------------------------------------------
  // CLI device flow (PLAN-AUTH §2.6)

  async createDevice(input: CreateDeviceInput): Promise<RpcResult<{ expiresAt: string }>> {
    return this.tx(() => dir.createDevice(this.sql, input, now()));
  }

  async peekDevice(userCode: string): Promise<RpcResult<DevicePeek>> {
    return dir.peekDevice(this.sql, userCode, now());
  }

  async approveDevice(
    userCode: string,
    decision: { approve: false } | { approve: true; uid: string; admin: boolean },
  ): Promise<RpcResult<DevicePeek>> {
    if (!decision.approve) return this.tx(() => dir.decideDevice(this.sql, userCode, now(), { approve: false }));
    const token = mintApiToken();
    const tokenHash = await hashApiToken(token);
    const { uid, admin } = decision;
    return this.atomic(() =>
      dir.decideDevice(this.sql, userCode, now(), {
        approve: true,
        uid,
        admin,
        mint: (scope, clientName) => {
          const r = this.insertToken({ name: this.freeTokenName(uid, clientName), scope, userId: uid, teamId: null, createdBy: uid }, token, tokenHash);
          return r.ok ? ok({ token: r.value.token, id: r.value.record.id }) : r;
        },
      }),
    );
  }

  /** A token name for a device-flow client: its name made valid, with a number when the user already has one by that name. */
  private freeTokenName(uid: string, clientName: string): string {
    const base = clientName.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[^A-Za-z0-9]+/, "").slice(0, 56) || "cli";
    for (let i = 1; ; i++) {
      const name = i === 1 ? base : `${base}-${i}`;
      if (this.sql.exec("SELECT 1 FROM tokens WHERE user_id = ? AND name = ?", uid, name).toArray().length === 0) return name;
    }
  }

  async pollDevice(deviceHash: string): Promise<RpcResult<DevicePoll>> {
    return this.tx(() => {
      const r = dir.pollDevice(this.sql, deviceHash, Date.now());
      if (!r.ok) return r;
      if (r.value.status !== "done") return ok(r.value);
      const user = dir.getUser(this.sql, r.value.uid);
      if (!user) return ok({ status: "expired" as const });
      return ok({ status: "done" as const, token: r.value.token, user });
    });
  }

  // -------------------------------------------------------------------------
  // Settings

  async getSettings(): Promise<OrgSettings> {
    return dir.getSettings(this.sql);
  }

  async patchSettings(patch: Partial<OrgSettings>): Promise<RpcResult<OrgSettings>> {
    return this.tx(() => dir.patchSettings(this.sql, patch));
  }

  // -------------------------------------------------------------------------
  // The agent's keys (PLAN-AGENT §1, agent-key-store.ts). Keys are sealed here
  // (agent-secrets.ts) and only agentKey()/meteredAgentKey() return one in
  // plaintext, to AgentDO. Without AGENT_KEY_SECRET nothing can be stored or
  // read, and the agent is off.

  #ring: { secret: string | undefined; ring: Promise<Keyring | null> } | null = null;

  /** The keyring for AGENT_KEY_SECRET, derived once per secret. */
  private keyring(): Promise<Keyring | null> {
    const secret = this.env.AGENT_KEY_SECRET;
    if (this.#ring && this.#ring.secret === secret) return this.#ring.ring;
    const ring = keyring(secret);
    void ring.then((r) => {
      if (!r && secret) console.error(`AGENT_KEY_SECRET is set but a secret in it is shorter than ${MIN_SECRET_LENGTH} characters: the agent is off`);
    });
    this.#ring = { secret, ring };
    return ring;
  }

  /** A stored key in plaintext; re-sealed under the current secret and format when sealed otherwise. Null if unreadable. */
  private async openKey(ring: Keyring, owner: AgentKeyOwner, stored: StoredKey): Promise<string | null> {
    const binding = bindingOf(owner, stored.baseUrl);
    const plain = await unseal(ring, stored.sealed, binding);
    if (plain === null) {
      console.error(`agent key of ${ownerTag(owner)} can't be decrypted with AGENT_KEY_SECRET (sealed by ${stored.sealed.kid})`);
      return null;
    }
    if (needsReseal(ring, stored.sealed)) {
      const sealed = await seal(ring, plain, binding);
      this.tx(() => {
        // Only if it wasn't replaced meanwhile.
        const now = keys.getKey(this.sql, owner);
        if (now && now.sealed.ct === stored.sealed.ct) keys.putKey(this.sql, owner, { ...now, sealed });
      });
    }
    return plain;
  }

  /**
   * The key `uid`'s agent runs on: the user's own, else the org's while
   * orgKeyForAll and within the user's monthly budget on it. `totalUsd` is the
   * user's AgentDO's spend so far (pi.usage): given, it is metered (agent-key-store.ts).
   */
  private async resolveAgentKey(uid: string, totalUsd: number | null): Promise<{ key: AgentKey | null; overBudget: AgentBudget | null }> {
    const none = { key: null, overBudget: null };
    const ring = await this.keyring();
    const config = keys.getConfig(this.sql);
    if (!ring || !config.enabled || !dir.principal(this.sql, uid)) return none;

    let key: AgentKey | null = null;
    const own = keys.getKey(this.sql, { kind: "user", uid });
    // A user's key goes only where the org allows now, whatever was allowed when it was stored.
    const ownPlain = own && userEndpointAllowed(own.baseUrl, config.baseUrlHosts) && (await this.openKey(ring, { kind: "user", uid }, own));
    if (own && ownPlain) key = { source: "user", provider: "anthropic", apiKey: ownPlain, baseUrl: own.baseUrl, model: own.model };
    else if (config.orgKeyForAll) {
      const org = keys.getKey(this.sql, { kind: "org" });
      const orgPlain = org && (await this.openKey(ring, { kind: "org" }, org));
      if (org && orgPlain) key = { source: "org", provider: "anthropic", apiKey: orgPlain, baseUrl: org.baseUrl, model: org.model };
    }

    return this.tx(() => {
      const nowMs = Date.now();
      const spent = totalUsd === null ? keys.orgSpend(this.sql, uid, nowMs) : keys.meter(this.sql, uid, totalUsd, nowMs);
      const limit = keys.getConfig(this.sql).monthlyBudgetUsd;
      const overBudget = key?.source === "org" && limit !== null && spent >= limit ? { month: monthOf(nowMs), limitUsd: limit, spentUsd: spent } : null;
      const resolved = overBudget ? null : key;
      if (totalUsd !== null) keys.recordSource(this.sql, uid, resolved?.source ?? null);
      return { key: resolved, overBudget };
    });
  }

  async agentKey(uid: string): Promise<AgentKey | null> {
    return (await this.resolveAgentKey(uid, null)).key;
  }

  /** Not in IndexDORpc: agentKey() for a model request, metered against the org key's monthly budget. */
  async meteredAgentKey(uid: string, totalUsd: number): Promise<{ key: AgentKey | null; overBudget: AgentBudget | null }> {
    if (!Number.isFinite(totalUsd) || totalUsd < 0) throw new Error("meteredAgentKey: totalUsd must be a non-negative number");
    return this.resolveAgentKey(uid, totalUsd);
  }

  async agentKeyInfo(owner: AgentKeyOwner): Promise<AgentKeyInfo> {
    return keys.infoOf(keys.getKey(this.sql, owner));
  }

  /** What Settings shows of a stored key: whether the server can read it, and (a user's) send it where it names. */
  private async keyView(ring: Keyring | null, owner: AgentKeyOwner, stored: StoredKey | null, hosts: readonly string[]): Promise<AgentKeyView> {
    if (!stored) return { ...keys.NO_AGENT_KEY, readable: true, endpointAllowed: true };
    const readable = ring !== null && (await unseal(ring, stored.sealed, bindingOf(owner, stored.baseUrl))) !== null;
    return { ...keys.infoOf(stored), readable, endpointAllowed: owner.kind === "org" || userEndpointAllowed(stored.baseUrl, hosts) };
  }

  /** Not in IndexDORpc: GET /api/agent/key, without the model catalog (the Worker adds it). */
  async agentKeyStatus(uid: string): Promise<Omit<AgentKeyStatus, "models" | "defaultModel">> {
    const ring = await this.keyring();
    const { key } = await this.resolveAgentKey(uid, null);
    const config = keys.getConfig(this.sql);
    const orgKeyShared = config.orgKeyForAll && keys.getKey(this.sql, { kind: "org" }) !== null;
    const nowMs = Date.now();
    const owner: AgentKeyOwner = { kind: "user", uid };
    return {
      ...(await this.keyView(ring, owner, keys.getKey(this.sql, owner), config.baseUrlHosts)),
      active: key?.source ?? null,
      available: ring !== null,
      enabled: config.enabled,
      orgKeyShared,
      baseUrlHosts: config.baseUrlHosts,
      budget: orgKeyShared && config.monthlyBudgetUsd !== null
        ? { month: monthOf(nowMs), limitUsd: config.monthlyBudgetUsd, spentUsd: keys.orgSpend(this.sql, uid, nowMs) }
        : null,
    };
  }

  async setAgentKey(owner: AgentKeyOwner, input: AgentKeyInput): Promise<RpcResult<AgentKeyInfo>> {
    const ring = await this.keyring();
    if (!ring) return err("not_implemented", "the server can't store agent keys: AGENT_KEY_SECRET isn't set", { reason: "no_agent_key_secret" });
    if (owner.kind === "user" && !dir.getUser(this.sql, owner.uid)) return err("not_found", "no such user");
    const clean = cleanKeyInput(input, owner, keys.getConfig(this.sql).baseUrlHosts);
    if (!clean.ok) return clean;
    const { apiKey, baseUrl, model } = clean.value;
    const sealed = apiKey === null ? null : await seal(ring, apiKey, bindingOf(owner, baseUrl));
    return this.tx(() => {
      const stored = keys.getKey(this.sql, owner);
      if (!sealed) {
        // Without a key: change the model of the stored one. A new endpoint needs the key again, so a key never goes somewhere its owner didn't send it.
        if (!stored) return err<AgentKeyInfo>("bad_request", "apiKey is required");
        if (stored.baseUrl !== baseUrl) return err<AgentKeyInfo>("bad_request", "a new baseUrl needs the apiKey again");
      }
      const next: StoredKey = sealed
        ? { sealed, last4: last4(apiKey!), baseUrl, model, updatedAt: now() }
        : { ...stored!, model, updatedAt: now() };
      keys.putKey(this.sql, owner, next);
      return ok(keys.infoOf(next));
    });
  }

  async deleteAgentKey(owner: AgentKeyOwner): Promise<RpcResult<AgentKeyInfo>> {
    this.tx(() => keys.deleteKey(this.sql, owner));
    return ok(NO_AGENT_KEY);
  }

  async getAgentSettings(): Promise<Omit<AgentSettingsView, "models" | "defaultModel">> {
    const config = keys.getConfig(this.sql);
    const ring = await this.keyring();
    return {
      enabled: config.enabled,
      orgKeyForAll: config.orgKeyForAll,
      monthlyBudgetUsd: config.monthlyBudgetUsd,
      baseUrlHosts: config.baseUrlHosts,
      orgKey: await this.keyView(ring, { kind: "org" }, keys.getKey(this.sql, { kind: "org" }), config.baseUrlHosts),
      available: ring !== null,
      secrets: this.secretUse(ring),
    };
  }

  /** The configured secrets in order, then any other secret a stored key is still sealed under. */
  private secretUse(ring: Keyring | null): AgentSecretUse[] {
    const counts = new Map<string, number>();
    for (const [kid, n] of keys.keysByKid(this.sql)) {
      const id = parseKid(kid)?.id ?? kid;
      counts.set(id, (counts.get(id) ?? 0) + n);
    }
    const ids = ring?.ids ?? [];
    const configured = ids.map((id, i) => ({ id, position: i + 1, keys: counts.get(id) ?? 0 }));
    const gone = [...counts].filter(([id]) => !ids.includes(id)).map(([id, n]) => ({ id, position: null, keys: n }));
    return [...configured, ...gone];
  }

  async patchAgentSettings(patch: AgentSettingsPatchInput): Promise<RpcResult<Omit<AgentSettingsView, "models" | "defaultModel">>> {
    const clean: Partial<keys.AgentConfig> = {};
    for (const k of ["enabled", "orgKeyForAll"] as const) {
      if (patch[k] === undefined) continue;
      if (typeof patch[k] !== "boolean") return err("bad_request", `${k} must be a boolean`);
      clean[k] = patch[k];
    }
    if (patch.monthlyBudgetUsd !== undefined) {
      const b = cleanBudget(patch.monthlyBudgetUsd);
      if (!b.ok) return b;
      clean.monthlyBudgetUsd = b.value;
    }
    if (patch.baseUrlHosts !== undefined) {
      const h = cleanBaseUrlHosts(patch.baseUrlHosts);
      if (!h.ok) return h;
      clean.baseUrlHosts = h.value;
    }
    this.tx(() => keys.patchConfig(this.sql, clean));
    return ok(await this.getAgentSettings());
  }

  // -------------------------------------------------------------------------

  /**
   * Like tx(), but an error result rolls the transaction back too (a throw
   * does that already): for multi-step writes that may fail half-way.
   */
  private atomic<T>(fn: () => RpcResult<T>): RpcResult<T> {
    const rollback = new Error("rollback");
    let failed: RpcResult<T> | null = null;
    try {
      return this.tx(() => {
        const r = fn();
        if (!r.ok) {
          failed = r;
          throw rollback;
        }
        return r;
      });
    } catch (e) {
      if (e === rollback && failed) return failed;
      throw e;
    }
  }

  /** Test hook: the token hash stored for an ID. */
  async tokenHashOf(id: string): Promise<string | null> {
    return this.sql.exec<{ token_hash: string }>("SELECT token_hash FROM tokens WHERE id = ?", id).toArray()[0]?.token_hash ?? null;
  }
}

function accessOr(v: unknown): MemberAccess {
  return ACCESS.includes(v as MemberAccess) ? (v as MemberAccess) : "none";
}

/**
 * Rewrites the bare `?` placeholders of a query to numbered ones after ?3, so
 * the three viewer parameters (?1 uid, ?2 member teams, ?3 owner teams) can be
 * used any number of times while the rest stay positional.
 */
function numbered(sql: string): string {
  let n = 3;
  return sql.replace(/\?(?!\d)/g, () => `?${++n}`);
}

function toListRow(r: ItemSqlRow): ListRow {
  return {
    id: r.id,
    slug: r.slug,
    title: r.title,
    ...iconFields(r.icon_json),
    excerpt: r.excerpt,
    tags: JSON.parse(r.tags_json) as string[],
    linkAccess: r.link_access as LinkAccess,
    ownerId: r.owner_id,
    teamId: r.team_id,
    teamAccess: accessOr(r.team_access),
    orgAccess: accessOr(r.org_access),
    pinned: r.pinned === 1,
    expiresAt: r.expires_at,
    hasIndexHtml: r.has_index_html === 1,
    fileCount: r.file_count,
    totalBytes: r.total_bytes,
    createdBy: r.created_by,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    metaVersion: r.meta_version,
    ownerName: r.owner_name,
    teamSlug: r.team_slug,
  };
}

function toTokenRecord(r: TokenSqlRow): ApiTokenRecord {
  return {
    id: r.id,
    name: r.name,
    scope: r.scope as TokenScope,
    actor: r.actor,
    userId: r.user_id,
    teamId: r.team_id,
    createdBy: r.created_by,
    createdAt: r.created_at,
    expiresAt: r.expires_at,
    lastUsedAt: r.last_used_at,
  };
}

function encodeCursor(updatedAt: string, id: string, rank?: number): string {
  return b64urlEncode(utf8(JSON.stringify(rank === undefined ? [updatedAt, id] : [updatedAt, id, rank])));
}

function decodeCursor(cursor: string): { updatedAt: string; id: string; rank?: number } | null {
  const bytes = b64urlDecode(cursor);
  if (!bytes) return null;
  try {
    const v: unknown = JSON.parse(fromUtf8(bytes));
    if (Array.isArray(v) && typeof v[0] === "string" && typeof v[1] === "string" &&
        (v.length === 2 || (v.length === 3 && typeof v[2] === "number"))) {
      return { updatedAt: v[0], id: v[1], rank: v[2] };
    }
  } catch {
    // fall through
  }
  return null;
}

function visibility(viewer: Viewer) {
  const memberTeams = Object.keys(viewer.teams);
  const ownerTeams = memberTeams.filter((t) => viewer.teams[t] === "owner");
  const visible = `(items.owner_id = ?1
    OR (?1 IS NOT NULL AND items.org_access <> 'none')
    OR (items.team_id IN (SELECT value FROM json_each(?2)) AND items.team_access <> 'none')
    OR (items.team_id IN (SELECT value FROM json_each(?3)) AND items.owner_id IS NULL))`;
  return { visible, bound: [viewer.uid, JSON.stringify(memberTeams), JSON.stringify(ownerTeams)] };
}

function iconFields(json: string | null): Pick<IndexRow, "icon"> {
  return json ? { icon: JSON.parse(json) } : {};
}

/** What a key is sealed to: its owner and the endpoint it may be sent to (agent-secrets.ts). */
function bindingOf(owner: AgentKeyOwner, baseUrl: string | null): Binding {
  return { owner: ownerTag(owner), baseUrl };
}
