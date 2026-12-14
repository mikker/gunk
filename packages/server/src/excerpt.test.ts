import { describe, expect, test } from "bun:test";
import { INDEX_EXCERPT_CHARS } from "@goop/shared";
import { excerpt } from "./excerpt";

describe("excerpt", () => {
  test("a short body is kept whole, without leading blank lines or trailing whitespace", () => {
    expect(excerpt("")).toBe("");
    expect(excerpt("\n  \n\t\n")).toBe("");
    expect(excerpt("\n\n# Title\n\nSome text.\n\n")).toBe("# Title\n\nSome text.");
    expect(excerpt("  indented first line")).toBe("  indented first line");
  });

  test("never longer than INDEX_EXCERPT_CHARS", () => {
    for (const body of ["x".repeat(5000), "word ".repeat(1000), "line\n".repeat(1000), "😀".repeat(1000)]) {
      expect(excerpt(body).length).toBeLessThanOrEqual(INDEX_EXCERPT_CHARS);
    }
  });

  test("cuts at the last line break", () => {
    const body = "# Title\n\n" + "a".repeat(400) + "\n" + "b".repeat(400);
    expect(excerpt(body)).toBe("# Title\n\n" + "a".repeat(400));
  });

  test("a break right at the limit counts", () => {
    expect(excerpt("a".repeat(10) + "\nbbb", 10)).toBe("a".repeat(10));
  });

  test("falls back to a space when the line break would lose more than half", () => {
    const body = "intro\n" + "word ".repeat(200);
    const e = excerpt(body);
    expect(e.startsWith("intro\nword word")).toBe(true);
    expect(e.endsWith("word")).toBe(true);
    expect(e.length).toBeGreaterThan(INDEX_EXCERPT_CHARS - 6);
  });

  test("cuts hard in one long word, never inside a surrogate pair", () => {
    expect(excerpt("x".repeat(700))).toBe("x".repeat(600));
    const e = excerpt("a" + "😀".repeat(400));
    expect(e.length).toBe(599);
    expect(e.endsWith("😀")).toBe(true);
  });
});
