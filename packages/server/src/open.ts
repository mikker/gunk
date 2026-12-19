// Opening an item as a capability (PLAN-AUTH §3.3), and relaunching an app
// whose private link stopped working.
//
// - mintCapability: what POST /api/items/:item/open and the relaunch share.
// - relaunchRedirect: a top-level navigation to a /c/ page whose capability is
//   correctly signed but expired (or fenced by an access change) goes to
//   `/_/open/<id>?path=<sub-path>` (shared relaunch.ts) instead of a JSON 403.
//   Everything else under /c/ (fetches, _data, _ws, assets, frames) keeps the 403.
// - serveRelaunch: `GET /_/open/<id>` with a current session cookie: one 302
//   to the same sub-path under a fresh capability. Without one, or when the
//   user lacks access, the web UI's /open page takes over (sign-in, then the
//   same thing through the API, or a message).

import {
  capMaxTtlMs,
  type Caller,
  type CapabilityRole,
  type ItemDORpc,
  LIMITS,
  relaunchPath,
  relaunchTarget,
  type RpcResult,
  type OpenedCapability,
  signCapability,
  verifyCapability,
  verifyId,
} from "@gunk/shared";
import { type Ctx, itemStub } from "./context";
import { grantOf, sessionAuthed } from "./principals";

/** A home-screen app's capability lives as long as the server allows (30 days, members' 24 hours). */
export const RELAUNCH_TTL_MS = LIMITS.ownerCapMaxTtlMs;

/** Signs a capability for what ItemDO opened, capped by how the user has access (capMaxTtlMs). */
export async function mintCapability(
  c: Ctx,
  id: string,
  uid: string,
  opened: OpenedCapability,
  askedTtlMs: number,
): Promise<{ cap: string; expiresAt: number }> {
  // A cap whose role came from team or org access lives at most memberCapMaxTtlMs (PLAN-AUTH §3.3):
  // membership changes don't fence caps. Only the owner's and admins' may live longer.
  const ttlMs = Math.min(askedTtlMs, capMaxTtlMs(opened.rule));
  const e = Math.floor((Date.now() + ttlMs) / 1000);
  const cap = await signCapability(await c.key(), { i: id, r: opened.role, v: opened.accessVersion, e, u: uid });
  return { cap, expiresAt: e * 1000 };
}

/**
 * True for a browser loading a page into a tab or a home-screen app: `Sec-Fetch-Dest:
 * document`, or (browsers without Fetch Metadata) a GET that accepts HTML. Frames,
 * fetches and sockets are not.
 */
export function isDocumentNavigation(request: Request): boolean {
  if (request.method.toUpperCase() !== "GET") return false;
  const dest = request.headers.get("Sec-Fetch-Dest");
  if (dest !== null) return dest === "document";
  return (request.headers.get("Accept") ?? "").includes("text/html");
}

/**
 * The 302 to the relaunch page for a capability that is correctly signed
 * (whatever its expiry), else null: a forged or malformed one learns nothing new.
 * `subPath` is the raw path and query below the item root.
 */
export async function relaunchRedirect(c: Ctx, cap: string, subPath: string): Promise<Response | null> {
  const v = await verifyCapability(await c.key(), cap, 0);
  if (!v.ok) return null;
  return redirect(relaunchPath(v.payload.i, subPath));
}

/**
 * `GET /_/open/<id>?path=…`: the fast path of a relaunch. A 302 into the app under a
 * fresh capability for the session's user, or null for the web UI to handle
 * (no session, no access, a forged ID, the item gone).
 */
export async function serveRelaunch(c: Ctx, id: string): Promise<Response | null> {
  if (c.request.method.toUpperCase() !== "GET") return null;
  if (!(await verifyId(await c.key(), id))) return null;
  const a = await sessionAuthed(c);
  if (!a || a.p.uid === null) return null;
  const item = itemStub(c.env, id);
  const caller: Caller = { grant: grantOf(a.p), by: a.by };
  const opened = await openBestRole(item, caller);
  if (!opened.ok) return null;
  const { cap } = await mintCapability(c, id, a.p.uid, opened.value, RELAUNCH_TTL_MS);
  return redirect(relaunchTarget(cap, c.url.searchParams.get("path")));
}

/** A write capability, or a read one for someone who may only view (as the web UI's openBest). */
async function openBestRole(item: ItemDORpc, caller: Caller): Promise<RpcResult<OpenedCapability>> {
  const roles: CapabilityRole[] = ["write", "read"];
  let r: RpcResult<OpenedCapability> | null = null;
  for (const role of roles) {
    r = await item.openCapability(caller, role);
    if (r.ok || (r.error.code !== "forbidden" && r.error.code !== "read_only")) return r;
  }
  return r!;
}

function redirect(location: string): Response {
  return new Response(null, { status: 302, headers: { Location: location, "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" } });
}

