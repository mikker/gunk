// ItemDO's SQLite schema and row helpers (PLAN §3.1). Synchronous, over
// ctx.storage.sql. Every write consumes its cursor (celld requires a finished
// write cursor before a response).
//
// D7: nothing here creates tables except createSchema(), which only create()
// calls. Readers check schemaVersion() first: 0 means "no item" and nothing is
// touched.
//
// The schema version lives in a one-row `schema_info` table, not in
// `PRAGMA user_version` as PLAN §3.1 suggests: workerd refuses that pragma
// (SQLITE_AUTH).

import { LEGACY_OWNER_ID, type FileEntry, type FilesSummary, type ItemMeta } from "@gunk/shared";
import { chunkBytes, concatBytes } from "./data";

/**
 * 2: index rows carry the body excerpt; migrate() queues a re-push for items made before.
 * 3: the `people` table (PLAN-AUTH §1.3): display names of users seen here. No data to move.
 */
export const SCHEMA_VERSION = 4;

type Sql = SqlStorage;
type Value = ArrayBuffer | string | number | null;

function run(sql: Sql, query: string, ...args: Value[]): void {
  sql.exec(query, ...args).toArray();
}

function bytesOf(v: unknown): Uint8Array {
  if (v instanceof ArrayBuffer) return new Uint8Array(v);
  if (ArrayBuffer.isView(v)) return new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
  throw new TypeError("expected a blob");
}

/** A copy, as SQLite wants an ArrayBuffer of exactly these bytes. */
function blob(b: Uint8Array): ArrayBuffer {
  return b.slice().buffer as ArrayBuffer;
}

/** 0 when the item was never created (or was deleted). Read-only. */
export function schemaVersion(sql: Sql): number {
  const exists = sql.exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_info'").toArray().length > 0;
  if (!exists) return 0;
  return sql.exec<{ version: number }>("SELECT version FROM schema_info").toArray()[0]?.version ?? 0;
}

/** DDL. Only create() calls this (D7). */
export function createSchema(sql: Sql): void {
  run(sql, `CREATE TABLE IF NOT EXISTS meta (id INTEGER PRIMARY KEY CHECK (id = 1), json TEXT NOT NULL)`);
  run(sql, `CREATE TABLE IF NOT EXISTS data_chunks (idx INTEGER PRIMARY KEY, bytes BLOB NOT NULL)`);
  run(sql, `CREATE TABLE IF NOT EXISTS yjs_snapshot_chunks (idx INTEGER PRIMARY KEY, bytes BLOB NOT NULL)`);
  run(sql, `CREATE TABLE IF NOT EXISTS yjs_updates (seq INTEGER PRIMARY KEY AUTOINCREMENT, blob BLOB NOT NULL)`);
  run(
    sql,
    `CREATE TABLE IF NOT EXISTS history (id TEXT PRIMARY KEY, created_at INTEGER NOT NULL, text_rev INTEGER NOT NULL,
      data_rev INTEGER NOT NULL, actor TEXT NOT NULL, preview TEXT NOT NULL)`,
  );
  // Body text and data JSON of a history entry, chunked like the live copies (2 MB row cap).
  run(
    sql,
    `CREATE TABLE IF NOT EXISTS history_chunks (history_id TEXT NOT NULL, part TEXT NOT NULL, idx INTEGER NOT NULL,
      bytes BLOB NOT NULL, PRIMARY KEY (history_id, part, idx))`,
  );
  run(
    sql,
    `CREATE TABLE IF NOT EXISTS files (path TEXT PRIMARY KEY, content_type TEXT NOT NULL, size INTEGER NOT NULL,
      etag TEXT NOT NULL, updated_at TEXT NOT NULL)`,
  );
  run(
    sql,
    `CREATE TABLE IF NOT EXISTS outbox (kind TEXT PRIMARY KEY, payload TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
      next_at INTEGER NOT NULL)`,
  );
  createPeople(sql);
  run(sql, `CREATE TABLE IF NOT EXISTS schema_info (version INTEGER NOT NULL)`);
  run(sql, `DELETE FROM schema_info`);
  run(sql, `INSERT INTO schema_info (version) VALUES (?)`, SCHEMA_VERSION);
}

