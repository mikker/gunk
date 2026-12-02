import { expect, test } from "bun:test";
import { limitStream, parseContentLength, parseRange, TooLargeError } from "./files";

test("parseRange", () => {
  expect(parseRange(null, 100)).toBeNull();
  expect(parseRange("bytes=0-9", 100)).toEqual({ offset: 0, length: 10 });
  expect(parseRange("bytes=90-", 100)).toEqual({ offset: 90, length: 10 });
  expect(parseRange("bytes=90-500", 100)).toEqual({ offset: 90, length: 10 });
  expect(parseRange("bytes=-10", 100)).toEqual({ offset: 90, length: 10 });
  expect(parseRange("bytes=-500", 100)).toEqual({ offset: 0, length: 100 });
  expect(parseRange("bytes=100-", 100)).toBe("unsatisfiable");
  expect(parseRange("bytes=-0", 100)).toBe("unsatisfiable");
  expect(parseRange("bytes=0-1,5-6", 100)).toBeNull();
  expect(parseRange("items=0-1", 100)).toBeNull();
  expect(parseRange("bytes=5-1", 100)).toBeNull();
  expect(parseRange("bytes=0-1", 0)).toBeNull();
});

test("parseContentLength", () => {
  expect(parseContentLength("12")).toBe(12);
  expect(parseContentLength("0")).toBe(0);
  expect(parseContentLength(null)).toBeNull();
  expect(parseContentLength("-1")).toBeNull();
  expect(parseContentLength("1e3")).toBeNull();
});

async function drain(s: ReadableStream<Uint8Array>): Promise<number> {
  let n = 0;
  for await (const c of s) n += c.byteLength;
  return n;
}

test("limitStream passes up to the limit and errors past it", async () => {
  const src = (n: number) => new Response(new Uint8Array(n)).body!;
  expect(await drain(src(10).pipeThrough(limitStream(10)))).toBe(10);
  await expect(drain(src(11).pipeThrough(limitStream(10)))).rejects.toBeInstanceOf(TooLargeError);
});
