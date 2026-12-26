// The state of one item and every write to it (PLAN §3.1). Synchronous: each
// write is applied, persisted and handed to the broadcaster in the caller's
// turn (D2), with no await anywhere in here. ItemDO wraps it with access
// checks, sockets and the alarm.

import * as Y from "yjs";
import {
  actorUserId,
  err,
  fromUtf8,
  INDEXED_FIELDS,
  isJson,
  ok,
  scanReferences,
  toIndexRow,
  ulid,
  utf8,
  utf8ByteLength,
  type Attribution,
  type CreateItemInput,
  type DataWrite,
  type DataWriteResult,
  type FileEntry,
  type FilesSummary,
  type HistoryEntry,
  type ItemMeta,
  type Json,
  type Limits,
  type MetaPatch,
  type OpBroadcast,
  type RpcResult,
  type ShareInput,
  type TextDelta,
} from "@gunk/shared";
import { bodyText, checkBodyUpdate, fromYDelta, replaceOnce, setText } from "./body";
import { applyDataWrite, dataState, type DataState } from "./data";
import { excerpt } from "./excerpt";
import { historyToPrune, preview } from "./history";
import * as store from "./store";

/** Where committed changes go (sockets). Called synchronously, inside the write's turn. */
export type Broadcaster = {
  /** A Yjs update to relay to `_yjs` sockets; `origin` is the socket it came from, if any. */
  yUpdate(update: Uint8Array, origin: unknown): void;
  /** A change to the body text, for `_ws` text subscribers (ItemDO coalesces them). */
  textDelta(delta: TextDelta, actor: string): void;
  /** A committed data op, for `_ws` data subscribers. */
  dataOp(msg: OpBroadcast): void;
};

/**
 * When the alarm retries a queued index push. ItemDO pushes inline right after
 * the write (pushIndexNow), so the alarm is only the fallback, not a wake-up per write.
 */
export const INDEX_RETRY_MS = 30_000;

/**
 * Body and data edits don't change indexed fields, but the row's excerpt and
 * updatedAt go stale. They mark the index dirty (an `index_body` outbox row);
 * the alarm builds and pushes a fresh row, at most once per this interval
 * (counted from the last push attempt), so the last edit lands within it.
 */
export const INDEX_EDIT_PUSH_MS = 5_000;

/** The meta fields whose change bumps accessVersion (PLAN-AUTH A5). */
const ACCESS_FIELDS = ["linkAccess", "viewTokenGen", "editTokenGen", "ownerId", "teamId", "teamAccess", "orgAccess"] as const satisfies readonly (keyof ItemMeta)[];

/**
 * Why an item's ownership is invalid, or null: a team-owned item (no owner)
 * needs a team, and without a team there is no team access.
 */
export function ownershipProblem(m: Pick<ItemMeta, "ownerId" | "teamId" | "teamAccess">): string | null {
  if (m.ownerId === null && m.teamId === null) return "a team-owned item needs a team";
  if (m.teamId === null && m.teamAccess !== "none") return "teamAccess needs a team";
  return null;
}

type YStats = { snapshotBytes: number; rows: number; bytes: number };

export class Item {
  private metaCache: ItemMeta | null | undefined;
  private ydoc: Y.Doc | null = null;
  private ystats: YStats = { snapshotBytes: 0, rows: 0, bytes: 0 };
  private dataCache: DataState | null = null;
  private lastHistory: number | null | undefined;
  /** Who the Yjs transaction in progress is for (updatedBy, text_delta actor). */
  private by: Attribution | null = null;
  private bodyIndexCache: ReturnType<typeof bodyIndex> | null = null;
  /** When ItemDO last tried an index push (ms); 0 when not since this instance woke. */
  private indexPushedAt = 0;
  /** INDEX_EDIT_PUSH_MS, per instance so tests can shorten it. */
  indexEditPushMs = INDEX_EDIT_PUSH_MS;

