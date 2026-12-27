// IndexDO's SQLite schema and its migration (PLAN §3.2, PLAN-AUTH §1.2).
//
// SCHEMA creates every table in its first shape, so new and old databases take
// the same path through migrate(), which brings either to SCHEMA_VERSION:
//
//   1  items, tombstones, tokens (one global UNIQUE(name)), slugs; then the
//      excerpt column.
//   2  PLAN-AUTH: users, identities, teams, team_members, invites,
//      device_codes, settings; items gain owner_id, team_id, team_access,
//      org_access; tokens are rebuilt per owner (user or team); usr_owner is
//      seeded as an admin, and the settings get their defaults.
//   3  users.email_verified: 1 only for an email an invite locked or GitHub
//      verified (oauth.ts auto-links by email only to those). Backfilled from
//      used email-locked invites and GitHub identities with the same email.
//
//   4  Unicode search keys for fields SQLite cannot lowercase.
//   5  Optional document icon, stored as JSON.
//   6  The agent's keys (PLAN-AGENT §1): agent_keys (a user's own model key,
//      sealed), agent_spend (each user's spend on the org key; dropped in 8). The
//      org key and the agent settings are settings rows (agent-key-store.ts).
//   7  users.appearance: the dashboard's accent and theme, as JSON, or NULL.
//   8  The agent's budgets, its share switch and its allowed hosts are gone:
//      agent_spend is dropped, and their settings rows deleted. Keys stay.
//
// Every step sniffs before it acts, so migrate() is idempotent and cheap to run
// on every wake. The version is kept in `schema_info` (workerd refuses
// `PRAGMA user_version`).

import { LEGACY_OWNER_ID, LEGACY_OWNER_NAME } from "@gunk/shared";

export const INDEX_SCHEMA_VERSION = 8;

export const SCHEMA = `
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
CREATE TABLE IF NOT EXISTS item_links(source TEXT NOT NULL, target TEXT NOT NULL, PRIMARY KEY(source, target));
CREATE INDEX IF NOT EXISTS links_by_target ON item_links(target, source);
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

CREATE TABLE IF NOT EXISTS users(
  id TEXT PRIMARY KEY,
  email TEXT UNIQUE,
  name TEXT NOT NULL,
  role TEXT NOT NULL,
  status TEXT NOT NULL,
  password_hash TEXT,
  session_version INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  last_login_at TEXT
);
CREATE TABLE IF NOT EXISTS identities(
  provider TEXT NOT NULL,
  subject TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id),
  login TEXT,
  email TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY(provider, subject)
);
CREATE INDEX IF NOT EXISTS identities_by_user ON identities(user_id);
CREATE TABLE IF NOT EXISTS teams(
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL,
  archived_at TEXT
);
CREATE TABLE IF NOT EXISTS team_members(
  team_id TEXT NOT NULL REFERENCES teams(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  role TEXT NOT NULL,
  added_at TEXT NOT NULL,
  PRIMARY KEY(team_id, user_id)
);
CREATE INDEX IF NOT EXISTS team_members_by_user ON team_members(user_id);
CREATE TABLE IF NOT EXISTS invites(
  id TEXT PRIMARY KEY,
  secret_hash TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL,
  email TEXT,
  user_id TEXT,
  role TEXT NOT NULL DEFAULT 'member',
  team_id TEXT,
  team_role TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  used_by TEXT,
  revoked_at TEXT
);
CREATE TABLE IF NOT EXISTS device_codes(
  device_hash TEXT PRIMARY KEY,
  user_code TEXT NOT NULL UNIQUE,
  client_name TEXT NOT NULL,
  scope TEXT NOT NULL DEFAULT 'rw',
  ip TEXT,
  status TEXT NOT NULL,
  user_id TEXT,
  token_id TEXT,
  token_plain TEXT,
  last_poll_at INTEGER,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS schema_info(version INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS agent_keys(
  user_id TEXT PRIMARY KEY REFERENCES users(id),
  ciphertext TEXT NOT NULL,
  iv TEXT NOT NULL,
  key_id TEXT NOT NULL,
  last4 TEXT NOT NULL,
  base_url TEXT,
  model TEXT,
  updated_at TEXT NOT NULL
);
`;

