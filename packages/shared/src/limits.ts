// Limits and tunables (PLAN §2.4, §3.1, §4). Enforced; override per deployment
// with resolveLimits(). FROZEN names: changing them needs the Lead's sign-off.

const KB = 1024;
const MB = 1024 * KB;
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export const LIMITS = {
  // §2.4
  /** Body Yjs state (snapshot + pending updates). */
  bodyBytes: 5 * MB,
  /** `data` JSON, UTF-8 encoded. */
  dataBytes: 2 * MB,
  /** Inbound WebSocket message (either protocol). */
  wsMessageBytes: 512 * KB,
  /** A single Yjs update. */
  yjsUpdateBytes: 256 * KB,
  /** A single file. */
  fileBytes: 100 * MB,
  /** All files of one item. */
  itemBytes: 500 * MB,
  /** Concurrent sockets per item. */
  peersPerItem: 64,
  /** Guest write frames per socket per second. */
  guestWritesPerSecond: 30,
  /** Login attempts per IP per minute. */
  loginAttemptsPerMinute: 5,

  // §3.1 storage
  /** SQLite chunk size for data and Yjs snapshot chunks (row cap is 2 MB). */
  chunkBytes: 1000 * KB,
  /** Compact yjs_updates past this many rows… */
  compactAfterUpdates: 200,
  /** …or past this many bytes. */
  compactAfterBytes: 1 * MB,
  /** History: at most one snapshot per this much activity. */
  historyIntervalMs: 10 * MINUTE,
  /** History: keep the most recent N entries… */
  historyKeepRecent: 20,
  /** …plus one per day for this many days. */
  historyKeepDailyDays: 7,

  // §5.3 protocol
  /** `hello` inlines data/text only under this size; otherwise null + tooLarge. */
  helloInlineBytes: 256 * KB,
  /** `text_delta` broadcasts are coalesced to at most one per this interval. */
  textDeltaThrottleMs: 250,

  // §4 auth
  /** Default owner-capability lifetime (POST /open). */
  ownerCapTtlMs: 1 * HOUR,
  /** Longest owner-capability lifetime a caller may ask for. */
  ownerCapMaxTtlMs: 30 * DAY,
  /** Session cookie lifetime. */
  sessionTtlMs: 30 * DAY,
  /** Worker-side cache of API token hashes. */
  tokenCacheMs: 60 * SECOND,
  /** `last_used_at` is written at most this often per token. */
  tokenTouchIntervalMs: 1 * HOUR,

  // PLAN-AUTH (users and teams)
  /** Worker-side cache of a resolved principal (user, teams, sessionVersion), hits only. */
  principalCacheMs: 15 * SECOND,
  /** Longest lifetime of a cap whose role came from team or org access (U3–U7). */
  memberCapMaxTtlMs: 24 * HOUR,
  /** Default lifetime of a join invite. */
  inviteTtlMs: 7 * DAY,
  /** Lifetime of a password-reset invite. */
  resetTtlMs: 24 * HOUR,
  /** Lifetime of a CLI device-flow code. */
  deviceCodeTtlMs: 10 * MINUTE,
  /** Password length bounds, in code points. */
  passwordMin: 10,
  passwordMax: 256,
  /** PBKDF2-SHA256 iterations for new password hashes (workerd's ceiling). */
  pbkdf2Iterations: 100_000,

  // Items
  /** Longest TTL accepted by parseTtl. */
  maxTtlMs: 365 * DAY,
  titleMaxLength: 200,
  tagsMax: 32,
  tagMaxLength: 64,
} as const;

export type Limits = { readonly [K in keyof typeof LIMITS]: number };

export function resolveLimits(overrides: Partial<Limits> = {}): Limits {
  return { ...LIMITS, ...overrides };
}

/** Longest IndexRow.excerpt, in UTF-16 code units (§3.2; the dashboard cards). */
export const INDEX_EXCERPT_CHARS = 600;
