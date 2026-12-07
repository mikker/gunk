// ItemDO: one per item (PLAN §3.1). Access checks, the RPC surface (rpc.ts),
// the facade and socket entry points, and the one alarm. State and writes live
// in Item (item.ts); sockets in SocketHub (sockets.ts).
//
// The pattern for every entry point: do the async parts first (deriving link
// secrets, reading a request body), then check access and apply the write in
// one synchronous turn (D2). Nothing writes before the meta row exists (D7).

import { DurableObject } from "cloudflare:workers";
import {
  CLOSE,
  dataEtag,
  err,
  errorResponse,
  filesPrefix,
  formatLinkToken,
  getAt,
  getItemFetchContext,
  parseCapability,
  importSigningKey,
  deriveLinkSecret,
  INDEX_DO_NAME,
  ok,
  textEtag,
  toOwnerMeta,
  type CapabilityRole,
  type Caller,
  type CreateItemInput,
  type DataWrite,
  type DataWriteResult,
  type FileEntry,
  type FilesSummary,
  type Grant,
  type HistoryEntry,
  type IndexRow,
  type ItemDORpc,
  type ItemFetchTarget,
  type ItemMeta,
  type ItemSnapshot,
  type Json,
  type Limits,
  type MetaPatch,
  type OwnerItemMeta,
  type PublicItemMeta,
  type ResolvedAccess,
  type Role,
  type RpcResult,
  type ShareInput,
  type ShareTokens,
  type SigningKey,
} from "@gunk/shared";
import { isGuest, resolveGrant, type LinkSecrets, type Resolved } from "./access";
import type { Env } from "./env";
import { jsonResponse, parseFacadeRequest, textResponse, type FacadeOp } from "./facade";
import { Item } from "./item";
import { envLimits } from "./limits";
import { guestPeerLimit, SocketHub, type SocketAttachment } from "./sockets";
import * as store from "./store";

type Need = { owner?: boolean; write?: boolean };
type Checked = Resolved & { meta: ItemMeta };

