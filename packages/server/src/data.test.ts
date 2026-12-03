import { describe, expect, test } from "bun:test";
import { fromUtf8 } from "@toilet/shared";
import { applyDataWrite, chunkBytes, concatBytes, dataState } from "./data";

describe("applyDataWrite", () => {
  test("applies ops, bumps rev, keeps json in step", () => {
    const s = dataState("{}", 0);
    const r = applyDataWrite(s, { op: { op: "set", path: "/todos/t1", value: { done: false } } }, 1000);
    expect(r.ok).toBe(true);
    expect(s.rev).toBe(1);
    expect(s.root).toEqual({ todos: { t1: { done: false } } });
    expect(s.json).toBe(JSON.stringify(s.root));
    if (r.ok) expect(fromUtf8(r.value.bytes)).toBe(s.json);
    const p = applyDataWrite(s, { op: { op: "push", path: "/list", value: 1 } }, 1000);
    expect(p.ok && p.value.index).toBe(0);
    expect(s.rev).toBe(2);
  });

  test("ifRev mismatch is a conflict on any op", () => {
    const s = dataState('{"a":1}', 5);
    const r = applyDataWrite(s, { op: { op: "merge", path: "", value: { b: 2 } }, ifRev: 4 }, 1000);
    expect(r).toEqual({ ok: false, error: { code: "conflict", message: expect.any(String), details: { dataRev: 5 } } });
    expect(s.rev).toBe(5);
    expect(applyDataWrite(s, { op: { op: "merge", path: "", value: { b: 2 } }, ifRev: 5 }, 1000).ok).toBe(true);
  });

  test("PUT on the root or an object needs ifRev; on a primitive it doesn't", () => {
    const s = dataState('{"obj":{"x":1},"n":1}', 3);
    const code = (r: ReturnType<typeof applyDataWrite>) => (r.ok ? "ok" : r.error.code);
    expect(code(applyDataWrite(s, { op: { op: "set", path: "", value: {} }, put: true }, 1000))).toBe("precondition_required");
    expect(code(applyDataWrite(s, { op: { op: "set", path: "/obj", value: 2 }, put: true }, 1000))).toBe("precondition_required");
    expect(code(applyDataWrite(s, { op: { op: "set", path: "/n", value: 2 }, put: true }, 1000))).toBe("ok");
    expect(code(applyDataWrite(s, { op: { op: "set", path: "/new", value: {} }, put: true }, 1000))).toBe("ok");
    expect(code(applyDataWrite(s, { op: { op: "set", path: "", value: {} }, put: true, ifRev: s.rev }, 1000))).toBe("ok");
    // A non-PUT set (`_ws`, MCP) on an object needs no ifRev, but on the root it does.
    expect(code(applyDataWrite(s, { op: { op: "set", path: "/new", value: 3 } }, 1000))).toBe("ok");
    expect(code(applyDataWrite(s, { op: { op: "set", path: "", value: {} } }, 1000))).toBe("precondition_required");
    expect(code(applyDataWrite(s, { op: { op: "set", path: "", value: {} }, ifRev: s.rev }, 1000))).toBe("ok");
  });

  test("op errors map to their codes and leave state alone", () => {
    const s = dataState('{"n":1}', 1);
    const r1 = applyDataWrite(s, { op: { op: "set", path: "/n/x", value: 1 } }, 1000);
    expect(!r1.ok && r1.error.code).toBe("conflict");
    const r2 = applyDataWrite(s, { op: { op: "del", path: "/nope" } }, 1000);
    expect(!r2.ok && r2.error.code).toBe("not_found");
    const r3 = applyDataWrite(s, { op: { op: "set", path: "bad", value: 1 } }, 1000);
    expect(!r3.ok && r3.error.code).toBe("bad_request");
    expect(s).toEqual(dataState('{"n":1}', 1));
  });

  test("over the size limit is too_large and rolls back in-place mutations", () => {
    const s = dataState('{"a":{"b":1}}', 1);
    const r = applyDataWrite(s, { op: { op: "merge", path: "/a", value: { big: "x".repeat(100) } } }, 50);
    expect(!r.ok && r.error.code).toBe("too_large");
    expect(s.root).toEqual({ a: { b: 1 } });
    expect(s.rev).toBe(1);
  });
});

test("chunkBytes / concatBytes round-trip, splitting mid code point is fine", () => {
  const bytes = new TextEncoder().encode("héllo 😀 wörld".repeat(10));
  const chunks = chunkBytes(bytes, 7);
  expect(chunks.every((c) => c.byteLength <= 7)).toBe(true);
  expect(fromUtf8(concatBytes(chunks))).toBe("héllo 😀 wörld".repeat(10));
  expect(chunkBytes(new Uint8Array(0), 7)).toHaveLength(1);
});
