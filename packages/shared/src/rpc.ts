// The Durable Object contracts (PLAN §3). FROZEN: changing them needs the Lead's sign-off.
//
// The Worker authenticates the request (cookie, bearer, capability signature,
// link-token shape, ID tag), then calls ItemDO / IndexDO over JS RPC. ItemDO
// makes every item-local access decision (accessVersion fencing, link-token
// secrets, deletingAt) itself, because only it knows the current state.
//
// Every ItemDO method that can fail for a client-visible reason returns an
// RpcResult instead of throwing: errors thrown across RPC lose their class and
// details. Throw only for bugs (they surface as 500).

import type { ErrorCode } from "./errors";
import type { DataOp, Json } from "./json";
import type { ArtifactTarget } from "./routes";
import type {
  ApiTokenRecord,
  Attribution,
  CapabilityRole,
  FileEntry,
  HistoryEntry,
  IndexRow,
  LinkAccess,
  OwnerItemMeta,
  PublicItemMeta,
  Role,
  TokenScope,
} from "./types";
import { b64urlDecode, b64urlEncode, fromUtf8, utf8 } from "./encoding";

// ---------------------------------------------------------------------------
// Results

export type RpcError = { code: ErrorCode; message: string; details?: Record<string, unknown> };
export type RpcResult<T> = { ok: true; value: T } | { ok: false; error: RpcError };

export function ok<T>(value: T): RpcResult<T> {
  return { ok: true, value };
}

export function err<T = never>(code: ErrorCode, message: string, details?: Record<string, unknown>): RpcResult<T> {
  return { ok: false, error: details ? { code, message, details } : { code, message } };
}

// ---------------------------------------------------------------------------
// Callers

/**
 * How the caller reached this item, after the Worker's checks:
 * - owner: cookie session (scope "admin") or a bearer token of that scope;
 * - cap:   an owner capability whose signature and expiry the Worker verified;
 *          ItemDO must still compare `accessVersion` with its own;
 * - link:  a link token of the right shape for this ID; ItemDO compares `secret`
 *          (constant-time) with deriveLinkSecret for the current viewTokenGen /
 *          editTokenGen.
 */
export type Grant =
  | { kind: "owner"; scope: TokenScope }
  | { kind: "cap"; role: CapabilityRole; accessVersion: number }
  | { kind: "link"; secret: string };

export type Caller = {
  grant: Grant;
  /** Recorded as updatedBy / history actor / broadcast `actor`. The Worker builds it. */
  by: Attribution;
};

/**
 * What a grant resolves to at an item (ItemDO decides; this table is the contract):
 *
 * | grant                         | role    | write |
 * |-------------------------------|---------|-------|
 * | owner, scope admin or rw      | owner   | yes   |
 * | owner, scope ro               | owner   | no    |
 * | cap r="write", v current      | owner   | yes   |
 * | cap r="read",  v current      | view    | no    |
 * | link, matches edit secret*    | edit    | yes   |
 * | link, matches view secret**   | view    | no    |
 * | cap with a stale v, or link   | -> forbidden                 |
 * |   that matches nothing        |                              |
 * | any, item deletingAt set      | -> gone                      |
 * | any, no such item             | -> not_found                 |
 *
 *  * only while linkAccess is "write".  ** while linkAccess is "read" or "write".
 *
 * Methods marked "owner" also need role "owner"; writes need write = yes, else
 * `read_only`.
 */
export type ResolvedAccess = { role: Role; write: boolean; accessVersion: number };

// ---------------------------------------------------------------------------
// ItemDO inputs and outputs

export type CreateItemInput = {
  /** Minted by the Worker with mintId(); the DO is addressed by idFromName(id). */
  id: string;
  title: string;
  /** Already validated (isValidSlug) and claimed in IndexDO (claimSlug). */
  slug: string | null;
  tags: string[];
  body?: string;
  data?: Json;
  linkAccess: LinkAccess;
  pinned: boolean;
  /** ISO 8601; null when pinned or no TTL. */
  expiresAt: string | null;
  by: Attribution;
};

/**
 * The item's current link tokens (`<id>.<secret>`, secrets from deriveLinkSecret),
 * each null unless active: view while linkAccess is "read" or "write", edit while
 * it is "write". Same values as OwnerItemMeta.viewToken / editToken.
 */
export type ShareTokens = { viewToken: string | null; editToken: string | null };

export type MetaPatch = {
  title?: string;
  /** Already validated and claimed in IndexDO. null clears it. */
  slug?: string | null;
  tags?: string[];
  /** pinned: true also clears expiresAt. */
  pinned?: boolean;
  /** ISO 8601, from a TTL. Setting it also sets pinned: false. */
  expiresAt?: string | null;
};

