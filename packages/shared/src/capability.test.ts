import { describe, expect, test } from "bun:test";
import {
  deriveLinkSecret,
  formatLinkToken,
  hashApiToken,
  linkSecretMatches,
  isApiTokenShape,
  mintApiToken,
  mintLinkSecret,
  parseBearer,
  parseCapability,
  parseLinkToken,
  signCapability,
  verifyCapability,
  type CapabilityPayload,
} from "./capability";
import { mintId } from "./id";
import { importSigningKey } from "./signing";

const key = await importSigningKey("test-key");
const id = await mintId(key);
const now = 1_800_000_000_000;
const payload: CapabilityPayload = { i: id, r: "owner", v: 3, e: now / 1000 + 3600, u: "usr_01j9abc" };

const enc = (o: unknown) => btoa(JSON.stringify(o)).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
/** A cap as signCapability wrote it before PLAN-AUTH: {i, r: "read"|"write", v, e}. */
async function signLegacy(p: { i: string; r: "read" | "write"; v: number; e: number }): Promise<string> {
  const { hmacB64url } = await import("./signing");
  const body = enc({ i: p.i, r: p.r, v: p.v, e: p.e });
  return `${body}.${await hmacB64url(key, "cap", body, 22)}`;
}

describe("owner capability", () => {
  test("signs b64url(payload).sig and verifies", async () => {
    const cap = await signCapability(key, payload);
    expect(cap).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{22}$/);
    expect(await verifyCapability(key, cap, now)).toEqual({ ok: true, payload });
    expect(parseCapability(cap)).toMatchObject({ payload, legacy: false });
    for (const r of ["owner", "edit", "view"] as const) {
      expect(await verifyCapability(key, await signCapability(key, { ...payload, r }), now)).toEqual({ ok: true, payload: { ...payload, r } });
    }
  });
  test("legacy 4-key caps still verify: read -> view, write -> owner, as usr_owner", async () => {
    const e = now / 1000 + 3600;
    const w = await signLegacy({ i: id, r: "write", v: 3, e });
    const r = await signLegacy({ i: id, r: "read", v: 3, e });
    expect(await verifyCapability(key, w, now)).toEqual({ ok: true, payload: { i: id, r: "owner", v: 3, e, u: "usr_owner" } });
    expect(await verifyCapability(key, r, now)).toEqual({ ok: true, payload: { i: id, r: "view", v: 3, e, u: "usr_owner" } });
    expect(parseCapability(w)?.legacy).toBe(true);
    expect(await verifyCapability(key, w, (e + 1) * 1000)).toEqual({ ok: false, reason: "expired" });
    // The signature covers the original body, not the normalized payload.
    const forged = enc({ i: id, r: "write", v: 4, e }) + "." + w.split(".")[1];
    expect(await verifyCapability(key, forged, now)).toEqual({ ok: false, reason: "bad_signature" });
  });
  test("rejects expiry, other keys, tampering and junk", async () => {
    const cap = await signCapability(key, payload);
    expect(await verifyCapability(key, cap, (payload.e + 1) * 1000)).toEqual({ ok: false, reason: "expired" });
    expect(await verifyCapability(await importSigningKey("x"), cap, now)).toEqual({ ok: false, reason: "bad_signature" });
    const forged = (await signCapability(key, { ...payload, v: 4 })).split(".")[0] + "." + cap.split(".")[1];
    expect(await verifyCapability(key, forged, now)).toEqual({ ok: false, reason: "bad_signature" });
    for (const junk of ["", ".", "abc", "a.b.c", cap + "x"]) {
      expect((await verifyCapability(key, junk, now)).ok).toBe(false);
    }
  });
  test("parse rejects payloads of the wrong shape", async () => {
    const capOf = (o: unknown) => enc(o) + "." + "A".repeat(22);
    const { u: _u, ...four } = payload;
    expect(parseCapability(capOf({ ...payload, r: "admin" }))).toBeNull();
    expect(parseCapability(capOf({ ...payload, r: "write" }))).toBeNull(); //  legacy role, new shape
    expect(parseCapability(capOf({ ...four, r: "owner" }))).toBeNull(); //    new role, legacy shape
    expect(parseCapability(capOf({ ...four, r: "write", x: 1 }))).toBeNull();
    expect(parseCapability(capOf({ ...payload, u: "" }))).toBeNull();
    expect(parseCapability(capOf({ ...payload, u: 1 }))).toBeNull();
    expect(parseCapability(capOf({ ...payload, x: 1 }))).toBeNull();
    expect(parseCapability(capOf({ ...payload, i: "nope" }))).toBeNull();
    expect(parseCapability(capOf({ ...payload, v: -1 }))).toBeNull();
    expect(parseCapability(capOf(payload))).not.toBeNull();
    expect(parseCapability(capOf({ ...four, r: "read" }))?.payload).toEqual({ ...four, r: "view", u: "usr_owner" });
  });
  test("signCapability refuses a bad payload", async () => {
    await expect(signCapability(key, { ...payload, i: "x" })).rejects.toThrow();
    await expect(signCapability(key, { ...payload, u: "" })).rejects.toThrow();
    await expect(signCapability(key, { ...payload, r: "write" as "owner" })).rejects.toThrow();
  });
});

