import { describe, expect, test } from "bun:test";
import { ToiletError } from "./errors";
import { applyDataOp, delAt, formatPointer, getAt, isJson, mergeAt, mergePatch, parsePointer, pushAt, setAt, type Json } from "./json";

function code(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (e) {
    return e instanceof ToiletError ? e.code : "other";
  }
  return undefined;
}

describe("RFC 6901 pointers", () => {
  const doc: Json = { foo: ["bar", "baz"], "": 0, "a/b": 1, "c%d": 2, "e^f": 3, "g|h": 4, "i\\j": 5, 'k"l': 6, " ": 7, "m~n": 8 };
  test("RFC 6901 §5 examples", () => {
    const cases: [string, Json][] = [
      ["", doc],
      ["/foo", ["bar", "baz"]],
      ["/foo/0", "bar"],
      ["/", 0],
      ["/a~1b", 1],
      ["/c%d", 2],
      ["/e^f", 3],
      ["/g|h", 4],
      ["/i\\j", 5],
      ['/k"l', 6],
      ["/ ", 7],
      ["/m~0n", 8],
    ];
    for (const [p, v] of cases) expect(getAt(doc, p)).toEqual(v);
  });
  test("missing is undefined", () => {
    expect(getAt(doc, "/nope")).toBeUndefined();
    expect(getAt(doc, "/foo/9")).toBeUndefined();
    expect(getAt(doc, "/foo/01")).toBeUndefined();
    expect(getAt(doc, "/foo/0/x")).toBeUndefined();
    expect(getAt({}, "/toString")).toBeUndefined();
  });
  test("parse/format round trip and bad escapes", () => {
    expect(parsePointer("/a~1b/~0")).toEqual(["a/b", "~"]);
    expect(formatPointer(["a/b", "~"])).toBe("/a~1b/~0");
    expect(code(() => parsePointer("a"))).toBe("bad_request");
    expect(code(() => parsePointer("/a~2"))).toBe("bad_request");
    expect(code(() => parsePointer("/a~"))).toBe("bad_request");
  });
});

describe("set", () => {
  test("creates intermediate objects", () => {
    expect(setAt({}, "/todos/t1/done", true)).toEqual({ todos: { t1: { done: true } } });
  });
  test("replaces the root", () => {
    expect(setAt({ a: 1 }, "", [1])).toEqual([1]);
  });
  test("arrays: replace, append at length or '-', conflict past it", () => {
    expect(setAt({ l: [1, 2] }, "/l/0", 9)).toEqual({ l: [9, 2] });
    expect(setAt({ l: [1, 2] }, "/l/2", 3)).toEqual({ l: [1, 2, 3] });
    expect(setAt({ l: [1] }, "/l/-", 2)).toEqual({ l: [1, 2] });
    expect(code(() => setAt({ l: [1] }, "/l/5", 2))).toBe("conflict");
    expect(code(() => setAt({ l: [1] }, "/l/x", 2))).toBe("conflict");
    expect(code(() => setAt({ l: [1] }, "/l/3/x", 2))).toBe("conflict");
  });
  test("409 beneath a primitive", () => {
    for (const root of [{ a: 1 }, { a: "s" }, { a: null }, { a: true }] as Json[]) {
      expect(code(() => setAt(root, "/a/b", 1))).toBe("conflict");
      expect(code(() => setAt(root, "/a/b/c", 1))).toBe("conflict");
    }
    expect(code(() => setAt(5, "/a", 1))).toBe("conflict");
    try {
      setAt({ a: { b: 1 } }, "/a/b/c", 1);
    } catch (e) {
      expect((e as ToiletError).status).toBe(409);
      expect((e as ToiletError).details).toEqual({ path: "/a/b/c", at: "/a/b" });
    }
  });
  test("__proto__ is an ordinary key", () => {
    const root = setAt({}, "/__proto__/polluted", true) as Record<string, unknown>;
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.getPrototypeOf(root)).toBe(Object.prototype);
    expect(JSON.parse(JSON.stringify(root))).toEqual(JSON.parse('{"__proto__":{"polluted":true}}'));
    expect(getAt(root as Json, "/__proto__/polluted")).toBe(true);
  });
});

