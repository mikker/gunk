import { expect, test } from "bun:test";
import { isRelativeUrl, resolveAgainst, taskOffset } from "./markdown";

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

test("task positions follow rendered order, not matching source lines", () => {
  const md = ["```", "- [ ] Same", "```", "", "> 1. [X] Same", ">    - [ ] Same", "", "- [ ] Same"].join("\r\n");
  expect(taskOffset(md, 0, false)).toBe(md.indexOf("[X]"));
  expect(taskOffset(md, 1, true)).toBe(md.indexOf("[ ]", md.indexOf("[X]")));
  expect(taskOffset(md, 2, true)).toBe(md.lastIndexOf("[ ]"));
  expect(taskOffset(md, 3, true)).toBe(-1);
});
