// A small anti-aliased rasterizer for the home-screen icons (app-icon.ts):
// filled outlines by signed-area accumulation (as font-rs does), round strokes
// by distance to their segments, and compositing into straight-alpha RGBA.
// Coverage is one float per pixel, 0..1.

export type Point = { x: number; y: number };
/** A closed outline (filled) or an open polyline (stroked). */
export type Polyline = Point[];
export type Rgb = [number, number, number];

export type Coverage = { w: number; h: number; a: Float32Array };

export function coverage(w: number, h: number): Coverage {
  return { w, h, a: new Float32Array(w * h) };
}

/**
 * Fills closed outlines with the nonzero rule, the way glyphs are drawn: each
 * contour's signed area accumulates along the row, and |sum| (capped at 1) is
 * the coverage. Overlapping contours of the same direction stay at 1.
 */
export function fill(target: Coverage, contours: Polyline[]): void {
  const { w, h } = target;
  const acc = new Float32Array(w * h + w + 2);
  for (const c of contours) {
    for (let i = 0; i < c.length; i++) line(acc, w, h, c[i]!, c[(i + 1) % c.length]!);
  }
  let sum = 0;
  for (let i = 0; i < w * h; i++) {
    sum += acc[i]!;
    const v = Math.min(1, Math.abs(sum));
    if (v > target.a[i]!) target.a[i] = v;
  }
}

function line(a: Float32Array, w: number, h: number, p: Point, q: Point): void {
  if (Math.abs(p.y - q.y) <= 1e-6) return;
  const dir = p.y < q.y ? 1 : -1;
  const [p0, p1] = p.y < q.y ? [p, q] : [q, p];
  const clampX = (x: number) => Math.min(w - 1e-3, Math.max(0, x));
  const dxdy = (p1.x - p0.x) / (p1.y - p0.y);
  let x = p0.x;
  if (p0.y < 0) x -= p0.y * dxdy;
  const yEnd = Math.min(h, Math.ceil(p1.y));
  for (let y = Math.max(0, Math.floor(p0.y)); y < yEnd; y++) {
    const row = y * w;
    const dy = Math.min(y + 1, p1.y) - Math.max(y, p0.y);
    const xnext = x + dxdy * dy;
    const d = dy * dir;
    const x0 = clampX(Math.min(x, xnext));
    const x1 = clampX(Math.max(x, xnext));
    const x0floor = Math.floor(x0);
    const x0i = x0floor;
    const x1ceil = Math.ceil(x1);
    const x1i = x1ceil;
    if (x1i <= x0i + 1) {
      const xmf = 0.5 * (x0 + x1) - x0floor;
      a[row + x0i] = a[row + x0i]! + d - d * xmf;
      a[row + x0i + 1] = a[row + x0i + 1]! + d * xmf;
    } else {
      const s = 1 / (x1 - x0);
      const x0f = x0 - x0floor;
      const a0 = 0.5 * s * (1 - x0f) * (1 - x0f);
      const x1f = x1 - x1ceil + 1;
      const am = 0.5 * s * x1f * x1f;
      a[row + x0i] = a[row + x0i]! + d * a0;
      if (x1i === x0i + 2) {
        a[row + x0i + 1] = a[row + x0i + 1]! + d * (1 - a0 - am);
      } else {
        const a1 = s * (1.5 - x0f);
        a[row + x0i + 1] = a[row + x0i + 1]! + d * (a1 - a0);
        for (let xi = x0i + 2; xi < x1i - 1; xi++) a[row + xi] = a[row + xi]! + d * s;
        const a2 = a1 + (x1i - x0i - 3) * s;
        a[row + x1i - 1] = a[row + x1i - 1]! + d * (1 - a2 - am);
      }
      a[row + x1i] = a[row + x1i]! + d * am;
    }
    x = xnext;
  }
}

