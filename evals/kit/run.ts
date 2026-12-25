// Runs coding agents on app prompts against a local Gunk server and scores whether they found and used the UI kit.
// See README.md. Usage:
//   bun evals/kit/run.ts --harness claude --models sonnet,opus --modes skill,mcp --prompts todo,poll --jobs 3
import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, chmodSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { HARNESSES, type HarnessName, type Mode } from "./harness";
import { PROMPTS, type PromptId } from "./prompts";
import { localStylesheets, scoreCalls, scorePage, type CallScore, type PageScore } from "./score";

const REPO = resolve(import.meta.dir, "../..");
const CACHE = process.env.GUNK_EVAL_CACHE ?? join(homedir(), ".cache/gunk-kit-evals");

const { values: opt } = parseArgs({
  options: {
    harness: { type: "string", default: "claude" },
    models: { type: "string", default: "sonnet" },
    modes: { type: "string", default: "skill,mcp" },
    prompts: { type: "string", default: Object.keys(PROMPTS).join(",") },
    repeat: { type: "string", default: "1" },
    jobs: { type: "string", default: "3" },
    timeout: { type: "string", default: "600" }, // seconds per run
    out: { type: "string" },
  },
});

const URL_ = (process.env.GUNK_EVAL_URL ?? "http://127.0.0.1:8791").replace(/\/+$/, "");
const BOOTSTRAP = process.env.GUNK_EVAL_BOOTSTRAP ?? devVar("BOOTSTRAP_TOKEN");

function devVar(name: string): string {
  const file = join(REPO, "packages/server/.dev.vars");
  const line = existsSync(file) ? readFileSync(file, "utf8").split("\n").find((l) => l.startsWith(`${name}=`)) : undefined;
  if (!line) throw new Error(`set GUNK_EVAL_BOOTSTRAP or ${name} in packages/server/.dev.vars`);
  return line.slice(name.length + 1).trim();
}

// The CLI, built from this checkout with the local server as its origin.
const GUNK = join(CACHE, "bin/gunk-real");
function buildCli(): void {
  mkdirSync(join(CACHE, "bin"), { recursive: true });
  const version = JSON.parse(readFileSync(join(REPO, "packages/cli/package.json"), "utf8")).version as string;
  const r = spawnSync("bun", [
    "build", "src/main.ts", "--compile", "--outfile", GUNK,
    "--define", `__GUNK_VERSION__=${JSON.stringify(version)}`, "--define", `__GUNK_ORIGIN__=${JSON.stringify(URL_)}`,
  ], { cwd: join(REPO, "packages/cli"), stdio: "inherit" });
  if (r.status !== 0) throw new Error("building the CLI failed");
}

/** Runs the CLI as admin (the bootstrap token), returns parsed --json output. */
// any: the CLI's --json shapes differ per command; callers read the one field they need.
function admin(args: string[], token = BOOTSTRAP): any {
  const r = spawnSync(GUNK, [...args, "--json"], {
    env: { ...process.env, GUNK_URL: URL_, GUNK_TOKEN: token, GUNK_NO_UPDATE_NOTICE: "1", XDG_CONFIG_HOME: join(CACHE, "xdg") },
    encoding: "utf8",
    timeout: 60_000,
  });
  if (r.status !== 0) throw new Error(`gunk ${args.join(" ")}: ${r.stderr}`);
  return JSON.parse(r.stdout);
}

/** PATH without any folder that has a `gunk` in it (the user's own install), plus `extra` first. */
function cleanPath(extra?: string): string {
  const dirs = (process.env.PATH ?? "").split(":").filter((d) => d && !existsSync(join(d, "gunk")));
  return [...(extra ? [extra] : []), ...dirs].join(":");
}

function chrome(): string | null {
  const root = join(homedir(), ".cache/ms-playwright");
  if (!existsSync(root)) return null;
  for (const d of readdirSync(root).filter((d) => /^chromium-\d+$/.test(d)).sort().reverse()) {
    for (const sub of ["chrome-linux64", "chrome-linux"]) {
      const p = join(root, d, sub, "chrome");
      if (existsSync(p)) return p;
    }
  }
  return null;
}

type Published = { id: string; title: string; linkAccess: string; files: number; page: PageScore | null; screenshot: string | null };