describe("del", () => {
  test("removes keys and splices arrays", () => {
    expect(delAt({ a: 1, b: 2 }, "/a")).toEqual({ b: 2 });
    expect(delAt({ l: [1, 2, 3] }, "/l/1")).toEqual({ l: [1, 3] });
  });
  test("missing is not_found; root is bad_request", () => {
    expect(code(() => delAt({}, "/a"))).toBe("not_found");
    expect(code(() => delAt({ l: [] }, "/l/0"))).toBe("not_found");
    expect(code(() => delAt({}, "/toString"))).toBe("not_found");
    expect(code(() => delAt({}, ""))).toBe("bad_request");
  });
});

describe("push", () => {
  test("appends and returns the index", () => {
    expect(pushAt({ l: [1] }, "/l", 2)).toEqual({ root: { l: [1, 2] }, index: 1 });
  });
  test("creates a missing array", () => {
    expect(pushAt({}, "/a/l", "x")).toEqual({ root: { a: { l: ["x"] } }, index: 0 });
    expect(pushAt([1], "", 2)).toEqual({ root: [1, 2], index: 1 });
  });
  test("conflict on non-arrays", () => {
    expect(code(() => pushAt({ l: {} }, "/l", 1))).toBe("conflict");
    expect(code(() => pushAt({ l: 1 }, "/l/x", 1))).toBe("conflict");
  });
});

describe("RFC 7396 merge-patch", () => {
  test("RFC 7396 appendix A", () => {
    const cases: [Json, Json, Json][] = [
      [{ a: "b" }, { a: "c" }, { a: "c" }],
      [{ a: "b" }, { b: "c" }, { a: "b", b: "c" }],
      [{ a: "b" }, { a: null }, {}],
      [{ a: "b", b: "c" }, { a: null }, { b: "c" }],
      [{ a: ["b"] }, { a: "c" }, { a: "c" }],
      [{ a: "c" }, { a: ["b"] }, { a: ["b"] }],
      [{ a: { b: "c" } }, { a: { b: "d", c: null } }, { a: { b: "d" } }],
      [{ a: [{ b: "c" }] }, { a: [1] }, { a: [1] }],
      [["a", "b"], ["c", "d"], ["c", "d"]],
      [{ a: "b" }, ["c"], ["c"]],
      [{ a: "foo" }, null, null],
      [{ a: "foo" }, "bar", "bar"],
      [{ e: null }, { a: 1 }, { e: null, a: 1 }],
      [[1, 2], { a: "b", c: null }, { a: "b" }],
      [{}, { a: { bb: { ccc: null } } }, { a: { bb: {} } }],
    ];
    for (const [target, patch, result] of cases) expect(mergePatch(structuredClone(target), patch)).toEqual(result);
  });
  test("mergeAt a pointer, creating parents", () => {
    expect(mergeAt({}, "/todos/t1", { done: true })).toEqual({ todos: { t1: { done: true } } });
    expect(mergeAt({ t: { a: 1, b: 2 } }, "/t", { b: null, c: 3 })).toEqual({ t: { a: 1, c: 3 } });
    expect(mergeAt({ l: [{ a: 1 }] }, "/l/0", { b: 2 })).toEqual({ l: [{ a: 1, b: 2 }] });
    expect(mergeAt({ a: 1 }, "", { b: 2 })).toEqual({ a: 1, b: 2 });
    expect(code(() => mergeAt({ a: 1 }, "/a/b", { c: 1 }))).toBe("conflict");
  });
  test("does not alias the patch", () => {
    const patch = { a: { b: 1 } };
    const out = mergePatch({}, patch) as { a: { b: number } };
    out.a.b = 2;
    expect(patch.a.b).toBe(1);
  });
});

test("applyDataOp dispatches", () => {
  expect(applyDataOp({}, { op: "set", path: "/a", value: 1 })).toEqual({ root: { a: 1 } });
  expect(applyDataOp({ a: 1 }, { op: "del", path: "/a" })).toEqual({ root: {} });
  expect(applyDataOp({}, { op: "merge", path: "", value: { x: 1 } })).toEqual({ root: { x: 1 } });
  expect(applyDataOp({}, { op: "push", path: "/l", value: 1 })).toEqual({ root: { l: [1] }, index: 0 });
});

test("isJson", () => {
  expect(isJson({ a: [1, "x", null, true, { b: 2 }] })).toBe(true);
  for (const v of [undefined, NaN, Infinity, () => 1, new Date(), { a: undefined }, [1, undefined]]) expect(isJson(v)).toBe(false);
});
