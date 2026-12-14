// Users, teams, invites and device codes (PLAN-AUTH §1.1, §2.4, §2.6).
//
// IDs here are not HMAC-tagged: they never address a Durable Object.
//
//   user     usr_<ulid, lowercase>      usr_owner is the seeded legacy owner (A6)
//   team     team_<ulid, lowercase>
//   invite   inv_<16 random bytes, b64url>; the link carries `<id>.<secret>`
//   device   32 random bytes b64url (the CLI holds it) + an 8-letter user code

import { b64urlEncode, randomBytes, sha256b64url } from "./encoding";
import { ulid } from "./id";

/** The fixed admin user that owns everything from before PLAN-AUTH (A6, A7). */
export const LEGACY_OWNER_ID = "usr_owner";
/** Its display name when seeded. */
export const LEGACY_OWNER_NAME = "Owner";

export const USER_ID_PREFIX = "usr_";
export const TEAM_ID_PREFIX = "team_";
export const INVITE_ID_PREFIX = "inv_";

const ULID_LOWER = "[0-7][0-9a-hjkmnp-tv-z]{25}";
const USER_ID_RE = new RegExp(`^usr_${ULID_LOWER}$`);
const TEAM_ID_RE = new RegExp(`^team_${ULID_LOWER}$`);
const INVITE_ID_RE = /^inv_[A-Za-z0-9_-]{22}$/;
const SECRET_RE = /^[A-Za-z0-9_-]{43}$/;

export function mintUserId(now: number = Date.now()): string {
  return USER_ID_PREFIX + ulid(now).toLowerCase();
}

export function mintTeamId(now: number = Date.now()): string {
  return TEAM_ID_PREFIX + ulid(now).toLowerCase();
}

/** A minted user ID, or LEGACY_OWNER_ID. */
export function isUserId(s: string): boolean {
  return s === LEGACY_OWNER_ID || USER_ID_RE.test(s);
}

export function isTeamId(s: string): boolean {
  return TEAM_ID_RE.test(s);
}

// ---------------------------------------------------------------------------
// Actors (Attribution.actor)

/** The actor of a user: sessions, user tokens and caps write as this. */
export function userActor(uid: string): string {
  return `user:${uid}`;
}

/** The actor of a team service token (and of tokens from before PLAN-AUTH). */
export function tokenActor(name: string): string {
  return `token:${name}`;
}

/** The uid in a `user:<uid>` actor, else null. */
export function actorUserId(actor: string): string | null {
  return actor.startsWith("user:") && isUserId(actor.slice(5)) ? actor.slice(5) : null;
}

// ---------------------------------------------------------------------------
// Invites: the link is `${origin}/_/invite#<inv_id>.<secret>`

export type InviteCode = { id: string; secret: string };

/** A new invite: its ID, its secret (shown once) and the code the link carries. */
export function mintInvite(): InviteCode & { code: string } {
  const id = INVITE_ID_PREFIX + b64urlEncode(randomBytes(16));
  const secret = b64urlEncode(randomBytes(32));
  return { id, secret, code: `${id}.${secret}` };
}

export function isInviteId(s: string): boolean {
  return INVITE_ID_RE.test(s);
}

/** Splits `<inv_id>.<secret>`. Shape only. */
export function parseInviteCode(code: string): InviteCode | null {
  const dot = code.indexOf(".");
  if (dot <= 0) return null;
  const id = code.slice(0, dot);
  const secret = code.slice(dot + 1);
  return isInviteId(id) && SECRET_RE.test(secret) ? { id, secret } : null;
}

/** What IndexDO stores in `invites.secret_hash`. */
export function hashInviteSecret(secret: string): Promise<string> {
  return sha256b64url(`goop:invite:${secret}`);
}

// ---------------------------------------------------------------------------
// CLI device flow (§2.6)

/** The alphabet of user codes: consonants only, so no words and no 0/O, 1/I mix-ups. */
export const USER_CODE_ALPHABET = "BCDFGHJKLMNPQRSTVWXZ";
const USER_CODE_RE = /^[BCDFGHJKLMNPQRSTVWXZ]{4}-[BCDFGHJKLMNPQRSTVWXZ]{4}$/;

/** The secret the CLI polls with: 32 random bytes, b64url. */
export function mintDeviceCode(): string {
  return b64urlEncode(randomBytes(32));
}

/** What IndexDO stores in `device_codes.device_hash`. */
export function hashDeviceCode(deviceCode: string): Promise<string> {
  return sha256b64url(`goop:device:${deviceCode}`);
}

/** "BCDF-GHJK": 8 letters from USER_CODE_ALPHABET. */
export function mintUserCode(): string {
  const bytes = randomBytes(8);
  let s = "";
  for (let i = 0; i < 8; i++) {
    if (i === 4) s += "-";
    // 256 % 20 = 16: the bias is under 1 in 16 for 4 of the letters; codes live 10 minutes.
    s += USER_CODE_ALPHABET[bytes[i]! % USER_CODE_ALPHABET.length];
  }
  return s;
}

/** Uppercases, drops spaces, and inserts the dash; null unless it is a user code. */
export function normalizeUserCode(input: string): string | null {
  const raw = input.toUpperCase().replace(/[\s-]/g, "");
  if (raw.length !== 8) return null;
  const s = `${raw.slice(0, 4)}-${raw.slice(4)}`;
  return USER_CODE_RE.test(s) ? s : null;
}

// ---------------------------------------------------------------------------
// Emails and display names

/** Lowercased and trimmed (IndexDO stores emails this way). */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** A loose shape check: one "@", something on each side, a dot in the domain, no spaces. */
export function isValidEmail(email: string): boolean {
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

/** Up to two initials for an avatar (A10): "Ada Lovelace" -> "AL", "ada@x.io" -> "A". */
export function initials(name: string): string {
  const words = name.trim().split(/[\s@._-]+/).filter(Boolean);
  if (words.length === 0) return "?";
  const first = [...words[0]!][0]!;
  const second = words.length > 1 && !name.includes("@") ? [...words[words.length - 1]!][0]! : "";
  return (first + second).toUpperCase();
}
