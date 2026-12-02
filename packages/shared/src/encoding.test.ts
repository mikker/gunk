import { describe, expect, test } from "bun:test";
import { b64urlDecode, b64urlEncode, randomBytes, sha256b64url, timingSafeEqual, utf8, utf8ByteLength } from "./encoding";

describe("base64url", () => {
  test("round-trips every length", () => {
    for (let n = 0; n < 40; n++) {
      const bytes = randomBytes(n);
      const s = b64urlEncode(bytes);
      expect(s).toMatch(/^[A-Za-z0-9_-]*$/);
      expect(b64urlDecode(s)).toEqual(bytes);
    }
  });
  test("known vector", () => {
    expect(b64urlEncode(utf8("\xff\xfe?>"))).toBe("w7_Dvj8-");
  });
  test("rejects malformed", () => {
    expect(b64urlDecode("ab+c")).toBeNull();
    expect(b64urlDecode("abc=")).toBeNull();
    expect(b64urlDecode("a")).toBeNull();
  });
});

test("timingSafeEqual", () => {
  expect(timingSafeEqual("abc", "abc")).toBe(true);
  expect(timingSafeEqual("abc", "abd")).toBe(false);
  expect(timingSafeEqual("abc", "ab")).toBe(false);
});

test("utf8ByteLength", () => {
  expect(utf8ByteLength("é")).toBe(2);
});

test("sha256b64url", async () => {
  // SHA-256("") = e3b0c442…
  expect(await sha256b64url("")).toBe("47DEQpj8HBSa-_TImW-5JCeuQeRkm5NMpJWZG3hSuFU");
});