  /** `queued`: an outbox row was added that may be due before the alarm; ItemDO re-arms it. */
  constructor(
    private readonly storage: DurableObjectStorage,
    private readonly limits: Limits,
    private readonly out: Broadcaster,
    private readonly queued: () => void = () => {},
  ) {}

  private get sql(): SqlStorage {
    return this.storage.sql;
  }

  /** Forget everything in memory (after deleteAll). */
  reset(): void {
    this.metaCache = null;
    this.people.clear();
    this.ydoc?.destroy();
    this.ydoc = null;
    this.dataCache = null;
    this.lastHistory = undefined;
    this.bodyIndexCache = null;
  }

  // -------------------------------------------------------------------------
  // meta

  /**
   * The item, or null when it was never created (or is fully deleted). Never
   * writes to a missing item (D7); on first load, migrates an existing one.
   */
  meta(): ItemMeta | null {
    if (this.metaCache === undefined) {
      const meta = store.readMeta(this.sql);
      this.metaCache = meta;
      // An item from an older schema (its index row lacks the excerpt) re-pushes on wake.
      if (meta && store.migrate(this.sql, !meta.deletingAt, Date.now())) this.queued();
    }
    return this.metaCache;
  }

  /**
   * Persists `next`. When an indexed field changed, bumps metaVersion and queues
   * an index push (only while the item is live). Otherwise (a body or data
   * edit, which moves updatedAt and maybe the excerpt) marks the index dirty
   * for a throttled push.
   */
  private saveMeta(prev: ItemMeta, next: ItemMeta, now: number): ItemMeta {
    const indexedChanged = INDEXED_FIELDS.some((f) => JSON.stringify(prev[f]) !== JSON.stringify(next[f]));
    if (indexedChanged) next = { ...next, metaVersion: prev.metaVersion + 1 };
    store.writeMeta(this.sql, next);
    this.metaCache = next;
    if (next.deletingAt) return next;
    if (indexedChanged) this.queueIndexRow(next, now);
    else this.markIndexDirty(now);
    return next;
  }

  /** Only build on a push, never from the per-edit dirty marker. */
  private queueIndexRow(meta: ItemMeta, now: number, initialBody?: string): void {
    if (initialBody !== undefined || this.bodyIndexCache?.textRev !== meta.textRev) {
      this.bodyIndexCache = bodyIndex(meta.textRev, initialBody ?? this.text());
    }
    const { opening, targets } = this.bodyIndexCache;
    const row = { ...toIndexRow(meta, opening), targets };
    store.putOutbox(this.sql, "index", JSON.stringify(row), now + INDEX_RETRY_MS);
    store.deleteOutbox(this.sql, "index_body");
  }

  /**
   * After a body or data edit: queue a fresh index row, due INDEX_EDIT_PUSH_MS
   * after the last push attempt (now, if that was long enough ago). A no-op
   * while one is queued, so a keystroke costs one SQL statement. Sync (D2).
   */
  private markIndexDirty(now: number): void {
    if (store.markOutbox(this.sql, "index_body", Math.max(now, this.indexPushedAt + this.indexEditPushMs))) this.queued();
  }

  /** ItemDO is pushing the queued row: the throttle counts from here. */
  indexPushing(now: number): void {
    this.indexPushedAt = now;
  }

  /**
   * The alarm, when an `index_body` mark is due: bump metaVersion (IndexDO only
   * takes newer rows) and queue the current row, with the excerpt and updatedAt.
   */
  buildIndexRow(now: number): void {
    const meta = this.meta();
    if (!meta) return;
    if (meta.deletingAt) {
      store.deleteOutbox(this.sql, "index_body");
      return;
    }
    const next = { ...meta, metaVersion: meta.metaVersion + 1 };
    this.queueIndexRow(next, now);
    store.writeMeta(this.sql, next);
    this.metaCache = next;
  }

  private touched(meta: ItemMeta, by: Attribution, now: number): ItemMeta {
    return { ...meta, updatedAt: new Date(now).toISOString(), updatedBy: by };
  }

