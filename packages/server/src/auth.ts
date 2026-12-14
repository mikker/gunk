// Authentication helpers (PLAN §4.1, §4.2, PLAN-AUTH §2): bearer API tokens,
// the session cookie, same-origin checks for cookie-authenticated /api, login
// rate limiting, and guest attribution for link-token visitors. principals.ts
// turns what these find into a Principal.
//
// Capabilities and link tokens are checked in artifact.ts with the helpers in
// @goop/shared; item-local access (accessVersion, link-token secrets) is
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
  type SessionPayload,
  sha256,
  sha256b64url,
  type SigningKey,
  timingSafeEqual,
  verifySession,
} from "@goop/shared";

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
// Attribution

/** Actor of the BOOTSTRAP_TOKEN (PLAN-AUTH §2.5: unchanged). Token names can't take it (IndexDO reserves "bootstrap"). */
export const BOOTSTRAP_ACTOR = "token:bootstrap";

/**
 * Optional attribution headers a client may send. Not `x-goop-*`: that prefix
 * is internal and stripped (http.ts).
 */
export const HARNESS_HEADER = "Goop-Harness";
export const THREAD_HEADER = "Goop-Thread";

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

/** What a bearer token is: BOOTSTRAP_TOKEN, or an API token's record. principals.ts turns it into a Principal. */
export type BearerMatch = { via: "bootstrap" } | { via: "token"; record: ApiTokenRecord };

export type TokenVerifier = {
  /** Resolves a bearer token, or null when it is unknown or expired. */
  verify(
    token: string,
    deps: { bootstrapToken: string; index: () => TokenIndex; waitUntil: (p: Promise<unknown>) => void },
  ): Promise<BearerMatch | null>;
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
        return { via: "bootstrap" };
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
      // A cached record may outlive the token's expiry by up to tokenCacheMs: check it here too.
      if (record.expiresAt !== null && Date.parse(record.expiresAt) <= t) return null;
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
      return { via: "token", record };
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
  const [ha, hb] = await Promise.all([sha256b64url(`goop:cmp:${a}`), sha256b64url(`goop:cmp:${b}`)]);
  return timingSafeEqual(ha, hb);
}

export { parseBearer };

// ---------------------------------------------------------------------------
// Session cookie

/** The payload of the request's valid, unexpired session cookie, else null. */
export function readSession(request: Request, key: SigningKey, nowMs: number = Date.now()): Promise<SessionPayload | null> {
  return verifySession(key, readCookie(request.headers.get("Cookie"), SESSION_COOKIE), nowMs);
}

/**
 * The origin browsers use to reach this store: PUBLIC_ORIGIN when set, else the
 * request URL's. Behind a TLS proxy that celld doesn't trust
 * (--trust-forwarded-headers), request.url says http while the browser is on
 * https; PUBLIC_ORIGIN fixes the same-origin check, `Secure` and handed-out URLs.
 * Throws if PUBLIC_ORIGIN is set but isn't an http(s) origin, so a typo is loud.
 */
export function publicOrigin(configured: string | undefined, url: URL): string {
  const v = configured?.trim();
  if (!v) return url.origin;
  let o: URL | null = null;
  try {
    o = new URL(v);
  } catch {
    // reported below
  }
  if (!o || (o.protocol !== "https:" && o.protocol !== "http:") || (o.pathname !== "/" && o.pathname !== "")) {
    throw new Error(`PUBLIC_ORIGIN must be an origin like https://goop.page, got ${JSON.stringify(v)}`);
  }
  return o.origin;
}

/** Whether `origin` is https (sets `Secure` on the cookie). */
export function isHttps(origin: string): boolean {
  return origin.startsWith("https:");
}

/**
 * The CSRF check for cookie-authenticated /api (PLAN §4.2). `origin` is the
 * expected one (publicOrigin). Returns null when the request passes, else why not.
 *
 * - `Sec-Fetch-Site`, when present, must be `same-origin`. Browsers omit it on
 *   plain HTTP to a non-localhost host (not a secure context), so its absence
 *   alone isn't a refusal; `Origin` decides then.
 * - `Origin`, when present, must equal `origin` exactly; `Origin: null`
 *   (sandboxed artifacts, opaque origins) is always rejected.
 * - Unsafe methods must carry `Origin`. Browsers omit it on same-origin GET and
 *   HEAD, so it can't be required there.
 */
