// HTTP client for the control API (/api/*): bearer auth, attribution headers,
// and the error envelope turned into ApiError.

import { isErrorBody, type Json } from "@toilet/shared";
import type { Env } from "./config";

export class ApiError extends Error {
  override readonly name = "ApiError";
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: Record<string, unknown>,
    public hint?: string,
  ) {
    super(message);
  }
}

/** Env vars that name the agent thread a command runs in, first match wins. */
export const THREAD_VARS = ["TOILET_THREAD", "SUPEREGO_THREAD"] as const;

/** Toilet-Harness and Toilet-Thread (only when well-formed: printable ASCII, no spaces). */
export function attributionHeaders(env: Env = process.env): Record<string, string> {
  const h: Record<string, string> = { "Toilet-Harness": clean(env.TOILET_HARNESS, 64) ?? "cli" };
  for (const v of THREAD_VARS) {
    const t = clean(env[v], 128);
    if (t) {
      h["Toilet-Thread"] = t;
      break;
    }
  }
  return h;
}

function clean(v: string | undefined, max: number): string | undefined {
  const t = v?.trim();
  return t && t.length <= max && /^[\x21-\x7e]+$/.test(t) ? t : undefined;
}

export type RequestOpts = {
  json?: unknown;
  body?: string | Blob | Uint8Array | ReadableStream | null;
  headers?: Record<string, string>;
  query?: Record<string, string | number | boolean | undefined>;
};

export class Client {
  constructor(
    readonly baseUrl: string,
    private readonly token: string | null,
    private readonly extraHeaders: Record<string, string> = attributionHeaders(),
  ) {}

  url(path: string, query?: RequestOpts["query"]): string {
    const u = new URL(this.baseUrl + path);
    for (const [k, v] of Object.entries(query ?? {})) if (v !== undefined) u.searchParams.set(k, String(v));
    return u.toString();
  }

  /** Raw request; throws ApiError for a non-2xx answer. */
  async request(method: string, path: string, opts: RequestOpts = {}): Promise<Response> {
    const headers: Record<string, string> = { ...this.extraHeaders, ...opts.headers };
    if (this.token) headers.Authorization = `Bearer ${this.token}`;
    let body = opts.body ?? null;
    if (opts.json !== undefined) {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify(opts.json);
    }
    let res: Response;
    try {
      res = await fetch(this.url(path, opts.query), { method, headers, body, redirect: "manual" });
    } catch (e) {
      throw new ApiError(0, "network", `can't reach ${this.baseUrl}: ${(e as Error).message}`);
    }
    if (res.status >= 200 && res.status < 300) return res;
    throw await toApiError(res);
  }

  async json<T = Json>(method: string, path: string, opts: RequestOpts = {}): Promise<T> {
    const res = await this.request(method, path, opts);
    return (await res.json()) as T;
  }
}

export async function toApiError(res: Response): Promise<ApiError> {
  const text = await res.text().catch(() => "");
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    // not JSON
  }
  if (isErrorBody(parsed)) {
    const e = parsed.error;
    return new ApiError(res.status, e.code, e.message, e.details);
  }
  const msg = text.trim().slice(0, 200) || res.statusText || `HTTP ${res.status}`;
  return new ApiError(res.status, `http_${res.status}`, msg);
}

/** `/api/items/<item>` with the item escaped. */
export function itemPath(item: string, rest = ""): string {
  return `/api/items/${encodeURIComponent(item)}${rest}`;
}

/** URL path of a JSON pointer below `…/data`: tokens percent-encoded, `~0`/`~1` kept. */
export function pointerPath(ptr: string): string {
  if (ptr === "") return "";
  return ptr
    .split("/")
    .map((t) => encodeURIComponent(t))
    .join("/");
}

/** URL path of a file path: each segment percent-encoded. */
export function filePath(path: string): string {
  return path.split("/").map(encodeURIComponent).join("/");
}
