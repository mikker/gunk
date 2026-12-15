import { expect, test } from "bun:test";
import { isRelativeUrl, resolveAgainst } from "./markdown";

const root = "https://gunk.work/c/CAP/";

test("isRelativeUrl", () => {
  for (const u of ["img.png", "./a/b.png", "../x.png", "dir/file%20x.png"]) expect(isRelativeUrl(u)).toBe(true);
  for (const u of ["", "/x", "#h", "?q", "//evil.com/x", "https://x", "data:image/png;base64,AA", "javascript:alert(1)", "blob:x"]) {
    expect(isRelativeUrl(u)).toBe(false);
  }
});

test("resolveAgainst resolves relative URLs through the capability root", () => {
  expect(resolveAgainst("./chart.png", root)).toBe("https://gunk.work/c/CAP/chart.png");
  expect(resolveAgainst("img/a.png", root)).toBe("https://gunk.work/c/CAP/img/a.png");
  expect(resolveAgainst("https://x.test/a.png", root)).toBe("https://x.test/a.png");
  expect(resolveAgainst("./a.png", null)).toBe("./a.png");
});