/** Strokes polylines `width` wide with round caps and joins (the union of capsules). */
export function stroke(target: Coverage, lines: Polyline[], width: number): void {
  const { w, h, a } = target;
  const r = width / 2;
  for (const l of lines) {
    for (let i = 0; i < l.length; i++) {
      const p = l[i]!;
      const q = l[i + 1] ?? (l.length === 1 ? p : null);
      if (!q) break;
      const minX = Math.max(0, Math.floor(Math.min(p.x, q.x) - r - 1));
      const maxX = Math.min(w - 1, Math.ceil(Math.max(p.x, q.x) + r + 1));
      const minY = Math.max(0, Math.floor(Math.min(p.y, q.y) - r - 1));
      const maxY = Math.min(h - 1, Math.ceil(Math.max(p.y, q.y) + r + 1));
      const dx = q.x - p.x;
      const dy = q.y - p.y;
      const len2 = dx * dx + dy * dy;
      for (let y = minY; y <= maxY; y++) {
        for (let x = minX; x <= maxX; x++) {
          const px = x + 0.5 - p.x;
          const py = y + 0.5 - p.y;
          const t = len2 ? Math.max(0, Math.min(1, (px * dx + py * dy) / len2)) : 0;
          const ex = px - t * dx;
          const ey = py - t * dy;
          const v = Math.min(1, Math.max(0, r - Math.sqrt(ex * ex + ey * ey) + 0.5));
          const k = y * w + x;
          if (v > a[k]!) a[k] = v;
        }
      }
    }
  }
}

/** A rounded rectangle as one closed outline (radius 0: a plain rectangle). */
export function roundRect(x: number, y: number, w: number, h: number, r: number): Polyline {
  if (r <= 0) return [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];
  const out: Polyline = [];
  const corners: [number, number, number][] = [
    [x + w - r, y + r, -Math.PI / 2],
    [x + w - r, y + h - r, 0],
    [x + r, y + h - r, Math.PI / 2],
    [x + r, y + r, Math.PI],
  ];
  const steps = Math.max(8, Math.ceil(r / 2));
  for (const [cx, cy, start] of corners) {
    for (let i = 0; i <= steps; i++) {
      const t = start + (i / steps) * (Math.PI / 2);
      out.push({ x: cx + r * Math.cos(t), y: cy + r * Math.sin(t) });
    }
  }
  return out;
}

/** Paints `color` over `rgba` (straight alpha) wherever `cov` covers it. */
export function paint(rgba: Uint8Array, cov: Coverage, [r, g, b]: Rgb): void {
  const { a } = cov;
  for (let i = 0; i < a.length; i++) {
    const c = a[i]!;
    if (c <= 0) continue;
    const o = i * 4;
    const da = rgba[o + 3]! / 255;
    const oa = c + da * (1 - c);
    if (oa <= 0) continue;
    rgba[o] = Math.round((r * c + rgba[o]! * da * (1 - c)) / oa);
    rgba[o + 1] = Math.round((g * c + rgba[o + 1]! * da * (1 - c)) / oa);
    rgba[o + 2] = Math.round((b * c + rgba[o + 2]! * da * (1 - c)) / oa);
    rgba[o + 3] = Math.round(oa * 255);
  }
}

/** Flattens a quadratic Bézier from `p0` (exclusive) to `p2` into `out`. */
export function quadTo(out: Polyline, p0: Point, c: Point, p2: Point, steps: number): void {
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const u = 1 - t;
    out.push({ x: u * u * p0.x + 2 * u * t * c.x + t * t * p2.x, y: u * u * p0.y + 2 * u * t * c.y + t * t * p2.y });
  }
}

/** Flattens a cubic Bézier from `p0` (exclusive) to `p3` into `out`. */
export function cubicTo(out: Polyline, p0: Point, c1: Point, c2: Point, p3: Point, steps: number): void {
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const u = 1 - t;
    const a = u * u * u, b = 3 * u * u * t, c = 3 * u * t * t, d = t * t * t;
    out.push({ x: a * p0.x + b * c1.x + c * c2.x + d * p3.x, y: a * p0.y + b * c1.y + c * c2.y + d * p3.y });
  }
}

export function hexRgb(hex: string): Rgb {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
