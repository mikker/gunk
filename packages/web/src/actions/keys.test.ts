import { describe, expect, test } from "bun:test";
import { ariaKeys, formatKeys, matchesKeys, parseKeys } from "./keys";

const key = (key: string, mods: Partial<Record<"metaKey" | "ctrlKey" | "shiftKey" | "altKey", boolean>> = {}) =>
  ({ key, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, ...mods });

describe("keys", () => {
  test("parses modifiers and the key", () => {
    expect(parseKeys("mod+k")).toEqual({ mod: true, shift: false, alt: false, key: "k" });
    expect(parseKeys("mod+shift+\\")).toEqual({ mod: true, shift: true, alt: false, key: "\\" });
    expect(parseKeys("mod++")).toEqual({ mod: true, shift: false, alt: false, key: "+" });
  });

  test("mod is ⌘ or Ctrl, and other modifiers must match exactly", () => {
    const k = parseKeys("mod+k");
    expect(matchesKeys(k, key("k", { metaKey: true }))).toBe(true);
    expect(matchesKeys(k, key("K", { ctrlKey: true }))).toBe(true);
    expect(matchesKeys(k, key("k"))).toBe(false);
    expect(matchesKeys(k, key("k", { metaKey: true, shiftKey: true }))).toBe(false);
    expect(matchesKeys(k, key("k", { ctrlKey: true, altKey: true }))).toBe(false);
  });

  test("an alt chord matches by key code, as ⌥ changes the character on a Mac", () => {
    const m = parseKeys("mod+alt+m");
    expect(matchesKeys(m, { ...key("µ", { metaKey: true, altKey: true }), code: "KeyM" })).toBe(true);
    expect(matchesKeys(m, { ...key("m", { ctrlKey: true, altKey: true }), code: "KeyM" })).toBe(true);
    expect(matchesKeys(m, { ...key("µ", { metaKey: true }), code: "KeyM" })).toBe(false);
    // AltGr (Ctrl+Alt off a Mac) types the character instead.
    expect(matchesKeys(m, { ...key("µ", { ctrlKey: true, altKey: true }), code: "KeyM" })).toBe(false);
  });

  test("formats per platform", () => {
    expect(formatKeys("mod+k", true)).toBe("⌘K");
    expect(formatKeys("mod+k", false)).toBe("Ctrl+K");
    expect(formatKeys("mod+shift+\\", true)).toBe("⇧⌘\\");
    expect(formatKeys("mod+alt+enter", false)).toBe("Ctrl+Alt+Enter");
    expect(ariaKeys("mod+k")).toBe("Meta+k Control+k");
  });
});
