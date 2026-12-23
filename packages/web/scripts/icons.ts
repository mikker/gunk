#!/usr/bin/env bun
// Renders every icon from the Icon Composer bundle (design/brand/gunk.icon, written
// by design/brand/mark.ts) with Playwright's Chromium (the e2e tests install it).
// Rerun after changing the mark, and commit what it writes:
//
//   bun run --cwd packages/web icons
//
// Icon Composer itself only runs on a Mac; this draws its treatment as Superego's
// export shows it (white tile, black glass glyph with a neutral shadow; in dark, a
// near-black tile and a white glyph). On a Mac, open gunk.icon to see the real one.
//
// design/brand/
//   gunk-icon.svg                   the app icon, light, as SVG
//   gunk-mark-black.svg, -white     the mark alone (gunk-mark.svg recoloured)
//   png/gunk-icon-<n>.png           the app icon, a squircle tile, 1024 down to 16, transparent corners
//   png/gunk-icon-dark-1024.png     the same in dark
//   png/gunk-icon-macos-1024.png, -macos-dark   on macOS's icon grid (824 tile, margin, shadow), as Superego's icon.png
//   png/gunk-icon-square-1024.png   full bleed, for stores that round the corners themselves
//   png/gunk-mark-<colour>-1024.png the mark alone on transparent
// packages/web/public/
//   favicon.svg                     the app icon, following the system's light or dark
//   icons/icon-192.png, -512        the app icon ("any")
//   icons/icon-maskable-512.png     full bleed, the mark inside the 80% safe zone
//   icons/apple-touch-icon.png      180, full bleed (iOS rounds it, and draws transparency black)
// ios/.../AppIcon.png               1024, full bleed, opaque
//
// The dashboard's <Logo> (src/ui/icons.tsx) copies gunk-mark.svg's path, in the text's colour.

import { chromium } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";

const web = join(import.meta.dir, "..");
const root = join(web, "../..");
const brand = join(root, "design/brand");

type Layer = { name: string; d: string };
type Pos = { scale: number; "translation-in-points": [number, number] };
type IconJson = { groups: { layers: { "image-name": string; position: Pos }[] }[] };

const iconJson = (await Bun.file(join(brand, "gunk.icon/icon.json")).json()) as IconJson;
const group = iconJson.groups[0];
if (!group) throw new Error("gunk.icon/icon.json: no group");
const layers: Layer[] = [];
for (const l of group.layers) {
  const svg = await Bun.file(join(brand, "gunk.icon/Assets", l["image-name"])).text();
  const d = /<path[^>]* d="([^"]+)"/.exec(svg)?.[1];
  if (!d) throw new Error(`gunk.icon/Assets/${l["image-name"]}: no <path>`);
  layers.push({ name: l["image-name"], d });
}
const pos = group.layers[0]?.position;
if (!pos) throw new Error("gunk.icon/icon.json: no layer position");

type Look = "light" | "dark";
type Frame = "tile" | "square" | "macos";

const LOOK = {
  light: { tile: ["#ffffff", "#f5f5f5"], glyph: ["#000000", "#2c2c2c"], rim: "rgb(255 255 255 / 0.16)", shadow: 0.28, edge: "rgb(0 0 0 / 0.08)" },
  dark: { tile: ["#222222", "#141414"], glyph: ["#ffffff", "#d2d2d2"], rim: "rgb(0 0 0 / 0.55)", shadow: 0.5, edge: "rgb(255 255 255 / 0.22)" },
} as const;

const f = (n: number) => +n.toFixed(3);

/** Apple's continuous-corner tile, near enough: straight sides, each corner one cubic easing in from 30% along. */
function squircle(x: number, y: number, size: number, inset = 0): string {
  const x0 = x + inset;
  const y0 = y + inset;
  const x1 = x + size - inset;
  const y1 = y + size - inset;
  const a = 0.3 * size;
  const k = 0.09 * size; // the controls' distance from the corner
  return (
    `M${f(x0 + a)} ${f(y0)}L${f(x1 - a)} ${f(y0)}C${f(x1 - k)} ${f(y0)} ${f(x1)} ${f(y0 + k)} ${f(x1)} ${f(y0 + a)}` +
    `L${f(x1)} ${f(y1 - a)}C${f(x1)} ${f(y1 - k)} ${f(x1 - k)} ${f(y1)} ${f(x1 - a)} ${f(y1)}` +
    `L${f(x0 + a)} ${f(y1)}C${f(x0 + k)} ${f(y1)} ${f(x0)} ${f(y1 - k)} ${f(x0)} ${f(y1 - a)}` +
    `L${f(x0)} ${f(y0 + a)}C${f(x0)} ${f(y0 + k)} ${f(x0 + k)} ${f(y0)} ${f(x0 + a)} ${f(y0)}Z`
  );
}

/**
 * The icon on a 1024 square. `tile`: a rounded tile edge to edge; `square`: full
 * bleed; `macos`: the 824 tile on macOS's grid. `glyphScale` shrinks the glyph
 * (the maskable icon's safe zone).
 */
