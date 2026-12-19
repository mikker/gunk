// The routes that make an app item a home-screen app (PLAN §5.2): its index.html
// with the head tags added, `<root>/_manifest` and `<root>/_icon/<size>`.

import { contentTypeFor, type AppIconSize, filesKey, type PublicItemMeta } from "@gunk/shared";
import { ICON_VERSION, renderIcon, type IconAsset } from "./app-icon";
import { appHeadTags, appManifest } from "./app-manifest";
import type { Ctx } from "./context";
import { ARTIFACT_REVALIDATE } from "./headers";
import { injectHead } from "./head-inject";
import { phosphorGlyphs } from "./phosphor";

/** Larger pages are served as they are: the tags aren't worth holding that much in memory. */
export const MAX_INJECT_BYTES = 8 * 1024 * 1024;

const isHead = (c: Ctx) => c.request.method.toUpperCase() === "HEAD";

/**
 * The app's index.html with the home-screen tags it lacks (app-manifest.ts),
 * or as stored if it's too large, not HTML, or not UTF-8. Null if it's gone.
 * Always a whole 200: the page changes with the item's title, so no ETag or Range.
 */
export async function serveAppIndex(c: Ctx, id: string, meta: PublicItemMeta, root: string): Promise<Response | null> {
  const obj = await c.env.FILES.get(filesKey(id, "index.html"));
  if (!obj) return null;
  const type = obj.httpMetadata?.contentType ?? contentTypeFor("index.html");
  const bytes = new Uint8Array(await obj.arrayBuffer());
  let body: Uint8Array | string = bytes;
  if (type.startsWith("text/html") && bytes.length <= MAX_INJECT_BYTES) {
    try {
      const html = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes);
      body = injectHead(html, (head) => appHeadTags(meta, root, head));
    } catch {
      // Not UTF-8: leave it alone.
    }
  }
  return new Response(isHead(c) ? null : body, { headers: { "Content-Type": type } });
}

/** `relaunch`: under a capability, the item's relaunch path (app-manifest.ts). */
export function serveManifest(c: Ctx, meta: PublicItemMeta, relaunch?: string): Response {
  return new Response(isHead(c) ? null : JSON.stringify(appManifest(meta, relaunch)), {
    headers: { "Content-Type": "application/manifest+json; charset=utf-8" },
  });
}

// Drawn icons by ETag, per isolate: drawing a 512 takes some milliseconds.
const drawn = new Map<string, IconAsset>();
const MAX_DRAWN = 64;

export async function serveIcon(c: Ctx, meta: PublicItemMeta, target: { size: AppIconSize; maskable: boolean }): Promise<Response> {
  const subject = { id: meta.id, title: meta.title, icon: meta.icon };
  const etag = `"${await digest(JSON.stringify([ICON_VERSION, subject, target.size, target.maskable]))}"`;
  // Revalidated, never stored by anyone but the browser: the URL holds a capability.
  const headers = { ETag: etag, "Cache-Control": ARTIFACT_REVALIDATE };
  if (c.request.headers.get("If-None-Match")?.split(/\s*,\s*/).some((t) => t.replace(/^W\//, "") === etag)) {
    return new Response(null, { status: 304, headers });
  }
  let asset = drawn.get(etag);
  if (!asset) {
    const glyphs = meta.icon?.kind !== "image" ? await phosphorGlyphs(c.env.ASSETS, c.url) : null;
    asset = await renderIcon(subject, target.size, target.maskable, glyphs);
    if (drawn.size >= MAX_DRAWN) drawn.delete(drawn.keys().next().value!);
    drawn.set(etag, asset);
  }
  return new Response(isHead(c) ? null : asset.body, { headers: { ...headers, "Content-Type": asset.type } });
}

async function digest(s: string): Promise<string> {
  const h = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
  return [...h.subarray(0, 12)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
