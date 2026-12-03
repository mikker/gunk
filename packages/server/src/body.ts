// The Markdown body (PLAN D1, §3.1): a Y.Doc holding only getText("body"), the
// y-websocket wire format, and the text helpers the REST and JSON facades use.
// Pure: no storage, no sockets.

import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import diff from "fast-diff";
import * as Y from "yjs";
import type { TextDelta } from "@toilet/shared";

export const BODY_KEY = "body";

export function bodyText(doc: Y.Doc): Y.Text {
  return doc.getText(BODY_KEY);
}

// ---------------------------------------------------------------------------
// y-websocket framing (y-protocols/sync + awareness, without the Awareness class)

export const MSG_SYNC = 0;
export const MSG_AWARENESS = 1;
export const MSG_QUERY_AWARENESS = 3;
const SYNC_STEP1 = 0;
const SYNC_STEP2 = 1;
const SYNC_UPDATE = 2;

export type YMessage =
  | { type: "step1"; stateVector: Uint8Array }
  | { type: "step2"; update: Uint8Array }
  | { type: "update"; update: Uint8Array }
  | { type: "awareness"; payload: Uint8Array }
  | { type: "query_awareness" };

/** Decodes one binary frame. null for anything unknown or malformed. */
export function decodeYMessage(frame: Uint8Array): YMessage | null {
  try {
    const d = decoding.createDecoder(frame);
    const kind = decoding.readVarUint(d);
    if (kind === MSG_SYNC) {
      const step = decoding.readVarUint(d);
      const payload = decoding.readVarUint8Array(d);
      if (step === SYNC_STEP1) return { type: "step1", stateVector: payload };
      if (step === SYNC_STEP2) return { type: "step2", update: payload };
      if (step === SYNC_UPDATE) return { type: "update", update: payload };
      return null;
    }
    if (kind === MSG_AWARENESS) return { type: "awareness", payload: decoding.readVarUint8Array(d) };
    if (kind === MSG_QUERY_AWARENESS) return { type: "query_awareness" };
    return null;
  } catch {
    return null;
  }
}

/**
 * Why a client's Yjs update can't be applied to the body, or null when it can.
 * The body is plain Markdown in getText("body"): every inserted struct must be
 * text (or already-deleted content) whose parent is that root, given either
 * explicitly or through its origin. Embeds, format attributes, nested types and
 * other roots would break the REST, MCP and delta views of the text.
 */
export function checkBodyUpdate(update: Uint8Array): string | null {
  let structs: ReturnType<typeof Y.decodeUpdate>["structs"];
  try {
    structs = Y.decodeUpdate(update).structs;
  } catch {
    return "malformed update";
  }
  for (const s of structs) {
    if (!(s instanceof Y.Item)) continue; // GC and Skip carry no content
    if (!(s.content instanceof Y.ContentString) && !(s.content instanceof Y.ContentDeleted)) {
      return "the body takes only plain text";
    }
    if (s.parentSub !== null) return "the body takes only plain text";
    // A decoded (not yet integrated) Item's parent is a root's name, a nested type's ID, or
    // null when implied by its origin, which (by induction) is in the body too. Yjs types say otherwise.
    const parent: unknown = s.parent;
    if (parent !== null && parent !== BODY_KEY) return `only getText("${BODY_KEY}") may be edited`;
  }
  return null;
}

function syncFrame(step: number, payload: Uint8Array): Uint8Array {
  const e = encoding.createEncoder();
  encoding.writeVarUint(e, MSG_SYNC);
  encoding.writeVarUint(e, step);
  encoding.writeVarUint8Array(e, payload);
  return encoding.toUint8Array(e);
}

/** Sync step 1: our state vector, asking the peer for what we lack. */
export function encodeStep1(doc: Y.Doc): Uint8Array {
  return syncFrame(SYNC_STEP1, Y.encodeStateVector(doc));
}

/** Sync step 2: everything the peer with `stateVector` lacks. */
export function encodeStep2(doc: Y.Doc, stateVector: Uint8Array): Uint8Array {
  return syncFrame(SYNC_STEP2, Y.encodeStateAsUpdate(doc, stateVector));
}

export function encodeUpdate(update: Uint8Array): Uint8Array {
  return syncFrame(SYNC_UPDATE, update);
}

export function encodeAwarenessFrame(payload: Uint8Array): Uint8Array {
  const e = encoding.createEncoder();
  encoding.writeVarUint(e, MSG_AWARENESS);
  encoding.writeVarUint8Array(e, payload);
  return encoding.toUint8Array(e);
}

