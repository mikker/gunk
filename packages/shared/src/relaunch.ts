// Relaunching an app from a private link that no longer works (an expired or
// fenced capability): `/_/open/<id>?path=<sub-path>` in the trusted UI mints a
// fresh capability for whoever is signed in and sends them to the same place
// under it. Also the stable start URL of an app added to a home screen from a
// private link.
//
// The sub-path is what followed the item root (`/c/<cap>`): its raw path and
// query, e.g. "/", "/games/index.html?level=2". relaunchTarget only ever
// returns a path inside the new root.

import { capRoot } from "./routes";

/** The UI path (below /_) of the relaunch page. */
export const RELAUNCH_PREFIX = "/open/";

/** `/_/open/<id>`, with `?path=` when the sub-path isn't the root. */
export function relaunchPath(id: string, subPath = "/"): string {
  const sub = cleanSubPath(subPath);
  return `/_${RELAUNCH_PREFIX}${encodeURIComponent(id)}${sub === "/" ? "" : `?path=${encodeURIComponent(sub)}`}`;
}

/** The item ID of a relaunch UI path (`/open/<id>`, below /_), or null. Shape only: verify the ID. */
export function relaunchItem(uiPath: string): string | null {
  const m = /^\/open\/([^/]+)\/?$/.exec(uiPath);
  if (!m) return null;
  try {
    return decodeURIComponent(m[1]!);
  } catch {
    return null;
  }
}

/**
 * The path and query to send the user to under a fresh `cap`: its root plus
 * `subPath` when that stays inside it, else the root itself. Never another
 * item, origin or route: dot segments, backslashes and `//` resolve away from
 * the root and fall back to it.
 */
export function relaunchTarget(cap: string, subPath: string | null | undefined): string {
  const root = capRoot(cap);
  const sub = cleanSubPath(subPath);
  const base = "http://relaunch.invalid";
  let url: URL;
  try {
    url = new URL(root + sub, base);
  } catch {
    return `${root}/`;
  }
  if (url.origin !== base || !url.pathname.startsWith(`${root}/`)) return `${root}/`;
  return url.pathname + url.search;
}

/** A sub-path as relaunchTarget wants it: starts with one "/", no fragment, no control characters. */
function cleanSubPath(subPath: string | null | undefined): string {
  if (!subPath || !subPath.startsWith("/") || subPath.startsWith("//") || /[\u0000-\u001f\\#]/.test(subPath)) return "/";
  return subPath;
}
