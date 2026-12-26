// Undo of one agent edit (shared AgentUndo, made by the server's agent-undo.ts):
// reverses just that edit, and only while it is still there. Nothing is
// restored from History, which would put back everything since.

import { type AgentUndo, applyTextUndo, getAt, type Json } from "@gunk/shared";
import { api, ApiError } from "../lib/api";

export type UndoResult = "done" | "changed";
type DataUndo = Extract<AgentUndo, { kind: "data" }>;
type FileUndo = Extract<AgentUndo, { kind: "file" }>;

const dataRoot = (item: string) => `/api/items/${encodeURIComponent(item)}/data`;

/**
 * The URL of the data at `path`; null for the one pointer a URL can't name: "/" (the root's "" key), as
 * `/data/` reads as the root itself.
 */
export function dataUrl(item: string, path: string): string | null {
  if (path === "/") return null;
  return dataRoot(item) + path.split("/").slice(1).map((s) => `/${encodeURIComponent(s)}`).join("");
}

export function sameJson(a: Json | undefined, b: Json | undefined): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) return a.length === (b as Json[]).length && a.every((x, i) => sameJson(x, (b as Json[])[i]));
  const ka = Object.keys(a);
  const bo = b as Record<string, Json>;
  return ka.length === Object.keys(bo).length && ka.every((k) => k in bo && sameJson((a as Record<string, Json>)[k], bo[k]));
}

/** The write that puts a data edit back, given the data now; "changed" when the edit isn't there any more. */
export function dataUndoWrite(item: string, root: Json, undo: DataUndo): "changed" | { method: "PUT" | "DELETE"; url: string; json?: Json } {
  let now: Json | undefined;
  try {
    now = getAt(root, undo.path);
  } catch {
    now = undefined;
  }
  if (!sameJson(now, undo.after?.value)) return "changed";
  const url = dataUrl(item, undo.path);
  if (url !== null) return undo.before ? { method: "PUT", url, json: undo.before.value } : { method: "DELETE", url };
  // "/": the root's "" key, written as the whole root (the If-Match keeps anything else in it as it is).
  if (typeof root !== "object" || root === null || Array.isArray(root)) return "changed";
  const next: Record<string, Json> = { ...root };
  if (undo.before) next[""] = undo.before.value;
  else delete next[""];
  return { method: "PUT", url: dataRoot(item), json: next };
}

/** "changed" when the edit isn't there any more (someone changed that part since, or it was undone). */
export async function undoEdit(item: string, undo: AgentUndo): Promise<UndoResult> {
  try {
    if (undo.kind === "text") return await undoText(item, undo);
    if (undo.kind === "file") return await undoFile(item, undo);
    // The whole data, for its revision: a path that isn't there (404) has no ETag, and the write must still
    // fail if anything changed since this read.
    const res = await fetch(dataRoot(item), { headers: { "Gunk-Harness": "web" }, credentials: "same-origin" });
    if (!res.ok) throw new ApiError(res.status, `http_${res.status}`, res.statusText);
    const etag = res.headers.get("ETag");
    if (!etag) throw new ApiError(res.status, "no_etag", "the data came without its revision");
    const write = dataUndoWrite(item, (await res.json()) as Json, undo);
    if (write === "changed") return "changed";
    await api(write.url, { method: write.method, ...(write.json !== undefined ? { json: write.json } : {}), headers: { "If-Match": etag } });
    return "done";
  } catch (e) {
    if (e instanceof ApiError && (e.code === "conflict" || e.status === 412)) return "changed";
    throw e;
  }
}

/** The file request that takes a file edit back: only while the file is as the agent left it (If-Match), or still gone (If-None-Match). */
export function fileUndoRequest(item: string, undo: FileUndo): { method: "PUT" | "DELETE"; url: string; headers: Record<string, string>; body?: string } {
  const url = `/api/items/${encodeURIComponent(item)}/files/${undo.path.split("/").map(encodeURIComponent).join("/")}`;
  const headers: Record<string, string> = undo.etag ? { "If-Match": `"${undo.etag}"` } : { "If-None-Match": "*" };
  if (!undo.before) return { method: "DELETE", url, headers };
  return { method: "PUT", url, headers: { ...headers, "Content-Type": "text/plain; charset=utf-8" }, body: undo.before.text };
}

async function undoFile(item: string, undo: FileUndo): Promise<UndoResult> {
  const r = fileUndoRequest(item, undo);
  try {
    await api(r.url, { method: r.method, headers: r.headers, ...(r.body !== undefined ? { body: r.body } : {}) });
    return "done";
  } catch (e) {
    // Gone since (a delete with nothing there) is changed too.
    if (e instanceof ApiError && e.code === "not_found") return "changed";
    throw e;
  }
}

// Undone edits, per tab: an undo already done isn't offered again after a reload (the edit's span may be back
// by then, put there by the undo itself). Keyed by item and tool call; the newest few hundred kept.

const UNDONE_KEY = "gunk.agent.undone";
const UNDONE_MAX = 500;
export type UndoneStore = Pick<Storage, "getItem" | "setItem">;

function tabStore(): UndoneStore | null {
  try {
    return globalThis.sessionStorage ?? null;
  } catch {
    return null; // storage blocked
  }
}

function undoneList(s: UndoneStore): string[] {
  try {
    const v: unknown = JSON.parse(s.getItem(UNDONE_KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

export function wasUndone(item: string, call: string, s: UndoneStore | null = tabStore()): boolean {
  return s !== null && undoneList(s).includes(`${item} ${call}`);
}

export function markUndone(item: string, call: string, s: UndoneStore | null = tabStore()): void {
  if (!s) return;
  const id = `${item} ${call}`;
  const list = undoneList(s).filter((x) => x !== id);
  list.push(id);
  try {
    s.setItem(UNDONE_KEY, JSON.stringify(list.slice(-UNDONE_MAX)));
  } catch {
    // Full or blocked: Undo is offered again after a reload, and finds the edit changed.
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
