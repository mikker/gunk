// Item IDs (PLAN §2.1): a 26-char ULID followed by a 6-char HMAC tag over the ULID.
//
//   01JDQ6Z5X8K2M3N4P5Q6R7S8T9Ab3_-Z
//   └────────── ULID ────────┘└tag┘
//
// The ULID is Crockford base32, uppercase. The tag is the first 6 base64url chars
// (36 bits) of HMAC-SHA256(SIGNING_KEY, "toilet:id:<ULID>"). The Worker checks the
// tag before touching a Durable Object, so forged IDs never activate one (D7).

import { randomBytes, timingSafeEqual } from "./encoding";
import { hmacB64url, type SigningKey } from "./signing";

export const ULID_LENGTH = 26;
export const ID_TAG_LENGTH = 6;
export const ID_LENGTH = ULID_LENGTH + ID_TAG_LENGTH; // 32

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const ID_RE = /^[0-7][0-9A-HJKMNP-TV-Z]{25}[A-Za-z0-9_-]{6}$/;

/** A new ULID for `now` (ms since epoch). */
export function ulid(now: number = Date.now()): string {
  if (!Number.isInteger(now) || now < 0 || now > 2 ** 48 - 1) throw new RangeError("ulid: bad time");
  let time = "";
  let t = now;
  for (let i = 0; i < 10; i++) {
    time = CROCKFORD[t % 32] + time;
    t = Math.floor(t / 32);
  }
  // 80 random bits -> 16 chars. Take 5 bits from each of 16 random bytes.
  const rnd = randomBytes(16);
  let rand = "";
  for (let i = 0; i < 16; i++) rand += CROCKFORD[rnd[i]! & 31];
  return time + rand;
}

/** Syntactic check only: true if `s` has the shape of an ID. Slugs must never pass this. */
export function looksLikeId(s: string): boolean {
  return ID_RE.test(s);
}

/** Milliseconds since epoch encoded in the ID's ULID. Assumes `looksLikeId(id)`. */
export function idTimestamp(id: string): number {
  let t = 0;
  for (let i = 0; i < 10; i++) t = t * 32 + CROCKFORD.indexOf(id[i]!);
  return t;
}

async function tagFor(key: SigningKey, ulidPart: string): Promise<string> {
  return hmacB64url(key, "id", ulidPart, ID_TAG_LENGTH);
}

/** Mints a new signed item ID. */
export async function mintId(key: SigningKey, now: number = Date.now()): Promise<string> {
  const u = ulid(now);
  return u + (await tagFor(key, u));
}

/** True only for a well-formed ID whose tag was made with `key`. */
export async function verifyId(key: SigningKey, id: string): Promise<boolean> {
  if (!looksLikeId(id)) return false;
  const u = id.slice(0, ULID_LENGTH);
  return timingSafeEqual(id.slice(ULID_LENGTH), await tagFor(key, u));
}

// ---------------------------------------------------------------------------
// Slugs

export const SLUG_MAX_LENGTH = 64;
const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;

/**
 * A slug is 1–64 chars of `[a-z0-9-]`, not starting or ending with `-`, and never
 * shaped like an ID, so `idOrSlug` is unambiguous (PLAN §2.1).
 */
export function isValidSlug(s: string): boolean {
  return s.length <= SLUG_MAX_LENGTH && SLUG_RE.test(s) && !looksLikeId(s);
}
