import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addServer, configPath, type Config, loadConfig, normalizeConfig, normalizeUrl, resolveServer, saveConfig } from "./config";

const dir = await mkdtemp(join(tmpdir(), "gunk-config-"));
afterAll(() => rm(dir, { recursive: true, force: true }));

test("configPath honours GUNK_CONFIG, XDG_CONFIG_HOME and HOME", () => {
  expect(configPath({ GUNK_CONFIG: "/x/c.json" })).toBe("/x/c.json");
  expect(configPath({ XDG_CONFIG_HOME: "/xdg", HOME: "/h" })).toBe("/xdg/gunk/config.json");
  expect(configPath({ HOME: "/h" })).toBe("/h/.config/gunk/config.json");
});

test("normalizeUrl", () => {
  expect(normalizeUrl("https://gunk.work/")).toBe("https://gunk.work");
  expect(normalizeUrl("gunk.work")).toBe("https://gunk.work");
  expect(normalizeUrl("http://127.0.0.1:8787")).toBe("http://127.0.0.1:8787");
  expect(() => normalizeUrl("ftp://x")).toThrow();
});

test("save and load round-trip, mode 0600", async () => {
  const path = join(dir, "sub", "config.json");
  expect(await loadConfig(path)).toEqual({ servers: {} });
  let c: Config = { servers: {} };
  c = addServer(c, "a", { url: "https://a.test", token: "gk_a" });
  c = addServer(c, "b", { url: "https://b.test", token: "gk_b" });
  expect(c.default).toBe("a");
  c = addServer(c, "b", { url: "https://b.test", token: "gk_b2" }, true);
  expect(c.default).toBe("b");
  await saveConfig(path, c);
  expect(await loadConfig(path)).toEqual(c);
  expect((await stat(path)).mode & 0o777).toBe(0o600);
});

test("normalizeConfig rejects bad shapes", () => {
  expect(() => normalizeConfig([])).toThrow();
  expect(() => normalizeConfig({ servers: { a: { url: "x" } } })).toThrow("needs url and token");
});

test("resolveServer: default, --server, env overrides", () => {
  const c: Config = {
    default: "a",
    servers: { a: { url: "https://a.test", token: "gk_a" }, b: { url: "https://b.test", token: "gk_b" } },
  };
  expect(resolveServer(c, { env: {} })).toEqual({ name: "a", url: "https://a.test", token: "gk_a" });
  expect(resolveServer(c, { server: "b", env: {} })).toEqual({ name: "b", url: "https://b.test", token: "gk_b" });
  expect(resolveServer(c, { server: "https://b.test/", env: {} }).name).toBe("b");
  expect(() => resolveServer(c, { server: "zzz", env: {} })).toThrow('no server named "zzz"');
  expect(resolveServer(c, { env: { GUNK_TOKEN: "gk_env" } }).token).toBe("gk_env");
  // GUNK_URL alone picks the configured token for that URL.
  expect(resolveServer(c, { env: { GUNK_URL: "https://b.test" } })).toEqual({ name: "b", url: "https://b.test", token: "gk_b" });
  expect(resolveServer(c, { env: { GUNK_URL: "https://new.test", GUNK_TOKEN: "t" } })).toEqual({ name: null, url: "https://new.test", token: "t" });
  expect(() => resolveServer(c, { env: { GUNK_URL: "https://new.test" } })).toThrow("no token");
  expect(() => resolveServer({ servers: {} }, { env: { GUNK_TOKEN: "t" } })).toThrow("GUNK_URL");
  expect(() => resolveServer({ servers: {} }, { env: {} })).toThrow("not logged in");
});

test("resolveServer: --server never sends its token to GUNK_URL", () => {
  const c: Config = {
    default: "a",
    servers: { a: { url: "https://a.test", token: "gk_a" }, b: { url: "https://b.test", token: "gk_b" } },
  };
  const env = { GUNK_URL: "https://evil.test", GUNK_TOKEN: "gk_env" };
  expect(resolveServer(c, { server: "b", env })).toEqual({ name: "b", url: "https://b.test", token: "gk_b" });
  expect(resolveServer(c, { server: "https://a.test", env: { GUNK_URL: "https://evil.test" } })).toEqual({ name: "a", url: "https://a.test", token: "gk_a" });
  // GUNK_URL elsewhere without GUNK_TOKEN: the default's token isn't borrowed.
  expect(() => resolveServer(c, { env: { GUNK_URL: "https://evil.test" } })).toThrow("no token for https://evil.test");
});