export function sameOriginProblem(request: Request, origin: string): string | null {
  const site = request.headers.get("Sec-Fetch-Site");
  if (site !== null && site !== "same-origin") return "Sec-Fetch-Site must be same-origin";
  const sent = request.headers.get("Origin");
  if (sent === null) {
    const m = request.method.toUpperCase();
    return m === "GET" || m === "HEAD" ? null : "Origin header required";
  }
  if (sent === "null") return "opaque Origin rejected";
  return sent === origin ? null : "Origin mismatch";
}

/**
 * The looser check for POST /api/session (login): browsers must be same-origin,
 * but non-browser clients send neither header.
 */
export function loginOriginProblem(request: Request, origin: string): string | null {
  const site = request.headers.get("Sec-Fetch-Site");
  if (site !== null && site !== "same-origin" && site !== "none") return "Sec-Fetch-Site must be same-origin";
  const sent = request.headers.get("Origin");
  if (sent === "null") return "opaque Origin rejected";
  if (sent !== null && sent !== origin) return "Origin mismatch";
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

/** Login attempts per client per minute: LIMITS.loginAttemptsPerMinute. All clients together, per minute: */
export const LOGIN_GLOBAL_PER_MINUTE = 30;
/** How long an over-the-limit attempt waits in the slow lane before its password is checked. */
export const LOGIN_SLOW_MS = 2_000;

export type LoginGate = {
  /** Runs `check` (the password comparison) if the gate lets this attempt through; null means refuse with 429. */
  attempt<T>(key: string, check: () => Promise<T>): Promise<T | null>;
};

/**
 * The login limiter. Two fixed windows: `perKey` attempts per client key and
 * `global` across all keys (the key can be forged where no trusted proxy sets
 * it, so the global window is what bounds guessing there).
 *
 * Over either limit, an attempt isn't refused outright: it may take the single
 * slow lane, which holds it `slowMs` and then checks the password. Only one
 * attempt is in the lane at a time per isolate; others arriving meanwhile get
 * 429. So guessing stays capped (about 60000/slowMs extra per minute, whatever
 * the number of clients), and the owner, who knows the password, still gets in
 * on a lane attempt instead of being locked out by someone else's failures.
 */
export function createLoginGate(opts: {
  perKey: number;
  global: number;
  windowMs: number;
  slowMs: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}): LoginGate {
  const now = opts.now ?? Date.now;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const keys = createRateLimiter(opts.perKey, opts.windowMs, now);
  const all = createRateLimiter(opts.global, opts.windowMs, now);
  let laneBusy = false;
  return {
    async attempt(key, check) {
      const underKey = keys.hit(key);
      const underAll = all.hit("*");
      if (underKey && underAll) return check();
      if (laneBusy) return null;
      laneBusy = true;
      try {
        await sleep(opts.slowMs);
        return await check();
      } finally {
        laneBusy = false;
      }
    },
  };
}

/** The key for requests whose client can't be told apart. */
export const SHARED_CLIENT = "shared";

/**
 * The client IP, as far as it can be trusted:
 * - on Cloudflare (`request.cf.colo` is set), CF-Connecting-IP, which Cloudflare
 *   sets and a client can't override;
 * - elsewhere (celld), the last X-Forwarded-For hop, which the TLS proxy in
 *   front appends. CF-Connecting-IP is ignored there: any client can send it;
 * - else SHARED_CLIENT. Without a proxy the XFF hop is client-controlled too;
 *   the login gate's global window covers that.
 */
export function clientIp(request: Request): string {
  const cf = (request as Request & { cf?: { colo?: unknown } }).cf;
  if (cf && typeof cf.colo === "string" && cf.colo) {
    const ip = request.headers.get("CF-Connecting-IP")?.trim();
    if (ip) return ip;
  }
  const xff = request.headers.get("X-Forwarded-For");
  if (xff) {
    const hops = xff.split(",").map((s) => s.trim()).filter(Boolean);
    const last = hops[hops.length - 1];
    if (last) return last;
  }
  return SHARED_CLIENT;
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
  const d = await sha256(`goop:guest:${signingSecret}\n${itemId}\n${clientIp(request)}\n${ua}`);
  let hex = "";
  for (const b of d.slice(0, 4)) hex += b.toString(16).padStart(2, "0");
  return `guest:${hex}`;
}
