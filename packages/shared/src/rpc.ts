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

import type { CommentChange, CommentThread, NewComment } from "./comments";
import type { UserRule } from "./access";
import type { ErrorCode } from "./errors";
import type { DataOp, Json } from "./json";
import type { ArtifactTarget } from "./routes";
import type {
  Appearance,
  ApiTokenRecord,
  Attribution,
  CapabilityRole,
  DocumentIcon,
  FileEntry,
  HistoryEntry,
  IndexRow,
  InviteRecord,
  LinkAccess,
  MemberAccess,
  OwnerItemMeta,
  PublicItemMeta,
  Role,
  TeamMember,
  TeamRecord,
  TokenScope,
  UserRecord,
  UserRole,
  UserStatus,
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

/** Role inside a team (PLAN-AUTH §2.1). */
export type TeamRole = "owner" | "member";

/**
 * Who an authenticated `/api` or `/mcp` request acts as (PLAN-AUTH §2.1). The
 * Worker builds it from the session, a bearer token or BOOTSTRAP_TOKEN, with
 * the user and teams from IndexDO.principal (cached LIMITS.principalCacheMs).
 */
export type Principal = {
  /** null for a team service token. */
  uid: string | null;
  name: string;
  admin: boolean;
  /** Team memberships: teamId -> role. A team token has exactly { [its team]: "member" }. */
  teams: Record<string, TeamRole>;
  /** Session: "admin" if admin else "rw"; token: its scope, "admin" capped to "rw" for non-admins. */
  scope: TokenScope;
  via: "session" | "bootstrap" | "token" | "legacy_password";
  tokenId?: string;
};

/** What IndexDO.list filters by; the Worker builds it from the Principal, never from the client. */
export type Viewer = { uid: string | null; admin: boolean; teams: Record<string, TeamRole> };

/**
 * How the caller reached this item, after the Worker's checks:
 * - user: an org principal (session, API token, bootstrap token, or the legacy
 *         owner password); ItemDO applies the access matrix (PLAN-AUTH §3.2)
 *         to its ItemMeta. `uid` null = a team service token;
 * - cap:  an owner capability whose signature and expiry the Worker verified;
 *         ItemDO must still compare `accessVersion` with its own. `role` is
 *         the role resolved at mint time; legacy caps read as LEGACY_OWNER_ID.
 *         `expiresAt` is the cap's expiry (ms since the epoch): sockets opened
 *         with it close then;
 * - link: a link token of the right shape for this ID; ItemDO compares `secret`
 *         (constant-time) with deriveLinkSecret for the current viewTokenGen /
 *         editTokenGen.
 */
export type Grant =
  | {
      kind: "user";
      uid: string | null;
      admin: boolean;
      teams: Record<string, TeamRole>;
      scope: TokenScope;
    }
  | { kind: "cap"; uid: string; role: Role; accessVersion: number; expiresAt: number }
  | { kind: "link"; secret: string };

export type Caller = {
  grant: Grant;
  /** Recorded as updatedBy / history actor / broadcast `actor`. The Worker builds it. */
  by: Attribution;
};

/**
 * What a grant resolves to at an item (ItemDO decides; this table is the contract):
 *
 * | grant                                  | role             | write          | member |
 * |----------------------------------------|------------------|----------------|--------|
 * | user (PLAN-AUTH §3.2, U1–U7)           | highest match    | role ≠ view    | yes    |
 * |                                        |                  | and scope ≠ ro |        |
 * | user, no rule matches                  | -> not_found                               |
 * | cap, v current                         | cap's role       | role ≠ view    | no     |
 * | link, matches edit secret*             | edit             | yes            | no     |
 * | link, matches view secret**            | view             | no             | no     |
 * | cap with a stale v, or link            | -> forbidden                               |
 * |   that matches nothing                 |                                            |
 * | any, item deletingAt set               | -> gone                                    |
 * | any, no such item                      | -> not_found                               |
 *
 *  * only while linkAccess is "write".  ** while linkAccess is "read" or "write".
 *
 * What each ItemDO method needs (PLAN-AUTH §3.2); short of it: `read_only` when
 * the role is enough but write is not, else `forbidden`:
 *
 * | method                                                     | needs            |
 * |------------------------------------------------------------|------------------|
 * | getMeta, getItem, listHistory, listFiles, getData, getText,| any role         |
 * |   getPublicMeta, authorize                                 |                  |
 * | writeData, putText, patchText, facade and socket writes    | write            |
 * | patchMeta, checkFileUpload, putFile, deleteFile, restore   | member and write |
 * | share, delete                                              | owner and write  |
 * | listComments                                               | any role         |
 * | addComment, updateComment (resolving another's: write)     | member, not ro   |
 * | openCapability("read") / ("write")                         | any role / write |
 */
export type ResolvedAccess = {
  /** "owner" means "manages this item" (U1–U3, or an owner-role cap). */
  role: Role;
  write: boolean;
  /** An authenticated org user (not a link guest, not a cap): may touch files, title, tags, TTL, restore. */
  member: boolean;
  accessVersion: number;
};

// ---------------------------------------------------------------------------
// ItemDO inputs and outputs

export type CreateItemInput = {
  /** Minted by the Worker with mintId(); the DO is addressed by idFromName(id). */
  id: string;
  title: string;
  /** Already validated (isValidSlug) and claimed in IndexDO (claimSlug). */
  slug: string | null;
  tags: string[];
  icon?: DocumentIcon;
  body?: string;
  data?: Json;
  /**
   * The manifest of files already in R2 under this item's prefix (a fork copies
   * them before the item exists). ItemDO checks them against the file limits.
   */
  files?: FileEntry[];
  /** The item this is a fork of. */
  forkedFrom?: string;
  linkAccess: LinkAccess;
  /**
   * Ownership and org access (PLAN-AUTH §1.3), resolved by the Worker (defaults,
   * team tokens, settings.defaultOrgAccess). Invariants: ownerId null ⇒ teamId
   * set; teamId null ⇒ teamAccess "none". ItemDO rejects others as bad_request.
   */
  ownerId: string | null;
  teamId: string | null;
  teamAccess: MemberAccess;
  orgAccess: MemberAccess;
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
  icon?: DocumentIcon | null;
  title?: string;
  /** Already validated and claimed in IndexDO. null clears it. */
  slug?: string | null;
  tags?: string[];
  /** pinned: true also clears expiresAt. */
  pinned?: boolean;
  /** ISO 8601, from a TTL. Setting it also sets pinned: false. */
  expiresAt?: string | null;
};

/**
 * One sharing change, one accessVersion bump (PLAN-AUTH §4.1). Absent fields
 * keep their value. `ownerId: null` hands the item to its team; the Worker has
 * already checked that user and team IDs exist and that the caller may move
 * the item there. The same invariants as CreateItemInput hold afterwards.
 */
export type ShareInput = {
  linkAccess?: LinkAccess;
  rotate?: "view" | "edit" | "both";
  ownerId?: string | null;
  teamId?: string | null;
  teamAccess?: MemberAccess;
  orgAccess?: MemberAccess;
};

/** What ItemDO.openCapability returns for the Worker to sign. */
export type OpenedCapability = { accessVersion: number; role: Role; rule: UserRule };

export type FilesSummary = { fileCount: number; totalBytes: number; hasIndexHtml: boolean };

/** GET /api/items/:id */
export type ItemSnapshot = {
  meta: OwnerItemMeta;
  /** What the caller may do here, so clients know what to show. */
  access: ResolvedAccess;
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

  /**
   * Any role. viewToken / editToken are non-null only for role owner with write
   * (PLAN-AUTH §3.2).
   */
  getMeta(caller: Caller): Promise<RpcResult<OwnerItemMeta>>;
  /** Any role. One round trip for GET /api/items/:id. */
  getItem(caller: Caller, opts: { body: boolean; data: boolean }): Promise<RpcResult<ItemSnapshot>>;
  /** member, write. */
  patchMeta(caller: Caller, patch: MetaPatch): Promise<RpcResult<OwnerItemMeta>>;
  /** owner, write. Bumps accessVersion and fences sockets when any access field or token changes. */
  share(caller: Caller, input: ShareInput): Promise<RpcResult<{ meta: OwnerItemMeta; tokens: ShareTokens }>>;
  /**
   * "read": any role; "write": write. Checks the item is live and returns what
   * the Worker signs into an owner capability (signCapability): the
   * accessVersion, and the caller's resolved role, lowered to "view" for
   * "read". `rule` is the matrix rule that gave the role (userAccess), so the
   * Worker can cap the TTL with capMaxTtlMs(rule) without another round trip:
   * ownerCapMaxTtlMs for "admin" and "owner", memberCapMaxTtlMs otherwise.
   * A team service token (uid null) gets forbidden.
   */
  openCapability(caller: Caller, role: CapabilityRole): Promise<RpcResult<OpenedCapability>>;
  /** Any grant. Resolves it (table above): the check before serving files from R2. */
  authorize(grant: Grant): Promise<RpcResult<ResolvedAccess & FilesSummary>>;
  /** Any grant. The `<root>/_meta` body. */
  getPublicMeta(caller: Caller): Promise<RpcResult<PublicItemMeta>>;
  /** owner, write. Tombstones (deletingAt, accessVersion++), closes sockets 4004; the alarm finishes. */
  delete(caller: Caller): Promise<RpcResult<{ deletingAt: string }>>;

  /** Any role. */
  listHistory(caller: Caller): Promise<RpcResult<HistoryEntry[]>>;
  /** member, write. Writes a new state (D8). */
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
   * member, write. Pre-flight before the Worker streams bytes to R2: checks the
   * item is live and that `size` (when known) fits LIMITS.fileBytes / itemBytes. With `ifMatch`, also
   * that the manifest has the file at that R2 etag (null: that it has no such file), else conflict.
   */
  checkFileUpload(caller: Caller, input: { path: string; size: number | null; ifMatch?: string | null }): Promise<RpcResult<{ ok: true }>>;
  /** member, write. Records a file the Worker has written to R2 at filesKey(id, path). */
  putFile(caller: Caller, entry: FileEntry): Promise<RpcResult<FilesSummary>>;
  /**
   * member, write. Removes it from the manifest; the Worker then deletes the R2 object. With
   * `ifMatch`, only while the manifest has it at that R2 etag, else conflict.
   */
  deleteFile(caller: Caller, path: string, opts?: { ifMatch?: string }): Promise<RpcResult<FilesSummary>>;

  /** Any role. Every thread, resolved ones included, oldest first, each with its range now. */
  listComments(caller: Caller): Promise<RpcResult<CommentThread[]>>;
  /**
   * member, not a read-only token (any role). Opens a thread; broadcast to
   * `comments` subscribers in the same turn (D2). A retry with the same `id`
   * by the same actor returns the thread; another actor's is conflict, as is
   * a `quote` not in the body.
   */
  addComment(caller: Caller, input: NewComment): Promise<RpcResult<CommentThread>>;
  /**
   * member, not a read-only token. reply: any role; resolve: the thread's
   * author, or write; edit: the comment's author. Broadcast like addComment.
   */
  updateComment(caller: Caller, thread: string, change: CommentChange): Promise<RpcResult<CommentThread>>;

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
export const ITEM_FETCH_CONTEXT_HEADER = "x-gunk-context";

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
  hasIndexHtml?: boolean;
  /**
   * Which slice (PLAN-AUTH §3.5): "visible" (default) is everything the viewer
   * can open except by admin override; "mine" what they own; "team" items of
   * their teams; "org" items with orgAccess; "all" (admins only) every item.
   */
  scope?: "visible" | "mine" | "team" | "org" | "all";
  /** Team ID or slug: only that team's items, still within the viewer's visibility. */
  team?: string;
  /** Default 50, max 200. */
  limit?: number;
  /** Opaque, from the previous page. */
  cursor?: string;
};

/** A listed row, with display fields joined in the same IndexDO turn. */
export type ListRow = IndexRow & {
  /** The owner's display name; null for team-owned items (or an unknown user). */
  ownerName: string | null;
  /** The team's slug, when teamId is set. */
  teamSlug: string | null;
};

/** Newest updatedAt first. */
export type ListPage = { items: ListRow[]; cursor: string | null };

/** IndexDO.principal: what the Worker caches per isolate to build a Principal. */
export type PrincipalRecord = {
  user: UserRecord;
  teams: Record<string, TeamRole>;
  sessionVersion: number;
};

/** A linked external identity (PLAN-AUTH §1.2 `identities`). */
export type IdentityRecord = {
  /** "github" (later "oidc:<issuer>"). */
  provider: string;
  /** The provider's stable user ID, as text. */
  subject: string;
  userId: string;
  login: string | null;
  email: string | null;
  createdAt: string;
};

/** Org-wide settings (PLAN-AUTH §1.2 `settings`). */
export type OrgSettings = {
  /** "" = the UI falls back to the host name. */
  orgName: string;
  /** "invite": only invites (and verified-email matches) get in; "allowlist": also JIT-provision allowed GitHub orgs / email domains. */
  signup: "invite" | "allowlist";
  allowedGithubOrgs: string[];
  allowedEmailDomains: string[];
  /** orgAccess of new items when the request doesn't say. */
  defaultOrgAccess: "none" | "read";
  /** Whether members (not just admins) may create teams. Default false. */
  membersCreateTeams: boolean;
};

export type CreateUserInput = {
  /** Normalized (normalizeEmail); null allowed. */
  email: string | null;
  name: string;
  role: UserRole;
  /** hashPassword output, computed in the Worker; null = no password. */
  passwordHash: string | null;
};

export type UserPatch = {
  name?: string;
  email?: string | null;
  role?: UserRole;
  status?: UserStatus;
  /** Bumps session_version (log out everywhere). Role and status changes bump it too. */
  revokeSessions?: boolean;
  /** ISO 8601: a successful login. */
  lastLoginAt?: string;
  /** Replaces the user's appearance; null (or {}) goes back to the defaults. */
  appearance?: Appearance | null;
};

export type CreateInviteInput = {
  /** mintInvite().id; the Worker keeps the secret and shows it once. */
  id: string;
  /** hashInviteSecret(secret). */
  secretHash: string;
  kind: "join" | "reset";
  email: string | null;
  /** reset: the user. */
  userId: string | null;
  role: UserRole;
  teamId: string | null;
  teamRole: TeamRole | null;
  createdBy: string;
  /** ISO 8601. */
  expiresAt: string;
};

/**
 * Redeeming an invite, in one IndexDO turn (PLAN-AUTH §2.4). join: creates the
 * user (`user`), adds the team membership, links `identity` if given. reset:
 * sets `passwordHash` on the invite's user and bumps session_version.
 */
export type RedeemInviteInput = {
  id: string;
  secretHash: string;
  /** join only. */
  user?: CreateUserInput;
  /** reset only (join puts it in `user`). */
  passwordHash?: string;
  /** join via GitHub: the identity to link to the new user. */
  identity?: Omit<IdentityRecord, "userId" | "createdAt">;
  /** ISO 8601. */
  now: string;
};

export type CreateDeviceInput = {
  /** hashDeviceCode(deviceCode). */
  deviceHash: string;
  /** mintUserCode(). */
  userCode: string;
  clientName: string;
  /** The scope the CLI asked for; approval gives admin only to admins. Default "rw". */
  scope: TokenScope;
  /** The requesting IP, shown on the approval page. */
  ip: string | null;
  /** ISO 8601. */
  expiresAt: string;
};

export type DevicePeek = {
  userCode: string;
  clientName: string;
  scope: TokenScope;
  ip: string | null;
  status: "pending" | "approved" | "denied" | "done";
  expiresAt: string;
};

/** POST /api/auth/device/token outcomes. `done` returns the plaintext once, then wipes it. */
export type DevicePoll =
  | { status: "pending" | "slow_down" | "denied" | "expired" }
  | { status: "done"; token: string; user: UserRecord };

export type CreateTokenInput = {
  name: string;
  scope: TokenScope;
  /** A user token. Exactly one of userId / teamId. */
  userId: string | null;
  /** A team service token, acting in this team. */
  teamId: string | null;
  /** uid of the creator. */
  createdBy: string;
  /** ISO 8601 (the Worker parses the TTL); null or absent = no expiry. */
  expiresAt?: string | null;
};

/** Which tokens listTokens returns. */
export type TokenFilter =
  | { all: true }
  /** Tokens of this user, plus service tokens of these teams. */
  | { userId: string | null; teamIds?: string[] };

export type LinkedItem = Pick<IndexRow, "id" | "title" | "icon" | "excerpt" | "hasIndexHtml" | "fileCount" | "updatedAt">;
export type ItemLinks = {
  outgoing: LinkedItem[];
  backlinks: LinkedItem[];
  /** Opaque; present only when more candidates exist, even if this page was filtered empty. */
  outgoingCursor?: string;
  backlinksCursor?: string;
};

/** Internal exclusive ID bounds. null skips that direction. */
export type LinkBounds = { outgoing: string | null; backlinks: string | null; limit: number };

/**
 * The global catalog (§3.2), a single instance: env.INDEX.idFromName("index").
 * Never on the hot path of item reads or writes. Also the store of users,
 * teams, invites, device codes and settings (PLAN-AUTH §1.2). It enforces the
 * data rules (last active admin, last team owner, unique emails and slugs);
 * the Worker decides who may call what. Implemented by `IndexDO` in
 * packages/server/src/index-do.ts.
 */
export interface IndexDORpc {
  /** Catalog-visible candidates; the Worker rechecks live access before disclosure. */
  links(id: string, viewer: Viewer, after: string | LinkBounds): Promise<ItemLinks>;
  /**
   * Called from ItemDO's outbox. Applied only if `row.metaVersion` is newer than
   * the stored one and the ID is not tombstoned. Idempotent. Missing access
   * fields (an old outbox payload) read as the legacy values.
   */
  upsert(row: IndexRow, targets?: string[]): Promise<{ applied: boolean }>;
  /** Removes the row, frees its slug, records the tombstone. Idempotent. */
  tombstone(id: string, deletedAt: string): Promise<void>;
  isTombstoned(id: string): Promise<boolean>;

  /** Filtered to what `viewer` may see (PLAN-AUTH §3.5). */
  list(query: ListQuery, viewer: Viewer): Promise<ListPage>;
  /** slug -> id, or null. */
  resolveSlug(slug: string): Promise<string | null>;
  /** Reserves `slug` for `id` before create / patchMeta. conflict if another live item holds it. */
  claimSlug(slug: string, id: string): Promise<RpcResult<{ slug: string }>>;
  /** Frees a claim (e.g. create failed, or the slug changed). No-op unless held by `id`. */
  releaseSlug(slug: string, id: string): Promise<void>;

  /**
   * Returns the plaintext token once; stores hashApiToken(token). conflict if
   * the owner (user or team) already has a token of that name. New user tokens
   * get actor "user:<uid>", team tokens "token:<name>".
   */
  createToken(input: CreateTokenInput): Promise<RpcResult<{ token: string; record: ApiTokenRecord }>>;
  listTokens(filter: TokenFilter): Promise<ApiTokenRecord[]>;
  deleteToken(id: string): Promise<RpcResult<{ deleted: true }>>;
  /** Looks up by hashApiToken(token); null when unknown or expired. The Worker caches the answer for LIMITS.tokenCacheMs. */
  verifyToken(tokenHash: string): Promise<ApiTokenRecord | null>;
  /** Sets last_used_at; the Worker calls it at most once per LIMITS.tokenTouchIntervalMs per token. */
  touchToken(id: string, at: string): Promise<void>;

  // Users (PLAN-AUTH §2)
  /** The user, their teams and session version; null when unknown or disabled. */
  principal(uid: string): Promise<PrincipalRecord | null>;
  /** For password login: null when no user has this (normalized) email. */
  loginLookup(email: string): Promise<{ uid: string; passwordHash: string | null; status: UserStatus } | null>;
  /** Sets (or with null clears) the password hash and bumps session_version. */
  setPassword(uid: string, passwordHash: string | null): Promise<RpcResult<{ sessionVersion: number }>>;
  /** conflict if the email is taken. */
  createUser(input: CreateUserInput): Promise<RpcResult<UserRecord>>;
  /** conflict if the email is taken, or it would leave no active admin. */
  updateUser(uid: string, patch: UserPatch): Promise<RpcResult<UserRecord>>;
  listUsers(): Promise<UserRecord[]>;
  /** The identity, or null. */
  findIdentity(provider: string, subject: string): Promise<IdentityRecord | null>;
  /** conflict if the identity is linked to another user. Idempotent for the same user. */
  linkIdentity(input: Omit<IdentityRecord, "createdAt">): Promise<RpcResult<IdentityRecord>>;
  /** conflict if it is the user's only way in (no password, no other identity). */
  unlinkIdentity(uid: string, provider: string): Promise<RpcResult<{ unlinked: true }>>;

  // Invites
  createInvite(input: CreateInviteInput): Promise<RpcResult<InviteRecord>>;
  /** not_found for an unknown id or wrong secret; gone when used, revoked or expired. */
  peekInvite(id: string, secretHash: string): Promise<RpcResult<{ invite: InviteRecord; teamName: string | null }>>;
  /** As peekInvite, plus conflict when the email is taken or doesn't match the invite's lock. */
  redeemInvite(input: RedeemInviteInput): Promise<RpcResult<{ user: UserRecord; sessionVersion: number }>>;
  /** Unused, unexpired invites; only those for `teamId` when given. */
  listInvites(filter: { teamId?: string }): Promise<InviteRecord[]>;
  revokeInvite(id: string): Promise<RpcResult<{ revoked: true }>>;

  // Teams
  /** The creator becomes its owner. conflict if the slug is taken (archived teams keep theirs). */
  createTeam(input: { slug: string; name: string; ownerId: string }): Promise<RpcResult<TeamRecord>>;
  updateTeam(teamId: string, patch: { name?: string; slug?: string; archived?: boolean }): Promise<RpcResult<TeamRecord>>;
  listTeams(opts: { archived?: boolean }): Promise<TeamRecord[]>;
  /** By ID or slug. */
  getTeam(idOrSlug: string): Promise<RpcResult<{ team: TeamRecord; members: TeamMember[] }>>;
  /** Adds or changes a membership. conflict if it would leave the team without an owner. */
  setMember(teamId: string, uid: string, role: TeamRole): Promise<RpcResult<TeamMember>>;
  /** conflict if it removes the last owner. */
  removeMember(teamId: string, uid: string): Promise<RpcResult<{ removed: true }>>;

  // CLI device flow (PLAN-AUTH §2.6)
  createDevice(input: CreateDeviceInput): Promise<RpcResult<{ expiresAt: string }>>;
  /** For the approval page. not_found / gone (expired). */
  peekDevice(userCode: string): Promise<RpcResult<DevicePeek>>;
  /**
   * Approve mints a user token for `uid` (scope as asked, admin only if `admin`)
   * named after the client, and holds its plaintext until the first poll.
   */
  approveDevice(
    userCode: string,
    decision: { approve: false } | { approve: true; uid: string; admin: boolean },
  ): Promise<RpcResult<DevicePeek>>;
  pollDevice(deviceHash: string): Promise<RpcResult<DevicePoll>>;

  // Settings
  getSettings(): Promise<OrgSettings>;
  patchSettings(patch: Partial<OrgSettings>): Promise<RpcResult<OrgSettings>>;

  // The agent's keys (PLAN-AGENT §1). Encrypted at rest with AES-GCM under AGENT_KEY_SECRET; only
  // agentKey() returns a key in plaintext, to AgentDO, never to a client.
  /**
   * The key `uid`'s agent runs with, read on every model request: the user's own, else the org's
   * (while agentSettings.orgKeyForAll), else null. null too when the agent is off, or the user is
   * unknown or disabled. AgentDO turns null into `agent_no_key`.
   */
  agentKey(uid: string): Promise<AgentKey | null>;
  /** What a client may see of one key. */
  agentKeyInfo(owner: AgentKeyOwner): Promise<AgentKeyInfo>;
  /** Sets (replaces) a key. bad_request for an empty key or a base URL that isn't http(s). */
  setAgentKey(owner: AgentKeyOwner, input: AgentKeyInput): Promise<RpcResult<AgentKeyInfo>>;
  /** Removes a key. Idempotent. */
  deleteAgentKey(owner: AgentKeyOwner): Promise<RpcResult<AgentKeyInfo>>;
  getAgentSettings(): Promise<AgentSettings>;
  patchAgentSettings(patch: AgentSettingsPatch): Promise<RpcResult<AgentSettings>>;
}

/** The IndexDO instance name. */
export const INDEX_DO_NAME = "index";

// ---------------------------------------------------------------------------
// The built-in agent (PLAN-AGENT)

/** A model key in plaintext. Only inside the server: IndexDO hands it to AgentDO for one model request. */
export type AgentKey = {
  /** Whose key it is. */
  source: "user" | "org";
  /** G7: Anthropic first; OpenAI-compatible endpoints later, on the same store. */
  provider: "anthropic";
  apiKey: string;
  /** Another endpoint speaking the provider's API (a proxy); null = the provider's own. */
  baseUrl: string | null;
  /** A model ID; null = the agent's default. */
  model: string | null;
};

/** Whose key: a user's own, or the organization's (admin). */
export type AgentKeyOwner = { kind: "user"; uid: string } | { kind: "org" };

/** What clients see of a stored key: never the key, only its last four characters. */
export type AgentKeyInfo = {
  set: boolean;
  last4: string | null;
  baseUrl: string | null;
  model: string | null;
  /** ISO 8601; null when not set. */
  updatedAt: string | null;
};

/** PUT /api/agent/key, PUT /api/settings/agent. */
export type AgentKeyInput = { apiKey: string; baseUrl?: string | null; model?: string | null };

/** Org-wide agent settings (admin; PLAN-AGENT §1), beside OrgSettings in IndexDO's settings. */
export type AgentSettings = {
  /** false turns the agent off for everyone, keys or not. Default true. */
  enabled: boolean;
  /** Whether users without a key of their own run on the org key. Default true. */
  orgKeyForAll: boolean;
  orgKey: AgentKeyInfo;
};

export type AgentSettingsPatch = { enabled?: boolean; orgKeyForAll?: boolean };

/** POST /api/agent/items/:item/prompt, after the Worker's checks (a person, write scope, a verified item ID). */
export type AgentPromptInput = {
  uid: string;
  /** A verified item ID: the conversation is this item's (G2), and the tools touch only it (G4). */
  itemId: string;
  /**
   * The scope the prompt came with. Stored with this submission: the tools of a run act with the
   * lowest scope of the prompts it answers, "admin" capped to "rw" (G3).
   */
  scope: TokenScope;
  content: string;
  /** Safe retries: a repeated requestId finds the same submission. */
  requestId?: string;
};

export type AgentPromptResult = { conversationId: number; submissionId: number };

/** One transcript entry, flattened from pi-durable's. `content` is pi-ai's message content, as stored. */
export type AgentEntry = {
  id: number;
  /** "pi.user", "pi.assistant", "pi.tool-result", "pi.system", "pi.reset", "pi.compaction", or ours ("gunk.*"). */
  kind: string;
  role?: "user" | "assistant" | "toolResult" | "system";
  content?: Json;
  /** toolResult: the tool and its call. */
  toolName?: string;
  toolCallId?: string;
  /** toolResult: the call failed (refused, invalid, an ItemDO error). */
  isError?: boolean;
  /** toolResult: what the tool reported for the UI (an edit's revisions, for the drawer's diff and Undo). */
  details?: Json;
  /** assistant: the model request failed with this message. */
  error?: string;
  /** ms since the epoch. */
  timestamp?: number;
};

export type AgentTranscript = {
  itemId: string;
  /** A run is going. */
  busy: boolean;
  /** Oldest first. */
  entries: AgentEntry[];
  /** Pass as `before` for the page before this one; null at the start of the conversation. */
  before: number | null;
  /** Why the newest run ended without an answer, until the next run starts (`agent_no_key`, `model_error`, …). */
  runFailure: { reason: string; detail?: string } | null;
};

/** POST /api/agent/signal: an answer for a parked tool call (PLAN-AGENT §4). */
export type AgentSignalInput = {
  uid: string;
  itemId: string;
  /** The parked call's task, from the transcript. */
  taskId: number;
  /** The signal kind and key the call sleeps on. */
  signal: string;
  key: string;
  value: Json;
};

export type AgentSignalResult = { status: "delivered" | "duplicate" | "invalid" | "closed" | "not_found" };

/**
 * Everything the Worker calls on AgentDO: one per user, env.AGENTS.idFromName(uid) (G1). The
 * Worker authenticates, resolves the item, checks scope, and passes `uid`; AgentDO checks it is
 * its own user and the item access itself, with a Grant rebuilt from IndexDO (G3).
 * Implemented by `AgentDO` in packages/server/src/agent-do.ts.
 */
export interface AgentDORpc {
  /**
   * Any role on the item (tools need write to edit). Admits the prompt into the item's
   * conversation and returns; the run goes on in the object. Errors: not_found / gone for the
   * item, forbidden with details.reason "agent_no_key" when no key resolves.
   */
  prompt(input: AgentPromptInput): Promise<RpcResult<AgentPromptResult>>;
  /** Any role on the item. The newest `limit` entries (default 100), or those before `before`. */
  transcript(uid: string, itemId: string, page?: { limit?: number; before?: number }): Promise<RpcResult<AgentTranscript>>;
  /** Stops the item's run and withdraws its queued prompts. No conversation yet: nothing to do. */
  abort(uid: string, itemId: string): Promise<RpcResult<{ withdrawn: number }>>;
  /** Delivers a parked call's answer (§4). */
  signal(input: AgentSignalInput): Promise<RpcResult<AgentSignalResult>>;
  /**
   * GET /api/agent/ws: the WebSocket upgrade, which the Worker hands over with an
   * AgentFetchContext attached (setAgentFetchContext). The socket watches conversations (§2).
   */
  fetch(request: Request): Promise<Response>;
}

/** Who a request handed to AgentDO.fetch acts for, after the Worker's checks. */
export type AgentFetchContext = { uid: string; scope: TokenScope };

/** Internal, like ITEM_FETCH_CONTEXT_HEADER: under INTERNAL_HEADER_PREFIX, which the Worker strips from incoming requests. */
export const AGENT_FETCH_CONTEXT_HEADER = "x-gunk-agent-context";

/** Returns a copy of `request` carrying `ctx`. */
export function setAgentFetchContext(request: Request, ctx: AgentFetchContext): Request {
  const r = new Request(request);
  r.headers.set(AGENT_FETCH_CONTEXT_HEADER, b64urlEncode(utf8(JSON.stringify(ctx))));
  return r;
}

/** Reads the context the Worker attached, or null. */
export function getAgentFetchContext(request: Request): AgentFetchContext | null {
  const raw = request.headers.get(AGENT_FETCH_CONTEXT_HEADER);
  const bytes = raw ? b64urlDecode(raw) : null;
  if (!bytes) return null;
  try {
    return JSON.parse(fromUtf8(bytes)) as AgentFetchContext;
  } catch {
    return null;
  }
}
