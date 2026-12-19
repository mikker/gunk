// End to end: boots `wrangler dev` (like packages/server/scripts/smoke.ts) and
// drives the real CLI against it as a subprocess.
//
// Robust under a parallel `bun run test`:
// - wrangler dev serves an empty assets folder of its own, not
//   packages/server/public: the server package's tests rebuild that folder
//   mid-run, and wrangler dev reloads on the change, dropping sockets (a
//   `watch` saw 1006 and missed an op).
// - every CLI run, fetch and wait has its own timeout, generous for a loaded
//   machine, and says what it was waiting for when it fails.

import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const serverDir = join(import.meta.dir, "../../server");
const mainTs = join(import.meta.dir, "main.ts");
const port = 19000 + Math.floor(Math.random() * 1000);
const base = `http://127.0.0.1:${port}`;
const PASSWORD = "e2e-password";
const THREAD = "e2e-thread";

let work: string;
let server: ReturnType<typeof Bun.spawn> | null = null;
let serverOutput = "";

let envFile: string;
let assetsDir: string;

/** CLI runs and fetches: generous for a loaded machine, never unbounded. */
const STEP_MS = 60_000;
const get = (url: string) => fetch(url, { signal: AbortSignal.timeout(STEP_MS) });

/** Boots `wrangler dev` on `port` with state in `work/state` (kept across restarts). */
async function startServer(): Promise<void> {
  serverOutput = "";
  const wrangler = join(serverDir, "node_modules/.bin/wrangler");
  server = Bun.spawn(
    [
      wrangler, "dev", "--port", String(port), "--ip", "127.0.0.1", "--persist-to", join(work, "state"), "--env-file", envFile,
      "--assets", assetsDir, "--show-interactive-dev-session=false",
    ],
    { cwd: serverDir, stdout: "pipe", stderr: "pipe", env: { ...process.env, NO_COLOR: "1", CI: "1" } },
  );
  const proc = server;
  const watchOut = async (stream: ReadableStream<Uint8Array>) => {
    const d = new TextDecoder();
    for await (const c of stream) {
      serverOutput += d.decode(c);
      if (/Ready on/.test(serverOutput)) return;
    }
    await new Promise(() => {}); // stream ended without "Ready": let the others decide
  };
  await Promise.race([
    Promise.any([watchOut(proc.stdout as ReadableStream<Uint8Array>), watchOut(proc.stderr as ReadableStream<Uint8Array>)]),
    Bun.sleep(90_000).then(() => {
      throw new Error(`timed out waiting for wrangler dev\n${serverOutput}`);
    }),
    proc.exited.then((c) => {
      throw new Error(`wrangler dev exited (${c})\n${serverOutput}`);
    }),
  ]);
}

async function stopServer(): Promise<void> {
  const s = server;
  server = null;
  if (!s) return;
  s.kill();
  const t = setTimeout(() => s.kill(9), 10_000);
  await s.exited;
  clearTimeout(t);
}

beforeAll(async () => {
  work = await mkdtemp(join(tmpdir(), "gunk-e2e-"));
  envFile = join(work, "dev.vars");
  assetsDir = join(work, "public");
  await Bun.write(join(assetsDir, "_", "index.html"), "<!doctype html><title>cli e2e</title>");
  await Bun.write(envFile, `OWNER_PASSWORD=${PASSWORD}\nBOOTSTRAP_TOKEN=gk_e2e_bootstrap\nSIGNING_KEY=e2e-signing-key-0123456789abcdef0123456789\n`);
  await startServer();
}, 120_000);

afterAll(async () => {
  await stopServer();
  await rm(work, { recursive: true, force: true });
});

type Run = { code: number; stdout: string; stderr: string; json: any }; // any: test results are probed field by field

