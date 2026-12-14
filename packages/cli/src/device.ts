// The CLI device flow (PLAN-AUTH §2.6): ask the server for a code, have a
// person approve it in the browser, poll until the token arrives (once).

import type { TokenScope, UserRecord } from "@goop/shared";
import { ApiError, type Client } from "./client";

export type DeviceStart = {
  deviceCode: string;
  userCode: string;
  verificationUrl: string;
  /** Seconds between polls. */
  interval: number;
  /** Seconds until the code expires. */
  expiresIn: number;
};

export type DeviceToken = { token: string; user?: Partial<UserRecord> };

export async function startDevice(client: Client, clientName: string, scope?: TokenScope): Promise<DeviceStart> {
  const r = await client.json<DeviceStart>("POST", "/api/auth/device", { json: scope ? { clientName, scope } : { clientName } });
  if (!r.deviceCode || !r.userCode || !r.verificationUrl) throw new Error("the server's device-login answer is missing its code or URL");
  return { ...r, interval: typeof r.interval === "number" && r.interval >= 0 ? r.interval : 5, expiresIn: r.expiresIn > 0 ? r.expiresIn : 600 };
}

/** How a poll answered: the token, or why not yet. */
export type PollState = "pending" | "slow_down" | "denied" | "expired";

/** Reads a non-token answer: `400 { error: { details: { reason } } }`, or a 200 `{ status }`. */
export function pollState(e: unknown): PollState | null {
  let reason: unknown;
  if (e instanceof ApiError) {
    if (e.status === 0) return "pending"; // a network blip: keep polling until the deadline
    reason = e.details?.reason ?? e.code;
  } else if (e && typeof e === "object") {
    reason = (e as { status?: unknown }).status;
  }
  switch (reason) {
    case "authorization_pending":
    case "pending":
    case "approved": // approved but not yet minted
      return "pending";
    case "slow_down":
    case "rate_limited":
      return "slow_down";
    case "denied":
    case "access_denied":
      return "denied";
    case "expired":
    case "expired_token":
    case "gone":
      return "expired";
    default:
      return null;
  }
}

export type PollOpts = {
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
};

/** Polls POST /api/auth/device/token every `interval` (plus 5 s per slow_down) until it has the token. */
export async function pollDevice(client: Client, start: DeviceStart, opts: PollOpts = {}): Promise<DeviceToken> {
  const sleep = opts.sleep ?? ((ms: number) => Bun.sleep(ms));
  const now = opts.now ?? Date.now;
  const deadline = now() + start.expiresIn * 1000;
  let interval = start.interval * 1000;
  for (;;) {
    await sleep(interval);
    if (now() > deadline) throw expired();
    let state: PollState | null;
    try {
      const r = await client.json<DeviceToken & { status?: string }>("POST", "/api/auth/device/token", { json: { deviceCode: start.deviceCode } });
      if (typeof r.token === "string" && r.token) return r;
      state = pollState(r);
      if (!state) throw new Error(`unexpected answer while waiting for approval: ${JSON.stringify(r)}`);
    } catch (e) {
      state = pollState(e);
      if (!state) throw e;
    }
    if (state === "slow_down") interval += 5000;
    else if (state === "denied") throw new ApiError(403, "denied", "the login was denied in the browser");
    else if (state === "expired") throw expired();
  }
}

function expired(): ApiError {
  return new ApiError(410, "expired", "the login code expired before anyone approved it", undefined, "run `goop login <url>` again");
}
