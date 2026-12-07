// IndexDO: the global catalog (PLAN §3.2). A single instance
// (env.INDEX.idFromName(INDEX_DO_NAME)). Never on the per-request hot path:
// the Worker asks it only to list/search, resolve slugs, and verify API tokens
// (cached for 60 s).
//
// Tables:
//   items(…, meta_version, excerpt)
//                            mirror of each live item's indexed fields (IndexRow).
//                            excerpt was added later, by migrate().
//   tombstones(id, …)        deleted IDs; upserts for them are ignored forever
//   tokens(…)                API tokens, by SHA-256 hash
//   slugs(slug PK, id, …)    slug claims. Separate from items because a slug is
//                            claimed before the item exists (create) and before
//                            ItemDO's outbox reports the change (patch). This
//                            table, not items.slug, is what makes slugs unique.

import { DurableObject } from "cloudflare:workers";
import {
  type ApiTokenRecord,
  type CreateDeviceInput,
  type CreateInviteInput,
  type CreateTokenInput,
  type CreateUserInput,
  type DevicePeek,
  type DevicePoll,
  type IdentityRecord,
  type InviteRecord,
  LEGACY_OWNER_ID,
  type ListRow,
  type OrgSettings,
  type PrincipalRecord,
  type RedeemInviteInput,
  type TeamMember,
  type TeamRecord,
  type TeamRole,
  type TokenFilter,
  type UserPatch,
  type UserRecord,
  type UserStatus,
  type Viewer,
  b64urlDecode,
  b64urlEncode,
  err,
  fromUtf8,
  hashApiToken,
  type IndexDORpc,
  type IndexRow,
  isValidSlug,
  type LinkAccess,
  type ListPage,
  type ListQuery,
  mintApiToken,
  ok,
  randomBytes,
  type RpcResult,
  type TokenScope,
  utf8,
} from "@gunk/shared";
import type { Env } from "./env";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS items(
  id TEXT PRIMARY KEY,
  slug TEXT,
  title TEXT NOT NULL,
  tags_json TEXT NOT NULL,
  link_access TEXT NOT NULL,
  pinned INTEGER NOT NULL,
  expires_at TEXT,
  has_index_html INTEGER NOT NULL,
  file_count INTEGER NOT NULL,
  total_bytes INTEGER NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  meta_version INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS items_by_updated ON items(updated_at DESC, id DESC);
CREATE TABLE IF NOT EXISTS tombstones(id TEXT PRIMARY KEY, deleted_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS tokens(
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  token_hash TEXT NOT NULL UNIQUE,
  actor TEXT NOT NULL,
  scope TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_used_at TEXT
);
CREATE TABLE IF NOT EXISTS slugs(slug TEXT PRIMARY KEY, id TEXT NOT NULL, claimed_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS slugs_by_id ON slugs(id);
`;

/** A claim whose item never appeared (create failed mid-way) can be taken over after this long. */
const STALE_CLAIM_MS = 10 * 60 * 1000;

const TOKEN_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const SCOPES: readonly TokenScope[] = ["admin", "rw", "ro"];

type ItemSqlRow = {
  id: string;
  slug: string | null;
  title: string;
  excerpt: string;
  tags_json: string;
  link_access: string;
  pinned: number;
  expires_at: string | null;
  has_index_html: number;
  file_count: number;
  total_bytes: number;
  created_by: string;
  created_at: string;
  updated_at: string;
  meta_version: number;
};

type TokenSqlRow = {
  id: string;
  name: string;
  token_hash: string;
  actor: string;
  scope: string;
  created_at: string;
  last_used_at: string | null;
};

export class IndexDO extends DurableObject<Env> implements IndexDORpc {
  private readonly sql: SqlStorage;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(SCHEMA);
    migrate(this.sql);
  }

  // -------------------------------------------------------------------------
  // Index sync

  async upsert(row: IndexRow): Promise<{ applied: boolean }> {
    return this.ctx.storage.transactionSync(() => {
      if (this.tombstoned(row.id)) return { applied: false };
      const cur = this.sql
        .exec<{ meta_version: number }>("SELECT meta_version FROM items WHERE id = ?", row.id)
        .toArray()[0];
      if (cur && cur.meta_version >= row.metaVersion) return { applied: false };
      this.sql.exec(
        `INSERT OR REPLACE INTO items(id, slug, title, excerpt, tags_json, link_access, pinned, expires_at,
           has_index_html, file_count, total_bytes, created_by, created_at, updated_at, meta_version)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        row.id,
        row.slug,
        row.title,
        // A row queued before excerpts existed (an old outbox payload) has none.
        typeof row.excerpt === "string" ? row.excerpt : "",
        JSON.stringify(row.tags),
        row.linkAccess,
        row.pinned ? 1 : 0,
        row.expiresAt,
        row.hasIndexHtml ? 1 : 0,
        row.fileCount,
        row.totalBytes,
        row.createdBy,
        row.createdAt,
        row.updatedAt,
        row.metaVersion,
      );
      // Keep the claim in place (a no-op when the Worker claimed it already).
      if (row.slug) {
        this.sql.exec("INSERT OR IGNORE INTO slugs(slug, id, claimed_at) VALUES (?, ?, ?)", row.slug, row.id, row.updatedAt);
      }
      return { applied: true };
    });
  }

  async tombstone(id: string, deletedAt: string): Promise<void> {
    this.ctx.storage.transactionSync(() => {
      this.sql.exec("DELETE FROM items WHERE id = ?", id);
      this.sql.exec("DELETE FROM slugs WHERE id = ?", id);
      this.sql.exec("INSERT OR IGNORE INTO tombstones(id, deleted_at) VALUES (?, ?)", id, deletedAt);
    });
  }

  async isTombstoned(id: string): Promise<boolean> {
    return this.tombstoned(id);
  }

  private tombstoned(id: string): boolean {
    return this.sql.exec("SELECT 1 FROM tombstones WHERE id = ?", id).toArray().length > 0;
  }

  // -------------------------------------------------------------------------
  // List and search

  /** Every item is the legacy owner's for now, so the viewer (always that admin) sees them all. */
  async list(query: ListQuery, _viewer: Viewer): Promise<ListPage> {
    const limit = Math.max(1, Math.min(200, Math.floor(query.limit ?? 50) || 50));
    const where: string[] = [];
    const args: (string | number)[] = [];

    if (query.q) {
      const like = `%${query.q.toLowerCase().replace(/[\\%_]/g, (c) => "\\" + c)}%`;
      where.push(
        "(lower(title) LIKE ? ESCAPE '\\' OR lower(coalesce(slug, '')) LIKE ? ESCAPE '\\' OR lower(tags_json) LIKE ? ESCAPE '\\'" +
          " OR lower(excerpt) LIKE ? ESCAPE '\\')",
      );
      args.push(like, like, like, like);
    }
    if (query.tag) {
      where.push("EXISTS (SELECT 1 FROM json_each(items.tags_json) WHERE json_each.value = ?)");
      args.push(query.tag);
    }
    if (query.linkAccess) {
      where.push("link_access = ?");
      args.push(query.linkAccess);
    }
    if (query.pinned !== undefined) {
      where.push("pinned = ?");
      args.push(query.pinned ? 1 : 0);
    }
    if (query.cursor) {
      const c = decodeCursor(query.cursor);
      if (c) {
        where.push("(updated_at < ? OR (updated_at = ? AND id < ?))");
        args.push(c.updatedAt, c.updatedAt, c.id);
      }
    }

    const sql = `SELECT * FROM items ${where.length ? "WHERE " + where.join(" AND ") : ""}
                 ORDER BY updated_at DESC, id DESC LIMIT ?`;
    const rows = this.sql.exec<ItemSqlRow>(sql, ...args, limit + 1).toArray();
    const page = rows.slice(0, limit).map(toListRow);
    const last = page[page.length - 1];
    return { items: page, cursor: rows.length > limit && last ? encodeCursor(last.updatedAt, last.id) : null };
  }

  // -------------------------------------------------------------------------
  // Slugs

  async resolveSlug(slug: string): Promise<string | null> {
    const row = this.sql
      .exec<{ id: string }>(
        "SELECT id FROM slugs WHERE slug = ? AND id NOT IN (SELECT id FROM tombstones)",
        slug,
      )
      .toArray()[0];
    return row?.id ?? null;
  }

  async claimSlug(slug: string, id: string): Promise<RpcResult<{ slug: string }>> {
    if (!isValidSlug(slug)) return err("bad_request", "invalid slug");
    return this.ctx.storage.transactionSync(() => {
      if (this.tombstoned(id)) return err<{ slug: string }>("gone", "item is deleted");
      const now = new Date().toISOString();
      const held = this.sql
        .exec<{ id: string; claimed_at: string }>("SELECT id, claimed_at FROM slugs WHERE slug = ?", slug)
        .toArray()[0];
      if (held && held.id !== id && !this.claimIsDead(held.id, held.claimed_at)) {
        return err<{ slug: string }>("conflict", `slug "${slug}" is taken`);
      }
      this.sql.exec("INSERT OR REPLACE INTO slugs(slug, id, claimed_at) VALUES (?, ?, ?)", slug, id, now);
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
    this.sql.exec("DELETE FROM slugs WHERE slug = ? AND id = ?", slug, id);
  }

  // -------------------------------------------------------------------------
  // API tokens

  /** Every token is still the legacy owner's (PLAN-AUTH Wave 0): userId, teamId and expiresAt are not stored yet. */
  async createToken(input: CreateTokenInput): Promise<RpcResult<{ token: string; record: ApiTokenRecord }>> {
    const { name, scope } = input;
    if (typeof name !== "string" || !TOKEN_NAME_RE.test(name)) {
      return err("bad_request", "name must be 1-64 chars of [A-Za-z0-9._-], starting with a letter or digit");
    }
    if (name.toLowerCase() === "bootstrap") return err("conflict", `token name "${name}" is reserved`);
    if (!SCOPES.includes(scope)) return err("bad_request", "scope must be admin, rw or ro");
    const token = mintApiToken();
    const tokenHash = await hashApiToken(token);
    // No await from here on: the name check and the insert happen in one turn.
    if (this.sql.exec("SELECT 1 FROM tokens WHERE name = ?", name).toArray().length > 0) {
      return err("conflict", `a token named "${name}" exists`);
    }
    const record: ApiTokenRecord = {
      id: "tok_" + b64urlEncode(randomBytes(12)),
      name,
      scope,
      actor: `token:${name}`,
      ...LEGACY_TOKEN_OWNER,
      createdAt: new Date().toISOString(),
      expiresAt: null,
      lastUsedAt: null,
    };
    this.sql.exec(
      "INSERT INTO tokens(id, name, token_hash, actor, scope, created_at, last_used_at) VALUES (?, ?, ?, ?, ?, ?, NULL)",
      record.id,
      name,
      tokenHash,
      record.actor,
      scope,
      record.createdAt,
    );
    return ok({ token, record });
  }

  /** Every token belongs to the legacy owner for now, so the filter changes nothing. */
  async listTokens(_filter: TokenFilter): Promise<ApiTokenRecord[]> {
    return this.sql.exec<TokenSqlRow>("SELECT * FROM tokens ORDER BY created_at, id").toArray().map(toTokenRecord);
  }

  async deleteToken(id: string): Promise<RpcResult<{ deleted: true }>> {
    const n = this.sql.exec("DELETE FROM tokens WHERE id = ?", id).rowsWritten;
    return n > 0 ? ok({ deleted: true }) : err("not_found", "no such token");
  }

  async verifyToken(tokenHash: string): Promise<ApiTokenRecord | null> {
    const row = this.sql.exec<TokenSqlRow>("SELECT * FROM tokens WHERE token_hash = ?", tokenHash).toArray()[0];
    return row ? toTokenRecord(row) : null;
  }

  async touchToken(id: string, at: string): Promise<void> {
    this.sql.exec("UPDATE tokens SET last_used_at = ? WHERE id = ?", at, id);
  }

  // -------------------------------------------------------------------------
  // Users, teams, invites, device codes, settings (PLAN-AUTH §1.2): not yet.

  async principal(_uid: string): Promise<PrincipalRecord | null> {
    throw notImplemented();
  }
  async loginLookup(_email: string): Promise<{ uid: string; passwordHash: string | null; status: UserStatus } | null> {
    throw notImplemented();
  }
  async setPassword(_uid: string, _passwordHash: string | null): Promise<RpcResult<{ sessionVersion: number }>> {
    return NOT_IMPLEMENTED;
  }
  async createUser(_input: CreateUserInput): Promise<RpcResult<UserRecord>> {
    return NOT_IMPLEMENTED;
  }
  async updateUser(_uid: string, _patch: UserPatch): Promise<RpcResult<UserRecord>> {
    return NOT_IMPLEMENTED;
  }
  async listUsers(): Promise<UserRecord[]> {
    throw notImplemented();
  }
  async findIdentity(_provider: string, _subject: string): Promise<IdentityRecord | null> {
    throw notImplemented();
  }
  async linkIdentity(_input: Omit<IdentityRecord, "createdAt">): Promise<RpcResult<IdentityRecord>> {
    return NOT_IMPLEMENTED;
  }
  async unlinkIdentity(_uid: string, _provider: string): Promise<RpcResult<{ unlinked: true }>> {
    return NOT_IMPLEMENTED;
  }
  async createInvite(_input: CreateInviteInput): Promise<RpcResult<InviteRecord>> {
    return NOT_IMPLEMENTED;
  }
  async peekInvite(_id: string, _secretHash: string): Promise<RpcResult<{ invite: InviteRecord; teamName: string | null }>> {
    return NOT_IMPLEMENTED;
  }
  async redeemInvite(_input: RedeemInviteInput): Promise<RpcResult<{ user: UserRecord; sessionVersion: number }>> {
    return NOT_IMPLEMENTED;
  }
  async listInvites(_filter: { teamId?: string }): Promise<InviteRecord[]> {
    throw notImplemented();
  }
  async revokeInvite(_id: string): Promise<RpcResult<{ revoked: true }>> {
    return NOT_IMPLEMENTED;
  }
  async createTeam(_input: { slug: string; name: string; ownerId: string }): Promise<RpcResult<TeamRecord>> {
    return NOT_IMPLEMENTED;
  }
  async updateTeam(_teamId: string, _patch: { name?: string; slug?: string; archived?: boolean }): Promise<RpcResult<TeamRecord>> {
    return NOT_IMPLEMENTED;
  }
  async listTeams(_opts: { archived?: boolean }): Promise<TeamRecord[]> {
    throw notImplemented();
  }
  async getTeam(_idOrSlug: string): Promise<RpcResult<{ team: TeamRecord; members: TeamMember[] }>> {
    return NOT_IMPLEMENTED;
  }
  async setMember(_teamId: string, _uid: string, _role: TeamRole): Promise<RpcResult<TeamMember>> {
    return NOT_IMPLEMENTED;
  }
  async removeMember(_teamId: string, _uid: string): Promise<RpcResult<{ removed: true }>> {
    return NOT_IMPLEMENTED;
  }
  async createDevice(_input: CreateDeviceInput): Promise<RpcResult<{ expiresAt: string }>> {
    return NOT_IMPLEMENTED;
  }
  async peekDevice(_userCode: string): Promise<RpcResult<DevicePeek>> {
    return NOT_IMPLEMENTED;
  }
  async approveDevice(
    _userCode: string,
    _decision: { approve: false } | { approve: true; uid: string; admin: boolean },
  ): Promise<RpcResult<DevicePeek>> {
    return NOT_IMPLEMENTED;
  }
  async pollDevice(_deviceHash: string): Promise<RpcResult<DevicePoll>> {
    return NOT_IMPLEMENTED;
  }
  async getSettings(): Promise<OrgSettings> {
    throw notImplemented();
  }
  async patchSettings(_patch: Partial<OrgSettings>): Promise<RpcResult<OrgSettings>> {
    return NOT_IMPLEMENTED;
  }

  /** Test hook: the token hash stored for an ID. */
  async tokenHashOf(id: string): Promise<string | null> {
    return this.sql.exec<{ token_hash: string }>("SELECT token_hash FROM tokens WHERE id = ?", id).toArray()[0]?.token_hash ?? null;
  }
}

const NOT_IMPLEMENTED = err<never>("not_implemented", "users and teams are not implemented yet");

/** For the stubs that return plain values: an RPC throw surfaces as a 500. */
function notImplemented(): Error {
  return new Error("not implemented: users and teams (PLAN-AUTH Wave 1)");
}

/** Every token belongs to the legacy owner until IndexDO stores owners (PLAN-AUTH §1.2). */
const LEGACY_TOKEN_OWNER = { userId: LEGACY_OWNER_ID, teamId: null, createdBy: LEGACY_OWNER_ID } as const;

/** Every row is the legacy owner's private item until IndexDO stores access columns (PLAN-AUTH §1.2). */
function toListRow(r: ItemSqlRow): ListRow {
  return {
    id: r.id,
    slug: r.slug,
    title: r.title,
    excerpt: r.excerpt,
    tags: JSON.parse(r.tags_json) as string[],
    linkAccess: r.link_access as LinkAccess,
    ownerId: LEGACY_OWNER_ID,
    teamId: null,
    teamAccess: "none",
    orgAccess: "none",
    pinned: r.pinned === 1,
    expiresAt: r.expires_at,
    hasIndexHtml: r.has_index_html === 1,
    fileCount: r.file_count,
    totalBytes: r.total_bytes,
    createdBy: r.created_by,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    metaVersion: r.meta_version,
    ownerName: null,
    teamSlug: null,
  };
}

/**
 * Columns added after the first schema. CREATE TABLE above keeps the original
 * shape, so new and existing databases take the same path here.
 */
function migrate(sql: SqlStorage): void {
  const cols = sql.exec<{ sql: string }>("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'items'").one().sql;
  if (!/\bexcerpt\b/.test(cols)) sql.exec("ALTER TABLE items ADD COLUMN excerpt TEXT NOT NULL DEFAULT ''").toArray();
}

function toTokenRecord(r: TokenSqlRow): ApiTokenRecord {
  return {
    id: r.id,
    name: r.name,
    scope: r.scope as TokenScope,
    actor: r.actor,
    ...LEGACY_TOKEN_OWNER,
    createdAt: r.created_at,
    expiresAt: null,
    lastUsedAt: r.last_used_at,
  };
}

function encodeCursor(updatedAt: string, id: string): string {
  return b64urlEncode(utf8(JSON.stringify([updatedAt, id])));
}

function decodeCursor(cursor: string): { updatedAt: string; id: string } | null {
  const bytes = b64urlDecode(cursor);
  if (!bytes) return null;
  try {
    const v: unknown = JSON.parse(fromUtf8(bytes));
    if (Array.isArray(v) && v.length === 2 && typeof v[0] === "string" && typeof v[1] === "string") {
      return { updatedAt: v[0], id: v[1] };
    }
  } catch {
    // fall through
  }
  return null;
}
