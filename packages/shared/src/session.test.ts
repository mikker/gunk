import { describe, expect, test } from "bun:test";
import {
  OAUTH_COOKIE,
  oauthClearCookie,
  oauthSetCookie,
  readCookie,
  SESSION_COOKIE,
  sessionClearCookie,
  sessionSetCookie,
  signOAuthState,
  signSession,
  verifyOAuthState,
  verifySession,
  type OAuthStatePayload,
} from "./session";
import { b64urlEncode, utf8 } from "./encoding";
import { hmacB64url, importSigningKey, type SigningKey } from "./signing";
import { signCapability } from "./capability";
import { mintId } from "./id";
import { LEGACY_OWNER_ID } from "./principal";

const key = await importSigningKey("test-key");
const now = 1_800_000_000_000;

/** A value signed with the session purpose, any payload (legacy cookies, junk shapes). */
async function signRaw(k: SigningKey, payload: unknown, purpose: "session" | "oauth" = "session"): Promise<string> {
  const body = b64urlEncode(utf8(JSON.stringify(payload)));
  return `${body}.${await hmacB64url(k, purpose, body, 43)}`;
}

describe("session cookie", () => {
  test("signs { u, v, e, n } and verifies until expiry", async () => {
    const v = await signSession(key, { uid: "usr_01abc", version: 3, expiresAtMs: now + 60_000 });
    const p = await verifySession(key, v, now);
    expect(p).toMatchObject({ u: "usr_01abc", v: 3, e: (now + 60_000) / 1000 });
    expect(Object.keys(p!).sort()).toEqual(["e", "n", "u", "v"]);
    expect(await verifySession(key, v, now + 60_000)).toBeNull();
  });
  test("two sessions never share a value", async () => {
    const a = await signSession(key, { uid: "usr_x", version: 0, expiresAtMs: now + 60_000 });
    const b = await signSession(key, { uid: "usr_x", version: 0, expiresAtMs: now + 60_000 });
    expect(a).not.toBe(b);
  });
  test("a legacy { e, n } cookie verifies as usr_owner, version 0", async () => {
    // What signSession wrote before PLAN-AUTH.
    const legacy = await signRaw(key, { e: now / 1000 + 60, n: "abcdefghijklmnop" });
    expect(await verifySession(key, legacy, now)).toEqual({ u: LEGACY_OWNER_ID, v: 0, e: now / 1000 + 60, n: "abcdefghijklmnop" });
    expect(await verifySession(key, legacy, now + 61_000)).toBeNull();
  });
  test("rejects other shapes", async () => {
    const e = now / 1000 + 60;
    for (const bad of [
      { u: "usr_x", e, n: "n" }, //                    3 keys
      { v: 0, e, n: "n" },
      { u: "", v: 0, e, n: "n" },
      { u: "usr_x", v: -1, e, n: "n" },
      { u: "usr_x", v: 1.5, e, n: "n" },
      { u: 7, v: 0, e, n: "n" },
      { u: "usr_x", v: 0, e, n: "n", x: 1 },
      { e: "soon", n: "n" },
      { e, n: 1 },
      [e, "n"],
    ]) {
      expect([bad, await verifySession(key, await signRaw(key, bad), now)]).toEqual([bad, null]);
    }
  });
  test("signSession refuses a bad payload", async () => {
    await expect(signSession(key, { uid: "", version: 0, expiresAtMs: now })).rejects.toThrow();
    await expect(signSession(key, { uid: "u", version: -1, expiresAtMs: now })).rejects.toThrow();
  });
  test("rejects other keys, tampering, junk", async () => {
    const v = await signSession(key, { uid: "usr_x", version: 0, expiresAtMs: now + 60_000 });
    expect(await verifySession(await importSigningKey("x"), v, now)).toBeNull();
    expect(await verifySession(key, "A" + v.slice(1), now)).toBeNull();
    expect(await verifySession(key, "", now)).toBeNull();
    expect(await verifySession(key, "a.b", now)).toBeNull();
  });
  test("a capability or OAuth state never verifies as a session (domain separation)", async () => {
    const cap = await signCapability(key, { i: await mintId(key), r: "owner", v: 0, e: now / 1000 + 60, u: "usr_x" });
    expect(await verifySession(key, cap, now)).toBeNull();
    const legacyShapedOAuth = await signRaw(key, { e: now / 1000 + 60, n: "n" }, "oauth");
    expect(await verifySession(key, legacyShapedOAuth, now)).toBeNull();
  });
  test("Set-Cookie attributes", () => {
    expect(sessionSetCookie("v", { secure: true, maxAgeSeconds: 10 })).toBe(
      `${SESSION_COOKIE}=v; Path=/; HttpOnly; SameSite=Lax; Max-Age=10; Secure`,
    );
    expect(sessionSetCookie("v", { secure: false, maxAgeSeconds: 10 })).not.toContain("Secure");
    expect(sessionClearCookie({ secure: false })).toContain("Max-Age=0");
  });
  test("readCookie", () => {
    expect(readCookie("a=1; goop_session=xyz.abc; b=2", SESSION_COOKIE)).toBe("xyz.abc");
    expect(readCookie("a=1", SESSION_COOKIE)).toBeNull();
    expect(readCookie(null, SESSION_COOKIE)).toBeNull();
  });
});

describe("OAuth state cookie", () => {
  const state: OAuthStatePayload = { s: "state123", pv: "verifier", r: "/_/items/x", m: "login", x: now / 1000 + 600 };
  test("signs and verifies until expiry, with and without an invite", async () => {
    const v = await signOAuthState(key, state);
    expect(await verifyOAuthState(key, v, now)).toEqual(state);
    expect(await verifyOAuthState(key, v, now + 600_000)).toBeNull();
    const withInv = { ...state, m: "link" as const, inv: "inv_abc.secret" };
    expect(await verifyOAuthState(key, await signOAuthState(key, withInv), now)).toEqual(withInv);
  });
  test("a session never verifies as OAuth state, nor the reverse", async () => {
    const session = await signSession(key, { uid: "usr_x", version: 0, expiresAtMs: now + 60_000 });
    expect(await verifyOAuthState(key, session, now)).toBeNull();
    const asSession = await signRaw(key, state, "session");
    expect(await verifyOAuthState(key, asSession, now)).toBeNull();
    expect(await verifySession(key, await signOAuthState(key, state), now)).toBeNull();
  });
  test("rejects bad shapes and tampering", async () => {
    for (const bad of [{ ...state, m: "admin" }, { ...state, x: "later" }, { ...state, extra: 1 }, { ...state, inv: 5 }]) {
      expect(await verifyOAuthState(key, await signRaw(key, bad, "oauth"), now)).toBeNull();
    }
    const v = await signOAuthState(key, state);
    expect(await verifyOAuthState(key, "A" + v.slice(1), now)).toBeNull();
    expect(await verifyOAuthState(await importSigningKey("other"), v, now)).toBeNull();
    await expect(signOAuthState(key, { ...state, m: "x" as "login" })).rejects.toThrow();
  });
  test("Set-Cookie attributes", () => {
    expect(oauthSetCookie("v", { secure: true })).toBe(`${OAUTH_COOKIE}=v; Path=/api/auth/; HttpOnly; SameSite=Lax; Max-Age=600; Secure`);
    expect(oauthClearCookie({ secure: false })).toBe(`${OAUTH_COOKIE}=; Path=/api/auth/; HttpOnly; SameSite=Lax; Max-Age=0`);
  });
});
