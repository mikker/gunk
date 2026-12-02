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
  await flow();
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
  step("log in", login.status === 200 && cookie.startsWith("ts_session="), `-> ${login.status}`);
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
}

console.log(failed ? "smoke: FAILED" : `smoke: ${celld ? "celld" : "wrangler"} dev boots and routes`);
process.exit(failed ? 1 : 0);