/**
 * Brings an existing item's schema up to SCHEMA_VERSION. Only for items that
 * exist (version > 0, D7). From earlier versions: queue an index push due now, so the index
 * gets this item's excerpt and references. True when it queued an outbox row.
 */
export function migrate(sql: Sql, live: boolean, now: number): boolean {
  const v = schemaVersion(sql);
  if (v === 0 || v >= SCHEMA_VERSION) return false;
  const queue = live; // v4: rebuild references on first wake.
  if (queue) markOutbox(sql, "index_body", now);
  if (v < 3) createPeople(sql);
  run(sql, "UPDATE schema_info SET version = ?", SCHEMA_VERSION);
  return queue;
}

// ---------------------------------------------------------------------------
// meta

export function readMeta(sql: Sql): ItemMeta | null {
  if (schemaVersion(sql) === 0) return null;
  const row = sql.exec<{ json: string }>("SELECT json FROM meta WHERE id = 1").toArray()[0];
  return row ? normalizeMeta(JSON.parse(row.json) as StoredMeta) : null;
}

/** A meta row as written before PLAN-AUTH: no ownership or org access fields. */
type StoredMeta = Omit<ItemMeta, "ownerId" | "teamId" | "teamAccess" | "orgAccess"> & Partial<ItemMeta>;

/**
 * Lazy normalisation (PLAN-AUTH §1.3): a meta without `ownerId` is the legacy
 * owner's private item. It is written back with the next meta write.
 */
export function normalizeMeta(m: StoredMeta): ItemMeta {
  if (m.ownerId !== undefined) return m as ItemMeta;
  return { ...m, ownerId: LEGACY_OWNER_ID, teamId: null, teamAccess: "none", orgAccess: "none" };
}

export function writeMeta(sql: Sql, meta: ItemMeta): void {
  run(sql, "INSERT INTO meta (id, json) VALUES (1, ?) ON CONFLICT (id) DO UPDATE SET json = excluded.json", JSON.stringify(meta));
}

// ---------------------------------------------------------------------------
// people: the display names of users who opened capabilities or wrote here, so
// cap sockets and history show names without asking IndexDO (PLAN-AUTH §3.3)

function createPeople(sql: Sql): void {
  run(sql, `CREATE TABLE IF NOT EXISTS people (uid TEXT PRIMARY KEY, name TEXT NOT NULL, updated_at INTEGER NOT NULL)`);
}

export function getPersonName(sql: Sql, uid: string): string | null {
  return sql.exec<{ name: string }>("SELECT name FROM people WHERE uid = ?", uid).toArray()[0]?.name ?? null;
}

export function putPersonName(sql: Sql, uid: string, name: string, now: number): void {
  run(
    sql,
    "INSERT INTO people (uid, name, updated_at) VALUES (?, ?, ?) ON CONFLICT (uid) DO UPDATE SET name = excluded.name, updated_at = excluded.updated_at",
    uid,
    name,
    now,
  );
}

// ---------------------------------------------------------------------------
// chunked blobs (data_chunks, yjs_snapshot_chunks)

export type ChunkTable = "data_chunks" | "yjs_snapshot_chunks";

export function readChunks(sql: Sql, table: ChunkTable): Uint8Array {
  const rows = sql.exec<{ bytes: ArrayBuffer }>(`SELECT bytes FROM ${table} ORDER BY idx`).toArray();
  return concatBytes(rows.map((r) => bytesOf(r.bytes)));
}

export function writeChunks(sql: Sql, table: ChunkTable, bytes: Uint8Array, chunkSize: number): void {
  const chunks = chunkBytes(bytes, chunkSize);
  chunks.forEach((c, i) => run(sql, `INSERT OR REPLACE INTO ${table} (idx, bytes) VALUES (?, ?)`, i, blob(c)));
  run(sql, `DELETE FROM ${table} WHERE idx >= ?`, chunks.length);
}

