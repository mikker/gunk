import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { exists, mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isCompiled } from "./build-info";
import { releaseOrigin } from "./commands/update";
import { noticeDue, startNotice } from "./notice";
import { checkBinary, compareVersions, currentPlatform, downloadVerified, type Fetch, fetchManifest, normalizeVersion, replaceExecutable } from "./update";

const sha = (b: Uint8Array | string) => new Bun.CryptoHasher("sha256").update(b).digest("hex");

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "gunk-update-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

test("platform mapping", () => {
  expect(currentPlatform("darwin", "arm64")).toBe("darwin-arm64");
  expect(currentPlatform("darwin", "x64")).toBe("darwin-x64");
  expect(currentPlatform("linux", "x64")).toBe("linux-x64");
  expect(currentPlatform("linux", "arm64")).toBe("linux-arm64");
  expect(currentPlatform("linux", "aarch64")).toBe("linux-arm64");
  expect(currentPlatform("linux", "amd64")).toBe("linux-x64");
  expect(currentPlatform("win32", "x64")).toBeNull();
  expect(currentPlatform("linux", "ia32")).toBeNull();
  expect(currentPlatform("freebsd", "x64")).toBeNull();
});

test("semver compare", () => {
  const order = ["0.0.9", "0.1.0-alpha", "0.1.0-alpha.1", "0.1.0-alpha.beta", "0.1.0-beta", "0.1.0-beta.2", "0.1.0-beta.11", "0.1.0-rc.1", "0.1.0", "0.1.1", "0.2.0", "0.10.0", "1.0.0"];
  for (let i = 0; i < order.length; i++) {
    for (let j = 0; j < order.length; j++) {
      expect([order[i], order[j], compareVersions(order[i]!, order[j]!)]).toEqual([order[i], order[j], Math.sign(i - j)]);
    }
  }
  expect(() => compareVersions("1.0", "1.0.0")).toThrow("not a version");
  expect(normalizeVersion("v1.2.3")).toBe("1.2.3");
  expect(() => normalizeVersion("latest")).toThrow();
});

function fakeFetch(routes: Record<string, () => Response>, seen: string[] = []): Fetch {
  return async (url) => {
    seen.push(url);
    const r = routes[url];
    return r ? r() : new Response("not found", { status: 404 });
  };
}

const bin = new TextEncoder().encode("#!/bin/sh\necho 0.2.0\n");
const manifest = (v: string, b = bin) => ({
  version: v,
  publishedAt: "2026-01-01T00:00:00Z",
  files: { "linux-x64": { key: `cli/${v}/gunk-linux-x64`, sha256: sha(b), size: b.length } },
});

describe("manifests and downloads", () => {
  test("fetches and validates the latest or a pinned manifest", async () => {
    const seen: string[] = [];
    const f = fakeFetch(
      {
        "https://g.test/cli/latest.json": () => Response.json(manifest("0.2.0")),
        "https://g.test/cli/0.1.0/manifest.json": () => Response.json(manifest("0.1.0")),
        "https://g.test/cli/0.3.0/manifest.json": () => Response.json(manifest("0.2.0")),
        "https://bad.test/cli/latest.json": () => Response.json({ ...manifest("0.2.0"), files: { "linux-x64": { key: "items/x", sha256: "x", size: 1 } } }),
        "https://html.test/cli/latest.json": () => new Response("<html>"),
      },
      seen,
    );
    expect((await fetchManifest("https://g.test", undefined, { fetch: f })).version).toBe("0.2.0");
    expect((await fetchManifest("https://g.test", "0.1.0", { fetch: f })).version).toBe("0.1.0");
    await expect(fetchManifest("https://g.test", "0.3.0", { fetch: f })).rejects.toThrow("not 0.3.0");
    await expect(fetchManifest("https://g.test", "9.9.9", { fetch: f })).rejects.toThrow("no release 9.9.9");
    await expect(fetchManifest("https://bad.test", undefined, { fetch: f })).rejects.toThrow("bad release manifest");
    await expect(fetchManifest("https://html.test", undefined, { fetch: f })).rejects.toThrow("not JSON");
    await expect(fetchManifest("https://none.test", undefined, { fetch: f })).rejects.toThrow("no releases");
    expect(seen[0]).toBe("https://g.test/cli/latest.json");
  });

  test("checks size and sha256", async () => {
    const file = manifest("0.2.0").files["linux-x64"];
    const ok = fakeFetch({ "https://g.test/cli/0.2.0/gunk-linux-x64": () => new Response(bin) });
    expect(await downloadVerified("https://g.test", file, { fetch: ok })).toEqual(bin);
    const tampered = fakeFetch({ "https://g.test/cli/0.2.0/gunk-linux-x64": () => new Response(bin.map((b, i) => (i === 3 ? b ^ 1 : b))) });
    await expect(downloadVerified("https://g.test", file, { fetch: tampered })).rejects.toThrow("sha256 mismatch");
    const short = fakeFetch({ "https://g.test/cli/0.2.0/gunk-linux-x64": () => new Response(bin.slice(1)) });
    await expect(downloadVerified("https://g.test", file, { fetch: short })).rejects.toThrow("expected");
  });
});

