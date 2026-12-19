import { expect, test } from "bun:test";
import { coverage, fill, paint, roundRect, stroke } from "./raster";

const sum = (a: Float32Array) => a.reduce((n, v) => n + v, 0);

test("a filled square covers its area exactly, with partial edges", () => {
  const c = coverage(10, 10);
  fill(c, [[{ x: 2.5, y: 2 }, { x: 7.5, y: 2 }, { x: 7.5, y: 6 }, { x: 2.5, y: 6 }]]);
  expect(sum(c.a)).toBeCloseTo(20, 4);
  expect(c.a[3 * 10 + 4]).toBeCloseTo(1);
  expect(c.a[3 * 10 + 2]).toBeCloseTo(0.5);
  expect(c.a[0]).toBe(0);
});

test("either winding fills, and a reversed inner contour cuts a hole", () => {
  const outer = roundRect(0, 0, 20, 20, 0);
  const inner = roundRect(5, 5, 10, 10, 0).reverse();
  const c = coverage(20, 20);
  fill(c, [outer, inner]);
  expect(sum(c.a)).toBeCloseTo(400 - 100, 1);
  expect(c.a[10 * 20 + 10]).toBeCloseTo(0, 4);
  const r = coverage(20, 20);
  fill(r, [[...outer].reverse()]);
  expect(sum(r.a)).toBeCloseTo(400, 1);
});

test("a rounded rectangle loses its corners", () => {
  const c = coverage(40, 40);
  fill(c, [roundRect(0, 0, 40, 40, 10)]);
  expect(c.a[0]).toBe(0);
  expect(c.a[20 * 40 + 20]).toBeCloseTo(1);
  expect(sum(c.a)).toBeCloseTo(1600 - (4 - Math.PI) * 100, -1);
});

test("a stroke is about width × length, with round caps", () => {
  const c = coverage(40, 20);
  stroke(c, [[{ x: 10, y: 10 }, { x: 30, y: 10 }]], 4);
  expect(sum(c.a)).toBeCloseTo(20 * 4 + Math.PI * 4, -1);
  expect(c.a[10 * 40 + 20]).toBe(1);
  expect(c.a[2 * 40 + 20]).toBe(0);
});

test("paint blends over what's there, in straight alpha", () => {
  const rgba = new Uint8Array(2 * 4);
  const c = coverage(2, 1);
  c.a[0] = 1;
  c.a[1] = 0.5;
  paint(rgba, c, [255, 0, 0]);
  expect([...rgba]).toEqual([255, 0, 0, 255, 255, 0, 0, 128]);
  const w = coverage(2, 1);
  w.a[0] = 0.5;
  paint(rgba, w, [255, 255, 255]);
  expect([...rgba.subarray(0, 4)]).toEqual([255, 128, 128, 255]);
});