// ---------------------------------------------------------------------------
// yjs_updates

export function appendYUpdate(sql: Sql, update: Uint8Array): void {
  run(sql, "INSERT INTO yjs_updates (blob) VALUES (?)", blob(update));
}

export function readYUpdates(sql: Sql): Uint8Array[] {
  return sql
    .exec<{ blob: ArrayBuffer }>("SELECT blob FROM yjs_updates ORDER BY seq")
    .toArray()
    .map((r) => bytesOf(r.blob));
}

export function clearYUpdates(sql: Sql): void {
  run(sql, "DELETE FROM yjs_updates");
}

// ---------------------------------------------------------------------------
// history

export type HistoryRow = { id: string; createdAt: number; textRev: number; dataRev: number; actor: string; preview: string };

export function insertHistory(sql: Sql, row: HistoryRow, body: Uint8Array, data: Uint8Array, chunkSize: number): void {
  run(
    sql,
    "INSERT INTO history (id, created_at, text_rev, data_rev, actor, preview) VALUES (?, ?, ?, ?, ?, ?)",
    row.id,
    row.createdAt,
    row.textRev,
    row.dataRev,
    row.actor,
    row.preview,
  );
  for (const [part, bytes] of [
    ["body", body],
    ["data", data],
  ] as const) {
    chunkBytes(bytes, chunkSize).forEach((c, i) =>
      run(sql, "INSERT INTO history_chunks (history_id, part, idx, bytes) VALUES (?, ?, ?, ?)", row.id, part, i, blob(c)),
    );
  }
}

export function listHistoryRows(sql: Sql): HistoryRow[] {
  return sql
    .exec<{ id: string; created_at: number; text_rev: number; data_rev: number; actor: string; preview: string }>(
      "SELECT id, created_at, text_rev, data_rev, actor, preview FROM history ORDER BY created_at DESC, id DESC",
    )
    .toArray()
    .map((r) => ({ id: r.id, createdAt: r.created_at, textRev: r.text_rev, dataRev: r.data_rev, actor: r.actor, preview: r.preview }));
}

export function readHistoryParts(sql: Sql, id: string): { body: Uint8Array; data: Uint8Array } | null {
  const exists = sql.exec("SELECT 1 FROM history WHERE id = ?", id).toArray().length > 0;
  if (!exists) return null;
  const part = (p: string) =>
    concatBytes(
      sql
        .exec<{ bytes: ArrayBuffer }>("SELECT bytes FROM history_chunks WHERE history_id = ? AND part = ? ORDER BY idx", id, p)
        .toArray()
        .map((r) => bytesOf(r.bytes)),
    );
  return { body: part("body"), data: part("data") };
}

export function deleteHistory(sql: Sql, ids: readonly string[]): void {
  for (const id of ids) {
    run(sql, "DELETE FROM history WHERE id = ?", id);
    run(sql, "DELETE FROM history_chunks WHERE history_id = ?", id);
  }
}

export function lastHistoryAt(sql: Sql): number | null {
  const row = sql.exec<{ t: number | null }>("SELECT MAX(created_at) AS t FROM history").toArray()[0];
  return row?.t ?? null;
}

// ---------------------------------------------------------------------------
// files

type FileRow = { path: string; content_type: string; size: number; etag: string; updated_at: string };
const toEntry = (r: FileRow): FileEntry => ({ path: r.path, contentType: r.content_type, size: r.size, etag: r.etag, updatedAt: r.updated_at });

export function listFileRows(sql: Sql): FileEntry[] {
  return sql.exec<FileRow>("SELECT * FROM files ORDER BY path").toArray().map(toEntry);
}

export function getFileRow(sql: Sql, path: string): FileEntry | null {
  const r = sql.exec<FileRow>("SELECT * FROM files WHERE path = ?", path).toArray()[0];
  return r ? toEntry(r) : null;
}

export function putFileRow(sql: Sql, e: FileEntry): void {
  run(
    sql,
    `INSERT INTO files (path, content_type, size, etag, updated_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (path) DO UPDATE SET content_type = excluded.content_type, size = excluded.size, etag = excluded.etag,
       updated_at = excluded.updated_at`,
    e.path,
    e.contentType,
    e.size,
    e.etag,
    e.updatedAt,
  );
}

