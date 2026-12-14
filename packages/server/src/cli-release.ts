// Public, read-only CLI release routes (shared/src/cli.ts):
//
//   GET /install.sh               the installer, for this server's public origin
//   GET /cli/latest.json          the newest release's manifest, from R2
//   GET /cli/<version>/<file>     a release's manifest or binary, from R2
//
// No auth, no cookies, no artifact sandbox. Release files never change once
// published (scripts/release-cli.ts refuses to overwrite without --force), so
// they're cached for a year; latest.json is revalidated on every use.

import { CLI_LATEST_KEY, errorResponse } from "@goop/shared";
import type { Ctx } from "./context";
import { serveObject } from "./files";
import { PRIVATE_CACHE, withHeaders, withPrivateCache } from "./headers";
import { installScript } from "./install-sh";

const COMMON = { "X-Content-Type-Options": "nosniff" } as const;

export function serveInstallScript(c: Ctx): Response {
  const body = installScript(c.origin);
  return new Response(c.request.method === "HEAD" ? null : body, {
    headers: {
      ...COMMON,
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "public, max-age=300",
    },
  });
}

/** `key` comes from the route matcher, which only builds keys under cli/. */
export async function serveCliFile(c: Ctx, key: string): Promise<Response> {
  if (!key.startsWith("cli/")) return withPrivateCache(errorResponse("not_found", "not found"));
  const res = await serveObject(c.env.FILES, key, c.request, key);
  if (!res) return withPrivateCache(errorResponse("not_found", "not found"));
  const json = key.endsWith(".json");
  return withHeaders(res, {
    ...COMMON,
    "Content-Type": json ? "application/json; charset=utf-8" : "application/octet-stream",
    "Cache-Control": !res.ok ? PRIVATE_CACHE : key === CLI_LATEST_KEY ? "no-cache" : "public, max-age=31536000, immutable",
    ...(json ? {} : { "Content-Disposition": `attachment; filename="${key.slice(key.lastIndexOf("/") + 1)}"` }),
  });
}
