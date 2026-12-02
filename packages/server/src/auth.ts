// Authentication (PLAN §4.1, §4.2): bearer API tokens, the owner session
// cookie, same-origin checks for cookie-authenticated /api, login rate limiting,
// and guest attribution for link-token visitors.
//
// Capabilities and link tokens are checked in artifact.ts with the helpers in
// @toilet/shared; item-local access (accessVersion, link-token secrets) is
// ItemDO's job.

import {
  API_TOKEN_PREFIX,
  type ApiTokenRecord,
  type Attribution,
  importSigningKey,
  type IndexDORpc,
  isApiTokenShape,
  hashApiToken,
  LIMITS,
  parseBearer,
  readCookie,
  SESSION_COOKIE,
  sha256,
  sha256b64url,
  type SigningKey,
  timingSafeEqual,
  type TokenScope,
  verifySession,
} from "@toilet/shared";

// ---------------------------------------------------------------------------
// Signing key

const keys = new Map<string, Promise<SigningKey>>();

/** The imported SIGNING_KEY, cached per isolate. */
export function signingKey(secret: string): Promise<SigningKey> {
  let k = keys.get(secret);
  if (!k) {
    k = importSigningKey(secret);
    keys.set(secret, k);
  }
  return k;
}

// ---------------------------------------------------------------------------
// Principals

/** Who an /api request acts as. */
export type Principal = {
  scope: TokenScope;
  by: Attribution;
  via: "session" | "bootstrap" | "token";
  /** The API token record ID, for via "token". */
  tokenId?: string;
};

/** Actor of the BOOTSTRAP_TOKEN. Token names can't take it (IndexDO reserves "bootstrap"). */
export const BOOTSTRAP_ACTOR = "token:bootstrap";

/**
 * Optional attribution headers a client may send. Not `x-toilet-*`: that prefix
 * is internal and stripped (http.ts).
 */
export const HARNESS_HEADER = "Toilet-Harness";
export const THREAD_HEADER = "Toilet-Thread";

/** Builds an Attribution, taking `harness`/`thread` from the request when well-formed. */
export function attribution(actor: string, request: Request, defaultHarness?: string): Attribution {
  const by: Attribution = { actor };
  const harness = cleanLabel(request.headers.get(HARNESS_HEADER), 64) ?? defaultHarness;
  const thread = cleanLabel(request.headers.get(THREAD_HEADER), 128);
  if (harness) by.harness = harness;
  if (thread) by.thread = thread;
  return by;
}

function cleanLabel(v: string | null, max: number): string | undefined {
  if (!v) return undefined;
  const t = v.trim();
  return t.length > 0 && t.length <= max && /^[\x21-\x7e]+$/.test(t) ? t : undefined;
}

// ---------------------------------------------------------------------------
// Bearer tokens

type CacheEntry = { record: ApiTokenRecord | null; at: number };

/** What the bearer check needs from IndexDO. */
export type TokenIndex = Pick<IndexDORpc, "verifyToken" | "touchToken">;

export type TokenVerifier = {
  /** Resolves a bearer token to a principal, or null. */
  verify(
    token: string,
    deps: { bootstrapToken: string; index: () => TokenIndex; waitUntil: (p: Promise<unknown>) => void },
  ): Promise<{ scope: TokenScope; actor: string; via: "bootstrap" | "token"; tokenId?: string } | null>;
  /** Drops a token from this isolate's cache (after deletion). Other isolates expire within tokenCacheMs. */
  forget(tokenId: string): void;
};

/**
 * Token hashes are cached in Worker memory for LIMITS.tokenCacheMs (hits and
 * misses), and `last_used_at` is written at most once per
 * LIMITS.tokenTouchIntervalMs per token, in the background.
 */
export function createTokenVerifier(now: () => number = Date.now): TokenVerifier {
  const cache = new Map<string, CacheEntry>();
  const touched = new Map<string, number>();
  const hashOf = new Map<string, string>();

  return {
    async verify(token, { bootstrapToken, index, waitUntil }) {
      if (bootstrapToken && (await sameSecret(token, bootstrapToken))) {
        return { scope: "admin", actor: BOOTSTRAP_ACTOR, via: "bootstrap" };
      }
      if (!token.startsWith(API_TOKEN_PREFIX) || !isApiTokenShape(token)) return null;
      const hash = await hashApiToken(token);
      const t = now();
      let entry = cache.get(hash);
      if (!entry || t - entry.at >= LIMITS.tokenCacheMs) {
        entry = { record: await index().verifyToken(hash), at: t };
        if (cache.size > 1000) {
          cache.clear();
          hashOf.clear();
        }
        cache.set(hash, entry);
      }
      const record = entry.record;
      if (!record) return null;
      hashOf.set(record.id, hash);

      const last = touched.get(record.id) ?? (record.lastUsedAt ? Date.parse(record.lastUsedAt) : 0);
      if (t - last >= LIMITS.tokenTouchIntervalMs) {
        touched.set(record.id, t);
        waitUntil(
          index()
            .touchToken(record.id, new Date(t).toISOString())
            .catch(() => touched.delete(record.id)),
        );
      }
      return { scope: record.scope, actor: record.actor, via: "token", tokenId: record.id };
    },
    forget(tokenId) {
      const hash = hashOf.get(tokenId);
      if (hash) cache.delete(hash);
      hashOf.delete(tokenId);
      touched.delete(tokenId);
    },
  };
}

