import { describe, expect, test } from "bun:test";
import {
  formatLinkToken,
  hashApiToken,
  hashLinkSecret,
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
  test("hash is stable and secret-specific", async () => {
    const a = mintLinkSecret();
    expect(await hashLinkSecret(a)).toBe(await hashLinkSecret(a));
    expect(await hashLinkSecret(a)).not.toBe(await hashLinkSecret(mintLinkSecret()));
  });
});

describe("API tokens", () => {
  test("mint, shape, hash", async () => {
    const t = mintApiToken();
    expect(t.startsWith("ts_")).toBe(true);
    expect(isApiTokenShape(t)).toBe(true);
    expect(isApiTokenShape("ts_short")).toBe(false);
    expect(await hashApiToken(t)).toHaveLength(43);
    expect(await hashApiToken(t)).not.toBe(await hashLinkSecret(t));
  });
  test("parseBearer", () => {
    expect(parseBearer("Bearer ts_abc")).toBe("ts_abc");
    expect(parseBearer("bearer  ts_abc ")).toBe("ts_abc");
    expect(parseBearer("Basic abc")).toBeNull();
    expect(parseBearer(null)).toBeNull();
  });
});
