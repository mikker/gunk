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

test("symlinks leading out of the folder are skipped, with a warning", async () => {
  const root = join(dir, "escape");
  await Bun.write(join(root, "secret", "id_rsa"), "PRIVATE KEY");
  await Bun.write(join(root, "app", "index.html"), "<h1>app</h1>");
  await Bun.write(join(root, "app", "sub", "inner.txt"), "in");
  await symlink("../secret/id_rsa", join(root, "app", "leak.txt"));
  await symlink("../secret", join(root, "app", "secretdir"));
  await symlink("../nowhere", join(root, "app", "dangling"));
  await symlink("sub/inner.txt", join(root, "app", "ok.txt")); // stays inside: followed
  await symlink("sub", join(root, "app", "subalias")); // a folder inside: followed
  const warnings: string[] = [];
  const files = await collectFiles(join(root, "app"), { warn: (m) => warnings.push(m) });
  expect(files.map((f) => f.path)).toEqual(["index.html", "ok.txt", "sub/inner.txt", "subalias/inner.txt"]);
  expect(files.some((f) => f.abs.includes("secret"))).toBe(false);
  expect(warnings.some((w) => w.startsWith("skipping leak.txt: symlink leads outside"))).toBe(true);
  expect(warnings.some((w) => w.startsWith("skipping secretdir: symlink leads outside"))).toBe(true);
  expect(warnings.some((w) => w.startsWith("skipping dangling: broken symlink"))).toBe(true);
});

test("a pushed folder reached through a symlink is walked by its real path", async () => {
  const real = join(dir, "realapp");
  await Bun.write(join(real, "a.txt"), "a");
  await symlink(real, join(dir, "linkedapp"));
  expect((await collectFiles(join(dir, "linkedapp"))).map((f) => f.path)).toEqual(["a.txt"]);
});

test("symlink cycles finish quickly", async () => {
  const loop = join(dir, "loop");
  await Bun.write(join(loop, "a.txt"), "a");
  await symlink(".", join(loop, "self"));
  await symlink(".", join(loop, "self2"));
  await mkdir(join(loop, "deep", "er"), { recursive: true });
  await symlink("../..", join(loop, "deep", "er", "up"));
  const warnings: string[] = [];
  const t0 = performance.now();
  const files = await collectFiles(loop, { warn: (m) => warnings.push(m) });
  expect(performance.now() - t0).toBeLessThan(1000);
  expect(files.map((f) => f.path)).toEqual(["a.txt"]);
  expect(warnings.filter((w) => w.endsWith("symlink loop")).length).toBe(3);
});