  // -------------------------------------------------------------------------
  // create

  create(input: CreateItemInput, now: number): RpcResult<ItemMeta> {
    if (store.schemaVersion(this.sql) !== 0) return err("conflict", "item already exists");
    const body = input.body ?? "";
    if (utf8ByteLength(body) > this.limits.bodyBytes) return err("too_large", "body is over the size limit");
    const data: Json = input.data === undefined ? {} : input.data;
    if (!isJson(data)) return err("bad_request", "data must be JSON");
    const dataJson = JSON.stringify(data);
    if (utf8ByteLength(dataJson) > this.limits.dataBytes) return err("too_large", "data is over the size limit");

    const problem = ownershipProblem(input);
    if (problem) return err("bad_request", problem);
    const files = input.files ?? [];
    let filesBytes = 0;
    for (const f of files) {
      if (f.size > this.limits.fileBytes) return err("too_large", `file is over ${this.limits.fileBytes} bytes`);
      filesBytes += f.size;
    }
    if (filesBytes > this.limits.itemBytes) return err("too_large", `item files would exceed ${this.limits.itemBytes} bytes`);

    const iso = new Date(now).toISOString();
    const meta: ItemMeta = {
      id: input.id,
      slug: input.slug,
      title: input.title,
      ...(input.icon && { icon: input.icon }),
      tags: input.tags,
      ...(input.forkedFrom && { forkedFrom: input.forkedFrom }),
      linkAccess: input.linkAccess,
      viewTokenGen: 0,
      editTokenGen: 0,
      accessVersion: 1,
      ownerId: input.ownerId,
      teamId: input.teamId,
      teamAccess: input.teamAccess,
      orgAccess: input.orgAccess,
      pinned: input.pinned,
      expiresAt: input.pinned ? null : input.expiresAt,
      deletingAt: null,
      textRev: 0,
      dataRev: 0,
      metaVersion: 1,
      hasIndexHtml: false,
      fileCount: 0,
      totalBytes: 0,
      createdBy: input.by,
      updatedBy: input.by,
      createdAt: iso,
      updatedAt: iso,
    };

    const doc = new Y.Doc();
    if (body) bodyText(doc).insert(0, body);
    const snapshot = Y.encodeStateAsUpdate(doc);

    this.storage.transactionSync(() => {
      store.createSchema(this.sql);
      for (const f of files) store.putFileRow(this.sql, f);
      Object.assign(meta, store.filesSummary(this.sql));
      store.writeMeta(this.sql, meta);
      store.writeChunks(this.sql, "yjs_snapshot_chunks", snapshot, this.limits.chunkBytes);
      store.writeChunks(this.sql, "data_chunks", utf8(dataJson), this.limits.chunkBytes);
      this.queueIndexRow(meta, now, body);
    });
    this.metaCache = meta;
    this.ydoc?.destroy();
    this.ydoc = null;
    this.dataCache = null;
    this.lastHistory = null;
    return ok(meta);
  }

  // -------------------------------------------------------------------------
  // meta writes

  patchMeta(by: Attribution, patch: MetaPatch, now: number): RpcResult<ItemMeta> {
    const meta = this.meta()!;
    let next: ItemMeta = { ...meta };
    if (patch.title !== undefined) next.title = patch.title;
    if (patch.icon === null) delete next.icon;
    else if (patch.icon !== undefined) next.icon = patch.icon;
    if (patch.slug !== undefined) next.slug = patch.slug;
    if (patch.tags !== undefined) next.tags = patch.tags;
    if (patch.expiresAt !== undefined) {
      next.expiresAt = patch.expiresAt;
      if (patch.expiresAt !== null) next.pinned = false;
    }
    if (patch.pinned !== undefined) {
      next.pinned = patch.pinned;
      if (patch.pinned) next.expiresAt = null;
    }
    next = this.saveMeta(meta, this.touched(next, by, now), now);
    return ok(next);
  }

