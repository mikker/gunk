// ItemDO: one per item (PLAN §3.1). Access checks, the RPC surface (rpc.ts),
// the facade and socket entry points, and the one alarm. State and writes live
// in Item (item.ts); sockets in SocketHub (sockets.ts).
//
// The pattern for every entry point: do the async parts first (deriving link
// secrets, reading a request body), then check access and apply the write in
// one synchronous turn (D2). Nothing writes before the meta row exists (D7).

import { DurableObject } from "cloudflare:workers";
import {
  actorUserId,
  CLOSE,
  dataEtag,
  err,
  errorResponse,
  filesPrefix,
  formatLinkToken,
  getAt,
  getItemFetchContext,
  importSigningKey,
  deriveLinkSecret,
  INDEX_DO_NAME,
  ok,
  textEtag,
  toOwnerMeta,
  type Attribution,
  type CapabilityRole,
  type OpenedCapability,
  type Caller,
  type CommentChange,
  type CommentThread,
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
  type NewComment,
  type OwnerItemMeta,
  type PublicItemMeta,
  type ResolvedAccess,
  type RpcResult,
  type ShareInput,
  type ShareTokens,
  type SigningKey,
  rpcErrorResponse,
  type RpcError,
  userAccess,
} from "@gunk/shared";
import { changeBeyondLinks, isGuest, managesLinks, resolveGrant, teamTokenSharesLinks, type LinkSecrets, type Resolved } from "./access";
import { Comments } from "./comments";
import type { Env } from "./env";
import { jsonResponse, parseFacadeRequest, textResponse, type FacadeOp } from "./facade";
import { Item } from "./item";
import { envLimits } from "./limits";
import { guestPeerLimit, SocketHub, type SocketAttachment } from "./sockets";
import * as store from "./store";

/** What a method needs (rpc.ts): role owner, an org member (not a cap or link), write. */
type Need = { owner?: boolean; member?: boolean; write?: boolean };
type Checked = Resolved & { meta: ItemMeta };

const ANY: Need = {};
const WRITE: Need = { write: true };
const MEMBER: Need = { member: true };
const MEMBER_WRITE: Need = { member: true, write: true };
const OWNER_WRITE: Need = { owner: true, write: true };

export class ItemDO extends DurableObject<Env> implements ItemDORpc {
  /** LIMITS with the storage overrides in env (limits.ts): a per-instance copy, so tests can tighten limits on a live instance. */
  readonly limits: Limits;
  readonly item: Item;
  readonly comments: Comments;
  private readonly hub: SocketHub;
  private key: Promise<SigningKey> | null = null;
  private readonly secrets = new Map<string, string>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.limits = envLimits(env);
    this.hub = new SocketHub(ctx, this.limits);
    this.item = new Item(ctx.storage, this.limits, this.hub, () => this.scheduleAlarm());
    this.hub.item = this.item;
    this.comments = new Comments(ctx.storage.sql, () => this.item.doc(), this.hub);
    this.hub.comments = this.comments;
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
  private check(grant: Grant, need: Need = ANY): RpcResult<Checked> {
    const meta = this.item.meta();
    if (!meta) return err("not_found", "no such item");
    const r = resolveGrant(meta, grant, this.cachedSecrets(meta));
    if (!r.ok) return r;
    const { access } = r.value;
    if (need.owner && access.role !== "owner") return err("forbidden", "only the item's owner can do this");
    if (need.member && !access.member) return err("forbidden", "only signed-in members can do this");
    if (need.write && !access.write) return err("read_only", "read-only access");
    return ok({ ...r.value, meta });
  }

  /**
   * The attribution to record for `caller`, with the display name filled in
   * (PLAN-AUTH §3.3): a user's name is remembered in `people` when the Worker
   * sends it; a cap's (which carries none) is read from there.
   */
  private by(caller: Caller): Attribution {
    const g = caller.grant;
    const uid = g.kind === "user" || g.kind === "cap" ? g.uid : null;
    // Only a person's actor carries a name (not token:<name>, guest:…, or the legacy "owner").
    if (!uid || actorUserId(caller.by.actor) !== uid || !this.item.meta()) return caller.by;
    if (caller.by.name) {
      if (g.kind === "user") this.item.rememberPerson(uid, caller.by.name);
      return caller.by;
    }
    const name = this.item.personName(uid);
    return name ? { ...caller.by, name } : caller.by;
  }

  private async tokens(meta: ItemMeta): Promise<ShareTokens> {
    const s = await this.linkSecrets(meta);
    const active = meta.linkAccess !== "none";
    return {
      viewToken: active ? formatLinkToken(meta.id, s.view) : null,
      editToken: meta.linkAccess === "write" ? formatLinkToken(meta.id, s.edit) : null,
    };
  }

