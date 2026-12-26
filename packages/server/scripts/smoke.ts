#!/usr/bin/env bun
// Boots the server (wrangler dev by default, `--workerd` for workerd serve,
// `--celld` for celld dev), checks a few stable routes, and stops it. Exit
// code 0 means it booted and answered.
//
//   bun run smoke            # wrangler dev
//   bun run smoke --workerd  # workerd serve --experimental (wrangler's workerd, or $WORKERD)
//   bun run smoke --celld    # celld dev (needs celld on PATH)

import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseDevVars, serveArgs, WORKERD_READY, workerdBin, workerdEnv, writeWorkerdProject } from "./workerd";

const runtime = process.argv.includes("--celld") ? "celld" : process.argv.includes("--workerd") ? "workerd" : "wrangler";
const celld = runtime === "celld";
const port = 18000 + Math.floor(Math.random() * 1000);

// Secrets come from .dev.vars; use the example's dev values when there is none.
const devVars = `${import.meta.dir}/../.dev.vars`;
const tempVars = !(await Bun.file(devVars).exists());
if (tempVars) await Bun.write(devVars, Bun.file(`${import.meta.dir}/../.dev.vars.example`));

// workerd reads no .dev.vars: its project (temp folder) gets them as `vars`.
const workerdDir = runtime === "workerd" ? await mkdtemp(join(tmpdir(), "gunk-smoke-")) : null;
const cmd =
  runtime === "celld"
    ? ["celld", "dev", ".", "--port", String(port), "--no-watch"]
    : workerdDir
      ? [
          workerdBin(),
          ...serveArgs(await writeWorkerdProject(workerdDir, { vars: parseDevVars(await Bun.file(devVars).text()) }), {
            listen: `127.0.0.1:${port}`,
            dataDir: join(workerdDir, "state"),
          }),
        ]
      : ["wrangler", "dev", "--port", String(port), "--ip", "127.0.0.1", "--persist-to", `.wrangler/smoke-${port}`];
const ready = runtime === "workerd" ? WORKERD_READY : celld ? /ready\s+http/ : /Ready on/;

const proc = Bun.spawn(cmd, {
  cwd: workerdDir ?? `${import.meta.dir}/..`,
  stdout: "pipe",
  stderr: "pipe",
  env: { ...process.env, NO_COLOR: "1", ...workerdEnv() },
});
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
  ["/_kit.css", 200],
  ["/_kit.md", 200],
  ["/api/session", 200],
  ["/c/nope/", 404],
  ["/install.sh", 200],
  ["/_/manifest.webmanifest", 200],
  ["/_/sw.js", 200],
  ["/cli/0.0.0/gunk-linux-x64", 404],
  ["/cli/0.0.0/..%2Flatest.json", 404],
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
  await kit();
  await ui();
  await flow();
} catch (e) {
  failed = true;
  console.error(String(e));
  console.error(output);
} finally {
  proc.kill();
  await proc.exited;
  if (runtime === "wrangler") await Bun.$`rm -rf ${import.meta.dir}/../.wrangler/smoke-${port}`.quiet();
  if (workerdDir) await Bun.$`rm -rf ${workerdDir}`.quiet();
  if (tempVars) await Bun.$`rm -f ${devVars}`.quiet();
}
/** /_kit.css and /_kit.md carry the kit's files: the bundler read them as text, not as empty CSS. */
async function kit(): Promise<void> {
  for (const [path, type, needle] of [
    ["/_kit.css", "text/css", ".toolbar"],
    ["/_kit.md", "text/markdown", "/_kit.css"],
  ]) {
    const res = await fetch(base + path);
    const text = await res.text();
    const ok = (res.headers.get("content-type") ?? "").startsWith(type!) && text.includes(needle!) && !!res.headers.get("etag");
    failed ||= !ok;
    console.log(`${ok ? "ok  " : "FAIL"} ${path} is ${type}, ${text.length} chars, ETag ${res.headers.get("etag")}`);
    if (!ok) throw new Error(`smoke step failed: ${path}`);
  }
}

/** /_/ serves the built web UI (packages/web) under the trusted CSP, with its assets, and app routes fall back to it. */
async function ui(): Promise<void> {
  const step = (label: string, ok: boolean, detail = "") => {
    failed ||= !ok;
    console.log(`${ok ? "ok  " : "FAIL"} ${label}${detail ? ` ${detail}` : ""}`);
    if (!ok) throw new Error(`smoke step failed: ${label}`);
  };
  const res = await fetch(`${base}/_/`);
  const html = await res.text();
  const csp = res.headers.get("content-security-policy") ?? "";
  const script = /<script type="module"[^>]*src="(\/_\/assets\/[^"]+\.js)"/.exec(html)?.[1];
  step("GET /_/ serves the built app", res.status === 200 && csp.includes("script-src 'self'") && !!script, `-> ${res.status}`);
  const js = await fetch(base + script);
  step(`GET ${script}`, js.status === 200 && (js.headers.get("content-type") ?? "").includes("javascript"), `-> ${js.status}`);
  const route = await fetch(`${base}/_/items/whatever`);
  step("GET /_/items/… falls back to the app", route.status === 200 && (await route.text()).includes(script!), `-> ${route.status}`);
}

