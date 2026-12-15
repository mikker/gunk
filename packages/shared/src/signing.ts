// One HMAC-SHA256 key (SIGNING_KEY) signs IDs, capabilities, session cookies and
// the OAuth state cookie, and derives link-token secrets.
// Each use has its own purpose label, so a signature made for one can never
// verify as another (domain separation).

import { b64urlEncode, utf8 } from "./encoding";

export type SigningKey = CryptoKey;

export type SigningPurpose = "id" | "cap" | "session" | "link" | "oauth" | "links-cursor";

/** Imports the SIGNING_KEY secret (any non-empty string; 32+ random bytes recommended). */
export async function importSigningKey(secret: string): Promise<SigningKey> {
  if (!secret) throw new Error("SIGNING_KEY is empty");
  return crypto.subtle.importKey(
    "raw",
    utf8(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
}

/** HMAC-SHA256 over `gunk:<purpose>:<message>`, as unpadded base64url, truncated to `chars`. */
export async function hmacB64url(
  key: SigningKey,
  purpose: SigningPurpose,
  message: string,
  chars = 43,
): Promise<string> {
  const sig = await crypto.subtle.sign("HMAC", key, utf8(`gunk:${purpose}:${message}`));
  return b64urlEncode(new Uint8Array(sig)).slice(0, chars);
}
