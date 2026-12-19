// An item's home-screen icon (`<root>/_icon/<size>[-maskable]`), drawn from its
// DocumentIcon on a tile coloured by its ID:
//
//   phosphor  the glyph in white, from Phosphor's font (fetched from ASSETS)
//   emoji     the system's emoji in an SVG ("any"); PNG sizes fall back to the letter
//   image     the WebP itself (PNG sizes), or an SVG around it ("any")
//   none      the title's first letter in white (letters.ts)
//
// PNG sizes are drawn here (raster.ts, png.ts); "any" is an SVG. Maskable icons
// and the 180px apple-touch-icon are full-bleed squares (the platform rounds
// them, and iOS draws transparency black); the rest are rounded tiles.

import type { AppIconSize, DocumentIcon } from "@gunk/shared";
import { CAP_HEIGHT, initialOf, letter } from "./letters";
import { encodePng } from "./png";
import { coverage, fill, hexRgb, paint, roundRect, stroke, type Polyline } from "./raster";
import type { Font } from "./ttf";

/** Bump when the drawing changes, so ETags change with it. */
export const ICON_VERSION = 1;

export type IconSubject = { id: string; title: string; icon?: DocumentIcon | undefined };
export type IconAsset = { body: Uint8Array | string; type: string };
export type Glyphs = { font: Font; names: ReadonlyMap<string, number> };

const PALETTE = ["#e11d48", "#ea580c", "#d97706", "#65a30d", "#059669", "#0d9488", "#0284c7", "#4f46e5", "#7c3aed", "#c026d3", "#52525b"];
const RADIUS = 0.225; // of the tile, as the Gunk icon's
const FALLBACK_GLYPH = "app-window";

/** The tile colour for an item: one of a few, picked by its ID. */
export function tileColor(id: string): string {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
  return PALETTE[(h >>> 0) % PALETTE.length]!;
}

/** The tile, lightened toward white: behind an emoji, which brings its own colour. */
function paleColor(hex: string): string {
  return "#" + hexRgb(hex).map((c) => Math.round(c * 0.16 + 255 * 0.84).toString(16).padStart(2, "0")).join("");
}

/** What the icon shows; a PNG can't draw an emoji, so it shows the letter instead. */
export type IconFace =
  | { kind: "glyph"; codePoint: number }
  | { kind: "emoji"; value: string }
  | { kind: "image"; value: string }
  | { kind: "letter"; char: string }
  | { kind: "blank" };

export function iconFace(s: IconSubject, png: boolean, glyphs: Glyphs | null): IconFace {
  const icon = s.icon;
  if (icon?.kind === "image") return { kind: "image", value: icon.value };
  if (icon?.kind === "emoji" && !png) return { kind: "emoji", value: icon.value };
  const named = icon?.kind === "phosphor" ? glyphs?.names.get(icon.value) : undefined;
  if (named !== undefined) return { kind: "glyph", codePoint: named };
  const char = initialOf(s.title);
  if (char) return { kind: "letter", char };
  const fallback = glyphs?.names.get(FALLBACK_GLYPH);
  return fallback !== undefined ? { kind: "glyph", codePoint: fallback } : { kind: "blank" };
}

