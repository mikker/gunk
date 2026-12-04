// Core domain types (PLAN §2). FROZEN: changing them needs the Lead's sign-off.

/** Item sharing (D5). */
export type LinkAccess = "none" | "read" | "write";

/** Who a request acts as, once authenticated, at an item. */
export type Role = "owner" | "edit" | "view";

/** Role carried in an owner capability `/c/<cap>/…` (§4.2). read → "view", write → "owner". */
export type CapabilityRole = "read" | "write";

/** API token scope (§3.2). */
export type TokenScope = "admin" | "rw" | "ro";

export type Attribution = {
  /** "owner" | "token:<name>" | "guest:<short-hash>" */
  actor: string;
  /** "cli" | "mcp" | "web" | "superego" | ... */
  harness?: string;
  thread?: string;
};

export type ItemMeta = {
  /** Signed ID: 26-char ULID + 6-char tag (see id.ts). */
  id: string;
  slug: string | null;
  title: string;
  tags: string[];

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
  /** Bumped on any linkAccess or token change, and on deletion. */
  accessVersion: number;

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
  "id" | "title" | "tags" | "linkAccess" | "textRev" | "dataRev" | "hasIndexHtml" | "fileCount" | "totalBytes" | "createdAt" | "updatedAt"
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
  /** The body's opening as Markdown, at most 600 chars; "" when the body is empty (§6.2 dashboard cards). */
  excerpt: string;
  tags: string[];
  linkAccess: LinkAccess;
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
  "tags",
  "linkAccess",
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
    excerpt,
    tags: meta.tags,
    linkAccess: meta.linkAccess,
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

/** An API token as IndexDO stores and lists it (§3.2). The plaintext is shown once, at creation. */
export type ApiTokenRecord = {
  id: string;
  name: string;
  scope: TokenScope;
  /** "token:<name>" */
  actor: string;
  createdAt: string;
  lastUsedAt: string | null;
};
