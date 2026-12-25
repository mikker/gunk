// The kit's design studio: `bun run studio` (from the repo root), then open
// the printed address. It serves studio/index.html, the kit as an app gets it
// (/_kit.css, read fresh on every request) and the example apps, and tells
// the page when a kit file changes: CSS swaps in place, anything else reloads.
//
//   bun run studio -- --port 4610 --host 127.0.0.1

import { watch } from "node:fs";
import { join, normalize } from "node:path";
import { composeKit } from "../src/index";
import { forceStates } from "./forced";

const root = join(import.meta.dirname, "..");
const args = process.argv.slice(2);
const opt = (name: string, fallback: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1]! : fallback;
};
const port = Number(opt("port", process.env.PORT ?? "4610"));
const hostname = opt("host", "0.0.0.0");

async function kitCss(): Promise<string> {
  const [tokens, kit] = await Promise.all([Bun.file(join(root, "tokens.css")).text(), Bun.file(join(root, "kit.css")).text()]);
  return composeKit(tokens, kit);
}

const css = (text: string) => new Response(text, { headers: { "Content-Type": "text/css; charset=utf-8", "Cache-Control": "no-store" } });
const file = (path: string, type: string) => {
  const f = Bun.file(path);
  return f.exists().then((ok) => (ok ? new Response(f, { headers: { "Content-Type": type, "Cache-Control": "no-store" } }) : new Response("Not found", { status: 404 })));
};

// Server-sent events: "css" when a stylesheet changed, "reload" for the rest.
const clients = new Set<ReadableStreamDefaultController<string>>();
let pending: ReturnType<typeof setTimeout> | undefined;
let kind: "css" | "reload" = "css";
for (const dir of ["", "studio", "examples"]) {
  watch(join(root, dir), (_event, name) => {
    if (!name || name.endsWith("~") || name.startsWith(".") || name.endsWith(".ts")) return;
    if (!name.endsWith(".css")) kind = "reload";
    clearTimeout(pending);
    pending = setTimeout(() => {
      for (const c of clients) c.enqueue(`data: ${kind}\n\n`);
      kind = "css";
    }, 60);
  });
}

const server = Bun.serve({
  port,
  hostname,
  idleTimeout: 0,
  async fetch(req) {
    const path = new URL(req.url).pathname;
    if (path === "/" || path === "/index.html") return file(join(root, "studio/index.html"), "text/html; charset=utf-8");
    if (path === "/_kit.css") return css(await kitCss());
    if (path === "/_kit.forced.css") return css(forceStates(await kitCss()));
    if (path === "/guide.md") return file(join(root, "guide.md"), "text/plain; charset=utf-8");
    if (path === "/events") {
      let self: ReadableStreamDefaultController<string>;
      const stream = new ReadableStream<string>({
        start(c) {
          self = c;
          clients.add(c);
          c.enqueue(": hi\n\n");
        },
        cancel() {
          clients.delete(self);
        },
      });
      return new Response(stream, { headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-store" } });
    }
    const m = /^\/examples\/([a-z0-9-]+\.html)$/.exec(path);
    if (m) return file(normalize(join(root, "examples", m[1]!)), "text/html; charset=utf-8");
    return new Response("Not found", { status: 404 });
  },
});

console.log(`Gunk kit studio: http://${hostname === "0.0.0.0" ? "localhost" : hostname}:${server.port}/`);
