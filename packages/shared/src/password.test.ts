import { describe, expect, test } from "bun:test";
import { b64urlEncode, utf8 } from "./encoding";
import { LIMITS } from "./limits";
import { DUMMY_PASSWORD_HASH, hashPassword, parsePasswordHash, passwordProblem, pbkdf2Sha256, verifyPassword } from "./password";

const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");

describe("PBKDF2-HMAC-SHA256 test vectors", () => {
  // RFC 7914 §11 (P="passwd", S="salt", c=1, dkLen=64).
  test("RFC 7914, c=1", async () => {
    expect(hex(await pbkdf2Sha256("passwd", utf8("salt"), 1, 64))).toBe(
      "55ac046e56e3089fec1691c22544b605f94185216dde0465e68b9d57c20dacbc49ca9cccf179b645991664b39d77ef317c71b845b1e30bd509112041d3a19783",
    );
  });
  // Widely published PBKDF2-HMAC-SHA256 vectors (the RFC 6070 inputs, SHA-256).
  test("password/salt, c=1, 2, 4096", async () => {
    expect(hex(await pbkdf2Sha256("password", utf8("salt"), 1))).toBe("120fb6cffcf8b32c43e7225256c4f837a86548c92ccc35480805987cb70be17b");
    expect(hex(await pbkdf2Sha256("password", utf8("salt"), 2))).toBe("ae4d0c95af6b46d32d0adff928f06dd02a303f8ef3c251dfd6e2d85a95474c43");
    expect(hex(await pbkdf2Sha256("password", utf8("salt"), 4096))).toBe("c5e478d59288c841aa530db6845c4c8d962893a001ce4e11a4963873aa98134a");
  });
  test("a fixed salt gives the stored format", async () => {
    const stored = await hashPassword("password", { iterations: 4096, salt: utf8("salt") });
    expect(stored).toBe(`pbkdf2-sha256$4096$${b64urlEncode(utf8("salt"))}$${b64urlEncode(await pbkdf2Sha256("password", utf8("salt"), 4096))}`);
  });
});

describe("hash and verify", () => {
  test("defaults to LIMITS.pbkdf2Iterations and a random salt", async () => {
    const a = await hashPassword("correct horse battery");
    const b = await hashPassword("correct horse battery");
    expect(a).not.toBe(b);
    expect(parsePasswordHash(a)?.iterations).toBe(100_000);
    expect(LIMITS.pbkdf2Iterations).toBe(100_000);
    expect(await verifyPassword("correct horse battery", a)).toEqual({ ok: true, rehash: false });
    expect(await verifyPassword("correct horse batterz", a)).toEqual({ ok: false, rehash: false });
  });
  test("an older iteration count matches and asks for a rehash", async () => {
    const old = await hashPassword("pässwörd ✓ long", { iterations: 1000 });
    expect(await verifyPassword("pässwörd ✓ long", old)).toEqual({ ok: true, rehash: true });
    expect(await verifyPassword("passwort ✓ long", old)).toEqual({ ok: false, rehash: false });
  });
  test("malformed stored hashes never match", async () => {
    const good = await hashPassword("x".repeat(12), { iterations: 10 });
    const [scheme, iter, salt, hash] = good.split("$");
    for (const bad of [
      "",
      "plain",
      `bcrypt$${iter}$${salt}$${hash}`,
      `${scheme}$0$${salt}$${hash}`,
      `${scheme}$010$${salt}$${hash}`,
      `${scheme}$10$$${hash}`,
      `${scheme}$10$${salt}$${hash!.slice(1)}`,
      `${scheme}$10$${salt}$${hash}$x`,
      `${scheme}$10$${salt}!$${hash}`,
    ]) {
      expect([bad, await verifyPassword("x".repeat(12), bad)]).toEqual([bad, { ok: false, rehash: false }]);
    }
    expect(await verifyPassword("x".repeat(12), good)).toEqual({ ok: true, rehash: true });
  });
  test("the dummy hash is well-formed and matches nothing obvious", async () => {
    expect(parsePasswordHash(DUMMY_PASSWORD_HASH)?.iterations).toBe(LIMITS.pbkdf2Iterations);
    expect((await verifyPassword("", DUMMY_PASSWORD_HASH)).ok).toBe(false);
  });
});

test("passwordProblem checks length only, in code points", () => {
  expect(passwordProblem("a".repeat(9))).toContain("at least 10");
  expect(passwordProblem("a".repeat(10))).toBeNull();
  expect(passwordProblem("😀".repeat(10))).toBeNull(); // 20 UTF-16 units, 10 code points
  expect(passwordProblem("😀".repeat(9))).toContain("at least");
  expect(passwordProblem("a".repeat(256))).toBeNull();
  expect(passwordProblem("a".repeat(257))).toContain("at most 256");
});
