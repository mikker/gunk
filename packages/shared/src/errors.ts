// The HTTP error envelope, used by every JSON error response (/api, /mcp
// transport errors, the artifact facade):
//
//   HTTP/1.1 409 Conflict
//   Content-Type: application/json
//   { "error": { "code": "conflict", "message": "…", "details"?: {…} } }

export const ERROR_STATUS = {
  bad_request: 400,
  unauthorized: 401,
  forbidden: 403,
  read_only: 403,
  not_found: 404,
  method_not_allowed: 405,
  conflict: 409,
  gone: 410,
  too_large: 413,
  precondition_required: 428,
  rate_limited: 429,
  internal: 500,
  not_implemented: 501,
} as const satisfies Record<string, number>;

export type ErrorCode = keyof typeof ERROR_STATUS;

export type ErrorBody = {
  error: {
    code: ErrorCode;
    message: string;
    details?: Record<string, unknown>;
  };
};

/** An error that carries its envelope. Throw it in handlers; turn it into a Response at the edge. */
export class GunkError extends Error {
  override readonly name = "GunkError";
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
  }

  get status(): number {
    return ERROR_STATUS[this.code];
  }

  toBody(): ErrorBody {
    return { error: { code: this.code, message: this.message, ...(this.details ? { details: this.details } : {}) } };
  }
}

export function errorBody(code: ErrorCode, message: string, details?: Record<string, unknown>): ErrorBody {
  return new GunkError(code, message, details).toBody();
}

/** A JSON error Response. Extra headers (e.g. the artifact header policy) can be passed in. */
export function errorResponse(
  code: ErrorCode,
  message: string,
  init?: { details?: Record<string, unknown>; headers?: ConstructorParameters<typeof Headers>[0] },
): Response {
  const headers = new Headers(init?.headers);
  headers.set("Content-Type", "application/json; charset=utf-8");
  return new Response(JSON.stringify(errorBody(code, message, init?.details)), {
    status: ERROR_STATUS[code],
    headers,
  });
}

/** A JSON error Response for an RpcResult's error (rpc.ts RpcError has this shape). */
export function rpcErrorResponse(e: { code: ErrorCode; message: string; details?: Record<string, unknown> }): Response {
  return errorResponse(e.code, e.message, e.details ? { details: e.details } : undefined);
}

export function isErrorBody(v: unknown): v is ErrorBody {
  if (typeof v !== "object" || v === null) return false;
  const e = (v as { error?: unknown }).error;
  return (
    typeof e === "object" &&
    e !== null &&
    typeof (e as { code?: unknown }).code === "string" &&
    (e as { code: string }).code in ERROR_STATUS &&
    typeof (e as { message?: unknown }).message === "string"
  );
}