/** Constant-time comparison of two secrets of any length. */
export async function sameSecret(a: string, b: string): Promise<boolean> {
  const [ha, hb] = await Promise.all([sha256b64url(`toilet:cmp:${a}`), sha256b64url(`toilet:cmp:${b}`)]);
  return timingSafeEqual(ha, hb);
}

export { parseBearer };

// ---------------------------------------------------------------------------
// Session cookie

/** True when the request carries a valid, unexpired owner session cookie. */
export async function hasSession(request: Request, key: SigningKey, nowMs: number = Date.now()): Promise<boolean> {
  return (await verifySession(key, readCookie(request.headers.get("Cookie"), SESSION_COOKIE), nowMs)) !== null;
}

/** Whether the request came over https (sets `Secure` on the cookie). */
export function isHttps(url: URL): boolean {
  return url.protocol === "https:";
}

/**
 * The CSRF check for cookie-authenticated /api (PLAN §4.2). Returns null when
 * the request passes, else why not.
 *
 * - `Sec-Fetch-Site` must be `same-origin` (every current browser sends it).
 * - `Origin`, when present, must equal the request's own origin exactly;
 *   `Origin: null` (sandboxed artifacts, opaque origins) is always rejected.
 * - Unsafe methods must carry `Origin`. Browsers omit it on same-origin GET and
 *   HEAD, so it can't be required there.
 */
export function sameOriginProblem(request: Request, url: URL): string | null {
  const site = request.headers.get("Sec-Fetch-Site");
  if (site !== "same-origin") return "Sec-Fetch-Site must be same-origin";
  const origin = request.headers.get("Origin");
  if (origin === null) {
    const m = request.method.toUpperCase();
    return m === "GET" || m === "HEAD" ? null : "Origin header required";
  }
  if (origin === "null") return "opaque Origin rejected";
  return origin === url.origin ? null : "Origin mismatch";
}

/**
 * The looser check for POST /api/session (login): browsers must be same-origin,
 * but non-browser clients send neither header.
 */
export function loginOriginProblem(request: Request, url: URL): string | null {
  const site = request.headers.get("Sec-Fetch-Site");
  if (site !== null && site !== "same-origin" && site !== "none") return "Sec-Fetch-Site must be same-origin";
  const origin = request.headers.get("Origin");
  if (origin === "null") return "opaque Origin rejected";
  if (origin !== null && origin !== url.origin) return "Origin mismatch";
  return null;
}

// ---------------------------------------------------------------------------
// Login rate limit

export type RateLimiter = { hit(key: string): boolean };

/**
 * Fixed-window counter per key, in isolate memory. `hit` returns false once
 * `limit` hits landed in the current window. Per isolate: a deployment with
 * many isolates allows proportionally more; that's acceptable for a 5/min cap.
 */
export function createRateLimiter(limit: number, windowMs: number, now: () => number = Date.now): RateLimiter {
  const windows = new Map<string, { start: number; count: number }>();
  return {
    hit(key) {
      const t = now();
      let w = windows.get(key);
      if (!w || t - w.start >= windowMs) {
        if (windows.size > 10_000) {
          for (const [k, v] of windows) if (t - v.start >= windowMs) windows.delete(k);
        }
        w = { start: t, count: 0 };
        windows.set(key, w);
      }
      w.count++;
      return w.count <= limit;
    },
  };
}

/**
 * The client IP, best effort: CF-Connecting-IP (Cloudflare), else the last
 * X-Forwarded-For hop (added by the TLS proxy in front of celld), else "unknown".
 * On celld without a proxy these headers are client-controlled.
 */
export function clientIp(request: Request): string {
  const cf = request.headers.get("CF-Connecting-IP");
  if (cf) return cf.trim();
  const xff = request.headers.get("X-Forwarded-For");
  if (xff) {
    const hops = xff.split(",").map((s) => s.trim()).filter(Boolean);
    const last = hops[hops.length - 1];
    if (last) return last;
  }
  return "unknown";
}

// ---------------------------------------------------------------------------
// Guest attribution

/**
 * `guest:<8 hex>` for a link-token visitor: a keyed SHA-256 of the item ID, the
 * client IP and the User-Agent. Stable for one browser on one network at one
 * item, so a guest's edits group together; different per item, so guests can't
 * be followed across items; keyed with SIGNING_KEY, so the IP can't be brute
 * forced back out of it. No client input is trusted, so a guest can't pose as
 * another guest by choosing a name.
 */
export async function guestActor(signingSecret: string, itemId: string, request: Request): Promise<string> {
  const ua = request.headers.get("User-Agent") ?? "";
  const d = await sha256(`toilet:guest:${signingSecret}\n${itemId}\n${clientIp(request)}\n${ua}`);
  let hex = "";
  for (const b of d.slice(0, 4)) hex += b.toString(16).padStart(2, "0");
  return `guest:${hex}`;
}
