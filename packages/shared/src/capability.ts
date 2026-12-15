// Credentials that appear in URLs and headers (PLAN §2.2, §4.2).
//
// Owner capability:  /c/<cap>/…   cap = b64url(JSON {i, r, v, e, u}) + "." + sig
// Link token:        /s/<token>/… token = <id> + "." + <secret>
// API token:         Authorization: Bearer gk_<secret>

import { b64urlDecode, b64urlEncode, fromUtf8, randomBytes, sha256b64url, timingSafeEqual, utf8 } from "./encoding";
import { looksLikeId } from "./id";
import { hmacB64url, type SigningKey } from "./signing";
import { LEGACY_OWNER_ID } from "./principal";
import type { Role } from "./types";

// ---------------------------------------------------------------------------
// Owner capability

/** Signature length: 22 base64url chars = 132 bits of HMAC-SHA256. */
export const CAP_SIG_LENGTH = 22;

export type CapabilityPayload = {
  /** Item ID (signed form, 32 chars). */
  i: string;
  /** The role resolved at mint time (PLAN-AUTH §3.3); "view" when "read" was asked for. */
  r: Role;
  /** The item's `accessVersion` when minted. ItemDO rejects a mismatch (fencing). */
  v: number;
  /** Expiry, seconds since epoch. */
  e: number;
  /** uid of the user who opened it. */
  u: string;
};

export type CapabilityCheck =
  | { ok: true; payload: CapabilityPayload }
  | { ok: false; reason: "malformed" | "bad_signature" | "expired" };

/**
 * Signs an owner capability, always in the 5-key shape. The caller picks `e`
 * (default lifetime: LIMITS.ownerCapTtlMs).
 */
export async function signCapability(key: SigningKey, payload: CapabilityPayload): Promise<string> {
  if (!isPayload(payload)) throw new TypeError("signCapability: bad payload");
  const { i, r, v, e, u } = payload;
  const body = b64urlEncode(utf8(JSON.stringify({ i, r, v, e, u })));
  return `${body}.${await hmacB64url(key, "cap", body, CAP_SIG_LENGTH)}`;
}

/**
 * Parses without checking the signature. Never trust the result: use verifyCapability.
 *
 * Accepts both shapes, by key count: the 5-key `{i, r: Role, v, e, u}` and the
 * legacy 4-key `{i, r: "read"|"write", v, e}` from before PLAN-AUTH, which reads
 * as `r: "view"` / `"owner"` and `u: LEGACY_OWNER_ID` (`legacy: true`). The
 * legacy branch can go once LIMITS.ownerCapMaxTtlMs has passed since the deploy.
 */
export function parseCapability(
  cap: string,
): { body: string; sig: string; payload: CapabilityPayload; legacy: boolean } | null {
  const dot = cap.indexOf(".");
  if (dot <= 0 || dot !== cap.lastIndexOf(".")) return null;
  const body = cap.slice(0, dot);
  const sig = cap.slice(dot + 1);
  if (sig.length !== CAP_SIG_LENGTH) return null;
  const bytes = b64urlDecode(body);
  if (!bytes || b64urlDecode(sig) === null) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(fromUtf8(bytes));
  } catch {
    return null;
  }
  if (isPayload(raw)) return { body, sig, payload: raw, legacy: false };
  const legacy = fromLegacy(raw);
  return legacy ? { body, sig, payload: legacy, legacy: true } : null;
}

/**
 * Checks shape, signature and expiry. It does NOT check `accessVersion` or
 * deletion: only ItemDO knows those, so it must compare `payload.v` itself.
 */
export async function verifyCapability(
  key: SigningKey,
  cap: string,
  nowMs: number = Date.now(),
): Promise<CapabilityCheck> {
  const parsed = parseCapability(cap);
  if (!parsed) return { ok: false, reason: "malformed" };
  const expected = await hmacB64url(key, "cap", parsed.body, CAP_SIG_LENGTH);
  if (!timingSafeEqual(parsed.sig, expected)) return { ok: false, reason: "bad_signature" };
  if (parsed.payload.e * 1000 <= nowMs) return { ok: false, reason: "expired" };
  return { ok: true, payload: parsed.payload };
}