async function gunk(args: string[], opts: { stdin?: string; env?: Record<string, string> } = {}): Promise<Run> {
  const p = Bun.spawn(["bun", mainTs, ...args], {
    cwd: work,
    stdin: opts.stdin === undefined ? "ignore" : new Blob([opts.stdin]),
    stdout: "pipe",
    stderr: "pipe",
    env: {
      PATH: process.env.PATH ?? "",
      HOME: work,
      GUNK_CONFIG: join(work, "config.json"),
      SUPEREGO_THREAD: THREAD,
      ...opts.env,
    },
  });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    p.kill(9);
  }, STEP_MS);
  const [stdout, stderr, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  clearTimeout(timer);
  if (timedOut) throw new Error(`gunk ${args.join(" ")} took over ${STEP_MS / 1000} s\n${stderr}\n${stdout}`);
  let json: unknown = null;
  try {
    json = JSON.parse(stdout);
  } catch {
    // not JSON
  }
  return { code, stdout, stderr, json };
}

async function ok(args: string[], opts?: Parameters<typeof gunk>[1]): Promise<Run> {
  const r = await gunk(args, opts);
  if (r.code !== 0) throw new Error(`gunk ${args.join(" ")} -> ${r.code}\n${r.stderr}\n${r.stdout}`);
  return r;
}

