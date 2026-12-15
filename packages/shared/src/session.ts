// Session cookie (PLAN §4.2, PLAN-AUTH §2.2):
// `gunk_session=<b64url(JSON {u, v, e, n})>.<sig>`, HttpOnly; SameSite=Lax;
// Path=/; Secure when the request is https. Rotating SIGNING_KEY logs every
// session out; bumping the user's session_version logs out that user's.
//
// OAuth state cookie (PLAN-AUTH §2.3): `gunk_oauth=<b64url(JSON)>.<sig>`, purpose
// "oauth", Path=/api/auth/, Max-Age=600.

import { b64urlDecode, b64urlEncode, fromUtf8, randomBytes, timingSafeEqual, utf8 } from "./encoding";
import { LEGACY_OWNER_ID } from "./principal";
import { hmacB64url, type SigningKey, type SigningPurpose } from "./signing";

export const SESSION_COOKIE = "gunk_session";
export const SESSION_SIG_LENGTH = 43;

export type SessionPayload = {
  /** User ID. Legacy cookies (no `u`) verify as LEGACY_OWNER_ID. */
  u: string;
  /** The user's session_version when signed; a mismatch means logged out. Legacy cookies: 0. */
  v: number;
  /** Expiry, seconds since epoch. */
  e: number;
  /** Random nonce, so two sessions never share a value. */
  n: string;
};

export async function signSession(
  key: SigningKey,
  p: { uid: string; version: number; expiresAtMs: number },
): Promise<string> {
  if (!p.uid || !Number.isSafeInteger(p.version) || p.version < 0) throw new TypeError("signSession: bad payload");
  const payload: SessionPayload = {
    u: p.uid,
    v: p.version,
    e: Math.floor(p.expiresAtMs / 1000),
    n: b64urlEncode(randomBytes(12)),
  };
  return signValue(key, "session", payload);
}

/**
 * Returns the payload of a valid, unexpired session value, else null. A legacy
 * `{e, n}` cookie (from before PLAN-AUTH) reads as `{ u: LEGACY_OWNER_ID, v: 0 }`.
 */
export async function verifySession(
  key: SigningKey,
  value: string | null | undefined,
  nowMs: number = Date.now(),
): Promise<SessionPayload | null> {
  const p = await verifyValue(key, "session", value);
  if (!p) return null;
  const { u, v, e, n } = p;
  if (!Number.isSafeInteger(e) || typeof n !== "string") return null;
  if ((e as number) * 1000 <= nowMs) return null;
  const keys = Object.keys(p).length;
  if (keys === 2 && u === undefined && v === undefined) return { u: LEGACY_OWNER_ID, v: 0, e: e as number, n };
  if (keys !== 4 || typeof u !== "string" || !u || !Number.isSafeInteger(v) || (v as number) < 0) return null;
  return { u, v: v as number, e: e as number, n };
}

// ---------------------------------------------------------------------------
// OAuth state cookie

export const OAUTH_COOKIE = "gunk_oauth";
/** The cookie's Path: only the OAuth routes ever see it. */
export const OAUTH_COOKIE_PATH = "/api/auth/";
/** Seconds the cookie (and the flow) lives. */
export const OAUTH_COOKIE_MAX_AGE = 600;

export type OAuthStatePayload = {
  /** `state` sent to the provider (16 random bytes, b64url); compared in constant time. */
  s: string;
  /** PKCE code verifier. */
  pv: string;
  /** Where to land afterwards: a path under /_/. */
  r: string;
  /** "login": sign in (or up); "link": attach the identity to the session user. */
  m: "login" | "link";
  /** Expiry, seconds since epoch. */
  x: number;
  /** An invite code (`<inv_id>.<secret>`) when the flow started from an invite page. */
  inv?: string;
};

export async function signOAuthState(key: SigningKey, payload: OAuthStatePayload): Promise<string> {
  if (!isOAuthState(payload)) throw new TypeError("signOAuthState: bad payload");
  const { s, pv, r, m, x, inv } = payload;
  return signValue(key, "oauth", inv === undefined ? { s, pv, r, m, x } : { s, pv, r, m, x, inv });
}

/** The payload of a valid, unexpired OAuth state cookie, else null. */
export async function verifyOAuthState(
  key: SigningKey,
  value: string | null | undefined,
  nowMs: number = Date.now(),
): Promise<OAuthStatePayload | null> {
  const p = await verifyValue(key, "oauth", value);
  if (!p || !isOAuthState(p)) return null;
  if (p.x * 1000 <= nowMs) return null;
  return p;
}

function isOAuthState(p: unknown): p is OAuthStatePayload {
  if (typeof p !== "object" || p === null) return false;
  const o = p as Record<string, unknown>;
  const n = Object.keys(o).length;
  return (
    (n === 5 || (n === 6 && typeof o.inv === "string")) &&
    typeof o.s === "string" &&
    typeof o.pv === "string" &&
    typeof o.r === "string" &&
    (o.m === "login" || o.m === "link") &&
    Number.isSafeInteger(o.x)
  );
}

/** `Set-Cookie` for a new OAuth state value. */
export function oauthSetCookie(value: string, opts: { secure: boolean }): string {
  return [
    `${OAUTH_COOKIE}=${value}`,
    `Path=${OAUTH_COOKIE_PATH}`,
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${value ? OAUTH_COOKIE_MAX_AGE : 0}`,
    ...(opts.secure ? ["Secure"] : []),
  ].join("; ");
}

/** `Set-Cookie` that clears it; the callback sends this on every response. */
export function oauthClearCookie(opts: { secure: boolean }): string {
  return oauthSetCookie("", opts);
}

// ---------------------------------------------------------------------------
// Signed JSON values: <b64url(JSON)>.<sig>

async function signValue(key: SigningKey, purpose: SigningPurpose, payload: object): Promise<string> {
  const body = b64urlEncode(utf8(JSON.stringify(payload)));
  return `${body}.${await hmacB64url(key, purpose, body, SESSION_SIG_LENGTH)}`;
}

async function verifyValue(
  key: SigningKey,
  purpose: SigningPurpose,
  value: string | null | undefined,
): Promise<Record<string, unknown> | null> {
  if (!value) return null;
  const dot = value.indexOf(".");
  if (dot <= 0 || dot !== value.lastIndexOf(".")) return null;
  const body = value.slice(0, dot);
  const sig = value.slice(dot + 1);
  if (sig.length !== SESSION_SIG_LENGTH) return null;
  if (!timingSafeEqual(sig, await hmacB64url(key, purpose, body, SESSION_SIG_LENGTH))) return null;
  const bytes = b64urlDecode(body);
  if (!bytes) return null;
  let p: unknown;
  try {
    p = JSON.parse(fromUtf8(bytes));
  } catch {
    return null;
  }
  return typeof p === "object" && p !== null && !Array.isArray(p) ? (p as Record<string, unknown>) : null;
}

/** Reads one cookie from a `Cookie` header. */
export function readCookie(header: string | null | undefined, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return null;
}

/** `Set-Cookie` value for a new session. `secure` = the request came over https. */
export function sessionSetCookie(value: string, opts: { secure: boolean; maxAgeSeconds: number }): string {
  return [
    `${SESSION_COOKIE}=${value}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${Math.max(0, Math.floor(opts.maxAgeSeconds))}`,
    ...(opts.secure ? ["Secure"] : []),
  ].join("; ");
}

/** `Set-Cookie` value that logs out. */
export function sessionClearCookie(opts: { secure: boolean }): string {
  return sessionSetCookie("", { secure: opts.secure, maxAgeSeconds: 0 });
}