function hasCommonFields(o: Record<string, unknown>): boolean {
  return (
    typeof o.i === "string" &&
    looksLikeId(o.i) &&
    Number.isSafeInteger(o.v) &&
    (o.v as number) >= 0 &&
    Number.isSafeInteger(o.e) &&
    (o.e as number) > 0
  );
}

function isPayload(p: unknown): p is CapabilityPayload {
  if (typeof p !== "object" || p === null) return false;
  const o = p as Record<string, unknown>;
  return (
    Object.keys(o).length === 5 &&
    hasCommonFields(o) &&
    (o.r === "owner" || o.r === "edit" || o.r === "view") &&
    typeof o.u === "string" &&
    o.u.length > 0
  );
}

/** The legacy 4-key `{i, r: "read"|"write", v, e}` payload, normalized; else null. */
function fromLegacy(p: unknown): CapabilityPayload | null {
  if (typeof p !== "object" || p === null) return null;
  const o = p as Record<string, unknown>;
  if (Object.keys(o).length !== 4 || !hasCommonFields(o) || (o.r !== "read" && o.r !== "write")) return null;
  return { i: o.i as string, r: o.r === "write" ? "owner" : "view", v: o.v as number, e: o.e as number, u: LEGACY_OWNER_ID };
}

// ---------------------------------------------------------------------------
// Link tokens: <id>.<secret>

/** A full HMAC-SHA256 as base64url. */
export const LINK_SECRET_LENGTH = 43;
const SECRET_RE = /^[A-Za-z0-9_-]{43}$/;

export type LinkTokenKind = "view" | "edit";

/**
 * The secret of an item's view or edit link at rotation generation `gen`
 * (ItemMeta.viewTokenGen / editTokenGen). Secrets are derived, never stored, so
 * the owner can be shown the current links at any time; rotating bumps `gen`.
 */
export function deriveLinkSecret(key: SigningKey, itemId: string, kind: LinkTokenKind, gen: number): Promise<string> {
  if (!Number.isSafeInteger(gen) || gen < 0) throw new TypeError("deriveLinkSecret: bad generation");
  return hmacB64url(key, "link", `${itemId}:${kind}:${gen}`, LINK_SECRET_LENGTH);
}

/** Constant-time check of a presented secret against the derived one. */
export async function linkSecretMatches(
  key: SigningKey,
  itemId: string,
  kind: LinkTokenKind,
  gen: number,
  secret: string,
): Promise<boolean> {
  return timingSafeEqual(secret, await deriveLinkSecret(key, itemId, kind, gen));
}

/** A random secret of the link-token shape (tests, fixtures). Real secrets come from deriveLinkSecret. */
export function mintLinkSecret(): string {
  return b64urlEncode(randomBytes(32));
}

export function formatLinkToken(id: string, secret: string): string {
  return `${id}.${secret}`;
}

/** Splits a link token. Checks shape only; the ID tag and the secret are checked later. */
export function parseLinkToken(token: string): { id: string; secret: string } | null {
  const dot = token.indexOf(".");
  if (dot <= 0) return null;
  const id = token.slice(0, dot);
  const secret = token.slice(dot + 1);
  if (!looksLikeId(id) || !SECRET_RE.test(secret)) return null;
  return { id, secret };
}

// ---------------------------------------------------------------------------
// API tokens: gk_<secret>

export const API_TOKEN_PREFIX = "gk_";
const API_TOKEN_RE = /^gk_[A-Za-z0-9_-]{43}$/;

export function mintApiToken(): string {
  return API_TOKEN_PREFIX + b64urlEncode(randomBytes(32));
}

/** Shape check for minted tokens. (BOOTSTRAP_TOKEN is compared verbatim, not through this.) */
export function isApiTokenShape(token: string): boolean {
  return API_TOKEN_RE.test(token);
}

/** What IndexDO stores in `tokens.token_hash`, and what the Worker caches. */
export function hashApiToken(token: string): Promise<string> {
  return sha256b64url(`gunk:api:${token}`);
}

/** Extracts the token from `Authorization: Bearer <token>`. */
export function parseBearer(header: string | null | undefined): string | null {
  if (!header) return null;
  const m = /^Bearer[ ]+(\S+)$/i.exec(header.trim());
  return m ? m[1]! : null;
}
