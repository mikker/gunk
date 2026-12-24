import { describe, expect, test } from "bun:test";
import { GunkError } from "@gunk/shared";
import { bodyWindow, dataView, MAX_READ_BODY_CHARS, MAX_READ_DATA_CHARS, READ_OUTPUT_BYTES } from "./agent-read";

describe("bodyWindow", () => {
  test("returns a short body whole", () => {
    expect(bodyWindow("Hello")).toEqual({ body: "Hello", bodyLength: 5, offset: 0, truncated: false });
  });

  test("pages a long body in windows, each pointing at the next", () => {
    const body = "a".repeat(MAX_READ_BODY_CHARS) + "MARK" + "b".repeat(10);
    const first = bodyWindow(body);
    expect(first).toMatchObject({ bodyLength: body.length, offset: 0, truncated: true, next: MAX_READ_BODY_CHARS });
    expect(first.body).toHaveLength(MAX_READ_BODY_CHARS);
    const second = bodyWindow(body, first.next);
    expect(second).toEqual({ body: "MARK" + "b".repeat(10), bodyLength: body.length, offset: MAX_READ_BODY_CHARS, truncated: false });
    expect(bodyWindow(body, 2, 3)).toMatchObject({ body: "aaa", truncated: true, next: 5 });
  });

  test("clamps the offset and length, and never splits a surrogate pair", () => {
    expect(bodyWindow("abc", 10)).toEqual({ body: "", bodyLength: 3, offset: 3, truncated: false });
    expect(bodyWindow("abc", 0, 10 * MAX_READ_BODY_CHARS).body).toBe("abc");
    expect(bodyWindow("a😀b", 0, 2)).toEqual({ body: "a", bodyLength: 4, offset: 0, truncated: true, next: 1 });
    expect(bodyWindow("a😀b", 1, 2).body).toBe("😀");
  });
});

describe("dataView", () => {
  test("returns small data whole, at the root or a pointer", () => {
    expect(dataView({ a: [1, 2] })).toEqual({ dataPath: "", data: { a: [1, 2] } });
    expect(dataView({ a: [1, 2] }, "/a/1")).toEqual({ dataPath: "/a/1", data: 2 });
    expect(dataView(null)).toEqual({ dataPath: "", data: null });
  });

  test("outlines data too big to return", () => {
    const big = { notes: "x".repeat(MAX_READ_DATA_CHARS), todos: [{ t: 1 }, { t: 2 }], n: 3, s: "short" };
    const v = dataView(big);
    expect(v).toEqual({
      dataPath: "",
      dataTruncated: true,
      dataLength: JSON.stringify(big).length,
      dataOutline: { keys: { notes: `string of ${MAX_READ_DATA_CHARS} characters`, todos: "array of 2", n: "3", s: '"short"' } },
    });
    const list = Array.from({ length: 300 }, (_, i) => ({ i, pad: "y".repeat(100) }));
    const outlined = dataView({ list }, "/list");
    expect(outlined).toMatchObject({ dataTruncated: true, dataOutline: { more: 100 } });
    expect((outlined as unknown as { dataOutline: { items: string[] } }).dataOutline.items[0]).toBe("object with 2 keys");
  });

  test("throws not_found for a path with nothing there", () => {
    expect(() => dataView({ a: 1 }, "/b")).toThrow(GunkError);
  });
});

describe("sizes", () => {
  test("a window of multi-byte or escaped text stays within the output bound", () => {
    for (const body of ["日".repeat(200_000), '"\n'.repeat(200_000), "😀".repeat(100_000)]) {
      const w = bodyWindow(body);
      expect(w.truncated).toBe(true);
      expect(w.body.length).toBeGreaterThan(10_000);
      expect(w.next).toBe(w.body.length);
      expect(new TextEncoder().encode(JSON.stringify(w.body)).length).toBeLessThanOrEqual(96_000);
      expect(w.body.at(-1)).not.toMatch(/[\uD800-\uDBFF]/);
    }
    const keys = Object.fromEntries(Array.from({ length: 150 }, (_, i) => [`k${i}`.repeat(60), "v".repeat(200)]));
    const outlined = dataView(keys);
    expect(new TextEncoder().encode(JSON.stringify(outlined)).length).toBeLessThan(READ_OUTPUT_BYTES - 120_000);
    expect(outlined).toMatchObject({ dataTruncated: true, dataOutline: { more: expect.any(Number) } });
  });
});