/** Settings rows every database starts with (PLAN-AUTH §1.2). */
export const SETTINGS_DEFAULTS: Record<string, string> = {
  org_name: "",
  signup: "invite",
  allowed_github_orgs: "[]",
  allowed_email_domains: "[]",
  default_org_access: "none",
  members_create_teams: "false",
};

function run(sql: SqlStorage, query: string, ...args: (string | number | null)[]): void {
  sql.exec(query, ...args).toArray();
}

function tableSql(sql: SqlStorage, name: string): string {
  return sql.exec<{ sql: string }>("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?", name).toArray()[0]?.sql ?? "";
}

/** The schema version recorded in schema_info; 0 when none is. */
export function indexSchemaVersion(sql: SqlStorage): number {
  return sql.exec<{ version: number }>("SELECT version FROM schema_info").toArray()[0]?.version ?? 0;
}

// SQLite lower() handles ASCII. Store an override only when it would
// disagree with the picker, rather than duplicating every catalog field.
export function searchKey(text: string): string | null {
  if (!/[^\x00-\x7f]/.test(text)) return null;
  const lower = text.toLowerCase();
  return lower === text.replace(/[A-Z]/g, c => c.toLowerCase()) ? null : lower;
}

/**
 * Brings the database to INDEX_SCHEMA_VERSION. `atomically` wraps the steps in
 * one transaction (ctx.storage.transactionSync). Run SCHEMA first.
 */