  /**
   * The meta as the API returns it. Link tokens only for callers who manage
   * its links (role owner, or a team token on its team's item); the edit link
   * only with write, so a read-only token gets nothing to escalate with.
   */
  private async ownerMeta(meta: ItemMeta, access: ResolvedAccess, grant: Grant | null): Promise<OwnerItemMeta> {
    if (!managesLinks(meta, grant, access)) return toOwnerMeta(meta, NO_TOKENS);
    const tokens = await this.tokens(meta);
    return toOwnerMeta(meta, access.write ? tokens : { ...tokens, editToken: null });
  }

  // -------------------------------------------------------------------------
  // RPC: lifecycle and meta

  async create(input: CreateItemInput): Promise<RpcResult<{ meta: OwnerItemMeta; tokens: ShareTokens }>> {
    const r = this.item.create(input, Date.now());
    if (!r.ok) return r;
    this.scheduleAlarm();
    const meta = r.value;
    const uid = actorUserId(input.by.actor);
    if (uid && input.by.name) this.item.rememberPerson(uid, input.by.name);
    await this.pushIndexNow();
    return ok({ meta: await this.ownerMeta(meta, OWNER_ACCESS, null), tokens: await this.tokens(meta) });
  }

  async getMeta(caller: Caller): Promise<RpcResult<OwnerItemMeta>> {
    await this.warm(caller.grant);
    const c = this.check(caller.grant);
    if (!c.ok) return c;
    return ok(await this.ownerMeta(c.value.meta, c.value.access, caller.grant));
  }

  async getItem(caller: Caller, opts: { body: boolean; data: boolean }): Promise<RpcResult<ItemSnapshot>> {
    await this.warm(caller.grant);
    const c = this.check(caller.grant);
    if (!c.ok) return c;
    const { meta } = c.value;
    const snap: Omit<ItemSnapshot, "meta"> = { access: c.value.access, files: this.item.files(), textRev: meta.textRev, dataRev: meta.dataRev };
    if (opts.body) {
      // Like a JSON hello, this snapshot can seed a live text subscriber.
      // End the batch here so no later delta straddles snap.textRev.
      this.hub.flushText();
      snap.body = this.item.text();
    }
    if (opts.data) snap.data = this.item.data().root;
    return ok({ meta: await this.ownerMeta(meta, c.value.access, caller.grant), ...snap });
  }

  async patchMeta(caller: Caller, patch: MetaPatch): Promise<RpcResult<OwnerItemMeta>> {
    await this.warm(caller.grant);
    const c = this.check(caller.grant, MEMBER_WRITE);
    if (!c.ok) return c;
    const r = this.item.patchMeta(this.by(caller), patch, Date.now());
    if (!r.ok) return r;
    this.scheduleAlarm();
    await this.pushIndexNow();
    return ok(await this.ownerMeta(r.value, c.value.access, caller.grant));
  }

  async share(caller: Caller, input: ShareInput): Promise<RpcResult<{ meta: OwnerItemMeta; tokens: ShareTokens }>> {
    await this.warm(caller.grant);
    const c = this.check(caller.grant, ANY);
    if (!c.ok) return c;
    if (c.value.access.role !== "owner") {
      // A team token shares its team's items by link (A11), and changes nothing else.
      if (!teamTokenSharesLinks(c.value.meta, caller.grant, c.value.access)) {
        return err("forbidden", isTeamToken(caller.grant) ? TEAM_TOKEN_SHARES : "only the item's owner can do this");
      }
      const beyond = changeBeyondLinks(c.value.meta, input);
      if (beyond) return err("forbidden", `a team token can change an item's link access, not its ${beyond}`);
    }
    if (!c.value.access.write) return err("read_only", "read-only access");
    // Handing a person's item to someone else is theirs (or an admin's) to do: a team
    // owner manages a member's team-shared item (U3) but can't take it over.
    const owner = c.value.meta.ownerId;
    if (input.ownerId !== undefined && input.ownerId !== owner && owner !== null) {
      const g = caller.grant;
      if (g.kind !== "user" || !(g.admin || g.uid === owner)) return err("forbidden", "only the item's owner or an admin can change its owner");
    }
    const r = this.item.share(this.by(caller), input, Date.now());
    if (!r.ok) return r;
    const { meta, accessChanged } = r.value;
    if (accessChanged) {
      this.hub.fence(meta);
      this.scheduleAlarm();
      await this.pushIndexNow();
    }
    // The caller may have handed the item away: show what they can still see.
    const after = resolveGrant(meta, caller.grant, null);
    const access: ResolvedAccess = after.ok ? after.value.access : { role: "view", write: false, member: false, accessVersion: meta.accessVersion };
    const links = managesLinks(meta, caller.grant, access) && access.write;
    return ok({ meta: await this.ownerMeta(meta, access, caller.grant), tokens: links ? await this.tokens(meta) : NO_TOKENS });
  }

