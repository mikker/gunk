// Core domain types (PLAN §2). FROZEN: changing them needs the Lead's sign-off.

/** Item sharing (D5). */
export type LinkAccess = "none" | "read" | "write";

/** Who inside the org may reach an item, beyond its owner (PLAN-AUTH A2). Same literals as LinkAccess, separate name. */
export type MemberAccess = "none" | "read" | "write";

/** Who a request acts as, once authenticated, at an item. */
export type Role = "owner" | "edit" | "view";

/**
 * What `POST /api/items/:id/open` asks for (§4.2): "read" caps carry role "view",
 * "write" caps the caller's resolved role. Only the request uses it; caps carry a
 * Role (PLAN-AUTH §3.3).
 */
export type CapabilityRole = "read" | "write";

/** API token scope (§3.2). */
export type TokenScope = "admin" | "rw" | "ro";

export type Attribution = {
  /**
   * "user:<uid>" (sessions, user tokens, caps) | "token:<name>" (team service and
   * legacy tokens) | "guest:<short-hash>". "owner" and "token:bootstrap" appear
   * only in records from before PLAN-AUTH.
   */
  actor: string;
  /** Display name at write time, when the actor is a person (PLAN-AUTH §1.3). */
  name?: string;
  /** "cli" | "mcp" | "web" | whatever a client names itself. */
  harness?: string;
  thread?: string;
};

export type DocumentIcon = { kind: "phosphor" | "emoji" | "image"; value: string };

export type ItemMeta = {
  /** Signed ID: 26-char ULID + 6-char tag (see id.ts). */
  id: string;
  slug: string | null;
  title: string;
  icon?: DocumentIcon;
  tags: string[];
  /** The item this one was forked from (POST /api/items/:id/fork), if any. It may be gone or out of reach since. */
  forkedFrom?: string;

  // Access
  /** Default "none". */
  linkAccess: LinkAccess;
  /**
   * Rotation generation of the view link. Its secret is deriveLinkSecret(key, id,
   * "view", viewTokenGen); nothing secret is stored. Active when linkAccess is
   * "read" or "write". Rotating bumps it and accessVersion.
   */
  viewTokenGen: number;
  /** Rotation generation of the edit link. Active when linkAccess is "write". */
  editTokenGen: number;
  /**
   * Bumped on any change of linkAccess, a token generation, ownerId, teamId,
   * teamAccess or orgAccess, and on deletion.
   */
  accessVersion: number;

  // Ownership and org access (PLAN-AUTH §1.3)
  /** The owning user; null = owned by `teamId` (its team owners manage it). Legacy items: LEGACY_OWNER_ID. */
  ownerId: string | null;
  /** The item's team, or null for a personal item. Required when ownerId is null. */
  teamId: string | null;
  /** What members of `teamId` get. "none" when teamId is null. */
  teamAccess: MemberAccess;
  /** What every active user of the instance gets. */
  orgAccess: MemberAccess;

  // Lifecycle
  pinned: boolean;
  /** ISO 8601. */
  expiresAt: string | null;
  /** Tombstone: when set, every request gets 410. ISO 8601. */
  deletingAt: string | null;

  // Revisions (persisted, monotonic, committed with the write; D2)
  textRev: number;
  dataRev: number;
  /** Bumped whenever an indexed field changes; IndexDO ignores pushes that aren't newer. */
  metaVersion: number;

  // Files summary
  hasIndexHtml: boolean;
  fileCount: number;
  totalBytes: number;

  createdBy: Attribution;
  updatedBy: Attribution;
  /** ISO 8601. */
  createdAt: string;
  /** ISO 8601. */
  updatedAt: string;
};

/**
 * ItemMeta as the owner sees it over the API: the generations replaced by the
 * current link tokens (`<id>.<secret>`), each non-null only while active
 * (view: linkAccess "read" or "write"; edit: "write"). Guests never see these.
 */
export type OwnerItemMeta = Omit<ItemMeta, "viewTokenGen" | "editTokenGen"> & {
  viewToken: string | null;
  editToken: string | null;
};