  /**
   * One sharing change (links, rotation, owner, team, team and org access), one
   * accessVersion bump. Returns the new meta and whether access changed (the
   * caller fences sockets). bad_request when the result breaks ownershipProblem.
   */
  share(by: Attribution, input: ShareInput, now: number): RpcResult<{ meta: ItemMeta; accessChanged: boolean }> {
    const meta = this.meta()!;
    const next: ItemMeta = { ...meta, linkAccess: input.linkAccess ?? meta.linkAccess };
    if (input.rotate === "view" || input.rotate === "both") next.viewTokenGen += 1;
    if (input.rotate === "edit" || input.rotate === "both") next.editTokenGen += 1;
    if (input.ownerId !== undefined) next.ownerId = input.ownerId;
    if (input.teamId !== undefined) {
      next.teamId = input.teamId;
      // Leaving a team drops its access unless the caller says otherwise (and that is refused below).
      if (input.teamId === null && input.teamAccess === undefined) next.teamAccess = "none";
    }
    if (input.teamAccess !== undefined) next.teamAccess = input.teamAccess;
    if (input.orgAccess !== undefined) next.orgAccess = input.orgAccess;
    const problem = ownershipProblem(next);
    if (problem) return err("bad_request", problem);
    const accessChanged = ACCESS_FIELDS.some((f) => next[f] !== meta[f]);
    if (!accessChanged) return ok({ meta, accessChanged });
    next.accessVersion += 1;
    return ok({ meta: this.saveMeta(meta, this.touched(next, by, now), now), accessChanged });
  }

  /** Tombstones the item (PLAN §3.1 "Deletion and expiry: one path"). Idempotent. */
  startDeletion(now: number): ItemMeta {
    const meta = this.meta()!;
    if (meta.deletingAt) return meta;
    const next: ItemMeta = { ...meta, deletingAt: new Date(now).toISOString(), accessVersion: meta.accessVersion + 1 };
    this.storage.transactionSync(() => {
      store.writeMeta(this.sql, next);
      store.deleteOutbox(this.sql, "index");
      store.deleteOutbox(this.sql, "index_body");
      store.putOutbox(this.sql, "delete", JSON.stringify({ deletingAt: next.deletingAt }), now);
    });
    this.metaCache = next;
    return next;
  }

  // -------------------------------------------------------------------------
  // body

  /** The Y.Doc, loaded on first use from the snapshot and the pending updates. */
  doc(): Y.Doc {
    if (this.ydoc) return this.ydoc;
    const doc = new Y.Doc();
    const snapshot = store.readChunks(this.sql, "yjs_snapshot_chunks");
    if (snapshot.byteLength > 0) Y.applyUpdate(doc, snapshot);
    const updates = store.readYUpdates(this.sql);
    for (const u of updates) Y.applyUpdate(doc, u);
    this.ystats = { snapshotBytes: snapshot.byteLength, rows: updates.length, bytes: updates.reduce((n, u) => n + u.byteLength, 0) };
    doc.on("update", (update: Uint8Array, origin: unknown) => this.onYUpdate(update, origin));
    bodyText(doc).observe((event) => this.out.textDelta(fromYDelta(event.delta as never), (this.by ?? this.meta()!.updatedBy).actor));
    this.ydoc = doc;
    return doc;
  }

  text(): string {
    return bodyText(this.doc()).toString();
  }

  /** Bytes of the stored body state (snapshot plus pending updates). */
  bodyBytes(): number {
    this.doc();
    return this.ystats.snapshotBytes + this.ystats.bytes;
  }

