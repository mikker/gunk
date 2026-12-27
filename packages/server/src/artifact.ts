// Artifact routes, /c/<cap>/… and /s/<id>.<secret>/… (PLAN §4.3, §5.2).
//
// The Worker checks what it can without the item: a capability's signature and
// expiry, a link token's ID tag. ItemDO decides the rest (accessVersion, the
// link secret, deletion). The router applies the sandbox header set to
// whatever this returns.

import {
  ARTIFACT_METHODS,
  type ArtifactAuth,
  type ArtifactTarget,
  type Caller,
  errorResponse,
  filesKey,
  rpcErrorResponse,
  type FileEntry,
  type HttpMethod,
  type ItemDORpc,
  type PublicItemMeta,
  userActor,
  setItemFetchContext,
  GunkError,
  verifyCapability,
  verifyId,
  relaunchPath,
} from "@gunk/shared";
import { attribution, guestActor } from "./auth";
import { type Ctx, itemStub } from "./context";
import { serveObject } from "./files";
import { artifactPreflight } from "./headers";
import { escapeHtml, renderMarkdown } from "./markdown";
import { serveAppIndex, serveIcon, serveManifest } from "./app-routes";
import { isDocumentNavigation, relaunchRedirect } from "./open";

type ArtifactRoute = { auth: ArtifactAuth; root: string; target: ArtifactTarget };

/**
 * A page of an app opened from a private link that stopped working (expired, or
 * fenced by an access change: both 403) goes to the relaunch page (open.ts) when
 * the browser navigates to it; every other request keeps the 403.
 */
export async function handleArtifact(c: Ctx, route: ArtifactRoute): Promise<Response> {
  const { auth, target } = route;
  const relaunchable = auth.kind === "cap" && (target.kind === "index" || target.kind === "file") && isDocumentNavigation(c.request);
  if (!relaunchable) return serveArtifact(c, route);
  let refused: Response;
  try {
    refused = await serveArtifact(c, route);
    if (refused.status !== 403) return refused;
  } catch (e) {
    if (!(e instanceof GunkError && e.code === "forbidden")) throw e;
    refused = errorResponse(e.code, e.message);
  }
  const sub = c.url.pathname.slice(route.root.length) + c.url.search;
  return (await relaunchRedirect(c, auth.cap, sub)) ?? refused;
}

const EXPIRED = "This link expired. Open the item again from Gunk.";

async function serveArtifact(c: Ctx, route: ArtifactRoute): Promise<Response> {
  const method = c.request.method.toUpperCase();
  if (method === "OPTIONS") return artifactPreflight();
  const { target } = route;
  const allow = ARTIFACT_METHODS[target.kind];
  if (!allow.includes(method as HttpMethod)) {
    return errorResponse("method_not_allowed", "method not allowed", { headers: { Allow: allow.join(", ") } });
  }
  if (target.kind === "bad_path") return errorResponse("bad_request", target.reason);
  if (target.kind === "not_found") return errorResponse("not_found", "Not found.");

  const { id, caller } = await artifactCaller(c, route.auth);
  const item = itemStub(c.env, id);

  switch (target.kind) {
    case "meta":
    case "data":
    case "text":
    case "text_patch":
    case "ws":
    case "yjs":
      return item.fetch(setItemFetchContext(c.request, { id, caller, target }));
    case "index":
      return serveIndex(c, item, id, caller, route.root);
    case "manifest":
    case "icon": {
      const meta = await item.getPublicMeta(caller);
      if (!meta.ok) return rpcErrorResponse(meta.error);
      if (target.kind === "icon") return serveIcon(c, meta.value, target);
      return serveManifest(c, meta.value, route.auth.kind === "cap" ? relaunchPath(id) : undefined);
    }
    case "file": {
      const access = await item.authorize(caller.grant);
      if (!access.ok) return rpcErrorResponse(access.error);
      const res = await serveObject(c.env.FILES, filesKey(id, target.path), c.request, target.path);
      return res ?? errorResponse("not_found", "Not found.");
    }
  }
}

/**
 * Verifies what the Worker can and builds the Caller. Throws not_found for a
 * forged capability or link-token ID (no DO is touched), forbidden for an
 * expired capability.
 */
export async function artifactCaller(c: Ctx, auth: ArtifactAuth): Promise<{ id: string; caller: Caller }> {
  if (auth.kind === "cap") {
    const v = await verifyCapability(await c.key(), auth.cap);
    if (!v.ok) {
      if (v.reason === "expired") throw new GunkError("forbidden", EXPIRED);
      throw new GunkError("not_found", "Not found.");
    }
    const { i: id, r: role, v: accessVersion, u: uid, e } = v.payload;
    // The cap's opener writes as themself; ItemDO fills in their name from its people table.
    return { id, caller: { grant: { kind: "cap", uid, role, accessVersion, expiresAt: e * 1000 }, by: attribution(userActor(uid), c.request, "web") } };
  }
  if (!(await verifyId(await c.key(), auth.id))) throw new GunkError("not_found", "Not found.");
  const actor = await guestActor(c.env.SIGNING_KEY, auth.id, c.request);
  return { id: auth.id, caller: { grant: { kind: "link", secret: auth.secret }, by: attribution(actor, c.request) } };
}

async function serveIndex(c: Ctx, item: ItemDORpc, id: string, caller: Caller, root: string): Promise<Response> {
  const meta = await item.getPublicMeta(caller);
  if (!meta.ok) return rpcErrorResponse(meta.error);
  if (meta.value.hasIndexHtml) {
    const res = await serveAppIndex(c, id, meta.value, root);
    if (res) return res;
  }
  const text = await item.getText(caller);
  if (!text.ok) return rpcErrorResponse(text.error);
  // Whatever the link or capability's role: a document is edited in the dashboard.
  const html = renderIndexPage(meta.value, text.value.text);
  return new Response(c.request.method.toUpperCase() === "HEAD" ? null : html, {
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}

/** The read-only page for an item without index.html: its body as sanitized Markdown, and its files. */
export function renderIndexPage(meta: Pick<PublicItemMeta, "title" | "files">, body: string): string {
  const files = meta.files.length
    ? `<section class="files"><h2>Files</h2><ul>${meta.files.map(fileItem).join("")}</ul></section>`
    : "";
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(meta.title || "Untitled")}</title>
<style>
body{font:16px/1.6 system-ui,sans-serif;max-width:46rem;margin:2rem auto;padding:0 1rem;color:#222;background:#fff}
@media (prefers-color-scheme:dark){body{color:#ddd;background:#161616}a{color:#8ab4f8}}
h1.title{font-size:1.9rem;margin-bottom:1.5rem}pre{overflow:auto;padding:.75rem;background:rgba(127,127,127,.12);border-radius:6px}
code{font:.9em ui-monospace,monospace}img{max-width:100%}blockquote{margin:0;padding-left:1rem;border-left:3px solid rgba(127,127,127,.4)}
.files{margin-top:3rem;border-top:1px solid rgba(127,127,127,.3)}.files h2{font-size:1rem}.files small{opacity:.6}
</style></head><body>
<h1 class="title">${escapeHtml(meta.title || "Untitled")}</h1>
<main>${renderMarkdown(body)}</main>
${files}
</body></html>`;
}

function fileItem(f: FileEntry): string {
  const href = "./" + f.path.split("/").map(encodeURIComponent).join("/");
  return `<li><a href="${escapeHtml(href)}">${escapeHtml(f.path)}</a> <small>${formatBytes(f.size)}</small></li>`;
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}
