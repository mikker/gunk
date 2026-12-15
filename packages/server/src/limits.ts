// Per-deployment storage limits from Env (MAX_FILE_BYTES and friends, see
// env.ts). Everything else in LIMITS stays fixed.

// No Env import: scripts/deploy-lib.ts uses this file too.
import { LIMITS, resolveLimits, type Limits } from "@gunk/shared";

/** The Env vars that override a storage limit, and the limit each sets. */
export const LIMIT_VARS = {
  MAX_FILE_BYTES: "fileBytes",
  MAX_ITEM_BYTES: "itemBytes",
  MAX_DATA_BYTES: "dataBytes",
  MAX_BODY_BYTES: "bodyBytes",
} as const satisfies Record<string, keyof Limits>;

export type LimitVar = keyof typeof LIMIT_VARS;

// Binary units, as LIMITS uses (MB = 1024 * 1024). KiB/MiB/GiB spell the same.
const UNITS: Record<string, number> = {
  "": 1,
  b: 1,
  k: 1024,
  kb: 1024,
  kib: 1024,
  m: 1024 ** 2,
  mb: 1024 ** 2,
  mib: 1024 ** 2,
  g: 1024 ** 3,
  gb: 1024 ** 3,
  gib: 1024 ** 3,
  t: 1024 ** 4,
  tb: 1024 ** 4,
  tib: 1024 ** 4,
};

/**
 * A byte size: a positive integer (104857600, "104857600") or a number with a
 * unit ("500MB", "2.5 GB", "10gib"). Units are binary and case-insensitive.
 * Fractions round down to whole bytes. Throws RangeError on anything else,
 * zero and negatives included.
 */
export function parseByteSize(value: string | number): number {
  const fail = (): never => {
    throw new RangeError(`not a byte size: ${JSON.stringify(value)} (use a positive number of bytes, or e.g. "500MB", "10GB")`);
  };
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value) || value <= 0) fail();
    return value;
  }
  const m = /^\s*(\d+(?:\.\d+)?|\.\d+)\s*([a-z]*)\s*$/i.exec(value);
  if (!m) return fail();
  const unit = UNITS[m[2]!.toLowerCase()];
  if (unit === undefined) return fail();
  const bytes = Math.floor(Number(m[1]) * unit);
  if (!Number.isSafeInteger(bytes) || bytes <= 0) fail();
  return bytes;
}

/** The MAX_*_BYTES vars of Env (env.ts). */
export type LimitEnv = Partial<Record<LimitVar, string | number>>;

/**
 * The storage limits overridden in `env`. Unset or empty vars keep LIMITS. An
 * invalid var keeps LIMITS too, and is logged (once per isolate per value):
 * a typo shouldn't take the store down, and every too_large error names the
 * limit in force.
 */
export function limitOverrides(env: LimitEnv): Partial<Limits> {
  const out: { -readonly [K in keyof Limits]?: number } = {};
  for (const [name, key] of Object.entries(LIMIT_VARS) as [LimitVar, keyof Limits][]) {
    const raw = env[name];
    if (raw === undefined || raw === "") continue;
    try {
      out[key] = parseByteSize(raw);
    } catch (e) {
      const seen = `${name}=${String(raw)}`;
      if (!warned.has(seen)) {
        warned.add(seen);
        console.error(`${name}: ${(e as Error).message}; using the default, ${LIMITS[key]} bytes`);
      }
    }
  }
  return out;
}
const warned = new Set<string>();

/** LIMITS with env's storage overrides: a fresh object each call (ItemDO tests tighten their copy). */
export function envLimits(env: LimitEnv): Limits {
  return resolveLimits(limitOverrides(env));
}

/** The largest control-API JSON body (body + data + envelope) under `limits`. */
export function maxJsonBodyBytes(limits: Pick<Limits, "bodyBytes" | "dataBytes">): number {
  return limits.bodyBytes + limits.dataBytes + 1024 * 1024;
}
