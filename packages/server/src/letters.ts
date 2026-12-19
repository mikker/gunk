// A monoline stroke alphabet (A–Z, 0–9) for the default home-screen icon: the
// title's first letter on a coloured tile (app-icon.ts). Drawn round-capped by
// raster.stroke(), or as an SVG stroke. Coordinates: cap height 100, y down,
// absolute M / L / C / Z commands only.

import { cubicTo, type Polyline } from "./raster";

export const CAP_HEIGHT = 100;

const GLYPHS: Record<string, string> = {
  A: "M0 100L32 0L64 100M12 64L52 64",
  B: "M0 0L0 100M0 0L32 0C50 0 56 12 56 24C56 38 46 48 32 48L0 48M32 48C50 48 60 60 60 74C60 90 50 100 32 100L0 100",
  C: "M62 18C55 6 44 0 33 0C14 0 0 20 0 50C0 80 14 100 33 100C44 100 55 94 62 82",
  D: "M0 0L0 100L26 100C48 100 62 80 62 50C62 20 48 0 26 0Z",
  E: "M56 0L0 0L0 100L56 100M0 48L46 48",
  F: "M56 0L0 0L0 100M0 48L46 48",
  G: "M62 18C55 6 44 0 33 0C14 0 0 20 0 50C0 80 14 100 33 100C51 100 64 86 64 64L64 56L38 56",
  H: "M0 0L0 100M60 0L60 100M0 48L60 48",
  I: "M0 0L0 100",
  J: "M46 0L46 70C46 90 36 100 22 100C8 100 0 90 0 78",
  K: "M0 0L0 100M58 0L0 62M20 42L60 100",
  L: "M0 0L0 100L52 100",
  M: "M0 100L0 0L36 70L72 0L72 100",
  N: "M0 100L0 0L60 100L60 0",
  O: "M34 0C53 0 68 22 68 50C68 78 53 100 34 100C15 100 0 78 0 50C0 22 15 0 34 0Z",
  P: "M0 100L0 0L34 0C50 0 60 12 60 26C60 42 50 52 34 52L0 52",
  Q: "M34 0C53 0 68 22 68 50C68 78 53 100 34 100C15 100 0 78 0 50C0 22 15 0 34 0ZM42 72L68 104",
  R: "M0 100L0 0L34 0C50 0 60 12 60 26C60 42 50 52 34 52L0 52M30 52L60 100",
  S: "M58 16C52 6 42 0 30 0C14 0 4 10 4 24C4 40 18 45 32 50C48 55 62 61 62 76C62 92 48 100 32 100C18 100 6 94 0 82",
  T: "M0 0L64 0M32 0L32 100",
  U: "M0 0L0 66C0 88 12 100 30 100C48 100 60 88 60 66L60 0",
  V: "M0 0L32 100L64 0",
  W: "M0 0L20 100L42 30L64 100L84 0",
  X: "M0 0L60 100M60 0L0 100",
  Y: "M0 0L32 52L64 0M32 52L32 100",
  Z: "M2 0L60 0L0 100L60 100",
  "0": "M30 0C47 0 60 22 60 50C60 78 47 100 30 100C13 100 0 78 0 50C0 22 13 0 30 0Z",
  "1": "M6 18L30 0L30 100",
  "2": "M2 22C6 8 18 0 32 0C48 0 60 12 60 28C60 44 50 54 36 66L0 100L62 100",
  "3": "M4 12C10 4 20 0 30 0C46 0 58 10 58 26C58 40 46 48 30 48M30 48C48 48 62 58 62 74C62 90 48 100 30 100C18 100 6 94 0 84",
  "4": "M44 100L44 0L0 70L64 70",
  "5": "M56 0L10 0L4 46C12 40 22 38 32 38C50 38 62 52 62 68C62 88 48 100 30 100C18 100 6 94 0 84",
  "6": "M54 6C48 2 40 0 32 0C12 0 0 22 0 54C0 84 12 100 32 100C50 100 62 86 62 68C62 50 50 38 32 38C16 38 4 48 0 60",
  "7": "M0 0L62 0L22 100",
  "8": "M31 0C46 0 56 10 56 24C56 38 46 48 31 48C16 48 6 38 6 24C6 10 16 0 31 0ZM31 48C49 48 62 58 62 74C62 90 49 100 31 100C13 100 0 90 0 74C0 58 13 48 31 48Z",
  "9": "M8 94C14 98 22 100 30 100C50 100 62 78 62 46C62 16 50 0 30 0C12 0 0 14 0 32C0 50 12 62 30 62C46 62 58 52 62 40",
};

/** The first letter or digit of `title` we can draw, upper-cased and without accents, or null. */
export function initialOf(title: string): string | null {
  for (const ch of title.normalize("NFD")) {
    const c = ch.toUpperCase();
    if (GLYPHS[c]) return c;
    // A letter we can't draw (Greek, CJK, …) is the initial all the same: no fallback to a later one.
    if (/[\p{L}\p{N}]/u.test(ch) && !/\p{M}/u.test(ch)) return null;
  }
  return null;
}

export type LetterShape = { d: string; lines: Polyline[]; width: number; height: number };

/** The glyph's path and its strokes (y down, from 0,0), with its extent. */
export function letter(c: string): LetterShape | null {
  const d = GLYPHS[c];
  if (!d) return null;
  const lines: Polyline[] = [];
  let cur: Polyline | null = null;
  const nums = (s: string) => s.trim().split(/[\s,]+/).map(Number);
  for (const [, cmd, args] of d.matchAll(/([MLCZ])([^MLCZ]*)/g)) {
    const n = nums(args ?? "");
    if (cmd === "M") lines.push((cur = [{ x: n[0]!, y: n[1]! }]));
    else if (cur && cmd === "L") cur.push({ x: n[0]!, y: n[1]! });
    else if (cur && cmd === "C") cubicTo(cur, cur[cur.length - 1]!, { x: n[0]!, y: n[1]! }, { x: n[2]!, y: n[3]! }, { x: n[4]!, y: n[5]! }, 12);
    else if (cur && cmd === "Z") cur.push({ ...cur[0]! });
  }
  let width = 0;
  let height = 0;
  for (const l of lines) for (const p of l) (width = Math.max(width, p.x)), (height = Math.max(height, p.y));
  return { d, lines, width, height };
}
