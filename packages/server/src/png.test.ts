import { expect, test } from "bun:test";
import { crc32, encodePng } from "./png";
import { chunks } from "./testing/png";

async function inflate(bytes: Uint8Array): Promise<Uint8Array> {
  const s = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate"));
  return new Uint8Array(await new Response(s).arrayBuffer());
}

test("crc32 matches the standard check value", () => {
  expect((crc32(new TextEncoder().encode("123456789")) ^ 0xffffffff) >>> 0).toBe(0xcbf43926);
});

test("encodes RGBA that decodes back to the same pixels", async () => {
  const w = 3, h = 2;
  const rgba = Uint8Array.from({ length: w * h * 4 }, (_, i) => (i * 37) & 255);
  const png = await encodePng(rgba, w, h);
  const parts = chunks(png);
  expect(parts.map((c) => c.type)).toEqual(["IHDR", "IDAT", "IEND"]);
  const ihdr = new DataView(parts[0]!.data.buffer, parts[0]!.data.byteOffset);
  expect([ihdr.getUint32(0), ihdr.getUint32(4), ...parts[0]!.data.subarray(8)]).toEqual([3, 2, 8, 6, 0, 0, 0]);
  const raw = await inflate(parts[1]!.data);
  expect(raw.length).toBe((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    expect(raw[y * (w * 4 + 1)]).toBe(0); // filter: none
    expect([...raw.subarray(y * (w * 4 + 1) + 1, (y + 1) * (w * 4 + 1))]).toEqual([...rgba.subarray(y * w * 4, (y + 1) * w * 4)]);
  }
});

test("refuses a buffer of the wrong size", async () => {
  await expect(encodePng(new Uint8Array(5), 1, 1)).rejects.toThrow();
});
