#!/usr/bin/env bun
// Boots the server (wrangler dev by default, `--celld` for celld dev), checks a
// few stable routes, and stops it. Exit code 0 means it booted and answered.
//
//   bun run smoke            # wrangler dev
//   bun run smoke --celld    # celld dev (needs celld on PATH)

const celld = process.argv.includes("--celld");
const port = 18000 + Math.floor(Math.random() * 1000);
const cmd = celld
  ? ["celld", "dev", ".", "--port", String(port), "--no-watch"]
  : ["wrangler", "dev", "--port", String(port), "--ip", "127.0.0.1", "--persist-to", `.wrangler/smoke-${port}`];
const ready = celld ? /ready\s+http/ : /Ready on/;

// Secrets come from .dev.vars; use the example's dev values when there is none.
const devVars = `${import.meta.dir}/../.dev.vars`;
const tempVars = !(await Bun.file(devVars).exists());
if (tempVars) await Bun.write(devVars, Bun.file(`${import.meta.dir}/../.dev.vars.example`));

const proc = Bun.spawn(cmd, { cwd: `${import.meta.dir}/..`, stdout: "pipe", stderr: "pipe", env: { ...process.env, NO_COLOR: "1" } });
let output = "";

async function waitReady(stream: ReadableStream<Uint8Array>): Promise<void> {
  const decoder = new TextDecoder();
  for await (const chunk of stream) {
    output += decoder.decode(chunk);
    if (ready.test(output)) return;
  }
}

const base = `http://127.0.0.1:${port}`;
const checks: [string, number][] = [
  ["/", 302],
  ["/nope", 404],
  ["/api/items/x/nope", 404],
  ["/_sdk.js", 200],
  ["/api/session", 200],
  ["/c/nope/", 404],
];

let failed = false;
try {
  await Promise.race([
    Promise.any([waitReady(proc.stdout), waitReady(proc.stderr)]),
    Bun.sleep(90_000).then(() => {
      throw new Error("timed out waiting for the server");
    }),
    proc.exited.then((code) => {
      throw new Error(`server exited early (${code})`);
    }),
  ]);
  for (const [path, want] of checks) {
    const res = await fetch(base + path, { redirect: "manual" });
    // Every /c and /s response is sandboxed, errors included.
    const sandboxed = !/^\/[cs]\//.test(path) || (res.headers.get("content-security-policy") ?? "").startsWith("sandbox");
    const ok = res.status === want && sandboxed;
    failed ||= !ok;
    console.log(`${ok ? "ok  " : "FAIL"} GET ${path} -> ${res.status} (want ${want})`);
  }
} catch (e) {
  failed = true;
  console.error(String(e));
  console.error(output);
} finally {
  proc.kill();
  await proc.exited;
  if (!celld) await Bun.$`rm -rf ${import.meta.dir}/../.wrangler/smoke-${port}`.quiet();
  if (tempVars) await Bun.$`rm -f ${devVars}`.quiet();
}
console.log(failed ? "smoke: FAILED" : `smoke: ${celld ? "celld" : "wrangler"} dev boots and routes`);
process.exit(failed ? 1 : 0);
