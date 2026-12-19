import { beforeAll, expect, test } from "bun:test";
import { dataUrlBytes, type Glyphs, iconFace, renderIcon, tileColor } from "./app-icon";
import { chunks } from "./testing/png";
import { glyphsFrom } from "./phosphor";

/** Phosphor from the web package's dependency, as the web build copies it for the server. */
export async function testGlyphs(): Promise<Glyphs> {
  const css = Bun.resolveSync("@phosphor-icons/web/regular", import.meta.dir + "/../../web");
  const dir = css.slice(0, css.lastIndexOf("/"));
  const names: Record<string, number> = {};
  for (const [, n, hex] of (await Bun.file(css).text()).matchAll(/\.ph\.ph-([a-z0-9-]+):before\s*\{\s*content:\s*"\\([\da-f]+)"/g)) {
    names[n!] = parseInt(hex!, 16);
  }
  return glyphsFrom(new Uint8Array(await Bun.file(`${dir}/Phosphor.ttf`).arrayBuffer()), names);
}

const WEBP = "data:image/webp;base64,UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA";
const ID = "01JTESTTESTTESTTESTTESTTESTTEST0";

let glyphs: Glyphs;
beforeAll(async () => {
  glyphs = await testGlyphs();
});

async function pixels(png: Uint8Array): Promise<{ w: number; at: (x: number, y: number) => number[] }> {
  const parts = chunks(png);
  const ihdr = new DataView(parts[0]!.data.buffer, parts[0]!.data.byteOffset);
  const w = ihdr.getUint32(0);
  const idat = parts.filter((p) => p.type === "IDAT").map((p) => p.data);
  const s = new Blob(idat).stream().pipeThrough(new DecompressionStream("deflate"));
  const raw = new Uint8Array(await new Response(s).arrayBuffer());
  return { w, at: (x, y) => [...raw.subarray(y * (w * 4 + 1) + 1 + x * 4, y * (w * 4 + 1) + 1 + x * 4 + 4)] };
}

test("Phosphor glyphs parse into closed outlines and SVG paths", () => {
  const rocket = glyphs.names.get("rocket")!;
  expect(rocket).toBeGreaterThan(0xe000);
  const outline = glyphs.font.outline(rocket)!;
  expect(outline.length).toBeGreaterThan(1);
  for (const c of outline) for (const p of c) {
    expect(p.x).toBeGreaterThanOrEqual(0);
    expect(p.x).toBeLessThanOrEqual(glyphs.font.unitsPerEm);
  }
  expect(glyphs.font.path(rocket)).toMatch(/^M[\d.-]+ [\d.-]+[LQ].*Z$/);
  expect(glyphs.font.outline(0x41)).toBeNull();
  // Every named glyph is drawable.
  for (const cp of glyphs.names.values()) expect(glyphs.font.outline(cp)).not.toBeNull();
});

test("the tile colour is stable per ID and varies across IDs", () => {
  expect(tileColor(ID)).toBe(tileColor(ID));
  expect(tileColor(ID)).toMatch(/^#[0-9a-f]{6}$/);
  const colours = new Set(Array.from({ length: 40 }, (_, i) => tileColor(`id-${i}`)));
  expect(colours.size).toBeGreaterThan(5);
});

test("what the icon shows", () => {
  const s = (icon?: { kind: "phosphor" | "emoji" | "image"; value: string }, title = "Pizza") => ({ id: ID, title, icon });
  expect(iconFace(s({ kind: "phosphor", value: "rocket" }), true, glyphs)).toEqual({ kind: "glyph", codePoint: glyphs.names.get("rocket")! });
  expect(iconFace(s({ kind: "phosphor", value: "no-such-icon" }), true, glyphs)).toEqual({ kind: "letter", char: "P" });
  expect(iconFace(s({ kind: "phosphor", value: "rocket" }), true, null)).toEqual({ kind: "letter", char: "P" });
  expect(iconFace(s({ kind: "emoji", value: "🍕" }), false, glyphs)).toEqual({ kind: "emoji", value: "🍕" });
  expect(iconFace(s({ kind: "emoji", value: "🍕" }), true, glyphs)).toEqual({ kind: "letter", char: "P" });
  expect(iconFace(s({ kind: "image", value: WEBP }), true, glyphs)).toEqual({ kind: "image", value: WEBP });
  expect(iconFace(s(undefined, "日本"), true, glyphs)).toEqual({ kind: "glyph", codePoint: glyphs.names.get("app-window")! });
  expect(iconFace(s(undefined, "日本"), true, null)).toEqual({ kind: "blank" });
});

test("PNG icons: their size, rounded or full-bleed, white ink in the middle", async () => {
  for (const icon of [undefined, { kind: "phosphor" as const, value: "circle" }]) {
    const subject = { id: ID, title: "Ottoman", icon };
    for (const [size, maskable, square] of [[192, false, false], [512, false, false], [512, true, true], [180, false, true]] as const) {
      const a = await renderIcon(subject, size, maskable, glyphs);
      expect(a.type).toBe("image/png");
      const p = await pixels(a.body as Uint8Array);
      expect(p.w).toBe(size);
      expect(p.at(0, 0)[3]).toBe(square ? 255 : 0);
      expect(p.at(size >> 1, size >> 1)[3]).toBe(255);
      // "O" and the circle both leave the middle empty and ink a ring around it.
      const row = Array.from({ length: size }, (_, x) => p.at(x, size >> 1)[0]!);
      expect(row.some((r) => r === 255)).toBe(true);
    }
  }
});

test("emoji and pictures: an SVG for any size; a picture's PNG sizes are the WebP itself", async () => {
  const emoji = await renderIcon({ id: ID, title: "x", icon: { kind: "emoji", value: "🍕" } }, "any", false, glyphs);
  expect(emoji.type).toBe("image/svg+xml");
  expect(emoji.body).toContain(">🍕</text>");
  expect(emoji.body).toContain('clipPath id="t"');
  const maskable = await renderIcon({ id: ID, title: "x", icon: { kind: "emoji", value: "🍕" } }, "any", true, glyphs);
  expect(maskable.body).not.toContain("clipPath");

  const pic = await renderIcon({ id: ID, title: "x", icon: { kind: "image", value: WEBP } }, 180, false, glyphs);
  expect(pic.type).toBe("image/webp");
  expect([...(pic.body as Uint8Array)]).toEqual([...dataUrlBytes(WEBP)]);
  const picSvg = await renderIcon({ id: ID, title: "x", icon: { kind: "image", value: WEBP } }, "any", false, glyphs);
  expect(picSvg.body).toContain(`href="${WEBP}"`);

  const glyph = await renderIcon({ id: ID, title: "x", icon: { kind: "phosphor", value: "rocket" } }, "any", false, glyphs);
  expect(glyph.body).toMatch(/<path fill="#fff" transform="[^"]+" d="M/);
  const letter = await renderIcon({ id: ID, title: "<x>", icon: undefined }, "any", false, glyphs);
  expect(letter.body).toContain('stroke="#fff"');
});