export type ShareInput = { linkAccess: LinkAccess; rotate?: "view" | "edit" | "both" };

export type FilesSummary = { fileCount: number; totalBytes: number; hasIndexHtml: boolean };

/** GET /api/items/:id */
export type ItemSnapshot = {
  meta: OwnerItemMeta;
  files: FileEntry[];
  textRev: number;
  dataRev: number;
  /** Present when asked for. */
  body?: string;
  /** Present when asked for. */
  data?: Json;
};

/**
 * A data write. `put: true` gives HTTP PUT semantics (D6): for op "set", an
 * `ifRev` is required when the path is the root or the current target is an
 * object; without it the result is `precondition_required`. A mismatched ifRev
 * is `conflict` on any op.
 */
export type DataWrite = { op: DataOp; ifRev?: number; put?: boolean };

export type DataWriteResult = { dataRev: number; index?: number };

/**
 * Everything the Worker calls on ItemDO. Implemented by `ItemDO` in
 * packages/server/src/item-do.ts (Lane B).
 *
 * Every method except `create` returns not_found (and writes nothing) when the
 * item has no meta row, and gone when deletingAt is set (D7).
 */
export interface ItemDORpc {
  /** Creates the schema and meta row. conflict if it already exists. Indexes the item via the outbox. */
  create(input: CreateItemInput): Promise<RpcResult<{ meta: OwnerItemMeta; tokens: ShareTokens }>>;

  /** owner. */
  getMeta(caller: Caller): Promise<RpcResult<OwnerItemMeta>>;
  /** owner. One round trip for GET /api/items/:id. */
  getItem(caller: Caller, opts: { body: boolean; data: boolean }): Promise<RpcResult<ItemSnapshot>>;
  /** owner, write. */
  patchMeta(caller: Caller, patch: MetaPatch): Promise<RpcResult<OwnerItemMeta>>;
  /** owner, write. Bumps accessVersion and fences sockets when access or tokens change. */
  share(caller: Caller, input: ShareInput): Promise<RpcResult<{ meta: OwnerItemMeta; tokens: ShareTokens }>>;
  /**
   * owner. Checks the item is live and returns the accessVersion to sign into an
   * owner capability (the Worker signs it with signCapability).
   */
  openCapability(caller: Caller, role: CapabilityRole): Promise<RpcResult<{ accessVersion: number }>>;
  /** Any grant. Resolves it (table above): the check before serving files from R2. */
  authorize(grant: Grant): Promise<RpcResult<ResolvedAccess & FilesSummary>>;
  /** Any grant. The `<root>/_meta` body. */
  getPublicMeta(caller: Caller): Promise<RpcResult<PublicItemMeta>>;
  /** owner, write. Tombstones (deletingAt, accessVersion++), closes sockets 1001; the alarm finishes. */
  delete(caller: Caller): Promise<RpcResult<{ deletingAt: string }>>;

  /** owner. */
  listHistory(caller: Caller): Promise<RpcResult<HistoryEntry[]>>;
  /** owner, write. Writes a new state (D8). */
  restore(caller: Caller, historyId: string): Promise<RpcResult<{ textRev: number; dataRev: number }>>;

  /** Any role. not_found when nothing is at the pointer. */
  getData(caller: Caller, pointer: string): Promise<RpcResult<{ value: Json; dataRev: number }>>;
  /** write. Committed and broadcast in one turn (D2). */
  writeData(caller: Caller, write: DataWrite): Promise<RpcResult<DataWriteResult>>;

  /** Any role. */
  getText(caller: Caller): Promise<RpcResult<{ text: string; textRev: number }>>;
  /** write. ifRev is required (D6); mismatch is conflict. Diffed into Y.Text. */
  putText(caller: Caller, input: { text: string; ifRev: number }): Promise<RpcResult<{ textRev: number }>>;
  /** write. Replaces exactly one occurrence of oldText, else conflict. */
  patchText(caller: Caller, input: { oldText: string; newText: string }): Promise<RpcResult<{ textRev: number }>>;

  /** Any role. */
  listFiles(caller: Caller): Promise<RpcResult<FileEntry[]>>;
  /**
   * owner, write. Pre-flight before the Worker streams bytes to R2: checks the
   * item is live and that `size` (when known) fits LIMITS.fileBytes / itemBytes.
   */
  checkFileUpload(caller: Caller, input: { path: string; size: number | null }): Promise<RpcResult<{ ok: true }>>;
  /** owner, write. Records a file the Worker has written to R2 at filesKey(id, path). */
  putFile(caller: Caller, entry: FileEntry): Promise<RpcResult<FilesSummary>>;
  /** owner, write. Removes it from the manifest; the Worker then deletes the R2 object. */
  deleteFile(caller: Caller, path: string): Promise<RpcResult<FilesSummary>>;