function icon(look: Look, frame: Frame, glyphScale = 1): string {
  const c = LOOK[look];
  const T = frame === "macos" ? 824 : 1024;
  const o = frame === "macos" ? 100 : 0;
  const k = T / 1024;
  const [tx, ty] = pos!["translation-in-points"];
  const s = pos!.scale * k * glyphScale;
  const gx = o + T / 2 + tx * k * glyphScale;
  const gy = o + T / 2 + ty * k * glyphScale;
  const paths = layers.map((l) => `<path d="${l.d}"/>`).join("");
  const tileShadow =
    frame === "macos"
      ? `<filter id="ts" x="-10%" y="-10%" width="120%" height="125%"><feDropShadow dy="${f(10)}" stdDeviation="${f(12)}" flood-color="#000" flood-opacity="0.28"/></filter>`
      : "";
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024"><defs>
<linearGradient id="tf" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${c.tile[0]}"/><stop offset="1" stop-color="${c.tile[1]}"/></linearGradient>
<linearGradient id="gf" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${c.glyph[0]}"/><stop offset="1" stop-color="${c.glyph[1]}"/></linearGradient>
<filter id="gs" x="-30%" y="-30%" width="160%" height="170%"><feDropShadow dy="${f(14 * k)}" stdDeviation="${f(16 * k)}" flood-color="#000" flood-opacity="${c.shadow}"/></filter>
${tileShadow}</defs>
${frame === "square" ? `<rect width="1024" height="1024" fill="url(#tf)"/>` : `<path d="${squircle(o, o, T)}" fill="url(#tf)"${frame === "macos" ? ' filter="url(#ts)"' : ""}/>
<path d="${squircle(o, o, T, 1)}" fill="none" stroke="${c.edge}" stroke-width="2"/>`}
<g transform="translate(${f(gx)} ${f(gy)}) scale(${f(s)}) translate(-512 -512)">
<g filter="url(#gs)" fill="url(#gf)">${paths}</g>
<g fill="none" stroke="${c.rim}" stroke-width="${f(3 / s)}">${paths}</g>
</g></svg>\n`;
}

/** The favicon: a flat light tile, a dark one when the system is dark. */
function favicon(): string {
  const [tx, ty] = pos!["translation-in-points"];
  const s = pos!.scale;
  const paths = layers.map((l) => `<path d="${l.d}"/>`).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024"><style>.t{fill:#f5f5f5}.g{fill:#000}@media (prefers-color-scheme:dark){.t{fill:#1c1c1c}.g{fill:#fff}}</style><path class="t" d="${squircle(0, 0, 1024)}"/><g class="g" transform="translate(${512 + tx} ${512 + ty}) scale(${s}) translate(-512 -512)">${paths}</g></svg>\n`;
}

const markSvg = await Bun.file(join(brand, "gunk-mark.svg")).text();
const markBox = /viewBox="0 0 ([\d.]+) ([\d.]+)"/.exec(markSvg);
const markD = /<path[^>]* d="([^"]+)"/.exec(markSvg)?.[1];
if (!markBox || !markD) throw new Error("design/brand/gunk-mark.svg: no viewBox or <path>");
const mark = (fill: string) => markSvg.replace(/fill="[^"]*"/, `fill="${fill}"`);
/** The mark alone on a transparent 1024 square, 90% of it wide. */
function markOnly(fill: string): string {
  const mw = Number(markBox![1]);
  const mh = Number(markBox![2]);
  const s = (1024 * 0.9) / Math.max(mw, mh);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024"><path fill="${fill}" transform="translate(${f((1024 - mw * s) / 2)} ${f((1024 - mh * s) / 2)}) scale(${f(s)})" d="${markD}"/></svg>\n`;
}

const svgs: Record<string, string> = {
  [join(brand, "gunk-icon.svg")]: icon("light", "tile"),
  [join(brand, "gunk-mark-black.svg")]: mark("#000000"),
  [join(brand, "gunk-mark-white.svg")]: mark("#ffffff"),
  [join(web, "public/favicon.svg")]: favicon(),
};
for (const [file, svg] of Object.entries(svgs)) {
  await Bun.write(file, svg);
  console.log(file);
}

type Png = { file: string; size: number; svg: string; opaque?: boolean };
const pngs: Png[] = [
  ...[1024, 512, 256, 128, 64, 32, 16].map((size) => ({ file: join(brand, `png/gunk-icon-${size}.png`), size, svg: icon("light", "tile") })),
  { file: join(brand, "png/gunk-icon-dark-1024.png"), size: 1024, svg: icon("dark", "tile") },
  { file: join(brand, "png/gunk-icon-macos-1024.png"), size: 1024, svg: icon("light", "macos") },
  { file: join(brand, "png/gunk-icon-macos-dark-1024.png"), size: 1024, svg: icon("dark", "macos") },
  { file: join(brand, "png/gunk-icon-square-1024.png"), size: 1024, svg: icon("light", "square"), opaque: true },
  ...([["black", "#000000"], ["white", "#ffffff"]] as const).map(([name, fill]) => ({
    file: join(brand, `png/gunk-mark-${name}-1024.png`),
    size: 1024,
    svg: markOnly(fill),
  })),
  { file: join(web, "public/icons/icon-192.png"), size: 192, svg: icon("light", "tile") },
  { file: join(web, "public/icons/icon-512.png"), size: 512, svg: icon("light", "tile") },
  { file: join(web, "public/icons/icon-maskable-512.png"), size: 512, svg: icon("light", "square", 0.8), opaque: true },
  { file: join(web, "public/icons/apple-touch-icon.png"), size: 180, svg: icon("light", "square"), opaque: true },
  { file: join(root, "ios/Sources/Assets.xcassets/AppIcon.appiconset/AppIcon.png"), size: 1024, svg: icon("light", "square"), opaque: true },
];

await mkdir(join(brand, "png"), { recursive: true });
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ deviceScaleFactor: 1 });
  for (const png of pngs) {
    await page.setViewportSize({ width: png.size, height: png.size });
    const sized = png.svg.replace("<svg ", `<svg width="${png.size}" height="${png.size}" `);
    await page.setContent(`<html><body style="margin:0;background:${png.opaque ? "#fff" : "transparent"}">${sized}</body></html>`);
    await Bun.write(png.file, await page.locator("svg").screenshot({ omitBackground: !png.opaque }));
    console.log(png.file);
  }
} finally {
  await browser.close();
}
