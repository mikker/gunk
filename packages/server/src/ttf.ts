// Just enough TrueType to draw a glyph: cmap (format 4), loca, glyf (simple
// glyphs, quadratic outlines). Used for Phosphor's icon font (app-icon.ts).

import type { Point, Polyline } from "./raster";

export type Font = {
  unitsPerEm: number;
  ascent: number;
  descent: number;
  /** The glyph for a code point as closed contours in font units (y up), or null. */
  outline(codePoint: number): Polyline[] | null;
  /** The same contours as on-/off-curve points, for an SVG path. */
  path(codePoint: number): string | null;
};

type RawContour = { x: number; y: number; on: boolean }[];

export function parseFont(bytes: Uint8Array): Font {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tables = new Map<string, number>();
  const n = v.getUint16(4);
  for (let i = 0; i < n; i++) {
    const o = 12 + i * 16;
    tables.set(String.fromCharCode(...bytes.subarray(o, o + 4)), v.getUint32(o + 8));
  }
  const table = (tag: string) => {
    const o = tables.get(tag);
    if (o === undefined) throw new Error(`font has no ${tag} table`);
    return o;
  };
  const head = table("head");
  const unitsPerEm = v.getUint16(head + 18);
  const longLoca = v.getInt16(head + 50) === 1;
  const hhea = table("hhea");
  const ascent = v.getInt16(hhea + 4);
  const descent = v.getInt16(hhea + 6);
  const loca = table("loca");
  const glyf = table("glyf");
  const glyphCount = v.getUint16(table("maxp") + 4);
  const cmap = cmapFormat4(v, table("cmap"));

  const glyphOffset = (g: number): [number, number] =>
    longLoca ? [v.getUint32(loca + g * 4), v.getUint32(loca + g * 4 + 4)] : [v.getUint16(loca + g * 2) * 2, v.getUint16(loca + g * 2 + 2) * 2];

  const contours = (codePoint: number): RawContour[] | null => {
    const g = cmap(codePoint);
    if (!g || g >= glyphCount) return null;
    const [start, end] = glyphOffset(g);
    if (end <= start) return null;
    return simpleGlyph(v, glyf + start);
  };

  return {
    unitsPerEm,
    ascent,
    descent,
    outline(codePoint) {
      const raw = contours(codePoint);
      return raw && raw.map(flatten);
    },
    path(codePoint) {
      const raw = contours(codePoint);
      return raw && raw.map(svgContour).join("");
    },
  };
}

/** A code point -> glyph index lookup from the first format-4 subtable. */
function cmapFormat4(v: DataView, cmap: number): (cp: number) => number {
  const count = v.getUint16(cmap + 2);
  for (let i = 0; i < count; i++) {
    const sub = cmap + v.getUint32(cmap + 4 + i * 8 + 4);
    if (v.getUint16(sub) !== 4) continue;
    const segX2 = v.getUint16(sub + 6);
    const ends = sub + 14;
    const starts = ends + segX2 + 2;
    const deltas = starts + segX2;
    const ranges = deltas + segX2;
    return (cp) => {
      if (cp > 0xffff) return 0;
      for (let s = 0; s < segX2; s += 2) {
        if (cp > v.getUint16(ends + s)) continue;
        const start = v.getUint16(starts + s);
        if (cp < start) return 0;
        const delta = v.getInt16(deltas + s);
        const range = v.getUint16(ranges + s);
        if (range === 0) return (cp + delta) & 0xffff;
        const g = v.getUint16(ranges + s + range + (cp - start) * 2);
        return g === 0 ? 0 : (g + delta) & 0xffff;
      }
      return 0;
    };
  }
  throw new Error("font has no format 4 cmap");
}

function simpleGlyph(v: DataView, o: number): RawContour[] | null {
  const nContours = v.getInt16(o);
  if (nContours <= 0) return null; // empty, or composite (Phosphor has none)
  const endPts: number[] = [];
  for (let i = 0; i < nContours; i++) endPts.push(v.getUint16(o + 10 + i * 2));
  const nPoints = endPts[nContours - 1]! + 1;
  let p = o + 10 + nContours * 2;
  p += 2 + v.getUint16(p); // instructions
  const flags: number[] = [];
  while (flags.length < nPoints) {
    const f = v.getUint8(p++);
    flags.push(f);
    if (f & 8) for (let r = v.getUint8(p++); r > 0; r--) flags.push(f);
  }
  const coords = (short: number, same: number) => {
    const out: number[] = [];
    let c = 0;
    for (const f of flags) {
      if (f & short) {
        const d = v.getUint8(p++);
        c += f & same ? d : -d;
      } else if (!(f & same)) {
        c += v.getInt16(p);
        p += 2;
      }
      out.push(c);
    }
    return out;
  };
  const xs = coords(2, 16);
  const ys = coords(4, 32);
  const out: RawContour[] = [];
  let first = 0;
  for (const last of endPts) {
    const c: RawContour = [];
    for (let i = first; i <= last; i++) c.push({ x: xs[i]!, y: ys[i]!, on: (flags[i]! & 1) === 1 });
    if (c.length) out.push(c);
    first = last + 1;
  }
  return out;
}

/** The contour as quadratic segments: [start, ...[control, end]], implied on-curve points made explicit. */
function quads(c: RawContour): { start: Point; segs: [Point | null, Point][] } {
  const n = c.length;
  let startIdx = c.findIndex((p) => p.on);
  let start: Point;
  if (startIdx < 0) {
    // All off-curve: start at the midpoint of the first two.
    start = mid(c[0]!, c[1 % n]!);
    startIdx = 0;
  } else start = c[startIdx]!;
  const segs: [Point | null, Point][] = [];
  let ctrl: Point | null = null;
  for (let k = 1; k <= n; k++) {
    const p = c[(startIdx + k) % n]!;
    if (p.on) {
      segs.push([ctrl, p]);
      ctrl = null;
    } else if (ctrl) {
      const m = mid(ctrl, p);
      segs.push([ctrl, m]);
      ctrl = p;
    } else ctrl = p;
  }
  if (ctrl) segs.push([ctrl, start]);
  return { start, segs };
}

function flatten(c: RawContour): Polyline {
  const { start, segs } = quads(c);
  const out: Polyline = [{ x: start.x, y: start.y }];
  let prev = start;
  for (const [ctrl, end] of segs) {
    if (!ctrl) out.push({ x: end.x, y: end.y });
    else {
      const t: Polyline = [];
      // Enough segments for 512px: icon curves are at most a few hundred units long.
      const len = Math.hypot(ctrl.x - prev.x, ctrl.y - prev.y) + Math.hypot(end.x - ctrl.x, end.y - ctrl.y);
      const steps = Math.min(16, Math.max(2, Math.ceil(len / 24)));
      for (let i = 1; i <= steps; i++) {
        const s = i / steps;
        const u = 1 - s;
        t.push({ x: u * u * prev.x + 2 * u * s * ctrl.x + s * s * end.x, y: u * u * prev.y + 2 * u * s * ctrl.y + s * s * end.y });
      }
      out.push(...t);
    }
    prev = end;
  }
  return out;
}

function svgContour(c: RawContour): string {
  const { start, segs } = quads(c);
  let d = `M${start.x} ${start.y}`;
  for (const [ctrl, end] of segs) d += ctrl ? `Q${ctrl.x} ${ctrl.y} ${end.x} ${end.y}` : `L${end.x} ${end.y}`;
  return d + "Z";
}

function mid(a: Point, b: Point): Point {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}
