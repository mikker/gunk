import { describe, expect, test } from "bun:test";
import { relaunchItem, relaunchPath, relaunchTarget } from "./relaunch";

const CAP = "eyJpIjoiYSJ9.AAAAAAAAAAAAAAAAAAAAAA";
const ROOT = `/c/${CAP}`;

describe("relaunchPath", () => {
  test("the root needs no path", () => {
    expect(relaunchPath("ID")).toBe("/_/open/ID");
    expect(relaunchPath("ID", "/")).toBe("/_/open/ID");
  });
  test("a sub-path and query ride in ?path=", () => {
    expect(relaunchPath("ID", "/games/x.html?level=2")).toBe(`/_/open/ID?path=${encodeURIComponent("/games/x.html?level=2")}`);
  });
  test("a sub-path that isn't one is the root", () => {
    for (const p of ["games", "//evil.example/x", "/a\\b", "/a#b", "/a\nb", ""]) expect(relaunchPath("ID", p)).toBe("/_/open/ID");
  });
});

describe("relaunchItem", () => {
  test("reads the ID of /open/<id>", () => {
    expect(relaunchItem("/open/ID")).toBe("ID");
    expect(relaunchItem("/open/ID/")).toBe("ID");
    expect(relaunchItem("/open/a%20b")).toBe("a b");
  });
  test("anything else is null", () => {
    for (const p of ["/open", "/open/", "/open/ID/x", "/items/ID", "/open/%E0%A4%A"]) expect(relaunchItem(p)).toBeNull();
  });
});

describe("relaunchTarget", () => {
  test("keeps a sub-path and query under the new root", () => {
    expect(relaunchTarget(CAP, "/")).toBe(`${ROOT}/`);
    expect(relaunchTarget(CAP, "/games/x.html?level=2")).toBe(`${ROOT}/games/x.html?level=2`);
    expect(relaunchTarget(CAP, "/a%20b/")).toBe(`${ROOT}/a%20b/`);
    expect(relaunchTarget(CAP, "/a/../b")).toBe(`${ROOT}/b`);
  });
  test("never leaves the root", () => {
    for (const p of [
      null,
      undefined,
      "",
      "x",
      "/..",
      "/../../api/items",
      "/%2e%2e/%2E%2E/_/settings",
      "/..%2f..%2fapi",
      "//evil.example/",
      "/\\evil.example",
      "/a\\..\\..\\..\\api",
      "https://evil.example/",
      "/#x",
    ]) {
      const t = relaunchTarget(CAP, p);
      expect(t.startsWith(`${ROOT}/`)).toBe(true);
      expect(new URL(t, "https://gunk.test").pathname.startsWith(`${ROOT}/`)).toBe(true);
    }
    expect(relaunchTarget(CAP, "/../../api/items")).toBe(`${ROOT}/`);
  });
});
