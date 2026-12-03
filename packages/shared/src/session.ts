// Owner session cookie (PLAN §4.2): `gunk_session=<b64url(JSON {e, n})>.<sig>`,
// HttpOnly; SameSite=Lax; Path=/; Secure when the request is https.
// Rotating SIGNING_KEY logs every session out.

import { b64urlDecode, b64urlEncode, fromUtf8, randomBytes, timingSafeEqual, utf8 } from "./encoding";
import { hmacB64url, type SigningKey } from "./signing";

export const SESSION_COOKIE = "gunk_session";
export const SESSION_SIG_LENGTH = 43;

export type SessionPayload = {
  /** Expiry, seconds since epoch. */
  e: number;
  /** Random nonce, so two sessions never share a value. */
  n: string;
};

export async function signSession(key: SigningKey, expiresAtMs: number): Promise<string> {
  const payload: SessionPayload = { e: Math.floor(expiresAtMs / 1000), n: b64urlEncode(randomBytes(12)) };
  const body = b64urlEncode(utf8(JSON.stringify(payload)));
  return `${body}.${await hmacB64url(key, "session", body, SESSION_SIG_LENGTH)}`;
}

/** Returns the payload of a valid, unexpired session value, else null. */
export async function verifySession(
  key: SigningKey,
  value: string | null | undefined,
  nowMs: number = Date.now(),
): Promise<SessionPayload | null> {
  if (!value) return null;
  const dot = value.indexOf(".");
  if (dot <= 0 || dot !== value.lastIndexOf(".")) return null;
  const body = value.slice(0, dot);
  const sig = value.slice(dot + 1);
  if (sig.length !== SESSION_SIG_LENGTH) return null;
  if (!timingSafeEqual(sig, await hmacB64url(key, "session", body, SESSION_SIG_LENGTH))) return null;
  const bytes = b64urlDecode(body);
  if (!bytes) return null;
  let p: unknown;
  try {
    p = JSON.parse(fromUtf8(bytes));
  } catch {
    return null;
  }
  if (typeof p !== "object" || p === null) return null;
  const { e, n } = p as Record<string, unknown>;
  if (!Number.isSafeInteger(e) || typeof n !== "string") return null;
  if ((e as number) * 1000 <= nowMs) return null;
  return { e: e as number, n };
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
