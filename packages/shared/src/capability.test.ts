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
const payload: CapabilityPayload = { i: id, r: "write", v: 3, e: now / 1000 + 3600 };

describe("owner capability", () => {
  test("signs b64url(payload).sig and verifies", async () => {
    const cap = await signCapability(key, payload);
    expect(cap).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{22}$/);
    expect(await verifyCapability(key, cap, now)).toEqual({ ok: true, payload });
    expect(parseCapability(cap)?.payload).toEqual(payload);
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
    const enc = (o: unknown) => btoa(JSON.stringify(o)).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_") + "." + "A".repeat(22);
    expect(parseCapability(enc({ ...payload, r: "admin" }))).toBeNull();
    expect(parseCapability(enc({ ...payload, x: 1 }))).toBeNull();
    expect(parseCapability(enc({ ...payload, i: "nope" }))).toBeNull();
    expect(parseCapability(enc({ ...payload, v: -1 }))).toBeNull();
    expect(parseCapability(enc(payload))).not.toBeNull();
  });
  test("signCapability refuses a bad payload", async () => {
    await expect(signCapability(key, { ...payload, i: "x" })).rejects.toThrow();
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
    expect(t.startsWith("ts_")).toBe(true);
    expect(isApiTokenShape(t)).toBe(true);
    expect(isApiTokenShape("ts_short")).toBe(false);
    expect(await hashApiToken(t)).toHaveLength(43);
  });
  test("parseBearer", () => {
    expect(parseBearer("Bearer ts_abc")).toBe("ts_abc");
    expect(parseBearer("bearer  ts_abc ")).toBe("ts_abc");
    expect(parseBearer("Basic abc")).toBeNull();
    expect(parseBearer(null)).toBeNull();
  });
});
