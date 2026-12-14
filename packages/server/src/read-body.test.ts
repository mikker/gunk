import { expect, test } from "bun:test";
import { readCappedBytes, readCappedText } from "./read-body";

const ORIGIN = "http://goop.test";
const req = (body: BodyInit | null, headers?: Record<string, string>) => new Request(ORIGIN, { method: "POST", body, headers });

function stream(parts: string[]): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(c) {
      for (const p of parts) c.enqueue(new TextEncoder().encode(p));
      c.close();
    },
  });
}

test("counts bytes, not UTF-16 units, and stops at the cap", async () => {
  expect(await readCappedText(req("€€"), 6)).toBe("€€");
  expect(await readCappedBytes(req("€€"), 5)).toBeNull();
  expect(await readCappedBytes(new Request(ORIGIN), 5)).toEqual(new Uint8Array());
});

test("refuses by Content-Length before reading", async () => {
  expect(await readCappedBytes(req("{}", { "Content-Length": "100" }), 10)).toBeNull();
});

test("caps a streamed body without Content-Length", async () => {
  expect(await readCappedText(req(stream(["abc", "def"]), {}), 6)).toBe("abcdef");
  expect(await readCappedText(req(stream(["abc", "defg"]), {}), 6)).toBeNull();
});
