import { afterAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { collectFiles } from "./walk";

const dir = await mkdtemp(join(tmpdir(), "toilet-walk-"));
afterAll(() => rm(dir, { recursive: true, force: true }));

test("walks a folder into sorted POSIX paths, skipping litter", async () => {
  const app = join(dir, "app");
  await Bun.write(join(app, "index.html"), "<h1>hi</h1>");
  await Bun.write(join(app, "assets", "app.js"), "1");
  await Bun.write(join(app, "assets", "img", "a.png"), "12");
  await Bun.write(join(app, ".git", "HEAD"), "x");
  await Bun.write(join(app, "node_modules", "x", "i.js"), "x");
  await Bun.write(join(app, ".DS_Store"), "x");
  await Bun.write(join(app, ".well-known", "a.txt"), "x");
  await mkdir(join(app, "empty"));
  await symlink(join(app, "index.html"), join(app, "link.html"));
  const files = await collectFiles(app);
  expect(files.map((f) => [f.path, f.size])).toEqual([
    [".well-known/a.txt", 1],
    ["assets/app.js", 1],
    ["assets/img/a.png", 2],
    ["index.html", 11],
    ["link.html", 11],
  ]);
});

test("a single file lands at its basename", async () => {
  const f = join(dir, "note.md");
  await Bun.write(f, "# n");
  expect(await collectFiles(f)).toEqual([{ path: "note.md", abs: f, size: 3 }]);
});

test("reserved root names and missing paths are errors", async () => {
  await Bun.write(join(dir, "bad", "_data", "x.json"), "{}");
  await expect(collectFiles(join(dir, "bad"))).rejects.toThrow("reserved");
  await expect(collectFiles(join(dir, "nope"))).rejects.toThrow("no such file");
});
