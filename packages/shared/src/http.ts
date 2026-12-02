// Small HTTP conventions shared by the Worker, the SDK and clients.

/** ETag of `data` at a revision: "d<dataRev>" (PLAN §5.2). */
export function dataEtag(dataRev: number): string {
  return `"d${dataRev}"`;
}

/** ETag of the body text at a revision: "t<textRev>". */
export function textEtag(textRev: number): string {
  return `"t${textRev}"`;
}

/**
 * Reads the revision from an `If-Match` header for the given kind.
 * Returns null when absent; "invalid" when present but not a single ETag of that kind
 * (weak ETags, lists and "*" are not accepted).
 */
export function parseIfMatch(header: string | null | undefined, kind: "d" | "t"): number | null | "invalid" {
  if (header === null || header === undefined || header.trim() === "") return null;
  const m = /^"([dt])(0|[1-9][0-9]*)"$/.exec(header.trim());
  if (!m || m[1] !== kind) return "invalid";
  const n = Number(m[2]);
  return Number.isSafeInteger(n) ? n : "invalid";
}

/** Request headers the Worker sets for ItemDO.fetch(); it strips any the client sent (see rpc.ts). */
export const INTERNAL_HEADER_PREFIX = "x-toilet-";