  // Runs inside Yjs' transaction cleanup, in the same turn as the write.
  private onYUpdate(update: Uint8Array, origin: unknown): void {
    const now = Date.now();
    // A row is capped at 2 MB: an update too big for one goes straight into the chunked snapshot.
    const tooBigForRow = update.byteLength >= this.limits.chunkBytes;
    if (!tooBigForRow) {
      store.appendYUpdate(this.sql, update);
      this.ystats.rows += 1;
      this.ystats.bytes += update.byteLength;
    }
    const meta = this.meta()!;
    this.saveMeta(meta, this.touched({ ...meta, textRev: meta.textRev + 1 }, this.by ?? meta.updatedBy, now), now);
    this.out.yUpdate(update, origin);
    if (tooBigForRow || this.ystats.rows > this.limits.compactAfterUpdates || this.ystats.bytes > this.limits.compactAfterBytes) {
      this.compact(now);
    }
  }

  /** Folds yjs_updates into the chunked snapshot, in one transaction. */
  compact(now = Date.now()): void {
    const doc = this.doc();
    const snapshot = Y.encodeStateAsUpdate(doc);
    this.storage.transactionSync(() => {
      store.writeChunks(this.sql, "yjs_snapshot_chunks", snapshot, this.limits.chunkBytes);
      store.clearYUpdates(this.sql);
    });
    this.ystats = { snapshotBytes: snapshot.byteLength, rows: 0, bytes: 0 };
    this.maybeHistory(this.meta()!.updatedBy.actor, now);
  }

  /** Whether `extra` more bytes of body state fit under LIMITS.bodyBytes, compacting first if that could help. */
  private bodyHasRoom(extra: number): boolean {
    if (this.bodyBytes() + extra <= this.limits.bodyBytes) return true;
    if (this.ystats.rows > 0) this.compact();
    return this.bodyBytes() + extra <= this.limits.bodyBytes;
  }

  /**
   * Applies a Yjs update from a `_yjs` socket. The caller has checked write
   * access and LIMITS.yjsUpdateBytes. too_large when the body is full.
   */
  applyYUpdate(by: Attribution, update: Uint8Array, origin: unknown): RpcResult<void> {
    const invalid = checkBodyUpdate(update);
    if (invalid) return err("bad_request", invalid);
    if (!this.bodyHasRoom(update.byteLength)) return err("too_large", "body is over the size limit");
    const doc = this.doc();
    this.withActor(by, () => {
      this.maybeHistory(by.actor, Date.now());
      Y.applyUpdate(doc, update, origin);
    });
    // Structs whose dependencies we lack would wait in memory, unpersisted and
    // uncounted toward the body cap. What did integrate is already saved; drop the rest.
    if (doc.store.pendingStructs || doc.store.pendingDs) {
      doc.store.pendingStructs = null;
      doc.store.pendingDs = null;
      return err("too_large", "update has missing dependencies");
    }
    return ok(undefined);
  }

  putText(by: Attribution, text: string, ifRev: number): RpcResult<{ textRev: number }> {
    const meta = this.meta()!;
    if (ifRev !== meta.textRev) return err("conflict", `text is at revision ${meta.textRev}, not ${ifRev}`, { textRev: meta.textRev });
    return this.replaceText(by, text);
  }

  patchText(by: Attribution, oldText: string, newText: string): RpcResult<{ textRev: number }> {
    if (oldText.length === 0) return err("bad_request", "oldText must not be empty");
    const next = replaceOnce(this.text(), oldText, newText);
    if (next === null) return err("conflict", "oldText must occur exactly once in the body", { textRev: this.meta()!.textRev });
    return this.replaceText(by, next);
  }

  private replaceText(by: Attribution, text: string): RpcResult<{ textRev: number }> {
    const size = utf8ByteLength(text);
    if (size > this.limits.bodyBytes || !this.bodyHasRoom(Math.max(0, size - utf8ByteLength(this.text())))) {
      return err("too_large", "body is over the size limit");
    }
    this.withActor(by, () => {
      this.maybeHistory(by.actor, Date.now());
      setText(bodyText(this.doc()), text);
    });
    return ok({ textRev: this.meta()!.textRev });
  }

