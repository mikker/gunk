#!/usr/bin/env bun
// Gunk's mark: two blobs fused at a soft neck, and a drop flung off. Drawn in
// Superego's mark space (its head is r16 at 50,62; one unit = 10.24 px of a
// 1024 icon), so the Icon Composer layers sit where Superego's do. Writes:
//
//   design/brand/gunk-mark.svg      the mark alone, black, cropped to it
//   design/brand/gunk.icon/         the Icon Composer bundle: Superego's treatment
//                                   (white tile, black glass glyph; white in dark)
//
// Then `bun run --cwd packages/web icons` renders every PNG from them.
//
//   bun design/brand/mark.ts

import { join } from "node:path";

type Pt = { x: number; y: number };
type Circle = Pt & { r: number };

// Placed so that, after Icon Composer's scale and nudge (below), the mark's box is centred on the tile.
const BIG: Circle = { x: 42, y: 53.25, r: 15 };
const SMALL: Circle = { x: 62.5, y: 39.75, r: 11 };
const DROP: Circle = { x: 72.5, y: 59.25, r: 3.4 };
const NECK = 5; // the fillet's radius where the blobs meet

/** The two blobs' outline: both circles, joined by concave fillets of radius NECK. */
function blobs(s: number, o: Pt): string {
  const dx = SMALL.x - BIG.x;
  const dy = SMALL.y - BIG.y;
  const d = Math.hypot(dx, dy);
  const u = { x: dx / d, y: dy / d };
  const n = { x: -u.y, y: u.x };
  const a = BIG.r + NECK;
  const b = SMALL.r + NECK;
  const along = (a * a - b * b + d * d) / (2 * d);
  const h = Math.sqrt(a * a - along * along);
  const fillet = (side: number): Pt => ({ x: BIG.x + u.x * along + side * n.x * h, y: BIG.y + u.y * along + side * n.y * h });
  const touch = (c: Circle, f: Pt): Pt => {
    const l = Math.hypot(f.x - c.x, f.y - c.y);
    return { x: c.x + (c.r * (f.x - c.x)) / l, y: c.y + (c.r * (f.y - c.y)) / l };
  };
  // SVG's sweep flag: 1 when going from a to b around c turns clockwise on screen.
  const sweep = (c: Pt, p: Pt, q: Pt) => ((p.x - c.x) * (q.y - c.y) - (p.y - c.y) * (q.x - c.x) > 0 ? 1 : 0);
  const fp = fillet(1);
  const fm = fillet(-1);
  const bigP = touch(BIG, fp);
  const smallP = touch(SMALL, fp);
  const bigM = touch(BIG, fm);
  const smallM = touch(SMALL, fm);
  const farBig = { x: BIG.x - u.x * BIG.r, y: BIG.y - u.y * BIG.r };
  const farSmall = { x: SMALL.x + u.x * SMALL.r, y: SMALL.y + u.y * SMALL.r };
  const P = (p: Pt) => `${num((p.x - o.x) * s)} ${num((p.y - o.y) * s)}`;
  const R = (r: number) => `${num(r * s)} ${num(r * s)}`;
  return [
    `M${P(bigP)}`,
    `A${R(NECK)} 0 0 ${sweep(fp, bigP, smallP)} ${P(smallP)}`,
    `A${R(SMALL.r)} 0 1 ${sweep(SMALL, smallP, farSmall)} ${P(smallM)}`,
    `A${R(NECK)} 0 0 ${sweep(fm, smallM, bigM)} ${P(bigM)}`,
    `A${R(BIG.r)} 0 1 ${sweep(BIG, bigM, farBig)} ${P(bigP)}Z`,
  ].join("");
}

function circle(c: Circle, s: number, o: Pt): string {
  const r = num(c.r * s);
  return `M${num((c.x - c.r - o.x) * s)} ${num((c.y - o.y) * s)}a${r} ${r} 0 1 0 ${num(2 * c.r * s)} 0a${r} ${r} 0 1 0 ${num(-2 * c.r * s)} 0Z`;
}

const num = (n: number) => +n.toFixed(3);

const brand = import.meta.dir;

// The mark alone, cropped: from the big blob's left to the drop's right, the small blob's top to the big blob's bottom.
const o = { x: BIG.x - BIG.r, y: SMALL.y - SMALL.r };
const w = num(DROP.x + DROP.r - o.x);
const h = num(BIG.y + BIG.r - o.y);
await Bun.write(
  join(brand, "gunk-mark.svg"),
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}"><path fill="#000" d="${blobs(1, o)}${circle(DROP, 1, o)}"/></svg>\n`,
);

// Icon Composer layers: 1024 canvases, as Superego's halo.svg and head.svg.
const S = 10.24;
const zero = { x: 0, y: 0 };
const layer = (title: string, d: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">\n  <title>${title}</title>\n  <path fill="#000000" d="${d}"/>\n</svg>\n`;
await Bun.write(join(brand, "gunk.icon/Assets/blobs.svg"), layer("blobs", blobs(S, zero)));
await Bun.write(join(brand, "gunk.icon/Assets/drop.svg"), layer("drop", circle(DROP, S, zero)));

// Superego's icon.json, layer for layer: a white-to-near-white tile, the glyph black glass
// (white in dark, Superego's blue when tinted), scaled a little more than Superego's (1.33: this
// mark is shorter), nudged as Superego's.
const glass = (name: string) => ({
  "fill-specializations": [
    { appearance: "dark", value: { solid: "gray:1.00000,1.00000" } },
    { appearance: "tinted", value: { solid: "extended-srgb:0.00000,0.53333,1.00000,1.00000" } },
  ],
  "image-name": `${name}.svg`,
  name,
  position: { scale: 1.45, "translation-in-points": [-20, 20] },
});
const iconJson = {
  fill: { "linear-gradient": ["extended-gray:1.00000,1.00000", "extended-gray:0.96050,1.00000"] },
  groups: [
    {
      layers: [glass("drop"), glass("blobs")],
      shadow: { kind: "neutral", opacity: 0.5 },
      translucency: { enabled: true, value: 0.3 },
    },
  ],
  "supported-platforms": { circles: ["watchOS"], squares: "shared" },
};
await Bun.write(join(brand, "gunk.icon/icon.json"), `${JSON.stringify(iconJson, null, 2)}\n`);
console.log("design/brand/gunk-mark.svg, design/brand/gunk.icon");
