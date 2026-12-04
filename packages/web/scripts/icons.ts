#!/usr/bin/env bun
// Renders the PWA icons in public/icons/ from the logo (public/favicon.svg)
// with Playwright's Chromium (the e2e tests install it). Rerun after changing
// the logo, and commit the PNGs:
//
//   bun run --cwd packages/web icons
//
//   icon-192.png, icon-512.png   the blob on transparent ("any")
//   icon-maskable-512.png        on a white tile, inside the 80% safe zone ("maskable")
//   apple-touch-icon.png         180 px on a white tile (iOS draws transparency black)

import { chromium } from "@playwright/test";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const logo = await Bun.file(join(root, "public/favicon.svg")).text();
const blob = /<path[^>]*\/>/.exec(logo)?.[0];
if (!blob) throw new Error("no <path> in public/favicon.svg");

type Icon = { file: string; size: number; scale: number; background?: string };
const icons: Icon[] = [
  { file: "icon-192.png", size: 192, scale: 0.9 },
  { file: "icon-512.png", size: 512, scale: 0.9 },
  { file: "icon-maskable-512.png", size: 512, scale: 0.56, background: "#ffffff" },
  { file: "apple-touch-icon.png", size: 180, scale: 0.66, background: "#ffffff" },
];

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ deviceScaleFactor: 1 });
  for (const icon of icons) {
    // The logo's 64-unit viewBox, padded so the blob covers `scale` of the icon.
    const pad = (64 / icon.scale - 64) / 2;
    const bg = icon.background ? `<rect x="${-pad}" y="${-pad}" width="${64 + 2 * pad}" height="${64 + 2 * pad}" fill="${icon.background}"/>` : "";
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${icon.size}" height="${icon.size}" viewBox="${-pad} ${-pad} ${64 + 2 * pad} ${64 + 2 * pad}">${bg}${blob}</svg>`;
    await page.setViewportSize({ width: icon.size, height: icon.size });
    await page.setContent(`<html><body style="margin:0;background:transparent">${svg}</body></html>`);
    const png = await page.locator("svg").screenshot({ omitBackground: true });
    await Bun.write(join(root, "public/icons", icon.file), png);
    console.log(`public/icons/${icon.file}`);
  }
} finally {
  await browser.close();
}
