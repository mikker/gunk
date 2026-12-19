import { expect } from "bun:test";
import { crc32 } from "../png";

/** Splits a PNG into chunks, checking the signature and every CRC. */
export function chunks(png: Uint8Array): { type: string; data: Uint8Array }[] {
  expect([...png.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
  const v = new DataView(png.buffer, png.byteOffset);
  const out: { type: string; data: Uint8Array }[] = [];
  for (let o = 8; o < png.length; ) {
    const len = v.getUint32(o);
    const type = String.fromCharCode(...png.subarray(o + 4, o + 8));
    const data = png.subarray(o + 8, o + 8 + len);
    expect((crc32(png.subarray(o + 4, o + 8 + len)) ^ 0xffffffff) >>> 0).toBe(v.getUint32(o + 8 + len));
    out.push({ type, data });
    o += 12 + len;
  }
  return out;
}