/** The safe subset `<root>/_meta` returns to anyone holding a capability or link token. */
export type PublicItemMeta = Pick<
  ItemMeta,
  "id" | "title" | "icon" | "tags" | "linkAccess" | "textRev" | "dataRev" | "hasIndexHtml" | "fileCount" | "totalBytes" | "createdAt" | "updatedAt"
> & {
  role: Role;
  files: FileEntry[];
};

/** A row of ItemDO's `files` manifest (§3.1). Bytes live in R2 at `filesKey(id, path)`. */
export type FileEntry = {
  /** Normalized path (paths.ts). */
  path: string;
  contentType: string;
  size: number;
  /** R2 etag. */
  etag: string;
  /** ISO 8601. */
  updatedAt: string;
};

/** R2 object key for a file of an item (§2.3). */
export function filesKey(id: string, path: string): string {
  return `items/${id}/files/${path}`;
}

/** R2 prefix holding every file of an item. */
export function filesPrefix(id: string): string {
  return `items/${id}/files/`;
}

/** One entry of the history ring (§3.1, D8), as listed by the API. */
export type HistoryEntry = {
  id: string;
  /** ISO 8601. */
  createdAt: string;
  actor: string;
  /** Attribution.name of the actor, when known. */
  actorName?: string;
  textRev: number;
  dataRev: number;
  /** First ~200 chars of the body. */
  preview: string;
};

/** A row of IndexDO's `items` table, pushed by ItemDO's outbox (§3.2). */
export type IndexRow = {
  id: string;
  slug: string | null;
  title: string;
  icon?: DocumentIcon;
  /** The body's opening as Markdown, at most 600 chars; "" when the body is empty (§6.2 dashboard cards). */
  excerpt: string;
  tags: string[];
  linkAccess: LinkAccess;
  /** ItemMeta.ownerId; IndexDO reads a missing one (old outbox payload) as LEGACY_OWNER_ID. */
  ownerId: string | null;
  teamId: string | null;
  teamAccess: MemberAccess;
  orgAccess: MemberAccess;
  pinned: boolean;
  expiresAt: string | null;
  hasIndexHtml: boolean;
  fileCount: number;
  totalBytes: number;
  /** Attribution.actor of the creator. */
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  metaVersion: number;
};

/** The fields of ItemMeta that IndexRow mirrors; a change to any of them bumps metaVersion. */
export const INDEXED_FIELDS = [
  "slug",
  "title",
  "icon",
  "tags",
  "linkAccess",
  "ownerId",
  "teamId",
  "teamAccess",
  "orgAccess",
  "pinned",
  "expiresAt",
  "hasIndexHtml",
  "fileCount",
  "totalBytes",
  // `updatedAt` (and the body excerpt) are deliberately not here: body/data edits
  // must not push to the index on every keystroke. ItemDO pushes them throttled,
  // and the row carries the current updatedAt and excerpt whenever it is pushed.
] as const satisfies readonly (keyof ItemMeta)[];

/** `excerpt`: the body's opening, as ItemDO cuts it when it builds the row. */
export function toIndexRow(meta: ItemMeta, excerpt: string): IndexRow {
  return {
    id: meta.id,
    slug: meta.slug,
    title: meta.title,
    ...(meta.icon && { icon: meta.icon }),
    excerpt,
    tags: meta.tags,
    linkAccess: meta.linkAccess,
    ownerId: meta.ownerId,
    teamId: meta.teamId,
    teamAccess: meta.teamAccess,
    orgAccess: meta.orgAccess,
    pinned: meta.pinned,
    expiresAt: meta.expiresAt,
    hasIndexHtml: meta.hasIndexHtml,
    fileCount: meta.fileCount,
    totalBytes: meta.totalBytes,
    createdBy: meta.createdBy.actor,
    createdAt: meta.createdAt,
    updatedAt: meta.updatedAt,
    metaVersion: meta.metaVersion,
  };
}

