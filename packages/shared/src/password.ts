// Password hashing (PLAN-AUTH §2.4): PBKDF2-HMAC-SHA256 through WebCrypto, so it
// runs unchanged on Workers, workerd, celld, Bun and browsers.
//
//   pbkdf2-sha256$<iterations>$<salt b64url>$<hash b64url>
//
// 16-byte random salt, 32-byte output, LIMITS.pbkdf2Iterations (workerd's
// ceiling). The count is stored, so it can change later: verifyPassword says
// when a stored hash should be redone. Hash in the Worker, never in IndexDO.

import { b64urlDecode, b64urlEncode, randomBytes, timingSafeEqual, utf8 } from "./encoding";
import { LIMITS } from "./limits";

export const PASSWORD_HASH_SCHEME = "pbkdf2-sha256";
const SALT_BYTES = 16;
const HASH_BYTES = 32;

/** Raw PBKDF2-HMAC-SHA256. */
export async function pbkdf2Sha256(
  password: string,
  salt: Uint8Array<ArrayBuffer>,
  iterations: number,
  bytes: number = HASH_BYTES,
): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", utf8(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, key, bytes * 8);
  return new Uint8Array(bits);
}

/** Hashes a password for storage. `iterations` is for tests; production uses the default. */
export async function hashPassword(password: string, opts: { iterations?: number; salt?: Uint8Array<ArrayBuffer> } = {}): Promise<string> {
  const iterations = opts.iterations ?? LIMITS.pbkdf2Iterations;
  if (!Number.isSafeInteger(iterations) || iterations < 1) throw new RangeError("hashPassword: bad iteration count");
  const salt = opts.salt ?? randomBytes(SALT_BYTES);
  const hash = await pbkdf2Sha256(password, salt, iterations);
  return `${PASSWORD_HASH_SCHEME}$${iterations}$${b64urlEncode(salt)}$${b64urlEncode(hash)}`;
}

export type ParsedPasswordHash = { iterations: number; salt: Uint8Array<ArrayBuffer>; hash: string };

/** Splits a stored hash. Null for anything that isn't the current scheme. */
export function parsePasswordHash(stored: string): ParsedPasswordHash | null {
  const parts = stored.split("$");
  if (parts.length !== 4 || parts[0] !== PASSWORD_HASH_SCHEME) return null;
  const [, iter, saltB64, hash] = parts as [string, string, string, string];
  if (!/^[1-9][0-9]{0,9}$/.test(iter)) return null;
  const salt = b64urlDecode(saltB64);
  const hashBytes = b64urlDecode(hash);
  if (!salt || salt.length === 0 || !hashBytes || hashBytes.length !== HASH_BYTES) return null;
  return { iterations: Number(iter), salt: salt as Uint8Array<ArrayBuffer>, hash };
}

/**
 * Checks a password against a stored hash in constant time. `rehash` is true
 * when it matched but was made with another iteration count than the current one.
 * A malformed stored hash, or one the runtime can't compute, never matches.
 */
export async function verifyPassword(password: string, stored: string): Promise<{ ok: boolean; rehash: boolean }> {
  const p = parsePasswordHash(stored);
  if (!p) return { ok: false, rehash: false };
  let actual: string;
  try {
    actual = b64urlEncode(await pbkdf2Sha256(password, p.salt, p.iterations));
  } catch {
    return { ok: false, rehash: false };
  }
  const ok = timingSafeEqual(actual, p.hash);
  return { ok, rehash: ok && p.iterations !== LIMITS.pbkdf2Iterations };
}

/**
 * A well-formed hash no password is known for. Verify against it when the user
 * doesn't exist, so a login costs the same either way (§2.4).
 */
export const DUMMY_PASSWORD_HASH = `${PASSWORD_HASH_SCHEME}$${LIMITS.pbkdf2Iterations}$Z29vcC1kdW1teS1zYWx0IQ$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA`;

/** Null if acceptable, else why not. Only length is checked: passwordMin–passwordMax code points. */
export function passwordProblem(password: string): string | null {
  const n = [...password].length;
  if (n < LIMITS.passwordMin) return `password must be at least ${LIMITS.passwordMin} characters`;
  if (n > LIMITS.passwordMax) return `password must be at most ${LIMITS.passwordMax} characters`;
  return null;
}
