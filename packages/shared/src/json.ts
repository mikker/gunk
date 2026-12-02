// JSON values, RFC 6901 JSON pointers and RFC 7396 merge-patch (PLAN §5.2, §5.3).
//
// The data ops mutate containers in place and return the (possibly new) root, so
// ItemDO can apply an op to its in-memory document without copying it. Errors are
// ToiletErrors: "conflict" (409) for writing beneath a primitive or a bad array
// index, "not_found" (404) for deleting what isn't there, "bad_request" (400)
// for a malformed pointer.
//
// A failed op (it throws) leaves the document unchanged: containers are only
// created on the way to a target that is then written. A successful op that a
// caller rejects afterwards (e.g. over LIMITS.dataBytes) has already mutated it;
// the caller must restore its previous state.

import { ToiletError } from "./errors";
import { utf8ByteLength } from "./encoding";

export type Json = null | boolean | number | string | Json[] | JsonObject;
export type JsonObject = { [key: string]: Json };

export function isJsonObject(v: unknown): v is JsonObject {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** True if `v` is a plain JSON value (no undefined, NaN, Infinity, functions, class instances). */
export function isJson(v: unknown, depth = 0): v is Json {
  if (depth > 512) return false;
  if (v === null || typeof v === "string" || typeof v === "boolean") return true;
  if (typeof v === "number") return Number.isFinite(v);
  if (Array.isArray(v)) return v.every((x) => isJson(x, depth + 1));
  if (typeof v === "object") {
    const proto = Object.getPrototypeOf(v);
    if (proto !== Object.prototype && proto !== null) return false;
    return Object.values(v).every((x) => isJson(x, depth + 1));
  }
  return false;
}

/** UTF-8 size of the value's JSON encoding (what LIMITS.dataBytes is measured against). */
export function jsonByteLength(v: Json): number {
  return utf8ByteLength(JSON.stringify(v));
}

// ---------------------------------------------------------------------------
// RFC 6901

/** "" -> [], "/a/b~1c" -> ["a", "b/c"]. Throws bad_request for a malformed pointer. */
export function parsePointer(ptr: string): string[] {
  if (ptr === "") return [];
  if (ptr[0] !== "/") throw new ToiletError("bad_request", `JSON pointer must start with "/": ${JSON.stringify(ptr)}`);
  return ptr
    .slice(1)
    .split("/")
    .map((t) => {
      if (/~[^01]|~$/.test(t)) throw new ToiletError("bad_request", `bad escape in JSON pointer: ${JSON.stringify(ptr)}`);
      return t.replace(/~1/g, "/").replace(/~0/g, "~");
    });
}

export function formatPointer(tokens: readonly string[]): string {
  return tokens.map((t) => "/" + t.replace(/~/g, "~0").replace(/\//g, "~1")).join("");
}

const INDEX_RE = /^(0|[1-9][0-9]*)$/;

function arrayIndex(token: string, ptr: string): number {
  if (!INDEX_RE.test(token)) throw new ToiletError("conflict", `not an array index: ${JSON.stringify(token)} in ${ptr}`);
  return Number(token);
}

function getOwn(obj: JsonObject, key: string): Json | undefined {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

/** Sets an own property, safely even for "__proto__". */
function setOwn(obj: JsonObject, key: string, value: Json): void {
  if (key === "__proto__") {
    Object.defineProperty(obj, key, { value, writable: true, enumerable: true, configurable: true });
  } else {
    obj[key] = value;
  }
}

function child(container: Json, token: string): Json | undefined {
  if (Array.isArray(container)) return INDEX_RE.test(token) ? container[Number(token)] : undefined;
  if (isJsonObject(container)) return getOwn(container, token);
  return undefined;
}

/** The value at `ptr`, or undefined if it doesn't exist. */
export function getAt(root: Json, ptr: string): Json | undefined {
  let cur: Json | undefined = root;
  for (const t of parsePointer(ptr)) {
    if (cur === undefined) return undefined;
    cur = child(cur, t);
  }
  return cur;
}

/**
 * Walks to the parent of the last token, creating missing intermediate objects.
 * Throws conflict when a step lands on a primitive (or null).
 */
function walkToParent(root: Json, tokens: string[], ptr: string): Json[] | JsonObject {
  let cur: Json = root;
  for (let i = 0; i < tokens.length - 1; i++) {
    const t = tokens[i]!;
    if (Array.isArray(cur)) {
      const idx = arrayIndex(t, ptr);
      if (idx >= cur.length) throw new ToiletError("conflict", `array index out of range at ${formatPointer(tokens.slice(0, i + 1))}`);
      cur = cur[idx]!;
    } else if (isJsonObject(cur)) {
      let next = getOwn(cur, t);
      if (next === undefined) {
        next = {};
        setOwn(cur, t, next);
      }
      cur = next;
    } else {
      throw beneathPrimitive(tokens.slice(0, i), ptr);
    }
  }
  if (Array.isArray(cur) || isJsonObject(cur)) return cur;
  throw beneathPrimitive(tokens.slice(0, -1), ptr);
}

function beneathPrimitive(at: string[], ptr: string): ToiletError {
  return new ToiletError("conflict", `cannot write ${ptr}: ${formatPointer(at) || "the root"} is not an object or array`, {
    path: ptr,
    at: formatPointer(at),
  });
}

/**
 * Replaces the value at `ptr` (op "set" / HTTP PUT). Missing intermediate objects
 * are created. In an array, an index < length replaces, and `length` or "-" appends.
 * Returns the new root.
 */
export function setAt(root: Json, ptr: string, value: Json): Json {
  const tokens = parsePointer(ptr);
  if (tokens.length === 0) return value;
  const parent = walkToParent(root, tokens, ptr);
  const last = tokens[tokens.length - 1]!;
  if (Array.isArray(parent)) {
    const idx = last === "-" ? parent.length : arrayIndex(last, ptr);
    if (idx > parent.length) throw new ToiletError("conflict", `array index out of range: ${ptr}`);
    parent[idx] = value;
  } else {
    setOwn(parent, last, value);
  }
  return root;
}

/** Removes the value at `ptr` (op "del"). Array elements are spliced out. Returns the new root. */
export function delAt(root: Json, ptr: string): Json {
  const tokens = parsePointer(ptr);
  if (tokens.length === 0) throw new ToiletError("bad_request", "cannot delete the root; set it instead");
  const parentPtr = formatPointer(tokens.slice(0, -1));
  const parent = getAt(root, parentPtr);
  const last = tokens[tokens.length - 1]!;
  if (Array.isArray(parent) && INDEX_RE.test(last) && Number(last) < parent.length) {
    parent.splice(Number(last), 1);
    return root;
  }
  if (isJsonObject(parent) && Object.hasOwn(parent, last)) {
    delete parent[last];
    return root;
  }
  throw new ToiletError("not_found", `nothing at ${ptr}`, { path: ptr });
}

/**
 * Appends `value` to the array at `ptr` (op "push" / HTTP POST). A missing target
 * becomes a new array; an existing non-array is a conflict. Returns the new root
 * and the index the value landed at.
 */
export function pushAt(root: Json, ptr: string, value: Json): { root: Json; index: number } {
  const target = getAt(root, ptr);
  if (Array.isArray(target)) {
    target.push(value);
    return { root, index: target.length - 1 };
  }
  if (target !== undefined) throw new ToiletError("conflict", `cannot push to ${ptr || "the root"}: not an array`, { path: ptr });
  return { root: setAt(root, ptr, [value]), index: 0 };
}

/** Applies an RFC 7396 merge-patch at `ptr` (op "merge" / HTTP PATCH). Returns the new root. */
export function mergeAt(root: Json, ptr: string, patch: Json): Json {
  const tokens = parsePointer(ptr);
  if (tokens.length === 0) return mergePatch(root, patch);
  const parent = walkToParent(root, tokens, ptr);
  const last = tokens[tokens.length - 1]!;
  if (Array.isArray(parent)) {
    const idx = last === "-" ? parent.length : arrayIndex(last, ptr);
    if (idx > parent.length) throw new ToiletError("conflict", `array index out of range: ${ptr}`);
    parent[idx] = mergePatch(parent[idx], patch);
  } else {
    setOwn(parent, last, mergePatch(getOwn(parent, last), patch));
  }
  return root;
}

/**
 * RFC 7396. Mutates and returns `target` when both are objects; otherwise returns
 * a fresh value. `null` members of the patch delete; a non-object patch replaces.
 */
export function mergePatch(target: Json | undefined, patch: Json): Json {
  if (!isJsonObject(patch)) return clone(patch);
  const out: JsonObject = isJsonObject(target) ? target : {};
  for (const key of Object.keys(patch)) {
    const pv = patch[key]!;
    if (pv === null) {
      delete out[key];
    } else {
      setOwn(out, key, mergePatch(getOwn(out, key), pv));
    }
  }
  return out;
}

function clone(v: Json): Json {
  if (Array.isArray(v)) return v.map(clone);
  if (isJsonObject(v)) {
    const out: JsonObject = {};
    for (const k of Object.keys(v)) setOwn(out, k, clone(v[k]!));
    return out;
  }
  return v;
}

// ---------------------------------------------------------------------------
// The four data ops, shared by the WS protocol, the HTTP facade and MCP.

export type DataOpName = "set" | "merge" | "del" | "push";

export type DataOp =
  | { op: "set"; path: string; value: Json }
  | { op: "merge"; path: string; value: Json }
  | { op: "del"; path: string }
  | { op: "push"; path: string; value: Json };

/** Applies one op. Returns the new root, plus `index` for push. */
export function applyDataOp(root: Json, op: DataOp): { root: Json; index?: number } {
  switch (op.op) {
    case "set":
      return { root: setAt(root, op.path, op.value) };
    case "merge":
      return { root: mergeAt(root, op.path, op.value) };
    case "del":
      return { root: delAt(root, op.path) };
    case "push":
      return pushAt(root, op.path, op.value);
  }
}