  private withActor(by: Attribution, fn: () => void): void {
    const prev = this.by;
    this.by = by;
    try {
      fn();
    } finally {
      this.by = prev;
    }
  }

  // -------------------------------------------------------------------------
  // data

  data(): DataState {
    if (!this.dataCache) {
      const json = fromUtf8(store.readChunks(this.sql, "data_chunks")) || "{}";
      this.dataCache = dataState(json, this.meta()!.dataRev);
    }
    return this.dataCache;
  }

  writeData(by: Attribution, write: DataWrite): RpcResult<DataWriteResult> {
    const state = this.data();
    const now = Date.now();
    // Snapshot the pre-write state first, so a destructive write can be undone (D8).
    if (write.ifRev === undefined || write.ifRev === state.rev) this.maybeHistory(by.actor, now);
    const r = applyDataWrite(state, write, this.limits.dataBytes);
    if (!r.ok) return r;
    store.writeChunks(this.sql, "data_chunks", r.value.bytes, this.limits.chunkBytes);
    const meta = this.meta()!;
    this.saveMeta(meta, this.touched({ ...meta, dataRev: state.rev }, by, now), now);
    const { op } = write;
    this.out.dataOp(
      op.op === "del"
        ? { type: "op", dataRev: state.rev, op: "del", path: op.path, actor: by.actor }
        : { type: "op", dataRev: state.rev, op: op.op, path: op.path, value: op.value, actor: by.actor },
    );
    return ok(r.value.index === undefined ? { dataRev: state.rev } : { dataRev: state.rev, index: r.value.index });
  }

  // -------------------------------------------------------------------------
  // history (D8)

  private maybeHistory(actor: string, now: number, force = false): void {
    if (this.lastHistory === undefined) this.lastHistory = store.lastHistoryAt(this.sql);
    if (!force && this.lastHistory !== null && now - this.lastHistory < this.limits.historyIntervalMs) return;
    const meta = this.meta()!;
    const text = this.text();
    const row: store.HistoryRow = {
      id: ulid(now),
      createdAt: now,
      textRev: meta.textRev,
      dataRev: meta.dataRev,
      actor,
      preview: preview(text),
    };
    store.insertHistory(this.sql, row, utf8(text), utf8(this.data().json), this.limits.chunkBytes);
    this.lastHistory = now;
    const prune = historyToPrune(
      store.listHistoryRows(this.sql),
      now,
      this.limits.historyKeepRecent,
      this.limits.historyKeepDailyDays,
    );
    store.deleteHistory(this.sql, prune);
  }

  /** The entries, newest first, with the display names of the people in the `people` table. */
  listHistory(): HistoryEntry[] {
    const names = new Map<string, string | null>();
    const nameOf = (actor: string): string | null => {
      const uid = actorUserId(actor);
      if (!uid) return null;
      if (!names.has(uid)) names.set(uid, this.personName(uid));
      return names.get(uid)!;
    };
    return store.listHistoryRows(this.sql).map((r) => {
      const actorName = nameOf(r.actor);
      return {
        id: r.id,
        createdAt: new Date(r.createdAt).toISOString(),
        actor: r.actor,
        ...(actorName ? { actorName } : {}),
        textRev: r.textRev,
        dataRev: r.dataRev,
        preview: r.preview,
      };
    });
  }

  // -------------------------------------------------------------------------
  // people (PLAN-AUTH §3.3)

  private people = new Map<string, string | null>();

  /** The display name last seen for `uid` here, or null. */
  personName(uid: string): string | null {
    if (!this.people.has(uid)) this.people.set(uid, store.getPersonName(this.sql, uid));
    return this.people.get(uid)!;
  }

  /** Remembers a user's display name. Writes only when it changed. */
  rememberPerson(uid: string, name: string, now = Date.now()): void {
    if (this.personName(uid) === name) return;
    store.putPersonName(this.sql, uid, name, now);
    this.people.set(uid, name);
  }