/** `tokens` are the active link tokens for the meta's current generations (null when inactive). */
export function toOwnerMeta(meta: ItemMeta, tokens: { viewToken: string | null; editToken: string | null }): OwnerItemMeta {
  const { viewTokenGen: _v, editTokenGen: _e, ...rest } = meta;
  return { ...rest, viewToken: tokens.viewToken, editToken: tokens.editToken };
}

/**
 * An API token as IndexDO stores and lists it (§3.2, PLAN-AUTH §1.2). The
 * plaintext is shown once, at creation. Exactly one of userId / teamId is set.
 */
export type ApiTokenRecord = {
  id: string;
  name: string;
  scope: TokenScope;
  /** "user:<uid>" for new user tokens; "token:<name>" for team tokens and tokens from before PLAN-AUTH. */
  actor: string;
  /** The user it acts as; null for a team service token. */
  userId: string | null;
  /** The one team a service token acts in; null for a user token. */
  teamId: string | null;
  /** The uid that created it. */
  createdBy: string;
  createdAt: string;
  /** ISO 8601, or null for no expiry. */
  expiresAt: string | null;
  lastUsedAt: string | null;
};

// ---------------------------------------------------------------------------
// Users and teams (PLAN-AUTH §1)

/** Instance-wide role. Admins manage users, teams, settings, and every item (U1). */
export type UserRole = "admin" | "member";
export type UserStatus = "active" | "disabled";

/** A row of IndexDO's `users`, without the password hash or session version. */
/** The kit's named accents: `<html data-accent="…">` (packages/kit/kit.css). */
export type Accent = "blue" | "violet" | "pink" | "orange" | "amber" | "green" | "teal";

/** Light or dark, or whatever the system says. */
export type Theme = "system" | "light" | "dark";

/** How the dashboard looks to one user. Absent fields are the defaults: monochrome, the system's theme. */
export type Appearance = { accent?: Accent; theme?: Theme };

export type UserRecord = {
  /** usr_… (principal.ts); LEGACY_OWNER_ID for the seeded owner. */
  id: string;
  /** Lowercased; null for the owner before setup or a GitHub user with no public email. */
  email: string | null;
  name: string;
  role: UserRole;
  status: UserStatus;
  /** True when a password is set (the hash never leaves IndexDO). */
  hasPassword: boolean;
  /** Linked external identities, e.g. [{ provider: "github", login: "octocat" }]. */
  identities: { provider: string; login: string | null }[];
  /** ISO 8601. */
  createdAt: string;
  /** ISO 8601. */
  lastLoginAt: string | null;
  /** The dashboard's look for this user, when they chose one. */
  appearance?: Appearance;
};

export type TeamRecord = {
  /** team_… (principal.ts). */
  id: string;
  /** Unique, isValidSlug; used in URLs and the CLI. */
  slug: string;
  name: string;
  /** ISO 8601. */
  createdAt: string;
  /** Soft delete; IDs and slugs are never reused. ISO 8601. */
  archivedAt: string | null;
};

export type TeamMember = {
  teamId: string;
  userId: string;
  /** rpc.ts TeamRole. */
  role: "owner" | "member";
  /** ISO 8601. */
  addedAt: string;
  /** Joined from users, for display. */
  name: string;
  email: string | null;
};

/** An invite as listed (never the secret; only its hash is stored). */
export type InviteRecord = {
  /** inv_… (principal.ts). */
  id: string;
  /** "join" creates a user; "reset" sets an existing user's password. */
  kind: "join" | "reset";
  /** join: optional lock on the email that may redeem it; reset: null. */
  email: string | null;
  /** reset: the user whose password it sets; join: null. */
  userId: string | null;
  /** join: the role the new user gets. */
  role: UserRole;
  /** join: optional team to add them to, with teamRole. */
  teamId: string | null;
  teamRole: "owner" | "member" | null;
  /** uid of the creator. */
  createdBy: string;
  /** ISO 8601. */
  createdAt: string;
  /** ISO 8601. */
  expiresAt: string;
  usedAt: string | null;
  usedBy: string | null;
};
