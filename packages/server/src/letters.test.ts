import { expect, test } from "bun:test";
import { initialOf, letter } from "./letters";

test("the initial is the title's first letter or digit, upper-cased, accents dropped", () => {
  expect(initialOf("grocery list")).toBe("G");
  expect(initialOf("🍕 Pizza night")).toBe("P");
  expect(initialOf("  — 3D viewer")).toBe("3");
  expect(initialOf("Éclair")).toBe("E");
  expect(initialOf("øre")).toBe(null);
  expect(initialOf("日本語 app")).toBe(null);
  expect(initialOf("")).toBe(null);
});

test("every letter and digit has strokes inside its box", () => {
  for (const c of "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789") {
    const l = letter(c);
    expect(l).not.toBeNull();
    expect(l!.lines.length).toBeGreaterThan(0);
    for (const line of l!.lines) for (const p of line) {
      expect(p.x).toBeGreaterThanOrEqual(0);
      expect(p.y).toBeGreaterThanOrEqual(0);
      expect(p.x).toBeLessThanOrEqual(90);
      expect(p.y).toBeLessThanOrEqual(105);
    }
  }
  expect(letter("a")).toBeNull();
});