describe("link tokens", () => {
  test("format and parse <id>.<secret>", () => {
    const secret = mintLinkSecret();
    expect(secret).toHaveLength(43);
    const token = formatLinkToken(id, secret);
    expect(parseLinkToken(token)).toEqual({ id, secret });
  });
  test("reject bad shapes", () => {
    const secret = mintLinkSecret();
    expect(parseLinkToken(id)).toBeNull();
    expect(parseLinkToken(`${id}.`)).toBeNull();
    expect(parseLinkToken(`nope.${secret}`)).toBeNull();
    expect(parseLinkToken(`${id}.${secret}x`)).toBeNull();
    expect(parseLinkToken(`${id}.${secret.slice(1)}.`)).toBeNull();
  });
  test("derived secrets are stable, token-shaped, and differ by item, kind, generation and key", async () => {
    const s = await deriveLinkSecret(key, id, "view", 0);
    expect(s).toHaveLength(43);
    expect(parseLinkToken(formatLinkToken(id, s))).toEqual({ id, secret: s });
    expect(await deriveLinkSecret(key, id, "view", 0)).toBe(s);
    const others = [
      await deriveLinkSecret(key, id, "edit", 0),
      await deriveLinkSecret(key, id, "view", 1),
      await deriveLinkSecret(key, await mintId(key), "view", 0),
      await deriveLinkSecret(await importSigningKey("other"), id, "view", 0),
    ];
    expect(new Set([s, ...others]).size).toBe(5);
  });
  test("derived secrets don't collide with other signing purposes", async () => {
    // Same key, same message, different purpose label (signing.ts).
    const { hmacB64url } = await import("./signing");
    expect(await deriveLinkSecret(key, id, "view", 0)).not.toBe(await hmacB64url(key, "cap", `${id}:view:0`));
  });
  test("linkSecretMatches only for the current generation", async () => {
    const s = await deriveLinkSecret(key, id, "edit", 2);
    expect(await linkSecretMatches(key, id, "edit", 2, s)).toBe(true);
    expect(await linkSecretMatches(key, id, "edit", 3, s)).toBe(false);
    expect(await linkSecretMatches(key, id, "view", 2, s)).toBe(false);
    expect(await linkSecretMatches(key, id, "edit", 2, mintLinkSecret())).toBe(false);
  });
  test("deriveLinkSecret rejects a bad generation", () => {
    expect(() => deriveLinkSecret(key, id, "view", -1)).toThrow();
    expect(() => deriveLinkSecret(key, id, "view", 1.5)).toThrow();
  });
});

describe("API tokens", () => {
  test("mint, shape, hash", async () => {
    const t = mintApiToken();
    expect(t.startsWith("gk_")).toBe(true);
    expect(isApiTokenShape(t)).toBe(true);
    expect(isApiTokenShape("gk_short")).toBe(false);
    expect(await hashApiToken(t)).toHaveLength(43);
  });
  test("parseBearer", () => {
    expect(parseBearer("Bearer gk_abc")).toBe("gk_abc");
    expect(parseBearer("bearer  gk_abc ")).toBe("gk_abc");
    expect(parseBearer("Basic abc")).toBeNull();
    expect(parseBearer(null)).toBeNull();
  });
});