test(
  "login → new → data → text → push → share → watch → export → import → history → rm",
  async () => {
    // login with the owner password mints an API token and saves it
    const login = await ok(["login", base, "--password-stdin", "--name", "local", "--json"], { stdin: PASSWORD + "\n" });
    expect(login.json).toMatchObject({ name: "local", url: base, scope: "admin", default: true });
    // New user tokens write as the user they act for (PLAN-AUTH §1.3): here usr_owner.
    expect(login.json.actor).toStartWith("user:");
    const config = await Bun.file(join(work, "config.json")).json();
    expect(config.default).toBe("local");
    expect(config.servers.local.token).toStartWith("gk_");
    // whoami: the session behind the saved token
    const me = await ok(["whoami", "--json"]);
    expect(me.json).toMatchObject({ authenticated: true, scope: "admin", server: { name: "local", url: base } });
    // an existing token, from stdin
    const viaStdin = await ok(["login", base, "--token-stdin", "--name", "stdin", "--json"], { stdin: config.servers.local.token + "\n" });
    expect(viaStdin.json).toMatchObject({ name: "stdin", url: base, default: false });
    expect((await Bun.file(join(work, "config.json")).json()).servers.stdin.token).toBe(config.servers.local.token);

    // new
    const created = await ok(["new", "E2E note", "--body", "# Hello\n\nworld", "--data", '{"n":1}', "--tag", "e2e", "--json"]);
    const id: string = created.json.item.id;
    expect(created.json.item).toMatchObject({ title: "E2E note", tags: ["e2e"], linkAccess: "none" });
    expect(created.json.item.createdBy).toMatchObject({ harness: "cli", thread: THREAD });

    // new --template: the template's app and seed data; the list of them
    expect((await ok(["templates", "--json"])).json.templates.map((t: { name: string }) => t.name)).toContain("canvas");
    expect((await ok(["new", "--template", "list"])).stdout).toContain("canvas");
    const board = await ok(["new", "Board", "--template", "Canvas", "--tag", "e2e", "--data", '{"canvas":{"v":1,"title":"Logos"}}', "--write", "--json"]);
    expect(board.json).toMatchObject({ template: "canvas", files: ["index.html"] });
    expect(board.json.item).toMatchObject({ title: "Board", tags: ["canvas", "e2e"], linkAccess: "write" });
    expect(board.json.editUrl).toBeString();
    const boardGot = await ok(["get", board.json.item.id, "--json"]);
    expect(boardGot.json.files.map((f: { path: string }) => f.path)).toEqual(["index.html"]);
    expect(boardGot.json.item.hasIndexHtml).toBe(true);
    expect(boardGot.json.data).toMatchObject({ canvas: { title: "Logos" }, rounds: { brief: { n: 0 } }, frames: {}, marks: {} });
    const html = await (await get(board.json.ownerUrl)).text();
    expect(html).toContain('<script src="/_sdk.js"></script>');
    const unknown = await gunk(["new", "--template", "nope"]);
    expect(unknown.code).toBe(2);
    expect(unknown.stderr).toContain("canvas");

    // data ops
    expect((await ok(["set", id, "/todos/t1", '{"title":"x"}', "--json"])).json.dataRev).toBeGreaterThan(0);
    await ok(["merge", id, "/todos/t1", '{"done":true}']);
    expect((await ok(["append", id, "/log", '"a"', "--json"])).json.index).toBe(0);
    expect((await ok(["append", id, "log", "-", "--json"], { stdin: '"b"' })).json.index).toBe(1);
    const got = await ok(["get", id, "/todos/t1", "--json"]);
    expect(got.json.value).toEqual({ title: "x", done: true });
    expect((await ok(["get", id, "/log"])).stdout.trim()).toBe('[\n  "a",\n  "b"\n]');
    await ok(["del", id, "/log/0"]);
    expect((await ok(["get", id, "/log", "--json"])).json.value).toEqual(["b"]);

    // replacing an object needs a revision
    const noRev = await gunk(["set", id, "/todos", "{}", "--json"]);
    expect(noRev.code).toBe(1);
    expect(JSON.parse(noRev.stderr).error).toMatchObject({ code: "precondition_required" });
    expect(JSON.parse(noRev.stderr).error.hint).toContain("--if-rev");
    await ok(["set", id, "/todos", '{"t2":{"title":"y"}}', "--force"]);
    expect((await ok(["get", id, "/todos", "--json"])).json.value).toEqual({ t2: { title: "y" } });

    // text
    expect((await ok(["text", id, "--replace", "world", "--with", "there", "--json"])).json.textRev).toBeGreaterThan(0);
    expect((await ok(["get", id, "--body"])).stdout).toBe("# Hello\n\nthere\n");
    const ambiguous = await gunk(["text", id, "--replace", "e", "--with", "E"]);
    expect(ambiguous.code).toBe(1);
    expect(ambiguous.stderr).toContain("exactly once");
    const stale = await gunk(["text", id, "--set", "-", "--if-rev", "0"], { stdin: "clobber" });
    expect(stale.code).toBe(1);
    expect(stale.stderr).toContain("--replace");
    await Bun.write(join(work, "body.md"), "# Rewritten\n");
    await ok(["text", id, "--set", join(work, "body.md")]);
    expect((await ok(["text", id, "--json"])).json.body).toBe("# Rewritten\n");

    const full = await ok(["get", id, "--json"]);
    expect(full.json.data).toEqual({ n: 1, todos: { t2: { title: "y" } }, log: ["b"] });
    expect(full.json.item.updatedBy).toMatchObject({ harness: "cli", thread: THREAD });

    // push a folder: creates an item, shares it read-only, prints links
    const app = join(work, "app");
    await Bun.write(join(app, "index.html"), '<!doctype html><script src="/_sdk.js"></script><h1>E2E app</h1>');
    await Bun.write(join(app, "assets", "app.js"), "console.log(1)");
    await Bun.write(join(app, "notes", "a b.md"), "# spaced");
    // symlinks out of the folder, and a cycle: none of it is uploaded
    await Bun.write(join(work, "secret", "id_rsa"), "PRIVATE KEY");
    await symlink("../secret/id_rsa", join(app, "leak.txt"));
    await symlink("../secret", join(app, "secretdir"));
    await symlink(".", join(app, "self"));
    const pushed = await ok(["push", app, "--read", "--title", "E2E app", "--icon", "rocket", "--json"]);
    expect(pushed.stderr).toContain("skipping leak.txt: symlink leads outside");
    expect(pushed.stderr).toContain("skipping secretdir: symlink leads outside");
    const appId: string = pushed.json.id;
    expect(pushed.json).toMatchObject({ created: true, deleted: [] });
    expect(pushed.json.files.map((f: { path: string }) => f.path)).toEqual(["assets/app.js", "index.html", "notes/a b.md"]);
    expect(pushed.json.ownerUrl).toStartWith(`${base}/c/`);
    expect(pushed.json.viewUrl).toStartWith(`${base}/s/`);
    expect(pushed.json.editUrl).toBeNull();
    const appPage = await (await get(pushed.json.viewUrl)).text();
    expect(appPage).toContain("E2E app");
    // The home-screen tags, and the icon --icon set.
    expect(appPage).toContain(`<link rel="manifest" href="${new URL(pushed.json.viewUrl).pathname}_manifest">`);
    expect((await ok(["get", appId, "--json"])).json.item.icon).toEqual({ kind: "phosphor", value: "rocket" });
    const js = await get(pushed.json.ownerUrl + "assets/app.js");
    expect(js.headers.get("content-type")).toStartWith("text/javascript");
    expect(await (await get(pushed.json.viewUrl + "notes/a%20b.md")).text()).toBe("# spaced");

    // push again with --sync after removing a file locally
    await rm(join(app, "notes"), { recursive: true });
    await Bun.write(join(app, "index.html"), "<h1>v2</h1>");
    // --sync is for folders only
    const fileSync = await gunk(["push", join(app, "index.html"), "--id", appId, "--sync"]);
    expect(fileSync.code).toBe(2);
    expect(fileSync.stderr).toContain("--sync needs a folder");
    // --dry-run lists, changes nothing
    const dry = await ok(["push", app, "--id", appId, "--sync", "--dry-run", "--json"]);
    expect(dry.json).toMatchObject({ dryRun: true, id: appId, deletes: ["notes/a b.md"] });
    expect(dry.json.uploads.map((f: { path: string }) => f.path)).toEqual(["assets/app.js", "index.html"]);
    expect((await ok(["push", app, "--dry-run"])).stdout).toContain("Dry run: would create an item: upload 2 files");
    expect(await (await get(pushed.json.viewUrl)).text()).toContain("E2E app");
    expect((await ok(["get", appId, "--json"])).json.item.fileCount).toBe(3);
    const synced = await ok(["push", app, "--id", appId, "--sync", "--json"]);
    expect(synced.json).toMatchObject({ created: false, deleted: ["notes/a b.md"] });
    await Bun.write(join(app, "gone.txt"), "x");
    await ok(["push", app, "--id", appId]);
    await rm(join(app, "gone.txt"));
    expect((await ok(["push", app, "--id", appId, "--sync"])).stdout).toContain("deleted gone.txt");
    expect(synced.json.item.fileCount).toBe(2);
    expect(await (await get(pushed.json.viewUrl)).text()).toContain("v2");

    // share
    const shared = await ok(["share", appId, "--write", "--json"]);
    expect(shared.json.editUrl).toStartWith(`${base}/s/`);
    const kept = await ok(["share", appId, "--json"]);
    expect(kept.json.item.linkAccess).toBe("write");
    const off = await ok(["share", appId, "--none", "--json"]);
    expect(off.json).toMatchObject({ viewUrl: null, editUrl: null });
    expect((await get(pushed.json.viewUrl)).status).not.toBe(200);

    // open --print
    const opened = await ok(["open", appId, "--print", "--json"]);
    expect(opened.json).toMatchObject({ role: "write", opened: false });
    expect((await get(opened.json.url)).status).toBe(200);

    // watch sees a data op
    const watcher = Bun.spawn(["bun", mainTs, "watch", id, "--json", "--data", "--count", "1"], {
      cwd: work,
      stdout: "pipe",
      stderr: "pipe",
      env: { PATH: process.env.PATH ?? "", HOME: work, GUNK_CONFIG: join(work, "config.json") },
    });
    const lines: string[] = [];
    const reader = (async () => {
      const d = new TextDecoder();
      let buf = "";
      for await (const c of watcher.stdout) {
        buf += d.decode(c);
        const parts = buf.split("\n");
        buf = parts.pop()!;
        lines.push(...parts.filter(Boolean));
      }
    })();
    await until(() => lines.length > 0, "watch's hello");
    expect(JSON.parse(lines[0]!)).toMatchObject({ type: "hello", role: "view" });
    await ok(["merge", id, "", '{"watched":true}']);
    const code = await Promise.race([watcher.exited, Bun.sleep(STEP_MS).then(() => "timeout" as const)]);
    if (code === "timeout") watcher.kill();
    await reader;
    expect(code).toBe(0);
    expect(JSON.parse(lines[1]!)).toMatchObject({ type: "op", op: "merge", path: "", value: { watched: true } });

    // export → import (the source is shared; an import is private unless --keep-sharing)
    const sharedAgain = await ok(["share", appId, "--read", "--json"]);
    const tarPath = join(work, "app.tar");
    const exported = await ok(["export", appId, tarPath, "--json"]);
    expect(exported.json.files).toBe(2);
    const listing = await Bun.$`tar -tf ${tarPath}`.text();
    expect(listing.trim().split("\n")).toEqual(["meta.json", "body.md", "data.json", "files/assets/app.js", "files/index.html"]);
    const imported = await ok(["import", tarPath, "--json"]);
    const copyId: string = imported.json.id;
    expect(copyId).not.toBe(appId);
    expect(imported.json.item).toMatchObject({ title: "E2E app", fileCount: 2, linkAccess: "none" });
    expect(imported.json.viewUrl).toBeNull();
    const copyOpen = await ok(["open", copyId, "--print", "--read", "--json"]);
    expect(await (await get(copyOpen.json.url)).text()).toContain("v2");
    const keptShare = await ok(["import", tarPath, "--keep-sharing", "--json"]);
    expect(keptShare.json.item.linkAccess).toBe("read");
    expect(keptShare.json.viewUrl).toStartWith(`${base}/s/`);
    expect(keptShare.json.viewUrl).not.toBe(sharedAgain.json.viewUrl);
    expect(await (await get(keptShare.json.viewUrl)).text()).toContain("v2");
    expect((await gunk(["import", tarPath, "--keep-sharing", "--read"])).code).toBe(2);
    await ok(["rm", keptShare.json.id]);

    // export a note and import it over another item with --id
    const noteTar = join(work, "note.tar");
    await ok(["export", id, noteTar]);
    const target = (await ok(["new", "target", "--body", "old", "--json"])).json.item.id as string;
    await Bun.write(join(work, "extra.txt"), "extra");
    await ok(["push", join(work, "extra.txt"), "--id", target]);
    await ok(["import", noteTar, "--id", target]);
    const after = await ok(["get", target, "--json"]);
    expect(after.json.body).toBe("# Rewritten\n");
    expect(after.json.data).toMatchObject({ n: 1, watched: true });
    expect(after.json.files.map((f: { path: string }) => f.path)).toEqual(["extra.txt"]); // overlaid: kept
    const replaced = await ok(["import", noteTar, "--id", target, "--sync", "--json"]);
    expect(replaced.json.deleted).toEqual(["extra.txt"]);
    expect((await ok(["get", target, "--json"])).json.files).toEqual([]);

    // a null data root survives export → import
    const nul = (await ok(["new", "null data", "--json"])).json.item.id as string;
    await ok(["set", nul, "/", "null", "--force"]);
    const nulTar = join(work, "null.tar");
    await ok(["export", nul, nulTar]);
    expect(await Bun.$`tar -xOf ${nulTar} data.json`.text()).toBe("null\n");
    const nulCopy = (await ok(["import", nulTar, "--json"])).json.id as string;
    expect((await ok(["get", nulCopy, "--json"])).json.data).toBeNull();

    // history and restore
    const hist = await ok(["history", id, "--json"]);
    expect(Array.isArray(hist.json)).toBe(true);
    expect(hist.json.length).toBeGreaterThan(0);
    const first = hist.json[hist.json.length - 1];
    const restored = await ok(["restore", id, first.id, "--json"]);
    expect(restored.json.textRev).toBeGreaterThan(0);
    expect((await ok(["text", id, "--json"])).json.body).toBe(first.preview);

    // pin / unpin
    expect((await ok(["pin", id, "--json"])).json.item).toMatchObject({ pinned: true, expiresAt: null });
    const unpinned = await ok(["pin", id, "--unpin", "--ttl", "1d", "--json"]);
    expect(unpinned.json.item.pinned).toBe(false);
    expect(unpinned.json.item.expiresAt).not.toBeNull();

    // ls
    const listed = await ok(["ls", "--json"]);
    const ids = listed.json.items.map((i: { id: string }) => i.id);
    expect(ids).toContain(id);
    expect(ids).toContain(appId);
    expect((await ok(["ls"])).stdout).toContain("E2E note");

    // rm
    expect((await ok(["rm", copyId, "--json"])).json.deletingAt).toBeTruthy();
    const gone = await gunk(["get", copyId, "--json"]);
    expect(gone.code).toBe(1);
    expect(["gone", "not_found"]).toContain(JSON.parse(gone.stderr).error.code);
  },
  150_000,
);