export class ItemDO extends DurableObject<Env> implements ItemDORpc {
  /** LIMITS with the storage overrides in env (limits.ts): a per-instance copy, so tests can tighten limits on a live instance. */
  readonly limits: Limits;
  readonly item: Item;
  private readonly hub: SocketHub;
  private key: Promise<SigningKey> | null = null;
  private readonly secrets = new Map<string, string>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.limits = envLimits(env);
    this.hub = new SocketHub(ctx, this.limits);
    this.item = new Item(ctx.storage, this.limits, this.hub, () => this.scheduleAlarm());
    this.hub.item = this.item;
  }

  // -------------------------------------------------------------------------
  // Access

  private secret(id: string, kind: "view" | "edit", gen: number): Promise<string> | string {
    const k = `${kind}:${gen}`;
    const hit = this.secrets.get(k);
    if (hit !== undefined) return hit;
    this.key ??= importSigningKey(this.env.SIGNING_KEY);
    return this.key.then(async (key) => {
      const s = await deriveLinkSecret(key, id, kind, gen);
      this.secrets.set(k, s);
      return s;
    });
  }

  private async linkSecrets(meta: ItemMeta): Promise<LinkSecrets> {
    const [view, edit] = await Promise.all([
      this.secret(meta.id, "view", meta.viewTokenGen),
      this.secret(meta.id, "edit", meta.editTokenGen),
    ]);
    return { view, viewGen: meta.viewTokenGen, edit, editGen: meta.editTokenGen };
  }

  /** The secrets for the current generations, if already derived (sync). */
  private cachedSecrets(meta: ItemMeta): LinkSecrets | null {
    const view = this.secrets.get(`view:${meta.viewTokenGen}`);
    const edit = this.secrets.get(`edit:${meta.editTokenGen}`);
    return view !== undefined && edit !== undefined ? { view, viewGen: meta.viewTokenGen, edit, editGen: meta.editTokenGen } : null;
  }

  /** The async part of an access check: derive the link secrets a link grant is compared with. */
  private async warm(grant: Grant): Promise<void> {
    const meta = this.item.meta();
    if (grant.kind === "link" && meta && !meta.deletingAt) await this.linkSecrets(meta);
  }

  /** The sync part. not_found without writing anything when there is no item (D7). */
  private check(grant: Grant, need: Need = {}): RpcResult<Checked> {
    const meta = this.item.meta();
    if (!meta) return err("not_found", "no such item");
    const r = resolveGrant(meta, grant, this.cachedSecrets(meta));
    if (!r.ok) return r;
    if (need.owner && r.value.access.role !== "owner") return err("forbidden", "only the owner can do this");
    if (need.write && !r.value.access.write) return err("read_only", "read-only access");
    return ok({ ...r.value, meta });
  }

  private async tokens(meta: ItemMeta): Promise<ShareTokens> {
    const s = await this.linkSecrets(meta);
    const active = meta.linkAccess !== "none";
    return {
      viewToken: active ? formatLinkToken(meta.id, s.view) : null,
      editToken: meta.linkAccess === "write" ? formatLinkToken(meta.id, s.edit) : null,
    };
  }

  /** `canWrite`: whether the caller may write; a read-only token gets no edit link to escalate with. */
  private async ownerMeta(meta: ItemMeta, canWrite: boolean): Promise<OwnerItemMeta> {
    const tokens = await this.tokens(meta);
    return toOwnerMeta(meta, canWrite ? tokens : { ...tokens, editToken: null });
  }

  // -------------------------------------------------------------------------
  // RPC: lifecycle and meta

  async create(input: CreateItemInput): Promise<RpcResult<{ meta: OwnerItemMeta; tokens: ShareTokens }>> {
    const r = this.item.create(input, Date.now());
    if (!r.ok) return r;
    this.scheduleAlarm();
    const meta = r.value;
    await this.pushIndexNow();
    return ok({ meta: await this.ownerMeta(meta, true), tokens: await this.tokens(meta) });
  }

  async getMeta(caller: Caller): Promise<RpcResult<OwnerItemMeta>> {
    await this.warm(caller.grant);
    const c = this.check(caller.grant, { owner: true });
    if (!c.ok) return c;
    return ok(await this.ownerMeta(c.value.meta, c.value.access.write));
  }

  async getItem(caller: Caller, opts: { body: boolean; data: boolean }): Promise<RpcResult<ItemSnapshot>> {
    await this.warm(caller.grant);
    const c = this.check(caller.grant, { owner: true });
    if (!c.ok) return c;
    const { meta } = c.value;
    const snap: Omit<ItemSnapshot, "meta"> = { access: c.value.access, files: this.item.files(), textRev: meta.textRev, dataRev: meta.dataRev };
    if (opts.body) snap.body = this.item.text();
    if (opts.data) snap.data = this.item.data().root;
    return ok({ meta: await this.ownerMeta(meta, c.value.access.write), ...snap });
  }

  async patchMeta(caller: Caller, patch: MetaPatch): Promise<RpcResult<OwnerItemMeta>> {
    await this.warm(caller.grant);
    const c = this.check(caller.grant, { owner: true, write: true });
    if (!c.ok) return c;
    const r = this.item.patchMeta(caller.by, patch, Date.now());
    if (!r.ok) return r;
    this.scheduleAlarm();
    await this.pushIndexNow();
    return ok(await this.ownerMeta(r.value, true));
  }

  async share(caller: Caller, input: ShareInput): Promise<RpcResult<{ meta: OwnerItemMeta; tokens: ShareTokens }>> {
    await this.warm(caller.grant);
    const c = this.check(caller.grant, { owner: true, write: true });
    if (!c.ok) return c;
    if (input.ownerId !== undefined || input.teamId !== undefined || input.teamAccess !== undefined || input.orgAccess !== undefined) {
      return err("not_implemented", "team and org sharing is not implemented yet");
    }
    const { meta, accessChanged } = this.item.share(caller.by, input, Date.now());
    if (accessChanged) {
      this.hub.fence(meta);
      this.scheduleAlarm();
      await this.pushIndexNow();
    }
    return ok({ meta: await this.ownerMeta(meta, true), tokens: await this.tokens(meta) });
  }

  async openCapability(caller: Caller, role: CapabilityRole): Promise<RpcResult<{ accessVersion: number; role: Role }>> {
    await this.warm(caller.grant);
    const c = this.check(caller.grant, { owner: true, write: role === "write" });
    if (!c.ok) return c;
    return ok({ accessVersion: c.value.meta.accessVersion, role: role === "read" ? "view" : c.value.access.role });
  }

  async authorize(grant: Grant): Promise<RpcResult<ResolvedAccess & FilesSummary>> {
    await this.warm(grant);
    const c = this.check(grant);
    if (!c.ok) return c;
    return ok({ ...c.value.access, ...this.item.filesSummary() });
  }

  async getPublicMeta(caller: Caller): Promise<RpcResult<PublicItemMeta>> {
    await this.warm(caller.grant);
    const c = this.check(caller.grant);
    if (!c.ok) return c;
    return ok(this.publicMeta(c.value));
  }

  private publicMeta(c: Checked): PublicItemMeta {
    const m = c.meta;
    return {
      id: m.id,
      title: m.title,
      tags: m.tags,
      linkAccess: m.linkAccess,
      textRev: m.textRev,
      dataRev: m.dataRev,
      hasIndexHtml: m.hasIndexHtml,
      fileCount: m.fileCount,
      totalBytes: m.totalBytes,
      createdAt: m.createdAt,
      updatedAt: m.updatedAt,
      role: c.access.role,
      files: this.item.files(),
    };
  }

  async delete(caller: Caller): Promise<RpcResult<{ deletingAt: string }>> {
    await this.warm(caller.grant);
    const c = this.check(caller.grant, { owner: true, write: true });
    if (!c.ok) return c;
    const meta = this.startDeletion();
    return ok({ deletingAt: meta.deletingAt! });
  }

  /** Tombstone, close every socket (4004), and let the alarm finish (PLAN §3.1). */
  private startDeletion(): ItemMeta {
    const meta = this.item.startDeletion(Date.now());
    this.hub.closeAll(CLOSE.notFound, "item deleted");
    this.scheduleAlarm();
    return meta;
  }

  // -------------------------------------------------------------------------
  // RPC: history

  async listHistory(caller: Caller): Promise<RpcResult<HistoryEntry[]>> {
    await this.warm(caller.grant);
    const c = this.check(caller.grant, { owner: true });
    if (!c.ok) return c;
    return ok(this.item.listHistory());
  }

  async restore(caller: Caller, historyId: string): Promise<RpcResult<{ textRev: number; dataRev: number }>> {
    await this.warm(caller.grant);
    const c = this.check(caller.grant, { owner: true, write: true });
    if (!c.ok) return c;
    return this.item.restore(caller.by, historyId);
  }

  // -------------------------------------------------------------------------
  // RPC: data and text

  async getData(caller: Caller, pointer: string): Promise<RpcResult<{ value: Json; dataRev: number }>> {
    await this.warm(caller.grant);
    const c = this.check(caller.grant);
    if (!c.ok) return c;
    return this.readData(pointer);
  }

  private readData(pointer: string): RpcResult<{ value: Json; dataRev: number }> {
    const state = this.item.data();
    let value: Json | undefined;
    try {
      value = getAt(state.root, pointer);
    } catch {
      return err("bad_request", "bad JSON pointer");
    }
    if (value === undefined) return err("not_found", `nothing at ${pointer}`, { path: pointer });
    return ok({ value, dataRev: state.rev });
  }

  async writeData(caller: Caller, write: DataWrite): Promise<RpcResult<DataWriteResult>> {
    await this.warm(caller.grant);
    const c = this.check(caller.grant, { write: true });
    if (!c.ok) return c;
    return this.item.writeData(caller.by, write);
  }

  async getText(caller: Caller): Promise<RpcResult<{ text: string; textRev: number }>> {
    await this.warm(caller.grant);
    const c = this.check(caller.grant);
    if (!c.ok) return c;
    return ok({ text: this.item.text(), textRev: c.value.meta.textRev });
  }

  async putText(caller: Caller, input: { text: string; ifRev: number }): Promise<RpcResult<{ textRev: number }>> {
    await this.warm(caller.grant);
    const c = this.check(caller.grant, { write: true });
    if (!c.ok) return c;
    return this.item.putText(caller.by, input.text, input.ifRev);
  }

  async patchText(caller: Caller, input: { oldText: string; newText: string }): Promise<RpcResult<{ textRev: number }>> {
    await this.warm(caller.grant);
    const c = this.check(caller.grant, { write: true });
    if (!c.ok) return c;
    return this.item.patchText(caller.by, input.oldText, input.newText);
  }

  // -------------------------------------------------------------------------
  // RPC: files manifest

  async listFiles(caller: Caller): Promise<RpcResult<FileEntry[]>> {
    await this.warm(caller.grant);
    const c = this.check(caller.grant);
    if (!c.ok) return c;
    return ok(this.item.files());
  }

  async checkFileUpload(caller: Caller, input: { path: string; size: number | null }): Promise<RpcResult<{ ok: true }>> {
    await this.warm(caller.grant);
    const c = this.check(caller.grant, { owner: true, write: true });
    if (!c.ok) return c;
    return input.size === null ? ok({ ok: true }) : this.item.checkFileSize(input.path, input.size);
  }

  async putFile(caller: Caller, entry: FileEntry): Promise<RpcResult<FilesSummary>> {
    await this.warm(caller.grant);
    const c = this.check(caller.grant, { owner: true, write: true });
    if (!c.ok) return c;
    const r = this.item.putFile(caller.by, entry);
    if (r.ok) await this.pushIndexNow();
    return r;
  }

  async deleteFile(caller: Caller, path: string): Promise<RpcResult<FilesSummary>> {
    await this.warm(caller.grant);
    const c = this.check(caller.grant, { owner: true, write: true });
    if (!c.ok) return c;
    const r = this.item.deleteFile(caller.by, path);
    if (r.ok) await this.pushIndexNow();
    return r;
  }

  // -------------------------------------------------------------------------
  // fetch: the facade and WebSocket upgrades

  override async fetch(request: Request): Promise<Response> {
    const fc = getItemFetchContext(request);
    if (!fc) return errorResponse("bad_request", "missing item context");
    // Check access before reading a body, so strangers can't make us buffer one.
    await this.warm(fc.caller.grant);
    const pre = this.check(fc.caller.grant, { write: isWriteRequest(request.method, fc.target) });
    if (!pre.ok) return errorResponse(pre.error.code, pre.error.message, pre.error.details ? { details: pre.error.details } : undefined);
    const parsed = await parseFacadeRequest(request, fc.target, {
      textBytes: this.limits.bodyBytes,
      dataBytes: this.limits.dataBytes,
    });
    if (parsed instanceof Response) return parsed;
    await this.warm(fc.caller.grant);
    // From here on: synchronous. serve() checks access again, as it may have changed meanwhile.
    return this.serve(fc.caller, parsed, fc.caller.grant.kind === "cap" ? capExpiry(request, fc.id) : null);
  }

  private serve(caller: Caller, op: FacadeOp, capExpiresAt: number | null): Response {
    const write = op.kind === "data_write" || op.kind === "text_put" || op.kind === "text_patch";
    const c = this.check(caller.grant, { write });
    if (!c.ok) return errorResponse(c.error.code, c.error.message, c.error.details ? { details: c.error.details } : undefined);
    const fail = (r: { error: { code: Parameters<typeof errorResponse>[0]; message: string; details?: Record<string, unknown> } }) =>
      errorResponse(r.error.code, r.error.message, r.error.details ? { details: r.error.details } : undefined);

    switch (op.kind) {
      case "meta":
        return jsonResponse(this.publicMeta(c.value), { head: op.head });
      case "data_get": {
        const r = this.readData(op.pointer);
        return r.ok ? jsonResponse(r.value.value, { etag: dataEtag(r.value.dataRev), head: op.head }) : fail(r);
      }
      case "data_write": {
        const r = this.item.writeData(caller.by, op.write);
        return r.ok ? jsonResponse(r.value, { etag: dataEtag(r.value.dataRev) }) : fail(r);
      }
      case "text_get":
        return textResponse(this.item.text(), textEtag(c.value.meta.textRev), op.head);
      case "text_put": {
        const r = this.item.putText(caller.by, op.text, op.ifRev);
        return r.ok ? jsonResponse(r.value, { etag: textEtag(r.value.textRev) }) : fail(r);
      }
      case "text_patch": {
        const r = this.item.patchText(caller.by, op.oldText, op.newText);
        return r.ok ? jsonResponse(r.value, { etag: textEtag(r.value.textRev) }) : fail(r);
      }
      case "upgrade": {
        if (this.hub.count() >= this.limits.peersPerItem) return errorResponse("rate_limited", "too many peers on this item");
        if (isGuest(c.value.basis) && this.hub.count(true) >= guestPeerLimit(this.limits)) {
          return errorResponse("rate_limited", "too many guests on this item");
        }
        const pair = new WebSocketPair();
        const att: SocketAttachment = {
          protocol: op.protocol,
          peerId: crypto.randomUUID().replace(/-/g, "").slice(0, 12),
          by: caller.by,
          basis: c.value.basis,
          role: c.value.access.role,
          write: c.value.access.write,
          accessVersion: c.value.access.accessVersion,
          subscribe: op.protocol === "json" ? op.subscribe : [],
          awareness: [],
        };
        if (capExpiresAt !== null) att.capExpiresAt = capExpiresAt;
        this.hub.accept(pair[1], att);
        if (capExpiresAt !== null) this.scheduleAlarm();
        return new Response(null, { status: 101, webSocket: pair[0] });
      }
    }
  }

  override webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): void {
    this.hub.message(ws, message);
  }

  override webSocketClose(ws: WebSocket, code: number, reason: string): void {
    this.hub.closed(ws);
    // Complete the close handshake. 1000 unless the client sent an app code:
    // celld refuses to send the other protocol codes (1001, ...) from a server socket.
    try {
      ws.close(code >= 3000 && code <= 4999 ? code : 1000, reason);
    } catch {
      // already closed
    }
  }

  override webSocketError(ws: WebSocket): void {
    this.hub.closed(ws);
  }

  // -------------------------------------------------------------------------
  // The alarm: TTL expiry, deletion steps, outbox retries (PLAN §3.1)

  override async alarm(): Promise<void> {
    let meta = this.item.meta();
    if (!meta) return;
    const now = Date.now();
    if (!meta.deletingAt && !meta.pinned && meta.expiresAt && Date.parse(meta.expiresAt) <= now) {
      meta = this.startDeletion();
    }
    this.hub.expireCaps(now);
    const due = store.dueOutbox(this.ctx.storage.sql, now);
    // A body or data edit marked the index dirty: build the fresh row, then push it with any queued one.
    if (due.some((r) => r.kind === "index_body")) this.item.buildIndexRow(now);
    if (due.some((r) => r.kind !== "delete")) await this.pushIndexNow();
    const deletion = due.find((r) => r.kind === "delete");
    if (deletion && (await this.runDeletion(deletion))) return; // storage is gone; nothing left to schedule
    if (this.item.meta()) this.scheduleAlarm();
  }

  /** Deletes the R2 prefix page by page, tombstones the index entry, then deleteAll(). True when done. */
  private async runDeletion(row: store.OutboxRow): Promise<boolean> {
    const meta = this.item.meta();
    if (!meta?.deletingAt) return false;
    try {
      const prefix = filesPrefix(meta.id);
      for (;;) {
        const page = await this.env.FILES.list({ prefix, limit: 1000 });
        if (page.objects.length === 0) break;
        await this.env.FILES.delete(page.objects.map((o) => o.key));
        if (!page.truncated && page.objects.length < 1000) break;
      }
      await this.index().tombstone(meta.id, meta.deletingAt);
      await this.ctx.storage.deleteAll();
      this.item.reset();
      this.secrets.clear();
      return true;
    } catch (e) {
      if (!this.item.meta()) return true;
      console.error("ItemDO deletion step failed", e);
      store.retryOutbox(this.ctx.storage.sql, row.kind, row.payload, row.attempts + 1, Date.now() + store.backoffMs(row.attempts));
      return false;
    }
  }

  /** Pushes a queued index row now; on failure leaves it for the alarm. Never throws. */
  private async pushIndexNow(): Promise<void> {
    const row = this.item.meta() ? store.getOutbox(this.ctx.storage.sql, "index") : null;
    if (!row) return;
    this.item.indexPushing(Date.now());
    this.scheduleAlarm(); // the retry, at row.nextAt, in case we don't get to finish
    try {
      await this.index().upsert(JSON.parse(row.payload) as IndexRow);
      if (this.item.meta()) {
        store.ackOutbox(this.ctx.storage.sql, "index", row.payload);
        this.scheduleAlarm(); // drop the retry alarm if nothing else is pending
      }
    } catch (e) {
      if (!this.item.meta()) return;
      console.warn("ItemDO index push failed; will retry", String(e));
      store.retryOutbox(this.ctx.storage.sql, "index", row.payload, row.attempts + 1, Date.now() + store.backoffMs(row.attempts));
      this.scheduleAlarm();
    }
  }

  private index() {
    return this.env.INDEX.get(this.env.INDEX.idFromName(INDEX_DO_NAME));
  }

  /** Sets the alarm for the earliest pending thing: an outbox row, the TTL, or a socket's capability expiry. */
  private scheduleAlarm(): void {
    const meta = this.item.meta();
    if (!meta) return;
    const times: number[] = [];
    const outbox = store.nextOutboxAt(this.ctx.storage.sql);
    if (outbox !== null) times.push(outbox);
    if (!meta.deletingAt && !meta.pinned && meta.expiresAt) times.push(Date.parse(meta.expiresAt));
    const cap = meta.deletingAt ? null : this.hub.nextCapExpiry();
    if (cap !== null) times.push(cap);
    if (times.length === 0) void this.ctx.storage.deleteAlarm();
    else void this.ctx.storage.setAlarm(Math.min(...times));
  }
}

/** Whether a facade request writes (so the early access check needs write access). */
function isWriteRequest(method: string, target: ItemFetchTarget): boolean {
  const m = method.toUpperCase();
  if (m === "GET" || m === "HEAD") return false;
  return target.kind === "text" || target.kind === "text_patch" || target.kind === "data";
}

/**
 * The expiry (ms) of the owner capability in the request's `/c/<cap>/…` path.
 * The Worker verified its signature and expiry and passes only role and
 * accessVersion in the Grant, so a socket reads the expiry from the path it
 * was opened on. null when the path holds no capability for this item.
 */
function capExpiry(request: Request, id: string): number | null {
  const m = /^\/c\/([^/]+)\//.exec(new URL(request.url).pathname);
  const cap = m?.[1] ? parseCapability(m[1]) : null;
  return cap && cap.payload.i === id ? cap.payload.e * 1000 : null;
}