/** Log in as the owner, create an item, read it back over the API and through an owner capability. */
async function flow(): Promise<void> {
  const vars = await Bun.file(devVars).text();
  const password = /^OWNER_PASSWORD=(.*)$/m.exec(vars)?.[1]?.trim() ?? "";
  const browser = { Origin: base, "Sec-Fetch-Site": "same-origin", "Content-Type": "application/json" };
  const step = (label: string, ok: boolean, detail = "") => {
    failed ||= !ok;
    console.log(`${ok ? "ok  " : "FAIL"} ${label}${detail ? ` ${detail}` : ""}`);
    if (!ok) throw new Error(`smoke step failed: ${label}`);
  };

  const login = await fetch(`${base}/api/session`, { method: "POST", headers: browser, body: JSON.stringify({ password }) });
  const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0]!;
  step("log in", login.status === 200 && cookie.startsWith("gunk_session="), `-> ${login.status}`);
  const auth = { ...browser, Cookie: cookie };

  const body = `# Smoke ${port}\n\nhello`;
  const created = await fetch(`${base}/api/items`, { method: "POST", headers: auth, body: JSON.stringify({ title: "smoke", body, data: { n: 1 } }) });
  const { item } = (await created.json()) as { item: { id: string } };
  step("create an item", created.status === 201 && !!item?.id, `-> ${created.status}`);

  const got = await fetch(`${base}/api/items/${item.id}`, { headers: auth });
  const snap = (await got.json()) as { body?: string; data?: unknown };
  step("fetch it", got.status === 200 && snap.body === body && JSON.stringify(snap.data) === '{"n":1}', `-> ${got.status}`);

  const opened = await fetch(`${base}/api/items/${item.id}/open`, { method: "POST", headers: auth, body: JSON.stringify({ role: "read" }) });
  const cap = new URL(((await opened.json()) as { url: string }).url).pathname;
  step("open a capability", opened.status === 200 && cap.startsWith("/c/"), `-> ${opened.status}`);

  const page = await fetch(base + cap);
  const html = await page.text();
  const csp = page.headers.get("content-security-policy") ?? "";
  step("fetch it through /c", page.status === 200 && csp.startsWith("sandbox") && html.includes(`Smoke ${port}`), `-> ${page.status}`);

  const text = await fetch(`${base}${cap}_text`);
  step("read _text through /c", text.status === 200 && (await text.text()) === body, `-> ${text.status}`);

  await mcp(vars, step);
}

/** MCP over the bootstrap token: initialize, then tools/list. */
async function mcp(vars: string, step: (label: string, ok: boolean, detail?: string) => void): Promise<void> {
  const token = /^BOOTSTRAP_TOKEN=(.*)$/m.exec(vars)?.[1]?.trim() ?? "";
  const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Accept: "application/json, text/event-stream" };
  const send = (msg: object, extra: Record<string, string> = {}) =>
    fetch(`${base}/mcp`, { method: "POST", headers: { ...headers, ...extra }, body: JSON.stringify({ jsonrpc: "2.0", ...msg }) });

  const init = await send({ id: 1, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "smoke", version: "0" } } });
  const initBody = (await init.json()) as { result?: { protocolVersion?: string } };
  step("MCP initialize", init.status === 200 && initBody.result?.protocolVersion === "2025-11-25", `-> ${init.status}`);

  const v = { "MCP-Protocol-Version": "2025-11-25" };
  const note = await send({ method: "notifications/initialized" }, v);
  step("MCP notifications/initialized", note.status === 202, `-> ${note.status}`);

  const list = await send({ id: 2, method: "tools/list" }, v);
  const tools = ((await list.json()) as { result?: { tools?: { name: string }[] } }).result?.tools ?? [];
  step("MCP tools/list", list.status === 200 && tools.length === 13, `-> ${list.status}, ${tools.length} tools`);
}

console.log(failed ? "smoke: FAILED" : `smoke: ${runtime === "workerd" ? "workerd serve" : `${runtime} dev`} boots and routes`);
process.exit(failed ? 1 : 0);
