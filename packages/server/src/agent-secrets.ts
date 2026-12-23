// Encryption of the agent's model keys at rest (PLAN-AGENT G6): AES-GCM-256
// under a key derived from AGENT_KEY_SECRET with HKDF-SHA-256, a random
// 96-bit IV per write, and the owner ("user:<uid>" or "org") as additional
// data, so a ciphertext can't be moved to another owner's row.
//
// Rotation: AGENT_KEY_SECRET may hold several secrets, separated by commas or
// whitespace. The first encrypts; any of them decrypts. Every ciphertext is
// stored with the ID of the key that sealed it ("v1.<8 bytes, HKDF of the
// secret>"), and IndexDO re-seals a key under the first secret when it reads
// one sealed under an older one. To rotate: put the new secret first, keep
// the old one after it, redeploy; drop the old one once keys were read.
//
// WebCrypto only: runs on Workers, workerd and celld alike.

import { b64urlDecode, b64urlEncode, randomBytes, utf8, fromUtf8 } from "@gunk/shared";

/** The format version, part of every key ID: v1 = HKDF-SHA-256 -> AES-GCM-256, 12-byte IV. */
const VERSION = "v1";
const SALT = utf8("gunk agent keys");
/** A secret shorter than this is refused (the deploy scripts generate 43 characters). */
export const MIN_SECRET_LENGTH = 16;

/** A sealed key, as stored: all three base64url. */
export type Sealed = { kid: string; iv: string; ct: string };

export type Keyring = {
  /** The key new writes are sealed with. */
  current: { kid: string; key: CryptoKey };
  byKid: Map<string, CryptoKey>;
};

/** The secrets in AGENT_KEY_SECRET, newest first; [] when unset. */
export function parseSecrets(value: string | undefined): string[] {
  return (value ?? "").split(/[\s,]+/).filter(Boolean);
}

/** The keyring for AGENT_KEY_SECRET; null when it is unset or a secret in it is too short. */
export async function keyring(value: string | undefined): Promise<Keyring | null> {
  const secrets = parseSecrets(value);
  if (secrets.length === 0 || secrets.some((s) => s.length < MIN_SECRET_LENGTH)) return null;
  const keys = await Promise.all(secrets.map(derive));
  const byKid = new Map(keys.map((k) => [k.kid, k.key]));
  return { current: keys[0]!, byKid };
}

async function derive(secret: string): Promise<{ kid: string; key: CryptoKey }> {
  const ikm = await crypto.subtle.importKey("raw", utf8(secret), "HKDF", false, ["deriveKey", "deriveBits"]);
  const key = await crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: SALT, info: utf8(`${VERSION} aes-gcm-256`) },
    ikm,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
  const id = await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: SALT, info: utf8(`${VERSION} key id`) }, ikm, 64);
  return { kid: `${VERSION}.${b64urlEncode(new Uint8Array(id))}`, key };
}

/** Seals `plaintext` for `owner` under the current key. */
export async function seal(ring: Keyring, plaintext: string, owner: string): Promise<Sealed> {
  const iv = randomBytes(12);
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: utf8(owner) }, ring.current.key, utf8(plaintext));
  return { kid: ring.current.kid, iv: b64urlEncode(iv), ct: b64urlEncode(new Uint8Array(ct)) };
}

/** The plaintext of a sealed key; null when no secret in the ring sealed it, or it was tampered with or moved. */
export async function unseal(ring: Keyring, sealed: Sealed, owner: string): Promise<string | null> {
  const key = ring.byKid.get(sealed.kid);
  const iv = b64urlDecode(sealed.iv);
  const ct = b64urlDecode(sealed.ct);
  if (!key || !iv || !ct) return null;
  try {
    const pt = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: new Uint8Array(iv), additionalData: utf8(owner) },
      key,
      new Uint8Array(ct),
    );
    return fromUtf8(new Uint8Array(pt));
  } catch {
    return null;
  }
}
