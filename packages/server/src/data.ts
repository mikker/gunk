// The item's `data` document (PLAN D1, §5.2): plain JSON, changed only through
// the json.ts ops, with a persisted, monotonic `dataRev`. Pure: ItemDO persists.

import {
  applyDataOp,
  err,
  getAt,
  isJsonObject,
  ok,
  ToiletError,
  utf8,
  type DataWrite,
  type Json,
  type RpcResult,
} from "@toilet/shared";

export type DataState = {
  root: Json;
  /** JSON.stringify(root), kept in step with it. */
  json: string;
  rev: number;
};

export function dataState(json: string, rev: number): DataState {
  return { root: JSON.parse(json) as Json, json, rev };
}

/**
 * Checks preconditions (D6) and applies one write to `state` in place.
 * On any failure `state` is left exactly as it was. On success `rev` is bumped
 * and `json` is the new encoding (also returned as `bytes`, for storage).
 */
export function applyDataWrite(
  state: DataState,
  write: DataWrite,
  maxBytes: number,
): RpcResult<{ index?: number; bytes: Uint8Array }> {
  const { op } = write;
  if (write.ifRev !== undefined && write.ifRev !== state.rev) {
    return err("conflict", `data is at revision ${state.rev}, not ${write.ifRev}`, { dataRev: state.rev });
  }
  // Replacing the whole document needs ifRev on every surface (D6): REST PUT, `_ws`, MCP.
  if (op.op === "set" && op.path === "" && write.ifRev === undefined) {
    return err("precondition_required", "replacing the whole data document needs ifRev (If-Match)", { dataRev: state.rev });
  }
  if (write.put && op.op === "set" && write.ifRev === undefined) {
    let needsRev = false;
    try {
      needsRev = isJsonObject(getAt(state.root, op.path));
    } catch (e) {
      return fromThrown(e);
    }
    if (needsRev) return err("precondition_required", "replacing an object or the root needs If-Match", { dataRev: state.rev });
  }

  let result: { root: Json; index?: number };
  try {
    result = applyDataOp(state.root, op);
  } catch (e) {
    return fromThrown(e);
  }
  const json = JSON.stringify(result.root);
  const bytes = utf8(json);
  if (bytes.byteLength > maxBytes) {
    // The op may have mutated containers in place: go back to the last good state.
    state.root = JSON.parse(state.json) as Json;
    return err("too_large", `data would be ${bytes.byteLength} bytes; the limit is ${maxBytes}`);
  }
  state.root = result.root;
  state.json = json;
  state.rev += 1;
  return ok(result.index === undefined ? { bytes } : { index: result.index, bytes });
}

function fromThrown<T>(e: unknown): RpcResult<T> {
  if (e instanceof ToiletError) return err(e.code, e.message, e.details);
  throw e;
}

// ---------------------------------------------------------------------------
// Chunking (rows stay under the 2 MB SQLite row cap; PLAN §3.1)

export function chunkBytes(bytes: Uint8Array, size: number): Uint8Array[] {
  if (bytes.byteLength === 0) return [new Uint8Array(0)];
  const out: Uint8Array[] = [];
  for (let i = 0; i < bytes.byteLength; i += size) out.push(bytes.slice(i, i + size));
  return out;
}

export function concatBytes(chunks: readonly Uint8Array[]): Uint8Array {
  let n = 0;
  for (const c of chunks) n += c.byteLength;
  const out = new Uint8Array(n);
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.byteLength;
  }
  return out;
}
