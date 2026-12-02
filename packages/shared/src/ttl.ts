// TTLs like "30d", "7d", "2h" (PLAN §5.1, §7).

import { LIMITS } from "./limits";

const UNIT_MS = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 } as const;
const TTL_RE = /^([1-9][0-9]{0,5})([smhdw])$/;

/**
 * Parses `<positive integer><unit>`, unit one of s, m, h, d, w, into milliseconds.
 * Returns null for anything else, or for more than `maxMs` (default LIMITS.maxTtlMs).
 */
export function parseTtl(ttl: string, maxMs: number = LIMITS.maxTtlMs): number | null {
  const m = TTL_RE.exec(ttl.trim());
  if (!m) return null;
  const ms = Number(m[1]) * UNIT_MS[m[2] as keyof typeof UNIT_MS];
  return ms <= maxMs ? ms : null;
}

/** ISO 8601 expiry for a TTL from `nowMs`, or null if the TTL is invalid. */
export function expiresAtFromTtl(ttl: string, nowMs: number = Date.now()): string | null {
  const ms = parseTtl(ttl);
  return ms === null ? null : new Date(nowMs + ms).toISOString();
}