  /**
   * WebSocket upgrades (`_ws`, `_yjs`) and the artifact facade (`_meta`, `_data`,
   * `_text`, `_text/patch`) for both `/c`, `/s` and the `/api/items/:id/{data,text}`
   * routes, which share its semantics (§5.1). The Worker attaches an
   * ItemFetchContext (setItemFetchContext) and adds the response header policy.
   */
  fetch(request: Request): Promise<Response>;
}

// ---------------------------------------------------------------------------
// ItemDO.fetch context

/** Targets ItemDO.fetch serves. "index", "file", "bad_path" and "not_found" stay in the Worker. */
export type ItemFetchTarget = Extract<ArtifactTarget, { kind: "meta" | "data" | "text" | "text_patch" | "ws" | "yjs" }>;

export type ItemFetchContext = {
  id: string;
  caller: Caller;
  target: ItemFetchTarget;
};

/** The one internal header. The Worker MUST delete it from incoming requests before routing. */
export const ITEM_FETCH_CONTEXT_HEADER = "x-toilet-context";

/** Returns a copy of `request` carrying `ctx`. */
export function setItemFetchContext(request: Request, ctx: ItemFetchContext): Request {
  const r = new Request(request);
  r.headers.set(ITEM_FETCH_CONTEXT_HEADER, b64urlEncode(utf8(JSON.stringify(ctx))));
  return r;
}

/** Reads the context the Worker attached, or null. */
export function getItemFetchContext(request: Request): ItemFetchContext | null {
  const raw = request.headers.get(ITEM_FETCH_CONTEXT_HEADER);
  if (!raw) return null;
  const bytes = b64urlDecode(raw);
  if (!bytes) return null;
  try {
    return JSON.parse(fromUtf8(bytes)) as ItemFetchContext;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// IndexDO

export type ListQuery = {
  /** Substring match on title, slug and tags. */
  q?: string;
  tag?: string;
  linkAccess?: LinkAccess;
  pinned?: boolean;
  /** Default 50, max 200. */
  limit?: number;
  /** Opaque, from the previous page. */
  cursor?: string;
};

/** Newest updatedAt first. */
export type ListPage = { items: IndexRow[]; cursor: string | null };

/**
 * The global catalog (§3.2), a single instance: env.INDEX.idFromName("index").
 * Never on the hot path of item reads or writes. Implemented by `IndexDO` in
 * packages/server/src/index-do.ts (Lane C).
 */
export interface IndexDORpc {
  /**
   * Called from ItemDO's outbox. Applied only if `row.metaVersion` is newer than
   * the stored one and the ID is not tombstoned. Idempotent.
   */
  upsert(row: IndexRow): Promise<{ applied: boolean }>;
  /** Removes the row, frees its slug, records the tombstone. Idempotent. */
  tombstone(id: string, deletedAt: string): Promise<void>;
  isTombstoned(id: string): Promise<boolean>;

  list(query: ListQuery): Promise<ListPage>;
  /** slug -> id, or null. */
  resolveSlug(slug: string): Promise<string | null>;
  /** Reserves `slug` for `id` before create / patchMeta. conflict if another live item holds it. */
  claimSlug(slug: string, id: string): Promise<RpcResult<{ slug: string }>>;
  /** Frees a claim (e.g. create failed, or the slug changed). No-op unless held by `id`. */
  releaseSlug(slug: string, id: string): Promise<void>;

  /** Returns the plaintext token once; stores hashApiToken(token). conflict if the name is taken. */
  createToken(input: { name: string; scope: TokenScope }): Promise<RpcResult<{ token: string; record: ApiTokenRecord }>>;
  listTokens(): Promise<ApiTokenRecord[]>;
  deleteToken(id: string): Promise<RpcResult<{ deleted: true }>>;
  /** Looks up by hashApiToken(token). The Worker caches the answer for LIMITS.tokenCacheMs. */
  verifyToken(tokenHash: string): Promise<ApiTokenRecord | null>;
  /** Sets last_used_at; the Worker calls it at most once per LIMITS.tokenTouchIntervalMs per token. */
  touchToken(id: string, at: string): Promise<void>;
}

/** The IndexDO instance name. */
export const INDEX_DO_NAME = "index";
