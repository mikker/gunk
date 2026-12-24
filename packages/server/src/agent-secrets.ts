// Encryption of the agent's model keys at rest (PLAN-AGENT G6): AES-GCM-256
// under a key derived from AGENT_KEY_SECRET with HKDF-SHA-256, a random
// 96-bit IV per write, and what the key is bound to as additional data: its
// owner ("user:<uid>" or "org") and, since v2, its base URL. So a ciphertext
// can't be moved to another owner's row, nor pointed at another endpoint by
// someone who can write the database but doesn't hold the secret.
//
// Formats, the prefix of every key ID ("<format>.<secret id>"; the secret id
// is 8 bytes of HKDF of the secret, the same in both):
//   v1  additional data: the owner. Still read; re-sealed as v2 when read.
//   v2  additional data: JSON ["v2", owner, baseUrl or null]. Written now.
//
// Rotation: AGENT_KEY_SECRET may hold several secrets, separated by commas or
// whitespace. The first encrypts; any of them decrypts. IndexDO re-seals a key
// under the first secret (and as v2) when it reads one sealed otherwise. To
// rotate: put the new secret first, keep the old one after it, redeploy; drop
// the old one once Settings → Organization shows it seals no key.
//
// WebCrypto only: runs on Workers, workerd and celld alike.

import { b64urlDecode, b64urlEncode, randomBytes, utf8, fromUtf8 } from "@gunk/shared";

/** The format new seals are written in. */
const FORMAT = "v2";
/** The HKDF labels are v1's in every format: a secret derives the same key and secret id. */
const DERIVE = "v1";
const SALT = utf8("gunk agent keys");
/** A secret shorter than this is refused (the deploy scripts generate 43 characters). */
export const MIN_SECRET_LENGTH = 16;

/** A sealed key, as stored: all three base64url. */
export type Sealed = { kid: string; iv: string; ct: string };

/** What a sealed key is bound to: its owner (ownerTag) and the endpoint it may be sent to. */
export type Binding = { owner: string; baseUrl: string | null };

export type Keyring = {
  /** The key new writes are sealed with; `kid` is what they're stored with. */
  current: { kid: string; id: string; key: CryptoKey };
  /** By secret id. */
  byId: Map<string, CryptoKey>;
  /** The secret ids, in AGENT_KEY_SECRET's order (the first is current). */
  ids: string[];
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
  const first = keys[0]!;
  return { current: { kid: `${FORMAT}.${first.id}`, id: first.id, key: first.key }, byId: new Map(keys.map((k) => [k.id, k.key])), ids: keys.map((k) => k.id) };
}

async function derive(secret: string): Promise<{ id: string; key: CryptoKey }> {
  const ikm = await crypto.subtle.importKey("raw", utf8(secret), "HKDF", false, ["deriveKey", "deriveBits"]);
  const key = await crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: SALT, info: utf8(`${DERIVE} aes-gcm-256`) },
    ikm,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
  const id = await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: SALT, info: utf8(`${DERIVE} key id`) }, ikm, 64);
  return { id: b64urlEncode(new Uint8Array(id)), key };
}

/** A key ID's format and secret id; null when it isn't one. */
export function parseKid(kid: string): { format: "v1" | "v2"; id: string } | null {
  const m = /^(v1|v2)\.([A-Za-z0-9_-]+)$/.exec(kid);
  return m ? { format: m[1] as "v1" | "v2", id: m[2]! } : null;
}

function additionalData(format: "v1" | "v2", b: Binding): Uint8Array {
  return utf8(format === "v1" ? b.owner : JSON.stringify(["v2", b.owner, b.baseUrl]));
}

/** Seals `plaintext` for `binding` under the current key. */
export async function seal(ring: Keyring, plaintext: string, binding: Binding): Promise<Sealed> {
  const iv = randomBytes(12);
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: additionalData(FORMAT, binding) }, ring.current.key, utf8(plaintext));
  return { kid: ring.current.kid, iv: b64urlEncode(iv), ct: b64urlEncode(new Uint8Array(ct)) };
}

/** Whether `sealed` should be sealed again: under an older secret, or in an older format. */
export function needsReseal(ring: Keyring, sealed: Sealed): boolean {
  return sealed.kid !== ring.current.kid;
}

/**
 * The plaintext of a sealed key; null when no secret in the ring sealed it, it was tampered with, or it was
 * moved to another owner or (v2) endpoint.
 */
export async function unseal(ring: Keyring, sealed: Sealed, binding: Binding): Promise<string | null> {
  const kid = parseKid(sealed.kid);
  const key = kid && ring.byId.get(kid.id);
  const iv = b64urlDecode(sealed.iv);
  const ct = b64urlDecode(sealed.ct);
  if (!kid || !key || !iv || !ct) return null;
  try {
    const pt = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: new Uint8Array(iv), additionalData: additionalData(kid.format, binding) },
      key,
      new Uint8Array(ct),
    );
    return fromUtf8(new Uint8Array(pt));
  } catch {
    return null;
  }
}
