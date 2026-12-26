import { expect, test } from "bun:test";
import { fileChange, fileUndo, isTextType, lineChange, MAX_UNDO_FILE_BYTES, replaceOnce } from "./agent-file-text";

test("text types: text/*, JSON, JavaScript, XML and SVG; not images, fonts or unknown bytes", () => {
  for (const t of ["text/html; charset=utf-8", "text/css", "text/javascript; charset=utf-8", "application/json; charset=utf-8", "application/manifest+json", "image/svg+xml", "application/xml"]) {
    expect([t, isTextType(t)]).toEqual([t, true]);
  }
  for (const t of ["image/png", "font/woff2", "application/octet-stream", "application/wasm", "application/pdf"]) expect([t, isTextType(t)]).toEqual([t, false]);
});

test("lineChange counts whole lines between the common start and end", () => {
  expect(lineChange("a\nb\nc\n", "a\nB\nc\n")).toEqual({ added: 1, removed: 1 });
  expect(lineChange("a\nc", "a\nb1\nb2\nc")).toEqual({ added: 2, removed: 0 });
  expect(lineChange("", "x\ny\n")).toEqual({ added: 2, removed: 0 });
  expect(lineChange("x\ny", "")).toEqual({ added: 0, removed: 2 });
  expect(lineChange("same", "same")).toEqual({ added: 0, removed: 0 });
  // A repeated line at the edge isn't counted twice.
  expect(lineChange("a\na", "a")).toEqual({ added: 0, removed: 1 });
});

test("fileChange says created and deleted", () => {
  expect(fileChange("a.js", null, "x")).toEqual({ path: "a.js", added: 1, removed: 0, created: true });
  expect(fileChange("a.js", "x\ny", null)).toEqual({ path: "a.js", added: 0, removed: 2, deleted: true });
});

test("fileUndo carries the text before, within the cap", () => {
  expect(fileUndo("a.js", "e2", "old")).toEqual({ kind: "file", path: "a.js", etag: "e2", before: { text: "old" } });
  // Created: Undo deletes it while it's still at e2.
  expect(fileUndo("a.js", "e2", null)).toEqual({ kind: "file", path: "a.js", etag: "e2" });
  // Deleted: Undo puts it back while there's still none.
  expect(fileUndo("a.js", null, "old")).toEqual({ kind: "file", path: "a.js", before: { text: "old" } });
  expect(fileUndo("a.js", "e2", undefined)).toBeNull();
  expect(fileUndo("a.js", "e2", "x".repeat(MAX_UNDO_FILE_BYTES + 1))).toBeNull();
});

test("replaceOnce", () => {
  expect(replaceOnce("a b a", "b", "c")).toBe("a c a");
  expect(replaceOnce("a b a", "a", "c")).toEqual({ found: 2 });
  expect(replaceOnce("a", "z", "c")).toEqual({ found: 0 });
});