  async openCapability(caller: Caller, role: CapabilityRole): Promise<RpcResult<OpenedCapability>> {
    await this.warm(caller.grant);
    const g = caller.grant;
    if (g.kind !== "user" || g.uid === null) return err("forbidden", "only a signed-in user can open a capability");
    const c = this.check(g, role === "write" ? WRITE : ANY);
    if (!c.ok) return c;
    this.by(caller); // remembers the opener's name for the cap's sockets and writes
    // check() passed, so a rule matched.
    const { rule } = userAccess(c.value.meta, g)!;
    return ok({ accessVersion: c.value.meta.accessVersion, role: role === "read" ? "view" : c.value.access.role, rule });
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
      ...(m.icon && { icon: m.icon }),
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
    const c = this.check(caller.grant, OWNER_WRITE);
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
    const c = this.check(caller.grant);
    if (!c.ok) return c;
    return ok(this.item.listHistory());
  }

  async restore(caller: Caller, historyId: string): Promise<RpcResult<{ textRev: number; dataRev: number }>> {
    await this.warm(caller.grant);
    const c = this.check(caller.grant, MEMBER_WRITE);
    if (!c.ok) return c;
    return this.item.restore(this.by(caller), historyId);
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
    const c = this.check(caller.grant, WRITE);
    if (!c.ok) return c;
    return this.item.writeData(this.by(caller), write);
  }

  async getText(caller: Caller): Promise<RpcResult<{ text: string; textRev: number }>> {
    await this.warm(caller.grant);
    const c = this.check(caller.grant);
    if (!c.ok) return c;
    return ok({ text: this.item.text(), textRev: c.value.meta.textRev });
  }

  async putText(caller: Caller, input: { text: string; ifRev: number }): Promise<RpcResult<{ textRev: number }>> {
    await this.warm(caller.grant);
    const c = this.check(caller.grant, WRITE);
    if (!c.ok) return c;
    return this.item.putText(this.by(caller), input.text, input.ifRev);
  }

  async patchText(caller: Caller, input: { oldText: string; newText: string }): Promise<RpcResult<{ textRev: number }>> {
    await this.warm(caller.grant);
    const c = this.check(caller.grant, WRITE);
    if (!c.ok) return c;
    return this.item.patchText(this.by(caller), input.oldText, input.newText);
  }

  // -------------------------------------------------------------------------
  // RPC: files manifest

  async listFiles(caller: Caller): Promise<RpcResult<FileEntry[]>> {
    await this.warm(caller.grant);
    const c = this.check(caller.grant);
    if (!c.ok) return c;
    return ok(this.item.files());
  }

  async checkFileUpload(caller: Caller, input: { path: string; size: number | null; ifMatch?: string | null }): Promise<RpcResult<{ ok: true }>> {
    await this.warm(caller.grant);
    const c = this.check(caller.grant, MEMBER_WRITE);
    if (!c.ok) return c;
    if (input.ifMatch !== undefined) {
      const m = this.item.checkFileMatch(input.path, input.ifMatch);
      if (!m.ok) return m;
    }
    return input.size === null ? ok({ ok: true }) : this.item.checkFileSize(input.path, input.size);
  }

  async putFile(caller: Caller, entry: FileEntry): Promise<RpcResult<FilesSummary>> {
    await this.warm(caller.grant);
    const c = this.check(caller.grant, MEMBER_WRITE);
    if (!c.ok) return c;
    const r = this.item.putFile(this.by(caller), entry);
    if (r.ok) await this.pushIndexNow();
    return r;
  }

  async deleteFile(caller: Caller, path: string, opts: { ifMatch?: string } = {}): Promise<RpcResult<FilesSummary>> {
    await this.warm(caller.grant);
    const c = this.check(caller.grant, MEMBER_WRITE);
    if (!c.ok) return c;
    if (opts.ifMatch !== undefined) {
      const m = this.item.checkFileMatch(path, opts.ifMatch);
      if (!m.ok) return m;
    }
    const r = this.item.deleteFile(this.by(caller), path);
    if (r.ok) await this.pushIndexNow();
    return r;
  }

  // -------------------------------------------------------------------------
  // RPC: comments (comments.ts)

