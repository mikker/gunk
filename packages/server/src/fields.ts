// Parsing the fields of /api request bodies. Each throws bad_request naming the
// field; `undefined` (and, where noted, `null`) means the field was left out.

import { GoopError, type LinkAccess, LIMITS, type MemberAccess, parseTtl } from "@goop/shared";

const DAY_MS = 86_400_000;

export function str(v: unknown, field: string): string {
  if (typeof v !== "string") throw new GoopError("bad_request", `${field} must be a string`);
  return v;
}

/** `v` if it is one of `options`. */
export function oneOf<T extends string>(v: unknown, options: readonly T[], field: string): T {
  if (typeof v === "string" && (options as readonly string[]).includes(v)) return v as T;
  const quoted = options.map((o) => JSON.stringify(o));
  throw new GoopError("bad_request", `${field} must be ${quoted.slice(0, -1).join(", ")} or ${quoted.at(-1)}`);
}

/** oneOf, or undefined when left out. */
export function optionalOneOf<T extends string>(v: unknown, options: readonly T[], field: string): T | undefined {
  return v === undefined ? undefined : oneOf(v, options, field);
}

const ACCESS = ["none", "read", "write"] as const satisfies readonly (LinkAccess & MemberAccess)[];

export function parseLinkAccess(v: unknown, field: string): LinkAccess | undefined {
  return optionalOneOf(v, ACCESS, field);
}

export function parseMemberAccess(v: unknown, field: string): MemberAccess | undefined {
  return optionalOneOf(v, ACCESS, field);
}

/**
 * A TTL field ("30m", "2h", "7d", "4w") in milliseconds, at most `maxMs`;
 * undefined when left out or null.
 */
export function parseTtlField(v: unknown, maxMs: number, field = "ttl"): number | undefined {
  if (v === undefined || v === null) return undefined;
  const ms = typeof v === "string" ? parseTtl(v, maxMs) : null;
  if (ms === null) throw new GoopError("bad_request", `${field} must look like 30m, 2h, 7d or 4w (at most ${Math.floor(maxMs / DAY_MS)}d)`);
  return ms;
}

/** A `ttl` field (at most LIMITS.maxTtlMs) as the ISO time it ends; null when left out or null. */
export function expiresAtField(v: unknown): string | null {
  const ms = parseTtlField(v, LIMITS.maxTtlMs);
  return ms === undefined ? null : new Date(Date.now() + ms).toISOString();
}

/**
 * The team a body names: `teamId`, else `team` (both take an ID or a slug).
 * undefined when neither is given (or it is ""), null when the one given is
 * null (an explicit `teamId: null` is not overridden by `team`).
 */
export function teamRefField(b: Record<string, unknown>): string | null | undefined {
  const v = b.teamId !== undefined ? b.teamId : b.team;
  if (v === undefined || v === null) return v;
  if (v === "") return undefined;
  if (typeof v !== "string") throw new GoopError("bad_request", "team must be a team ID or slug, or null");
  return v;
}
