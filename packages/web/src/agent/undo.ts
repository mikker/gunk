// Undo of one agent edit (shared AgentUndo, made by the server's agent-undo.ts):
// reverses just that edit, and only while it is still there. Nothing is
// restored from History, which would put back everything since.

import { type AgentUndo, applyTextUndo, type Json } from "@gunk/shared";
import { api, ApiError } from "../lib/api";

export type UndoResult = "done" | "changed";

const dataUrl = (item: string, path: string) =>
  `/api/items/${encodeURIComponent(item)}/data${path.split("/").slice(1).map((s) => `/${encodeURIComponent(s)}`).join("")}`;

export function sameJson(a: Json | undefined, b: Json | undefined): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) return a.length === (b as Json[]).length && a.every((x, i) => sameJson(x, (b as Json[])[i]));
  const ka = Object.keys(a);
  const bo = b as Record<string, Json>;
  return ka.length === Object.keys(bo).length && ka.every((k) => k in bo && sameJson((a as Record<string, Json>)[k], bo[k]));
}

/** "changed" when the edit isn't there any more (someone changed that part since, or it was undone). */
export async function undoEdit(item: string, undo: AgentUndo): Promise<UndoResult> {
  try {
    if (undo.kind === "text") return await undoText(item, undo);
    const url = dataUrl(item, undo.path);
    const res = await fetch(url, { headers: { "Gunk-Harness": "web" }, credentials: "same-origin" });
    if (res.status !== 200 && res.status !== 404) throw new ApiError(res.status, `http_${res.status}`, res.statusText);
    const etag = res.headers.get("ETag");
    const now = res.status === 200 ? ((await res.json()) as Json) : undefined;
    if (!sameJson(now, undo.after?.value)) return "changed";
    // A 404 at a nested path doesn't say the data's revision: then without If-Match.
    const headers: Record<string, string> = etag ? { "If-Match": etag } : {};
    if (undo.before) await api(url, { method: "PUT", json: undo.before.value, headers });
    else await api(url, { method: "DELETE", headers });
    return "done";
  } catch (e) {
    if (e instanceof ApiError && (e.code === "conflict" || e.status === 412)) return "changed";
    throw e;
  }
}

/**
 * The body, checked here (the span, once, and where it was) and put back whole with If-Match, so nothing
 * typed meanwhile is lost: a write in between fails the If-Match, and the check runs again on the new text.
 */
async function undoText(item: string, undo: Extract<AgentUndo, { kind: "text" }>): Promise<UndoResult> {
  const url = `/api/items/${encodeURIComponent(item)}/text`;
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch(url, { headers: { "Gunk-Harness": "web" }, credentials: "same-origin" });
    if (!res.ok) throw new ApiError(res.status, `http_${res.status}`, res.statusText);
    const etag = res.headers.get("ETag");
    const back = applyTextUndo(await res.text(), undo);
    if (back === null) return "changed";
    try {
      await api(url, { method: "PUT", body: back, headers: { "Content-Type": "text/plain; charset=utf-8", ...(etag ? { "If-Match": etag } : {}) } });
      return "done";
    } catch (e) {
      if (!(e instanceof ApiError && e.code === "conflict")) throw e;
    }
  }
  return "changed";
}
