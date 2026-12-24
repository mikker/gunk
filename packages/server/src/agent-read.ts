// What read_item hands the model (agent-tools.ts): a window of the body and, when
// small enough, the data, so one read stays within a model's context however
// big the item is (a body may be 5 MB, data 2 MB). The model pages the body with
// `offset`/`length` and narrows the data with a JSON pointer; an outline of what
// was left out tells it where to look. Pure.
//
// Sizes are bounded twice: in characters, which the model counts in, and in
// UTF-8 bytes of the JSON the result is sent as, which pi-durable bounds tool
// output by (READ_OUTPUT_BYTES, set as read_item's outputLimits). Past that
// bound pi-durable cuts the output, leaving the model half a JSON document, so
// a window must always fit it.

import { getAt, GunkError, type Json, jsonByteLength } from "@gunk/shared";

/** Most body characters one read returns. */
export const MAX_READ_BODY_CHARS = 80_000;
/** Most UTF-8 bytes the body window takes as a JSON string (escapes and multi-byte characters count). */
const MAX_READ_BODY_BYTES = 96_000;
/** Most characters of data JSON one read returns; more is outlined instead. */
export const MAX_READ_DATA_CHARS = 20_000;
/** Most UTF-8 bytes of data JSON one read returns. */
const MAX_READ_DATA_BYTES = 24_000;
/** read_item's output bound (pi-durable's outputLimits.maxBytes): the body and data windows, an outline, and the rest. */
export const READ_OUTPUT_BYTES = 160 * 1024;
/** Most keys (or array items) an outline lists. */
const MAX_OUTLINE_KEYS = 200;

export type BodyWindow = {
  body: string;
  /** The whole body's length, in characters (UTF-16 code units, as offsets count). */
  bodyLength: number;
  offset: number;
  /** More body follows this window; read on from `next`. */
  truncated: boolean;
  next?: number;
};

/** The body from `offset`, at most `length` characters, never splitting a surrogate pair. */
export function bodyWindow(body: string, offset = 0, length = MAX_READ_BODY_CHARS): BodyWindow {
  const from = Math.min(Math.max(0, offset), body.length);
  let to = Math.min(body.length, from + Math.min(Math.max(1, length), MAX_READ_BODY_CHARS));
  // Shrink to the byte budget, in proportion; a few rounds at most.
  for (let bytes = jsonByteLength(body.slice(from, to)); bytes > MAX_READ_BODY_BYTES; bytes = jsonByteLength(body.slice(from, to))) {
    to = from + Math.max(1, Math.floor(((to - from) * MAX_READ_BODY_BYTES * 0.98) / bytes));
  }
  if (to < body.length && to > from + 1 && isHighSurrogate(body.charCodeAt(to - 1))) to--;
  const truncated = to < body.length;
  return { body: body.slice(from, to), bodyLength: body.length, offset: from, truncated, ...(truncated ? { next: to } : {}) };
}

const isHighSurrogate = (c: number) => c >= 0xd800 && c <= 0xdbff;

export type DataView =
  | { dataPath: string; data: Json }
  | { dataPath: string; dataTruncated: true; dataLength: number; dataOutline: Json };

/**
 * The data at `path` ("" is the root): whole when its JSON fits MAX_READ_DATA_CHARS, else an
 * outline (keys or items with their type and size). Throws not_found when nothing is there.
 */
export function dataView(data: Json, path = ""): DataView {
  const value = getAt(data, path);
  if (value === undefined) throw new GunkError("not_found", `nothing at ${JSON.stringify(path)} in the data`);
  const json = JSON.stringify(value);
  if (json.length <= MAX_READ_DATA_CHARS && jsonByteLength(value) <= MAX_READ_DATA_BYTES) return { dataPath: path, data: value };
  return { dataPath: path, dataTruncated: true, dataLength: json.length, dataOutline: outline(value) };
}

/** What a value is, in a few characters: its type and size. */
function describe(v: Json): string {
  if (v === null) return "null";
  if (Array.isArray(v)) return `array of ${v.length}`;
  if (typeof v === "object") return `object with ${Object.keys(v).length} keys`;
  if (typeof v === "string") return v.length <= 80 ? JSON.stringify(v) : `string of ${v.length} characters`;
  return JSON.stringify(v);
}

/** Keys (or items) with what each holds, as many as fit MAX_OUTLINE_KEYS and MAX_READ_DATA_BYTES; `more` counts the rest. */
function outline(v: Json): Json {
  if (v === null || typeof v !== "object") return describe(v); // a long string
  const entries: [string, Json][] = Array.isArray(v) ? v.map((x, i) => [String(i), x]) : Object.entries(v);
  const shown: [string, string][] = [];
  let bytes = 0;
  for (const [k, x] of entries) {
    if (shown.length === MAX_OUTLINE_KEYS) break;
    const d = describe(x);
    bytes += jsonByteLength(k) + jsonByteLength(d) + 2;
    if (bytes > MAX_READ_DATA_BYTES) break;
    shown.push([k, d]);
  }
  const more = entries.length - shown.length;
  const listed: Json = Array.isArray(v) ? { items: shown.map(([, d]) => d) } : { keys: Object.fromEntries(shown) };
  return more > 0 ? { ...listed, more } : listed;
}