export type RunResult = {
  id: string;
  harness: HarnessName;
  model: string;
  mode: Mode;
  prompt: PromptId;
  rep: number;
  seconds: number;
  timedOut: boolean;
  exitCode: number | null;
  costUsd: number | null;
  error: string | null;
  calls: CallScore;
  gunkArgv: string[][];
  items: Published[];
  /** The app scored in the table: the newest item with an index.html. */
  app: Published | null;
};

async function runOne(harness: HarnessName, model: string, mode: Mode, prompt: PromptId, rep: number, stamp: string): Promise<RunResult> {
  const id = `${harness}-${model}-${mode}-${prompt}-${rep}`.replace(/[^\w.-]+/g, "_");
  const dir = join(CACHE, "runs", stamp, id);
  mkdirSync(dir, { recursive: true });

  // The agent runs in a bubblewrap sandbox with a private /tmp: its folder is /tmp/work, the gunk wrapper and
  // the harness config are /tmp/.gunk and /tmp/.home. So parallel runs can't see each other's /tmp/todo-app,
  // and no path it sees says "eval". The rest of the file system and the network are the real ones.
  const real = mkdtempSync(join(tmpdir(), "gke-"));
  const work = join(real, "work");
  const home = join(real, "home");
  const bin = join(real, "gunk");
  for (const d of [work, home, bin]) mkdirSync(d);

  // Each run gets its own team and a token filed in it, so its items are easy to find even with runs in parallel.
  const team = `t${Math.random().toString(36).slice(2, 8)}`;
  admin(["teams", "create", team]);
  const token: string = admin(["tokens", "create", `eval-${team}`, "--team", team]).token;

  // MCP mode: no CLI anywhere in the sandbox (an agent that finds /tmp/.gunk will use it).
  if (mode === "skill") {
    copyFileSync(GUNK, join(bin, "gunk-real"));
    writeFileSync(join(bin, "gunk"), `#!/bin/sh\nprintf '%s\\n' "$*" >> /tmp/.gunk/argv.log\nexec /tmp/.gunk/gunk-real "$@"\n`);
    chmodSync(join(bin, "gunk"), 0o755);
  }

  const h = HARNESSES[harness];
  const skill = spawnSync(GUNK, ["--skill"], { encoding: "utf8" }).stdout;
  const inv = h.invoke({
    work, home, workIn: "/tmp/work", homeIn: "/tmp/.home",
    prompt: PROMPTS[prompt], model, mode, skill, mcpUrl: `${URL_}/mcp`, token,
  });
  const env: Record<string, string> = {
    ...(process.env as Record<string, string>),
    PATH: cleanPath(mode === "skill" ? "/tmp/.gunk" : undefined),
    XDG_CONFIG_HOME: "/tmp/.home/xdg",
    GUNK_NO_UPDATE_NOTICE: "1",
    ...inv.env,
  };
  delete env.GUNK_URL;
  delete env.GUNK_TOKEN;
  if (mode === "skill") Object.assign(env, { GUNK_URL: URL_, GUNK_TOKEN: token });
  const argv = [
    "bwrap", "--bind", "/", "/", "--dev-bind", "/dev", "/dev", "--proc", "/proc", "--tmpfs", "/tmp",
    "--bind", work, "/tmp/work", "--bind", home, "/tmp/.home", "--bind", bin, "/tmp/.gunk",
    // Gunk's own source stays out of sight: an agent without the CLI went reading this checkout.
    ...[join(homedir(), "dev"), REPO].filter(existsSync).flatMap((d) => ["--tmpfs", d]),
    "--chdir", "/tmp/work", "--die-with-parent", "--", ...inv.argv,
  ];

  const started = Date.now();
  console.log(`▶ ${id}  (${real})`);
  const { code, timedOut, stdout, stderr } = await new Promise<{ code: number | null; timedOut: boolean; stdout: string; stderr: string }>((done) => {
    const [cmd, ...args] = argv;
    const p = spawn(cmd!, args, { env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    let timedOut = false;
    p.stdout.on("data", (b) => (out += b));
    p.stderr.on("data", (b) => (err += b));
    const timer = setTimeout(() => {
      timedOut = true;
      try { process.kill(-p.pid!, "SIGKILL"); } catch {}
    }, Number(opt.timeout) * 1000);
    p.on("error", (e) => { clearTimeout(timer); done({ code: null, timedOut, stdout: out, stderr: err + String(e) }); });
    p.on("close", (c) => { clearTimeout(timer); done({ code: c, timedOut, stdout: out, stderr: err }); });
  });
  const seconds = Math.round((Date.now() - started) / 1000);
  writeFileSync(join(dir, "transcript.jsonl"), stdout);
  writeFileSync(join(dir, "stderr.log"), stderr);

  const log = join(bin, "argv.log");
  const gunkArgv = existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean).map((l) => l.split(" ")) : [];
  const calls = scoreCalls(h.calls(stdout), gunkArgv);
  const items = await collect(team, dir);
  const app = items.find((i) => i.page) ?? null;
  const sum = h.summary(stdout);
  const result: RunResult = {
    id, harness, model, mode, prompt, rep, seconds, timedOut, exitCode: code,
    costUsd: sum.costUsd, error: timedOut ? "timed out" : sum.error ?? (code ? `exit ${code}` : null),
    calls, gunkArgv, items, app,
  };
  writeFileSync(join(dir, "result.json"), JSON.stringify(result, null, 2));
  rmSync(real, { recursive: true, force: true });
  console.log(`■ ${id}  ${seconds}s  guide=${calls.guide.join("+") || "no"}  kit=${app?.page?.linksKit ?? "-"}  css=${app?.page?.customCssBytes ?? "-"}`);
  return result;
}

/** What the run published in its team: each item's page, its local stylesheets, and a screenshot. */
async function collect(team: string, dir: string): Promise<Published[]> {
  const list: Array<{ id: string; title: string; linkAccess: string; hasIndexHtml: boolean; fileCount: number }> =
    admin(["ls", "--team", team]).items;
  const out: Published[] = [];
  for (const it of list) {
    let page: PageScore | null = null;
    let screenshot: string | null = null;
    if (it.hasIndexHtml) {
      const url: string = admin(["open", it.id, "--print"]).url;
      const html = await (await fetch(url)).text();
      writeFileSync(join(dir, `${it.id}.html`), html);
      const css = await Promise.all(localStylesheets(html).map(async (h) => (await fetch(new URL(h, url))).text()));
      page = scorePage(html, css);
      const bin = chrome();
      if (bin) {
        const png = join(dir, `${it.id}.png`);
        spawnSync(bin, [
          "--headless=new", "--no-sandbox", "--disable-gpu", "--hide-scrollbars", "--window-size=900,1000",
          "--virtual-time-budget=5000", `--screenshot=${png}`, url,
        ], { timeout: 60_000, stdio: "ignore" });
        if (existsSync(png) && statSync(png).size > 0) screenshot = png;
      }
    }
    out.push({ id: it.id, title: it.title, linkAccess: it.linkAccess, files: it.fileCount, page, screenshot });
  }
  return out;
}

async function main(): Promise<void> {
  const harness = opt.harness as HarnessName;
  const h = HARNESSES[harness];
  if (!h) throw new Error(`unknown harness ${harness}`);
  const r = await fetch(`${URL_}/_kit.md`).catch(() => null);
  if (!r?.ok) throw new Error(`no Gunk server at ${URL_} (start one: see evals/kit/README.md)`);
  buildCli();

  const modes = (opt.modes!.split(",") as Mode[]).filter((m) => {
    if (h.modes.includes(m)) return true;
    console.log(`skipping mode ${m}: ${harness} doesn't support it here`);
    return false;
  });
  const jobs: Array<() => Promise<RunResult>> = [];
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  for (const model of opt.models!.split(","))
    for (const mode of modes)
      for (const prompt of opt.prompts!.split(",") as PromptId[])
        for (let rep = 1; rep <= Number(opt.repeat); rep++) {
          if (!PROMPTS[prompt]) throw new Error(`unknown prompt ${prompt}`);
          jobs.push(() => runOne(harness, model, mode, prompt, rep, stamp));
        }

  const results: RunResult[] = [];
  const queue = [...jobs];
  await Promise.all(Array.from({ length: Number(opt.jobs) }, async () => {
    for (let j = queue.shift(); j; j = queue.shift()) {
      try {
        results.push(await j());
      } catch (e) {
        console.error("run failed:", e);
      }
    }
  }));

  const out = resolve(opt.out ?? join(import.meta.dir, "results", `${stamp}-${harness}.json`));
  mkdirSync(join(out, ".."), { recursive: true });
  writeFileSync(out, JSON.stringify(results.sort((a, b) => a.id.localeCompare(b.id)), null, 2));
  console.log(`\n${results.length} runs → ${out}\nartifacts: ${join(CACHE, "runs", stamp)}`);
}

await main();