  /** Writes the entry's state as a new state: body diffed in, data replaced, both revs bumped. */
  restore(by: Attribution, historyId: string): RpcResult<{ textRev: number; dataRev: number }> {
    const parts = store.readHistoryParts(this.sql, historyId);
    if (!parts) return err("not_found", "no such history entry");
    const body = fromUtf8(parts.body);
    const value = JSON.parse(fromUtf8(parts.data) || "{}") as Json;
    const now = Date.now();
    this.maybeHistory(by.actor, now, true); // so the restore itself can be undone
    const before = this.meta()!.textRev;
    this.withActor(by, () => setText(bodyText(this.doc()), body));
    let meta = this.meta()!;
    if (meta.textRev === before) meta = { ...meta, textRev: before + 1 };
    const state = this.data();
    const json = JSON.stringify(value);
    this.dataCache = dataState(json, state.rev + 1);
    store.writeChunks(this.sql, "data_chunks", utf8(json), this.limits.chunkBytes);
    meta = this.saveMeta(meta, this.touched({ ...meta, dataRev: state.rev + 1 }, by, now), now);
    this.out.dataOp({ type: "op", dataRev: meta.dataRev, op: "set", path: "", value, actor: by.actor });
    return ok({ textRev: meta.textRev, dataRev: meta.dataRev });
  }

  // -------------------------------------------------------------------------
  // files manifest

  files(): FileEntry[] {
    return store.listFileRows(this.sql);
  }

  filesSummary(): FilesSummary {
    const m = this.meta()!;
    return { fileCount: m.fileCount, totalBytes: m.totalBytes, hasIndexHtml: m.hasIndexHtml };
  }

  /** Whether a file of `size` bytes at `path` fits the per-file and per-item limits. */
  checkFileSize(path: string, size: number): RpcResult<{ ok: true }> {
    if (!Number.isSafeInteger(size) || size < 0) return err("bad_request", "bad size");
    if (size > this.limits.fileBytes) return err("too_large", `file is over ${this.limits.fileBytes} bytes`);
    const existing = store.getFileRow(this.sql, path)?.size ?? 0;
    if (this.meta()!.totalBytes - existing + size > this.limits.itemBytes) {
      return err("too_large", `item files would exceed ${this.limits.itemBytes} bytes`);
    }
    return ok({ ok: true });
  }

  /** Whether the manifest has `path` at R2 etag `ifMatch` (null: has no such file); conflict when not. */
  checkFileMatch(path: string, ifMatch: string | null): RpcResult<{ ok: true }> {
    const row = store.getFileRow(this.sql, path);
    if (ifMatch === null ? row !== null : row?.etag !== ifMatch) {
      return err("conflict", ifMatch === null ? "the file exists" : "the file changed or is gone", { path });
    }
    return ok({ ok: true });
  }

  putFile(by: Attribution, entry: FileEntry): RpcResult<FilesSummary> {
    const fits = this.checkFileSize(entry.path, entry.size);
    if (!fits.ok) return fits;
    store.putFileRow(this.sql, entry);
    return ok(this.saveFilesSummary(by));
  }

  deleteFile(by: Attribution, path: string): RpcResult<FilesSummary> {
    if (!store.getFileRow(this.sql, path)) return err("not_found", "no such file");
    store.deleteFileRow(this.sql, path);
    return ok(this.saveFilesSummary(by));
  }

  private saveFilesSummary(by: Attribution): FilesSummary {
    const now = Date.now();
    const s = store.filesSummary(this.sql);
    const meta = this.meta()!;
    this.saveMeta(meta, this.touched({ ...meta, ...s }, by, now), now);
    return s;
  }
}

function bodyIndex(textRev: number, body: string) {
  const ids = new Set<string>();
  for (const { id } of scanReferences(body)) {
    ids.add(id);
    // Bound the single SQLite outbox row and the graph write even for custom body limits.
    if (ids.size === 4096) break;
  }
  return { textRev, opening: excerpt(body), targets: [...ids] };
}
