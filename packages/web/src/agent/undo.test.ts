import { expect, test } from "bun:test";
import { dataUndoWrite, dataUrl, fileUndoRequest, markUndone, type UndoneStore, wasUndone } from "./undo";

const ITEM = "itm_1";

test("data paths become URLs; the root's \"\" key has none", () => {
  expect(dataUrl(ITEM, "")).toBe("/api/items/itm_1/data");
  expect(dataUrl(ITEM, "/a/b c")).toBe("/api/items/itm_1/data/a/b%20c");
  expect(dataUrl(ITEM, "/a/")).toBe("/api/items/itm_1/data/a/");
  expect(dataUrl(ITEM, "/")).toBeNull();
});

test("a data undo writes only while the edit is still there", () => {
  const set = { kind: "data", path: "/n", before: { value: 1 }, after: { value: 2 } } as const;
  expect(dataUndoWrite(ITEM, { n: 2 }, set)).toEqual({ method: "PUT", url: "/api/items/itm_1/data/n", json: 1 });
  expect(dataUndoWrite(ITEM, { n: 3 }, set)).toBe("changed");
  // Added by the agent (nothing before): deleted again.
  const added = { kind: "data", path: "/a/new", after: { value: { x: 1 } } } as const;
  expect(dataUndoWrite(ITEM, { a: { new: { x: 1 } } }, added)).toEqual({ method: "DELETE", url: "/api/items/itm_1/data/a/new" });
  // Deleted by the agent (nothing after): back only while still gone, its parent maybe too.
  const deleted = { kind: "data", path: "/gone/x", before: { value: "v" } } as const;
  expect(dataUndoWrite(ITEM, {}, deleted)).toEqual({ method: "PUT", url: "/api/items/itm_1/data/gone/x", json: "v" });
  expect(dataUndoWrite(ITEM, { gone: { x: "w" } }, deleted)).toBe("changed");
});

test("the root's \"\" key is put back through the whole root, not the root itself", () => {
  const u = { kind: "data", path: "/", before: { value: "old" }, after: { value: "new" } } as const;
  expect(dataUndoWrite(ITEM, { "": "new", other: 1 }, u)).toEqual({ method: "PUT", url: "/api/items/itm_1/data", json: { "": "old", other: 1 } });
  expect(dataUndoWrite(ITEM, { "": "newer" }, u)).toBe("changed");
  const added = { kind: "data", path: "/", after: { value: 1 } } as const;
  expect(dataUndoWrite(ITEM, { "": 1, keep: true }, added)).toEqual({ method: "PUT", url: "/api/items/itm_1/data", json: { keep: true } });
});

test("a file undo writes only while the file is as the agent left it", () => {
  // Edited: the text before goes back, at the agent's etag.
  expect(fileUndoRequest(ITEM, { kind: "file", path: "src/a b.js", etag: "e2", before: { text: "old" } })).toEqual({
    method: "PUT",
    url: "/api/items/itm_1/files/src/a%20b.js",
    headers: { "If-Match": '"e2"', "Content-Type": "text/plain; charset=utf-8" },
    body: "old",
  });
  // Created: deleted again. Deleted: put back while still gone.
  expect(fileUndoRequest(ITEM, { kind: "file", path: "x.css", etag: "e2" })).toEqual({ method: "DELETE", url: "/api/items/itm_1/files/x.css", headers: { "If-Match": '"e2"' } });
  expect(fileUndoRequest(ITEM, { kind: "file", path: "index.html", before: { text: "<p>" } })).toMatchObject({ method: "PUT", headers: { "If-None-Match": "*" }, body: "<p>" });
});

test("undone edits are remembered per item and call, the newest kept", () => {
  const map = new Map<string, string>();
  const s: UndoneStore = { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => void map.set(k, v) };
  expect(wasUndone(ITEM, "tcall_1", s)).toBe(false);
  markUndone(ITEM, "tcall_1", s);
  expect(wasUndone(ITEM, "tcall_1", s)).toBe(true);
  expect(wasUndone("itm_2", "tcall_1", s)).toBe(false);
  for (let i = 0; i < 600; i++) markUndone(ITEM, `c${i}`, s);
  expect(wasUndone(ITEM, "tcall_1", s)).toBe(false);
  expect(wasUndone(ITEM, "c599", s)).toBe(true);
  // Garbage or no storage: nothing undone, nothing thrown.
  map.set("gunk.agent.undone", "{");
  expect(wasUndone(ITEM, "c599", s)).toBe(false);
  expect(wasUndone(ITEM, "c599", null)).toBe(false);
  markUndone(ITEM, "x", null);
});
