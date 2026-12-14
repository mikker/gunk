import { describe, expect, test } from "bun:test";
import { cliKey, parseCliManifest } from "./cli";

const sha = "a".repeat(64);
const good = {
  version: "0.2.0",
  publishedAt: "2026-01-01T00:00:00.000Z",
  files: { "linux-x64": { key: "cli/0.2.0/goop-linux-x64", sha256: sha, size: 10 } },
};

describe("parseCliManifest", () => {
  test("accepts a good manifest", () => {
    expect(parseCliManifest(good)).toEqual(good);
    expect(cliKey("0.2.0", "goop-linux-x64")).toBe("cli/0.2.0/goop-linux-x64");
  });
  test("rejects bad ones", () => {
    const bad: unknown[] = [
      null,
      [],
      { ...good, version: "v0.2.0" },
      { ...good, version: "0.2" },
      { ...good, publishedAt: "nope" },
      { ...good, files: [] },
      { ...good, files: { "../x": { ...good.files["linux-x64"], key: "cli/0.2.0/goop-../x" } } },
      { ...good, files: { "linux-x64": { ...good.files["linux-x64"], key: "items/x" } } },
      { ...good, files: { "linux-x64": { ...good.files["linux-x64"], key: "cli/0.1.0/goop-linux-x64" } } },
      { ...good, files: { "linux-x64": { ...good.files["linux-x64"], sha256: "A".repeat(64) } } },
      { ...good, files: { "linux-x64": { ...good.files["linux-x64"], size: 0 } } },
      { ...good, files: { "linux-x64": { ...good.files["linux-x64"], size: 1.5 } } },
      { ...good, files: { "linux-x64": null } },
    ];
    for (const b of bad) expect(() => parseCliManifest(b)).toThrow(/bad release manifest/);
  });
});
