import { describe, expect, test } from "bun:test";
import { readCookie, SESSION_COOKIE, sessionClearCookie, sessionSetCookie, signSession, verifySession } from "./session";
import { importSigningKey } from "./signing";
import { signCapability } from "./capability";
import { mintId } from "./id";

const key = await importSigningKey("test-key");
const now = 1_800_000_000_000;

describe("session cookie", () => {
  test("signs and verifies until expiry", async () => {
    const v = await signSession(key, now + 60_000);
    expect(await verifySession(key, v, now)).toMatchObject({ e: (now + 60_000) / 1000 });
    expect(await verifySession(key, v, now + 60_000)).toBeNull();
  });
  test("rejects other keys, tampering, junk", async () => {
    const v = await signSession(key, now + 60_000);
    expect(await verifySession(await importSigningKey("x"), v, now)).toBeNull();
    expect(await verifySession(key, "A" + v.slice(1), now)).toBeNull();
    expect(await verifySession(key, "", now)).toBeNull();
    expect(await verifySession(key, "a.b", now)).toBeNull();
  });
  test("a capability never verifies as a session (domain separation)", async () => {
    const cap = await signCapability(key, { i: await mintId(key), r: "write", v: 0, e: now / 1000 + 60 });
    expect(await verifySession(key, cap, now)).toBeNull();
  });
  test("Set-Cookie attributes", () => {
    expect(sessionSetCookie("v", { secure: true, maxAgeSeconds: 10 })).toBe(
      `${SESSION_COOKIE}=v; Path=/; HttpOnly; SameSite=Lax; Max-Age=10; Secure`,
    );
    expect(sessionSetCookie("v", { secure: false, maxAgeSeconds: 10 })).not.toContain("Secure");
    expect(sessionClearCookie({ secure: false })).toContain("Max-Age=0");
  });
  test("readCookie", () => {
    expect(readCookie("a=1; gunk_session=xyz.abc; b=2", SESSION_COOKIE)).toBe("xyz.abc");
    expect(readCookie("a=1", SESSION_COOKIE)).toBeNull();
    expect(readCookie(null, SESSION_COOKIE)).toBeNull();
  });
});