describe("replacing the executable", () => {
  async function oldExe(): Promise<string> {
    const target = join(dir, "gunk");
    await Bun.write(target, "#!/bin/sh\necho 0.1.0\n");
    await Bun.$`chmod 755 ${target}`;
    return target;
  }

  test("swaps it in, executable, and cleans up", async () => {
    const target = await oldExe();
    await replaceExecutable(target, bin, (f) => checkBinary(f, "0.2.0"));
    expect(await readFile(target, "utf8")).toBe(new TextDecoder().decode(bin));
    expect((await stat(target)).mode & 0o777).toBe(0o755);
    expect((await Bun.$`${target}`.text()).trim()).toBe("0.2.0");
    expect(await readdir(dir)).toEqual(["gunk"]);
  });

  test("a binary that doesn't run or says the wrong version leaves the old one", async () => {
    const target = await oldExe();
    await expect(replaceExecutable(target, bin, (f) => checkBinary(f, "0.3.0"))).rejects.toThrow('says it\'s "0.2.0", not 0.3.0');
    await expect(replaceExecutable(target, new TextEncoder().encode("#!/bin/sh\nexit 3\n"), (f) => checkBinary(f, "0.2.0"))).rejects.toThrow("doesn't run");
    expect((await Bun.$`${target}`.text()).trim()).toBe("0.1.0");
    expect(await readdir(dir)).toEqual(["gunk"]);
  });

  test("an unwritable folder is a clear error", async () => {
    const target = await oldExe();
    await Bun.$`chmod 555 ${dir}`;
    try {
      if (process.getuid?.() === 0) return; // root writes anyway
      await expect(replaceExecutable(target, bin)).rejects.toThrow(`can't write to ${dir}`);
    } finally {
      await Bun.$`chmod 755 ${dir}`;
    }
    expect(await exists(`${target}.old`)).toBe(false);
  });
});

test("release origin: --server, else the default server, else the one it was released for, else none", () => {
  const config = { default: "a", servers: { a: { url: "https://a.test", token: "t" }, b: { url: "https://b.test", token: "t" } } };
  expect(releaseOrigin(config)).toBe("https://a.test");
  expect(releaseOrigin(config, "b")).toBe("https://b.test");
  expect(releaseOrigin(config, "https://b.test/")).toBe("https://b.test");
  expect(() => releaseOrigin(config, "c")).toThrow('no server named "c"');
  expect(releaseOrigin({ servers: {} }, undefined, "https://built.test")).toBe("https://built.test");
  expect(releaseOrigin(config, undefined, "https://built.test")).toBe("https://a.test");
  expect(() => releaseOrigin({ servers: {} }, undefined, undefined)).toThrow("gunk login <url>");
});

test("compiled detection", () => {
  expect(isCompiled("/$bunfs/root/gunk")).toBe(true);
  expect(isCompiled("B:/~BUN/root/gunk.exe")).toBe(true);
  expect(isCompiled("/home/me/gunk/packages/cli/src/main.ts")).toBe(false);
});

describe("the update notice", () => {
  const day = 24 * 60 * 60 * 1000;
  test("checks once a day and tells at most once a day", () => {
    expect(noticeDue({}, 1000, "0.1.0")).toEqual({ check: true, line: null });
    expect(noticeDue({ checkedAt: 1000, latest: "0.1.0" }, 2000, "0.1.0")).toEqual({ check: false, line: null });
    expect(noticeDue({ checkedAt: 1000, latest: "0.2.0" }, 2000, "0.1.0").line).toContain("gunk 0.2.0 is available");
    expect(noticeDue({ checkedAt: 1000, latest: "0.2.0", notifiedAt: 1500 }, 2000, "0.1.0").line).toBeNull();
    expect(noticeDue({ checkedAt: 1000, latest: "0.2.0", notifiedAt: 1500 }, 1500 + day, "0.1.0").line).not.toBeNull();
    expect(noticeDue({ checkedAt: 1000 }, 1000 + day, "0.1.0").check).toBe(true);
    expect(noticeDue({ checkedAt: 1000, latest: "garbage" }, 2000, "0.1.0").line).toBeNull();
  });

  test("prints once, caches, and stays quiet when disabled", async () => {
    const env = { GUNK_CONFIG: join(dir, "config.json") };
    await Bun.write(env.GUNK_CONFIG, JSON.stringify({ default: "a", servers: { a: { url: "https://g.test", token: "t" } } }));
    const seen: string[] = [];
    const f = fakeFetch({ "https://g.test/cli/latest.json": () => Response.json(manifest("0.2.0")) }, seen);
    let out = "";
    const err = (s: string) => void (out += s);
    let t = 10 * day;
    const run = () => startNotice({ env, enabled: true, fetch: f, now: () => t, current: "0.1.0" }, err)();
    await run();
    expect(out).toBe("gunk 0.2.0 is available (you have 0.1.0): run `gunk update`\n");
    await run();
    expect(out.split("\n").length).toBe(2); // not again today
    expect(seen.length).toBe(1); // and no second fetch
    t += day;
    await run();
    expect(out.split("\n").length).toBe(3);
    expect(seen.length).toBe(2);
    await startNotice({ env, enabled: false, fetch: f, now: () => t + 5 * day }, err)();
    await startNotice({ env: { ...env, GUNK_NO_UPDATE_NOTICE: "1" }, enabled: true, fetch: f, now: () => t + 5 * day }, err)();
    expect(seen.length).toBe(2);
    expect(JSON.parse(await readFile(join(dir, "update-check.json"), "utf8"))).toMatchObject({ latest: "0.2.0" });
  });

  test("offline is silent", async () => {
    const env = { GUNK_CONFIG: join(dir, "config.json") };
    let out = "";
    const offline: Fetch = async () => {
      throw new Error("ECONNREFUSED");
    };
    await startNotice({ env, enabled: true, fetch: offline, current: "0.1.0" }, (s) => void (out += s))();
    expect(out).toBe("");
  });
});
