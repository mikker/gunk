// /_kit.css and /_kit.md: Gunk's UI kit for agent-made apps (@gunk/kit),
// public like /_sdk.js. An artifact page links the stylesheet with
// <link rel="stylesheet" href="/_kit.css">; an agent with only the server's
// URL reads the guide at /_kit.md before building an app's UI.
//
// Both are cached like the SDK (a day, revalidated in the background for a
// week) and carry an ETag of the kit's version and a hash of the content, so a
// revalidation after a deploy that changed either costs a 304 or the new file.

import { KIT_CSS, KIT_GUIDE, KIT_VERSION } from "@gunk/kit";

type KitFile = "css" | "md";

const FILES: Record<KitFile, { body: string; type: string }> = {
  css: { body: KIT_CSS, type: "text/css; charset=utf-8" },
  md: { body: KIT_GUIDE, type: "text/markdown; charset=utf-8" },
};

/** cyrb53: a fast 53-bit string hash, enough to tell two builds' files apart. */
function hash(s: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const ch = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

const etags = new Map<KitFile, string>();

/** The file's strong ETag: `"kit-<version>-<hash>"`. */
export function kitEtag(file: KitFile): string {
  let tag = etags.get(file);
  if (!tag) etags.set(file, (tag = `"kit-${KIT_VERSION}-${hash(FILES[file].body)}"`));
  return tag;
}

/** The /_kit.css or /_kit.md response, a 304 when If-None-Match names its ETag. */
export function kitResponse(file: KitFile, request: Request): Response {
  const { body, type } = FILES[file];
  const etag = kitEtag(file);
  const headers = {
    "Content-Type": type,
    "Cache-Control": "public, max-age=86400, stale-while-revalidate=604800",
    ETag: etag,
    "Access-Control-Allow-Origin": "*",
    "X-Content-Type-Options": "nosniff",
  };
  const match = request.headers.get("If-None-Match");
  if (match && (match.trim() === "*" || match.split(",").some((t) => t.trim().replace(/^W\//, "") === etag))) {
    return new Response(null, { status: 304, headers });
  }
  return new Response(request.method.toUpperCase() === "HEAD" ? null : body, { headers });
}