  async listComments(caller: Caller): Promise<RpcResult<CommentThread[]>> {
    await this.warm(caller.grant);
    const c = this.check(caller.grant);
    if (!c.ok) return c;
    return ok(this.comments.list());
  }

  async addComment(caller: Caller, input: NewComment): Promise<RpcResult<CommentThread>> {
    await this.warm(caller.grant);
    const c = this.checkCommenter(caller.grant);
    if (!c.ok) return c;
    return this.comments.add(this.by(caller), input, Date.now());
  }

  async updateComment(caller: Caller, thread: string, change: CommentChange): Promise<RpcResult<CommentThread>> {
    await this.warm(caller.grant);
    const c = this.checkCommenter(caller.grant);
    if (!c.ok) return c;
    return this.comments.change(this.by(caller), c.value.access.write, thread, change, Date.now());
  }

  /** Who may comment: a signed-in member with any role, unless through a read-only token. */
  private checkCommenter(grant: Grant): RpcResult<Checked> {
    const c = this.check(grant, MEMBER);
    if (c.ok && grant.kind === "user" && grant.scope === "ro") return err("read_only", "this token is read-only");
    return c;
  }

  // -------------------------------------------------------------------------
  // fetch: the facade and WebSocket upgrades

  override async fetch(request: Request): Promise<Response> {
    const fc = getItemFetchContext(request);
    if (!fc) return errorResponse("bad_request", "missing item context");
    // Check access before reading a body, so strangers can't make us buffer one.
    await this.warm(fc.caller.grant);
    const pre = this.check(fc.caller.grant, isWriteRequest(request.method, fc.target) ? WRITE : ANY);
    if (!pre.ok) return rpcErrorResponse(pre.error);
    const parsed = await parseFacadeRequest(request, fc.target, {
      textBytes: this.limits.bodyBytes,
      dataBytes: this.limits.dataBytes,
    });
    if (parsed instanceof Response) return parsed;
    await this.warm(fc.caller.grant);
    // From here on: synchronous. serve() checks access again, as it may have changed meanwhile.
    return this.serve(fc.caller, parsed, fc.caller.grant.kind === "cap" ? fc.caller.grant.expiresAt : null);
  }

  private serve(caller: Caller, op: FacadeOp, capExpiresAt: number | null): Response {
    const write = op.kind === "data_write" || op.kind === "text_put" || op.kind === "text_patch";
    const c = this.check(caller.grant, write ? WRITE : ANY);
    if (!c.ok) return rpcErrorResponse(c.error);
    const by = this.by(caller);
    const fail = (r: { error: RpcError }) => rpcErrorResponse(r.error);

    switch (op.kind) {
      case "meta":
        return jsonResponse(this.publicMeta(c.value), { head: op.head });
      case "data_get": {
        const r = this.readData(op.pointer);
        return r.ok ? jsonResponse(r.value.value, { etag: dataEtag(r.value.dataRev), head: op.head }) : fail(r);
      }
      case "data_write": {
        const r = this.item.writeData(by, op.write);
        return r.ok ? jsonResponse(r.value, { etag: dataEtag(r.value.dataRev) }) : fail(r);
      }
      case "text_get":
        return textResponse(this.item.text(), textEtag(c.value.meta.textRev), op.head);
      case "text_put": {
        const r = this.item.putText(by, op.text, op.ifRev);
        return r.ok ? jsonResponse(r.value, { etag: textEtag(r.value.textRev) }) : fail(r);
      }
      case "text_patch": {
        const r = this.item.patchText(by, op.oldText, op.newText);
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
          by,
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
    // Complete the close handshake. 1000 unless the client sent an app code: the
    // codes we send stay 1000 and 3000-4999 (protocol.ts CLOSE), and a reserved
    // one (1005, 1006) can't be sent back at all.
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
      const { targets, ...entry } = JSON.parse(row.payload) as IndexRow & { targets?: string[] };
      await this.index().upsert(entry, targets);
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

/** What a creator (or anyone managing sharing) sees. */
const OWNER_ACCESS: ResolvedAccess = { role: "owner", write: true, member: true, accessVersion: 0 };
const TEAM_TOKEN_SHARES = "a team token can only share items its team owns and it can edit";

/** A team service token: a user grant with no person behind it. */
function isTeamToken(g: Grant): boolean {
  return g.kind === "user" && g.uid === null;
}
const NO_TOKENS: ShareTokens = { viewToken: null, editToken: null };

/** Whether a facade request writes (so the early access check needs write access). */
function isWriteRequest(method: string, target: ItemFetchTarget): boolean {
  const m = method.toUpperCase();
  if (m === "GET" || m === "HEAD") return false;
  return target.kind === "text" || target.kind === "text_patch" || target.kind === "data";
}

