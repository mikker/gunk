import { describe, expect, test } from "bun:test";
import { contentTypeFor, normalizeFilePath } from "./paths";

describe("normalizeFilePath", () => {
  test("accepts relative POSIX paths", () => {
    for (const p of ["index.html", "assets/app.js", "a/b/c.d.e", "_other/x", "sub/_data", ".well-known/x", "a..b"]) {
      expect(normalizeFilePath(p)).toEqual({ ok: true, path: p });
    }
  });
  test("NFC-normalizes", () => {
    const nfd = "cafe\u0301.txt";
    expect(normalizeFilePath(nfd)).toEqual({ ok: true, path: "caf\u00e9.txt" });
  });
  test("rejects unsafe paths", () => {
    const bad = [
      "",
      "/abs",
      "a//b",
      "dir/",
      "..",
      "a/../b",
      "./a",
      "a/.",
      "a\u0000b",
      "a\nb",
      "a\\b",
      "_data",
      "_data/x",
      "_text",
      "_ws",
      "_yjs",
      "_meta/y",
      "x".repeat(1025),
      "é".repeat(513),
    ];
    for (const p of bad) expect(normalizeFilePath(p).ok).toBe(false);
  });
  test("1024 bytes is the limit", () => {
    expect(normalizeFilePath("x".repeat(1024)).ok).toBe(true);
    expect(normalizeFilePath("é".repeat(512)).ok).toBe(true);
  });
});

test("contentTypeFor", () => {
  expect(contentTypeFor("a/index.HTML")).toBe("text/html; charset=utf-8");
  expect(contentTypeFor("x.svg")).toBe("image/svg+xml");
  expect(contentTypeFor("noext")).toBe("application/octet-stream");
});