/** `gunk watch …` in the background, its stdout lines and stderr collected. */
function spawnWatch(args: string[]) {
  const p = Bun.spawn(["bun", mainTs, "watch", ...args], {
    cwd: work,
    stdout: "pipe",
    stderr: "pipe",
    env: { PATH: process.env.PATH ?? "", HOME: work, GUNK_CONFIG: join(work, "config.json") },
  });
  const w = { proc: p, lines: [] as string[], stderr: "", done: Promise.resolve() };
  const pump = async (stream: ReadableStream<Uint8Array>, onText: (t: string) => void) => {
    const d = new TextDecoder();
    for await (const c of stream) onText(d.decode(c));
  };
  let buf = "";
  w.done = Promise.all([
    pump(p.stdout, (t) => {
      buf += t;
      const parts = buf.split("\n");
      buf = parts.pop()!;
      w.lines.push(...parts.filter(Boolean));
    }),
    pump(p.stderr, (t) => void (w.stderr += t)),
  ]).then(() => {});
  return w;
}

async function until(cond: () => boolean, what: string, ms = STEP_MS): Promise<void> {
  for (let t = 0; t < ms; t += 100) {
    if (cond()) return;
    await Bun.sleep(100);
  }
  throw new Error(`timed out waiting for ${what}`);
}

