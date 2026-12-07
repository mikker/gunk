// Per-request context and small helpers shared by the route handlers.

import {
  errorResponse,
  INDEX_DO_NAME,
  LIMITS,
  type IndexDORpc,
  type Limits,
  type ItemDORpc,
  type RpcError,
  type SigningKey,
  GunkError,
} from "@gunk/shared";
import {
  createLoginGate,
  createRateLimiter,
  type RateLimiter,
  createTokenVerifier,
  LOGIN_GLOBAL_PER_MINUTE,
  LOGIN_SLOW_MS,
  type LoginGate,
  publicOrigin,
  signingKey,
  type TokenVerifier,
} from "./auth";
import type { Env } from "./env";
import { PRIVATE_CACHE } from "./headers";
import type { IndexDO } from "./index-do";
import { envLimits, maxJsonBodyBytes } from "./limits";
import { createPrincipalCache, createTeamCache, type PrincipalCache, type TeamCache } from "./principals";

export type Ctx = {
  request: Request;
  env: Env;
  exec: ExecutionContext;
  url: URL;
  /** The origin browsers use (PUBLIC_ORIGIN, else url.origin): for Origin checks, `Secure` and every URL handed out. */
  origin: string;
  /** The imported SIGNING_KEY (lazy: routes that don't sign answer without it). */
  key: () => Promise<SigningKey>;
  /** Isolate-wide state (token cache, login limiter). */
  state: IsolateState;
  /** LIMITS with this deployment's storage overrides (MAX_*_BYTES, limits.ts). */
  limits: Limits;
};

export type IsolateState = {
  tokens: TokenVerifier;
  logins: LoginGate;
  principals: PrincipalCache;
  /** Team liveness for team service tokens. */
  teams: TeamCache;
  /** POST /api/auth/device per client IP (DEVICE_STARTS_PER_MINUTE). */
  devices: RateLimiter;
};

/** Device-flow starts per client IP per minute. */
export const DEVICE_STARTS_PER_MINUTE = 10;

let isolate: IsolateState | null = null;

/** State kept in Worker memory for the isolate's life. */
export function isolateState(): IsolateState {
  isolate ??= {
    tokens: createTokenVerifier(),
    logins: createLoginGate({
      perKey: LIMITS.loginAttemptsPerMinute,
      global: LOGIN_GLOBAL_PER_MINUTE,
      windowMs: 60_000,
      slowMs: LOGIN_SLOW_MS,
    }),
    principals: createPrincipalCache(),
    teams: createTeamCache(),
    devices: createRateLimiter(DEVICE_STARTS_PER_MINUTE, 60_000),
  };
  return isolate;
}

export function makeCtx(request: Request, env: Env, exec: ExecutionContext): Ctx {
  const url = new URL(request.url);
  return {
    request,
    env,
    exec,
    url,
    origin: publicOrigin(env.PUBLIC_ORIGIN, url),
    key: () => signingKey(env.SIGNING_KEY),
    state: isolateState(),
    limits: envLimits(env),
  };
}

/**
 * The ItemDO for a VERIFIED id (verifyId, or a verified capability). Never call
 * this with an unchecked ID (D7). Typed as the frozen interface rather than the
 * class, so a test double can stand in.
 */
export function itemStub(env: Env, id: string): ItemDORpc {
  return env.ITEMS.get(env.ITEMS.idFromName(id)) as unknown as ItemDORpc;
}

/** IndexDO's helpers beyond the frozen IndexDORpc (lookups for the Worker's permission checks). */
export type IndexExtras = Pick<IndexDO, "getToken" | "getInvite" | "passwordHashOf" | "verifiedEmailUser" | "markEmailVerified" | "teamLive">;

export function indexStub(env: Env): IndexDORpc & IndexExtras {
  return env.INDEX.get(env.INDEX.idFromName(INDEX_DO_NAME)) as unknown as IndexDORpc & IndexExtras;
}

/** A private JSON response. */
export function json(value: unknown, status = 200, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": PRIVATE_CACHE, ...headers },
  });
}

export function rpcError(e: RpcError): Response {
  return errorResponse(e.code, e.message, e.details ? { details: e.details } : undefined);
}

/** Unwraps an RpcResult, throwing its error as a GunkError. */
export function unwrap<T>(r: { ok: true; value: T } | { ok: false; error: RpcError }): T {
  if (r.ok) return r.value;
  throw new GunkError(r.error.code, r.error.message, r.error.details);
}

/** Largest JSON request body the control API reads by default (body 5 MB + data 2 MB + envelope). */
const MAX_JSON_BODY = maxJsonBodyBytes(LIMITS);

/**
 * Reads a JSON object body. Throws bad_request / too_large. An empty body is {}.
 * Routes that carry a body and data pass maxJsonBodyBytes(c.limits).
 */
export async function readJsonObject(request: Request, max = MAX_JSON_BODY): Promise<Record<string, unknown>> {
  const len = Number(request.headers.get("Content-Length") ?? "0");
  if (len > max) throw new GunkError("too_large", "request body too large");
  const text = await request.text();
  if (text.length > max) throw new GunkError("too_large", "request body too large");
  if (text.trim() === "") return {};
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    throw new GunkError("bad_request", "body must be JSON");
  }
  if (typeof v !== "object" || v === null || Array.isArray(v)) throw new GunkError("bad_request", "body must be a JSON object");
  return v as Record<string, unknown>;
}