/** One client's entry in an awareness update. `state` is JSON text; "null" means it left. */
export type AwarenessEntry = { clientId: number; clock: number; state: string };

export function decodeAwareness(payload: Uint8Array): AwarenessEntry[] | null {
  try {
    const d = decoding.createDecoder(payload);
    const n = decoding.readVarUint(d);
    const out: AwarenessEntry[] = [];
    for (let i = 0; i < n; i++) {
      const clientId = decoding.readVarUint(d);
      const clock = decoding.readVarUint(d);
      const state = decoding.readVarString(d);
      out.push({ clientId, clock, state });
    }
    return out;
  } catch {
    return null;
  }
}

export function encodeAwareness(entries: readonly AwarenessEntry[]): Uint8Array {
  const e = encoding.createEncoder();
  encoding.writeVarUint(e, entries.length);
  for (const x of entries) {
    encoding.writeVarUint(e, x.clientId);
    encoding.writeVarUint(e, x.clock);
    encoding.writeVarString(e, x.state);
  }
  return encoding.toUint8Array(e);
}

/** The frame peers apply to drop these clients: each with clock + 1 and a null state. */
export function encodeAwarenessRemoval(clients: readonly { clientId: number; clock: number }[]): Uint8Array {
  return encodeAwarenessFrame(encodeAwareness(clients.map((c) => ({ clientId: c.clientId, clock: c.clock + 1, state: "null" }))));
}

// ---------------------------------------------------------------------------
// Text edits

/** Above this many changed UTF-16 units (after trimming common ends), skip the diff and replace the middle. */
export const DIFF_MAX_UNITS = 200_000;

const isHigh = (c: number) => c >= 0xd800 && c <= 0xdbff;
const isLow = (c: number) => c >= 0xdc00 && c <= 0xdfff;

type Edit = { index: number; delete: number; insert: string };

/**
 * A minimal-ish edit script turning `from` into `to`: common ends are trimmed,
 * the middle is diffed (fast-diff) when small enough, else replaced whole.
 * Never splits a surrogate pair (Yjs would encode a lone half as U+FFFD).
 */
export function textEdits(from: string, to: string): Edit[] {
  if (from === to) return [];
  let pre = 0;
  const maxPre = Math.min(from.length, to.length);
  while (pre < maxPre && from.charCodeAt(pre) === to.charCodeAt(pre)) pre++;
  if (pre > 0 && isHigh(from.charCodeAt(pre - 1))) pre--;
  let suf = 0;
  const maxSuf = maxPre - pre;
  while (suf < maxSuf && from.charCodeAt(from.length - 1 - suf) === to.charCodeAt(to.length - 1 - suf)) suf++;
  if (suf > 0 && isLow(from.charCodeAt(from.length - suf))) suf--;
  const a = from.slice(pre, from.length - suf);
  const b = to.slice(pre, to.length - suf);
  if (a.length + b.length > DIFF_MAX_UNITS || a.length === 0 || b.length === 0) {
    return [{ index: pre, delete: a.length, insert: b }];
  }
  const edits: Edit[] = [];
  let index = pre;
  for (const [op, s] of diff(a, b)) {
    if (op === diff.EQUAL) {
      index += s.length;
    } else if (op === diff.DELETE) {
      edits.push({ index, delete: s.length, insert: "" });
    } else {
      edits.push({ index, delete: 0, insert: s });
      index += s.length;
    }
  }
  return edits;
}

/** Applies `textEdits(current, to)` to `text` in one transaction. Returns whether anything changed. */
export function setText(text: Y.Text, to: string, origin?: unknown): boolean {
  const edits = textEdits(text.toString(), to);
  if (edits.length === 0) return false;
  const doc = text.doc!;
  doc.transact(() => {
    for (const e of edits) {
      if (e.delete > 0) text.delete(e.index, e.delete);
      if (e.insert.length > 0) text.insert(e.index, e.insert);
    }
  }, origin);
  return true;
}

/** Start offsets of `needle` in `haystack`, overlapping matches included, stopping after `limit`. */
export function findAll(haystack: string, needle: string, limit = 2): number[] {
  const out: number[] = [];
  if (needle.length === 0) return out;
  let from = 0;
  while (out.length < limit) {
    const i = haystack.indexOf(needle, from);
    if (i < 0) break;
    out.push(i);
    from = i + 1;
  }
  return out;
}

