// Test helpers: a scripted control API on a random port, and a way to run the
// CLI in-process against it. Not part of the CLI itself.

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { saveConfig, type Config } from "./config";
import { main } from "./main";

export type Call = { method: string; path: string; query: URLSearchParams; body: any; headers: Headers }; // any: tests probe request bodies

/** Answers a call: a Response as is, anything else as JSON 200. */
export type Handler = (call: Call) => unknown;

export type MockServer = { url: string; calls: Call[]; stop: () => void; on: (route: string, h: Handler) => void };

/** Routes are "METHOD /path" (exact, no query). Unknown routes answer 404 in the error envelope. */
export function mockServer(routes: Record<string, Handler> = {}): MockServer {
  const calls: Call[] = [];
  const table = new Map(Object.entries(routes));
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url);
      const text = await req.text();
      let body: unknown = text || undefined;
      try {
        body = text ? JSON.parse(text) : undefined;
      } catch {
        // not JSON: keep the text
      }
      const call: Call = { method: req.method, path: url.pathname, query: url.searchParams, body, headers: req.headers };
      calls.push(call);
      const h = table.get(`${req.method} ${url.pathname}`);
      if (!h) return apiError(404, "not_found", `no route ${req.method} ${url.pathname}`);
      const r = await h(call);
      return r instanceof Response ? r : Response.json(r ?? {});
    },
  });
  return {
    url: `http://127.0.0.1:${server.port}`,
    calls,
    stop: () => void server.stop(true),
    on: (route, h) => void table.set(route, h),
  };
}

export function apiError(status: number, code: string, message: string, details?: Record<string, unknown>): Response {
  return Response.json({ error: { code, message, ...(details ? { details } : {}) } }, { status });
}

export type RunResult = { code: number; out: string; err: string; json: any }; // any: tests probe --json output

/** Runs `gunk <argv>` in-process. */
export async function run(argv: string[], env: Record<string, string>, stdin = ""): Promise<RunResult> {
  let out = "";
  let err = "";
  const io = { stdout: (s: string) => void (out += s), stderr: (s: string) => void (err += s), stdin: async () => stdin, isTTY: false };
  const code = await main(argv, io, { GUNK_NO_UPDATE_NOTICE: "1", ...env });
  let json: unknown = null;
  try {
    json = JSON.parse(out);
  } catch {
    // human output
  }
  return { code, out, err, json };
}

/** A temp folder with a config.json naming `url` as the default server "test". */
export async function tempConfig(url: string, extra: { defaultTeam?: string } = {}): Promise<{ path: string; cleanup: () => Promise<void> }> {
  const dir = await mkdtemp(join(tmpdir(), "gunk-cli-test-"));
  const path = join(dir, "config.json");
  const config: Config = { default: "test", servers: { test: { url, token: "gk_test", ...extra } } };
  await saveConfig(path, config);
  return { path, cleanup: () => rm(dir, { recursive: true, force: true }) };
}