export function dataUrlBytes(url: string): Uint8Array {
  const bin = atob(url.slice(url.indexOf(",") + 1));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

/** Renders one icon. `glyphs` is Phosphor's font, or null if it couldn't be loaded. */
export async function renderIcon(s: IconSubject, size: AppIconSize, maskable: boolean, glyphs: Glyphs | null): Promise<IconAsset> {
  const face = iconFace(s, size !== "any", glyphs);
  if (size === "any") return { body: iconSvg(s, face, maskable, glyphs), type: "image/svg+xml" };
  if (face.kind === "image") return { body: dataUrlBytes(face.value), type: "image/webp" };
  return { body: await iconPng(s, face, size, maskable, glyphs), type: "image/png" };
}

/** Glyph boxes as a share of the tile: the safe zone of a maskable icon is the inner 80% circle. */
const box = (maskable: boolean) => (maskable ? 0.5 : 0.62);
const capHeight = (maskable: boolean) => (maskable ? 0.32 : 0.4);

async function iconPng(s: IconSubject, face: IconFace, size: number, maskable: boolean, glyphs: Glyphs | null): Promise<Uint8Array> {
  const W = size;
  const square = maskable || size === 180;
  const rgba = new Uint8Array(W * W * 4);
  const tile = coverage(W, W);
  fill(tile, [roundRect(0, 0, W, W, square ? 0 : W * RADIUS)]);
  paint(rgba, tile, hexRgb(tileColor(s.id)));

  const ink = coverage(W, W);
  if (face.kind === "glyph" && glyphs) {
    const { font } = glyphs;
    const contours = font.outline(face.codePoint) ?? [];
    const b = W * box(maskable);
    const k = b / font.unitsPerEm;
    const ox = (W - b) / 2;
    const oy = (W - (font.ascent - font.descent) * k) / 2;
    fill(ink, contours.map((c): Polyline => c.map((p) => ({ x: ox + p.x * k, y: oy + (font.ascent - p.y) * k }))));
  } else if (face.kind === "letter") {
    const l = letter(face.char)!;
    const k = (W * capHeight(maskable)) / CAP_HEIGHT;
    const ox = (W - l.width * k) / 2;
    const oy = (W - CAP_HEIGHT * k) / 2;
    stroke(ink, l.lines.map((line) => line.map((p) => ({ x: ox + p.x * k, y: oy + p.y * k }))), 16 * k);
  }
  paint(rgba, ink, [255, 255, 255]);
  return encodePng(rgba, W, W);
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const n = (x: number) => +x.toFixed(3);

function iconSvg(s: IconSubject, face: IconFace, maskable: boolean, glyphs: Glyphs | null): string {
  const W = 512;
  const color = tileColor(s.id);
  const clip = maskable ? "" : ` clip-path="url(#t)"`;
  const defs = maskable ? "" : `<defs><clipPath id="t"><rect width="${W}" height="${W}" rx="${W * RADIUS}"/></clipPath></defs>`;
  let inner: string;
  if (face.kind === "image") {
    inner = `<image width="${W}" height="${W}" preserveAspectRatio="xMidYMid slice" href="${esc(face.value)}"/>`;
  } else if (face.kind === "emoji") {
    const size = W * (maskable ? 0.5 : 0.62);
    inner =
      `<rect width="${W}" height="${W}" fill="${paleColor(color)}"/>` +
      `<text x="${W / 2}" y="${W / 2}" font-size="${size}" text-anchor="middle" dominant-baseline="central" ` +
      `font-family="Apple Color Emoji,Segoe UI Emoji,Noto Color Emoji,sans-serif">${esc(face.value)}</text>`;
  } else {
    let ink = "";
    if (face.kind === "glyph" && glyphs) {
      const { font } = glyphs;
      const b = W * box(maskable);
      const k = b / font.unitsPerEm;
      const oy = (W - (font.ascent - font.descent) * k) / 2 + font.ascent * k;
      ink = `<path fill="#fff" transform="translate(${n((W - b) / 2)} ${n(oy)}) scale(${n(k)} ${n(-k)})" d="${font.path(face.codePoint) ?? ""}"/>`;
    } else if (face.kind === "letter") {
      const l = letter(face.char)!;
      const k = (W * capHeight(maskable)) / CAP_HEIGHT;
      ink =
        `<path fill="none" stroke="#fff" stroke-width="16" stroke-linecap="round" stroke-linejoin="round" ` +
        `transform="translate(${n((W - l.width * k) / 2)} ${n((W - CAP_HEIGHT * k) / 2)}) scale(${n(k)})" d="${l.d}"/>`;
    }
    inner = `<rect width="${W}" height="${W}" fill="${color}"/>${ink}`;
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${W}">${defs}<g${clip}>${inner}</g></svg>`;
}
