import { describe, expect, test } from "bun:test";
import { filesKey } from "./types";
import { contentTypeFor, MAX_FILE_PATH_BYTES, normalizeFilePath } from "./paths";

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
      "_manifest",
      "_icon/192",
      "x".repeat(980),
      "é".repeat(490),
    ];
    for (const p of bad) expect(normalizeFilePath(p).ok).toBe(false);
  });
  test("979 bytes is the limit: the path plus items/<32-char id>/files/ fits R2's 1024-byte key", () => {
    expect(MAX_FILE_PATH_BYTES).toBe(979);
    expect(new TextEncoder().encode(filesKey("A".repeat(32), "x".repeat(979))).byteLength).toBe(1024);
    expect(normalizeFilePath("x".repeat(979)).ok).toBe(true);
    expect(normalizeFilePath("x".repeat(980))).toEqual({ ok: false, reason: "path longer than 979 bytes" });
    expect(normalizeFilePath("é".repeat(489) + "x").ok).toBe(true);
    expect(normalizeFilePath("é".repeat(490)).ok).toBe(false);
  });
});

test("contentTypeFor", () => {
  expect(contentTypeFor("a/index.HTML")).toBe("text/html; charset=utf-8");
  expect(contentTypeFor("x.svg")).toBe("image/svg+xml");
  expect(contentTypeFor("noext")).toBe("application/octet-stream");
});