export function migrate(sql: SqlStorage, atomically: (fn: () => void) => void): void {
  atomically(() => {
    // 1: the excerpt column.
    let items = tableSql(sql, "items");
    if (!/\bexcerpt\b/.test(items)) run(sql, "ALTER TABLE items ADD COLUMN excerpt TEXT NOT NULL DEFAULT ''");

    // 2: item ownership and org access. Old rows read as the legacy owner's private items (A6).
    items = tableSql(sql, "items");
    if (!/\bowner_id\b/.test(items)) run(sql, `ALTER TABLE items ADD COLUMN owner_id TEXT DEFAULT '${LEGACY_OWNER_ID}'`);
    if (!/\bteam_id\b/.test(items)) run(sql, "ALTER TABLE items ADD COLUMN team_id TEXT");
    if (!/\bteam_access\b/.test(items)) run(sql, "ALTER TABLE items ADD COLUMN team_access TEXT NOT NULL DEFAULT 'none'");
    if (!/\borg_access\b/.test(items)) run(sql, "ALTER TABLE items ADD COLUMN org_access TEXT NOT NULL DEFAULT 'none'");
    run(sql, "CREATE INDEX IF NOT EXISTS items_by_owner ON items(owner_id, updated_at DESC)");
    run(sql, "CREATE INDEX IF NOT EXISTS items_by_team ON items(team_id, updated_at DESC)");

    // 2: tokens per owner. The global UNIQUE(name) has to go, and SQLite can't
    // drop it in place: rebuild. Existing tokens become the legacy owner's and
    // keep their actor (token:<name>), so history attribution is unchanged.
    if (!/\buser_id\b/.test(tableSql(sql, "tokens"))) {
      run(
        sql,
        `CREATE TABLE tokens_v2(
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          token_hash TEXT NOT NULL UNIQUE,
          actor TEXT NOT NULL,
          scope TEXT NOT NULL,
          user_id TEXT,
          team_id TEXT,
          created_by TEXT NOT NULL,
          created_at TEXT NOT NULL,
          expires_at TEXT,
          last_used_at TEXT,
          CHECK ((user_id IS NULL) <> (team_id IS NULL))
        )`,
      );
      run(
        sql,
        `INSERT INTO tokens_v2(id, name, token_hash, actor, scope, user_id, team_id, created_by, created_at, expires_at, last_used_at)
         SELECT id, name, token_hash, actor, scope, ?, NULL, ?, created_at, NULL, last_used_at FROM tokens`,
        LEGACY_OWNER_ID,
        LEGACY_OWNER_ID,
      );
      run(sql, "DROP TABLE tokens");
      run(sql, "ALTER TABLE tokens_v2 RENAME TO tokens");
    }
    run(sql, "CREATE UNIQUE INDEX IF NOT EXISTS tokens_owner_name ON tokens(coalesce(user_id, team_id), name)");

    // 2: the legacy owner (A6, A7) and the settings defaults.
    run(
      sql,
      `INSERT OR IGNORE INTO users(id, email, name, role, status, password_hash, session_version, created_at, last_login_at)
       VALUES (?, NULL, ?, 'admin', 'active', NULL, 0, ?, NULL)`,
      LEGACY_OWNER_ID,
      LEGACY_OWNER_NAME,
      new Date().toISOString(),
    );
    for (const [k, v] of Object.entries(SETTINGS_DEFAULTS)) run(sql, "INSERT OR IGNORE INTO settings(key, value) VALUES (?, ?)", k, v);

    // 3: verified emails. Existing users count as verified only where an
    // email-locked invite or a linked GitHub identity vouches for the address.
    if (!/\bemail_verified\b/.test(tableSql(sql, "users"))) {
      run(sql, "ALTER TABLE users ADD COLUMN email_verified INTEGER NOT NULL DEFAULT 0");
      run(
        sql,
        `UPDATE users SET email_verified = 1 WHERE email IS NOT NULL AND (
           EXISTS (SELECT 1 FROM invites i WHERE i.kind = 'join' AND i.used_by = users.id AND i.email = users.email)
           OR EXISTS (SELECT 1 FROM identities d WHERE d.provider = 'github' AND d.user_id = users.id AND lower(d.email) = users.email))`,
      );
    }

    // One pass on upgrade, not on search or wake. Only bring non-ASCII
    // candidates into JS, in bounded batches, without changing item versions.
    if (!/\bsearch_title\b/.test(items)) {
      run(sql, "ALTER TABLE items ADD COLUMN search_title TEXT");
      run(sql, "ALTER TABLE items ADD COLUMN search_excerpt TEXT");
      run(sql, "ALTER TABLE items ADD COLUMN search_tags TEXT");
      let after = 0;
      for (;;) {
        const rows = sql.exec<{ rowid: number; title: string; excerpt: string; tags_json: string }>(
          `SELECT rowid, title, excerpt, tags_json FROM items WHERE rowid > ? AND
           (length(CAST(title AS BLOB)) <> length(title)
            OR length(CAST(excerpt AS BLOB)) <> length(excerpt)
            OR length(CAST(tags_json AS BLOB)) <> length(tags_json)) ORDER BY rowid LIMIT 128`, after,
        ).toArray();
        for (const row of rows) {
          after = row.rowid;
          const keys = [searchKey(row.title), searchKey(row.excerpt), searchKey(row.tags_json)];
          if (keys.some(key => key !== null)) {
            run(sql, "UPDATE items SET search_title = ?, search_excerpt = ?, search_tags = ? WHERE rowid = ?", ...keys, after);
          }
        }
        if (rows.length < 128) break;
      }
    }

    if (!/\bicon_json\b/.test(items)) run(sql, "ALTER TABLE items ADD COLUMN icon_json TEXT");

    // 7: the user's appearance.
    if (!/\bappearance\b/.test(tableSql(sql, "users"))) run(sql, "ALTER TABLE users ADD COLUMN appearance TEXT");

    // 8: what the agent's budgets, share switch and allowed hosts left.
    run(sql, "DROP TABLE IF EXISTS agent_spend");
    run(sql, "DELETE FROM settings WHERE key IN ('agent.orgKeyForAll', 'agent.monthlyBudgetUsd', 'agent.baseUrlHosts')");

    if (indexSchemaVersion(sql) !== INDEX_SCHEMA_VERSION) {
      run(sql, "DELETE FROM schema_info");
      run(sql, "INSERT INTO schema_info(version) VALUES (?)", INDEX_SCHEMA_VERSION);
    }
  });
}
