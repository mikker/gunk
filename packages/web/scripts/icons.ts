#!/usr/bin/env bun
// Renders every icon from the mark (design/brand/goop-mark.svg: the drip and
// its drop, one path, lime) with Playwright's Chromium (the e2e tests install
// it). Rerun after changing the mark, and commit what it writes:
//
//   bun run --cwd packages/web icons
//
// design/brand/
//   goop-icon.svg                 the app icon: the mark on a zinc-900 tile
//   goop-mark-black.svg, -white   the mark alone in zinc-900 and white
//   png/goop-icon-<n>.png         the app icon, 1024 down to 16, transparent corners
//   png/goop-icon-square-1024.png full bleed, for stores that round the corners themselves
//   png/goop-mark-<colour>-1024.png  the mark alone on transparent
// packages/web/public/
//   favicon.svg                   = goop-icon.svg
//   icons/icon-192.png, -512      the app icon ("any")
//   icons/icon-maskable-512.png   full bleed, the mark inside the 80% safe zone
//   icons/apple-touch-icon.png    180, full bleed (iOS rounds it, and draws transparency black)
//
// The dashboard's <Logo> (src/ui/icons.tsx) draws the same tile and path.

import { chromium } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";

const web = join(import.meta.dir, "..");
const brand = join(web, "../../design/brand");

const TILE = "#18181b"; // zinc-900
const LIME = "#d9f99d"; // lime-200

const markSvg = await Bun.file(join(brand, "goop-mark.svg")).text();
const viewBox = /viewBox="0 0 ([\d.]+) ([\d.]+)"/.exec(markSvg);
const d = /<path[^>]* d="([^"]+)"/.exec(markSvg)?.[1];
if (!viewBox || !d) throw new Error("design/brand/goop-mark.svg: no viewBox or <path>");
const mw = Number(viewBox[1]);
const mh = Number(viewBox[2]);

/** The mark on a 1024 square: `scale` of the square tall, centred; a rounded tile, a full-bleed one, or none. */
function icon(scale: number, tile: "rounded" | "square" | "none" = "rounded", fill = LIME) {
  const s = (1024 * scale) / Math.max(mw, mh);
  const x = (1024 - mw * s) / 2;
  const y = (1024 - mh * s) / 2;
  const bg =
    tile === "rounded" ? `<rect width="1024" height="1024" rx="230" fill="${TILE}"/>`
    : tile === "square" ? `<rect width="1024" height="1024" fill="${TILE}"/>`
    : "";
  const f = (n: number) => +n.toFixed(4);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">${bg}<path fill="${fill}" transform="translate(${f(x)} ${f(y)}) scale(${f(s)})" d="${d}"/></svg>\n`;
}
const mark = (fill: string) => markSvg.replace(/fill="[^"]*"/, `fill="${fill}"`);

/** The app icon's proportions: the mark 62% of the tile. */
const APP = 0.62;

const svgs: Record<string, string> = {
  [join(brand, "goop-icon.svg")]: icon(APP),
  [join(brand, "goop-mark-black.svg")]: mark(TILE),
  [join(brand, "goop-mark-white.svg")]: mark("#ffffff"),
  [join(web, "public/favicon.svg")]: icon(APP),
};
for (const [file, svg] of Object.entries(svgs)) {
  await Bun.write(file, svg);
  console.log(file);
}

type Png = { file: string; size: number; svg: string };
const pngs: Png[] = [
  ...[1024, 512, 256, 128, 64, 32, 16].map((size) => ({ file: join(brand, `png/goop-icon-${size}.png`), size, svg: icon(APP) })),
  { file: join(brand, "png/goop-icon-square-1024.png"), size: 1024, svg: icon(APP, "square") },
  ...(
    [["lime", LIME], ["black", TILE], ["white", "#ffffff"]] as const
  ).map(([name, fill]) => ({ file: join(brand, `png/goop-mark-${name}-1024.png`), size: 1024, svg: icon(0.9, "none", fill) })),
  { file: join(web, "public/icons/icon-192.png"), size: 192, svg: icon(APP) },
  { file: join(web, "public/icons/icon-512.png"), size: 512, svg: icon(APP) },
  { file: join(web, "public/icons/icon-maskable-512.png"), size: 512, svg: icon(0.5, "square") },
  { file: join(web, "public/icons/apple-touch-icon.png"), size: 180, svg: icon(APP, "square") },
];

await mkdir(join(brand, "png"), { recursive: true });
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ deviceScaleFactor: 1 });
  for (const png of pngs) {
    await page.setViewportSize({ width: png.size, height: png.size });
    const sized = png.svg.replace("<svg ", `<svg width="${png.size}" height="${png.size}" `);
    await page.setContent(`<html><body style="margin:0;background:transparent">${sized}</body></html>`);
    await Bun.write(png.file, await page.locator("svg").screenshot({ omitBackground: true }));
    console.log(png.file);
  }
} finally {
  await browser.close();
}