test(
  "watch keeps going through a share change and a server restart",
  async () => {
    if (!(await Bun.file(join(work, "config.json")).exists())) await ok(["login", base, "--password-stdin"], { stdin: PASSWORD });
    const id = (await ok(["new", "watched", "--json"])).json.item.id as string;
    const w = spawnWatch([id, "--json", "--data", "--count", "3"]);
    try {
      const hellos = () => w.lines.filter((l) => JSON.parse(l).type === "hello").length;
      const ops = () => w.lines.filter((l) => JSON.parse(l).type === "op").length;
      await until(() => hellos() === 1, "the first hello");
      await ok(["merge", id, "", '{"a":1}']);
      await until(() => ops() === 1, "the first op");

      // A share change fences sockets (4003): watch mints a new link and carries on.
      await ok(["share", id, "--read"]);
      await until(() => hellos() === 2, "a hello after the share change");
      expect(w.stderr).toContain("access changed");
      await ok(["merge", id, "", '{"b":2}']);
      await until(() => ops() === 2, "an op after the share change");

      // The server goes away (ECONNREFUSED while minting) and comes back: watch reconnects.
      await stopServer();
      await until(() => /reconnecting/.test(w.stderr.split("access changed").at(-1)!), "a reconnect attempt");
      await Bun.sleep(1_000);
      expect(w.proc.exitCode).toBeNull();
      await startServer();
      await until(() => hellos() === 3, "a hello after the restart", 60_000);
      await ok(["merge", id, "", '{"c":3}']);
      const code = await Promise.race([w.proc.exited, Bun.sleep(STEP_MS).then(() => "timeout" as const)]);
      expect(code).toBe(0);
      expect(w.stderr).not.toContain("gunk:"); // no error on the way
    } finally {
      w.proc.kill();
      await w.done;
    }
  },
  180_000,
);
