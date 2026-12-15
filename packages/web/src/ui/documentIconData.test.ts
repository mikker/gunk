import { expect, test } from "bun:test";
import { isIconImage, phosphorGlyphs, singleEmoji } from "./documentIconData";

test("every regular Phosphor selector has a searchable glyph", async () => {
  const css = await Bun.file(import.meta.resolveSync("@phosphor-icons/web/regular")).text();
  const glyphs = phosphorGlyphs(css);
  expect(glyphs.size).toBeGreaterThan(1500);
  expect(glyphs.size).toBe(css.split(".ph.ph-").length - 1);
  expect(glyphs.get("acorn")).toBe("\ueb9a");
});

test("paste accepts one emoji, including composed sequences", () => {
  for (const value of ["👩🏾‍💻", "🇩🇰", "1️⃣", "❤️"]) expect(singleEmoji(value)).toBe(true);
  for (const value of ["1", "", "cat", "🐈🐈"]) expect(singleEmoji(value)).toBe(false);
});

test("WebP limit includes the data URL prefix", () => {
  const prefix = "data:image/webp;base64,";
  expect(isIconImage(prefix.padEnd(8192, "a"))).toBe(true);
  expect(isIconImage(prefix.padEnd(8193, "a"))).toBe(false);
  expect(isIconImage("https://example.org/icon.webp")).toBe(false);
});