export function deleteFileRow(sql: Sql, path: string): void {
  run(sql, "DELETE FROM files WHERE path = ?", path);
}

export function filesSummary(sql: Sql): FilesSummary {
  const r = sql.exec<{ n: number; total: number | null }>("SELECT COUNT(*) AS n, SUM(size) AS total FROM files").toArray()[0];
  const idx = sql.exec("SELECT 1 FROM files WHERE path = 'index.html'").toArray().length > 0;
  return { fileCount: r?.n ?? 0, totalBytes: r?.total ?? 0, hasIndexHtml: idx };
}

// ---------------------------------------------------------------------------
// outbox: one row per kind, retried by the alarm
//
//   index       an IndexRow to push (payload: its JSON)
//   index_body  the body or data changed: build a fresh row when due (payload "")
//   delete      the deletion steps

export type OutboxKind = "index" | "index_body" | "delete";
export type OutboxRow = { kind: OutboxKind; payload: string; attempts: number; nextAt: number };

export function putOutbox(sql: Sql, kind: OutboxKind, payload: string, nextAt: number): void {
  run(
    sql,
    `INSERT INTO outbox (kind, payload, attempts, next_at) VALUES (?, ?, 0, ?)
     ON CONFLICT (kind) DO UPDATE SET payload = excluded.payload, attempts = 0, next_at = excluded.next_at`,
    kind,
    payload,
    nextAt,
  );
}

/** Queues an empty-payload row unless one of `kind` is pending. True when it added one. */
export function markOutbox(sql: Sql, kind: OutboxKind, nextAt: number): boolean {
  const c = sql.exec("INSERT INTO outbox (kind, payload, attempts, next_at) VALUES (?, '', 0, ?) ON CONFLICT (kind) DO NOTHING", kind, nextAt);
  c.toArray();
  return c.rowsWritten > 0;
}

export function getOutbox(sql: Sql, kind: OutboxKind): OutboxRow | null {
  const r = sql
    .exec<{ kind: OutboxKind; payload: string; attempts: number; next_at: number }>("SELECT * FROM outbox WHERE kind = ?", kind)
    .toArray()[0];
  return r ? { kind: r.kind, payload: r.payload, attempts: r.attempts, nextAt: r.next_at } : null;
}

export function dueOutbox(sql: Sql, now: number): OutboxRow[] {
  return sql
    .exec<{ kind: OutboxKind; payload: string; attempts: number; next_at: number }>(
      "SELECT * FROM outbox WHERE next_at <= ? ORDER BY next_at",
      now,
    )
    .toArray()
    .map((r) => ({ kind: r.kind, payload: r.payload, attempts: r.attempts, nextAt: r.next_at }));
}

export function nextOutboxAt(sql: Sql): number | null {
  const r = sql.exec<{ t: number | null }>("SELECT MIN(next_at) AS t FROM outbox").toArray()[0];
  return r?.t ?? null;
}

/** Deletes the row only if its payload is still `payload` (a newer push may have replaced it meanwhile). */
export function ackOutbox(sql: Sql, kind: OutboxKind, payload: string): void {
  run(sql, "DELETE FROM outbox WHERE kind = ? AND payload = ?", kind, payload);
}

export function deleteOutbox(sql: Sql, kind: OutboxKind): void {
  run(sql, "DELETE FROM outbox WHERE kind = ?", kind);
}

export function retryOutbox(sql: Sql, kind: OutboxKind, payload: string, attempts: number, nextAt: number): void {
  run(sql, "UPDATE outbox SET attempts = ?, next_at = ? WHERE kind = ? AND payload = ?", attempts, nextAt, kind, payload);
}

/** Exponential backoff for outbox retries: 1 s, 2 s, 4 s … capped at 1 h. */
export function backoffMs(attempts: number): number {
  return Math.min(1000 * 2 ** Math.min(attempts, 20), 3_600_000);
}