/**
 * The text after replacing the single occurrence of `oldText` with `newText`,
 * or null when it occurs zero times or more than once.
 */
export function replaceOnce(text: string, oldText: string, newText: string): string | null {
  const hits = findAll(text, oldText, 2);
  if (hits.length !== 1) return null;
  const i = hits[0]!;
  return text.slice(0, i) + newText + text.slice(i + oldText.length);
}

// ---------------------------------------------------------------------------
// Deltas (`text_delta`, PLAN §5.3)

type DeltaOp = TextDelta[number];

/** Converts a Y.Text event delta (no formatting is used) into a TextDelta. */
export function fromYDelta(delta: ReadonlyArray<{ insert?: unknown; retain?: number; delete?: number }>): TextDelta {
  const out: TextDelta = [];
  for (const op of delta) {
    if (typeof op.insert === "string") out.push({ insert: op.insert });
    else if (typeof op.retain === "number") out.push({ retain: op.retain });
    else if (typeof op.delete === "number") out.push({ delete: op.delete });
  }
  return normalizeDelta(out);
}

/** Merges adjacent ops of one kind, drops empties and a trailing retain. */
export function normalizeDelta(delta: TextDelta): TextDelta {
  const out: TextDelta = [];
  for (const op of delta) {
    const n = opLength(op);
    if (n === 0) continue;
    const last = out[out.length - 1];
    if (last && "insert" in last && "insert" in op) out[out.length - 1] = { insert: last.insert + op.insert };
    else if (last && "retain" in last && "retain" in op) out[out.length - 1] = { retain: last.retain + op.retain };
    else if (last && "delete" in last && "delete" in op) out[out.length - 1] = { delete: last.delete + op.delete };
    else out.push(op);
  }
  const last = out[out.length - 1];
  if (last && "retain" in last) out.pop();
  return out;
}

function opLength(op: DeltaOp): number {
  return "insert" in op ? op.insert.length : "retain" in op ? op.retain : op.delete;
}

/** Iterates a delta, splitting ops on demand. */
class DeltaIter {
  private i = 0;
  private offset = 0;
  constructor(private readonly ops: TextDelta) {}
  hasNext(): boolean {
    return this.i < this.ops.length;
  }
  peekType(): "insert" | "retain" | "delete" | null {
    const op = this.ops[this.i];
    return op ? ("insert" in op ? "insert" : "retain" in op ? "retain" : "delete") : null;
  }
  peekLength(): number {
    const op = this.ops[this.i];
    return op ? opLength(op) - this.offset : Infinity;
  }
  next(max = Infinity): DeltaOp {
    const op = this.ops[this.i];
    if (!op) return { retain: max }; // past the end: the rest of the base is retained
    const len = Math.min(max, opLength(op) - this.offset);
    const start = this.offset;
    if (start + len >= opLength(op)) {
      this.i++;
      this.offset = 0;
    } else {
      this.offset += len;
    }
    if ("insert" in op) return { insert: op.insert.slice(start, start + len) };
    if ("retain" in op) return { retain: len };
    return { delete: len };
  }
}

/** `a` then `b`, as one delta (Quill's compose, without attributes). */
export function composeDelta(a: TextDelta, b: TextDelta): TextDelta {
  const ia = new DeltaIter(a);
  const ib = new DeltaIter(b);
  const out: TextDelta = [];
  while (ia.hasNext() || ib.hasNext()) {
    if (ib.peekType() === "insert") {
      out.push(ib.next());
    } else if (ia.peekType() === "delete") {
      out.push(ia.next());
    } else {
      const len = Math.min(ia.peekLength(), ib.peekLength());
      const opA = ia.next(len);
      const opB = ib.next(len);
      if ("retain" in opB) {
        // b keeps what a produced: a's insert or retain survives.
        out.push(opA);
      } else if ("delete" in opB && "retain" in opA) {
        // b deletes a retained char: delete it from the base. (Deleting a's insert cancels out.)
        out.push({ delete: opA.retain });
      }
    }
  }
  return normalizeDelta(out);
}

/** Applies a delta to a string (tests, clients). */
export function applyDelta(text: string, delta: TextDelta): string {
  let out = "";
  let i = 0;
  for (const op of delta) {
    if ("retain" in op) {
      out += text.slice(i, i + op.retain);
      i += op.retain;
    } else if ("delete" in op) {
      i += op.delete;
    } else {
      out += op.insert;
    }
  }
  return out + text.slice(i);
}
