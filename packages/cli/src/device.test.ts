import { afterEach, expect, test } from "bun:test";
import { ApiError, Client } from "./client";
import { type DeviceStart, pollDevice, pollState, startDevice } from "./device";
import { apiError, type MockServer, mockServer } from "./testing";

let server: MockServer | null = null;
afterEach(() => {
  server?.stop();
  server = null;
});

const START: DeviceStart = { deviceCode: "dc_secret", userCode: "BCDF-GHJK", verificationUrl: "http://x/_/device?code=BCDF-GHJK", interval: 5, expiresIn: 600 };

/** A fake clock: sleeping advances it. */
function clock() {
  let t = 1_000_000;
  const slept: number[] = [];
  return { slept, now: () => t, sleep: async (ms: number) => void (slept.push(ms), (t += ms)) };
}

test("pollState reads every way the server says 'not yet'", () => {
  expect(pollState(new ApiError(400, "bad_request", "x", { reason: "authorization_pending" }))).toBe("pending");
  expect(pollState(new ApiError(400, "authorization_pending", "x"))).toBe("pending");
  expect(pollState(new ApiError(429, "rate_limited", "x"))).toBe("slow_down");
  expect(pollState(new ApiError(400, "bad_request", "x", { reason: "slow_down" }))).toBe("slow_down");
  expect(pollState(new ApiError(403, "forbidden", "x", { reason: "denied" }))).toBe("denied");
  expect(pollState(new ApiError(410, "gone", "x"))).toBe("expired");
  expect(pollState(new ApiError(0, "network", "x"))).toBe("pending");
  expect(pollState({ status: "pending" })).toBe("pending");
  expect(pollState({ status: "expired" })).toBe("expired");
  expect(pollState(new ApiError(500, "internal", "x"))).toBeNull();
});

test("startDevice sends the client name and scope, and fills in defaults", async () => {
  server = mockServer({ "POST /api/auth/device": () => ({ deviceCode: "d", userCode: "BCDF-GHJK", verificationUrl: "http://x/_/device" }) });
  const r = await startDevice(new Client(server.url, null), "goop cli on box", "admin");
  expect(server.calls[0]!.body).toEqual({ clientName: "goop cli on box", scope: "admin" });
  expect(server.calls[0]!.headers.get("authorization")).toBeNull();
  expect(r.interval).toBe(5);
  expect(r.expiresIn).toBe(600);
  await startDevice(new Client(server.url, null), "n");
  expect(server.calls[1]!.body).toEqual({ clientName: "n" });
});

test("pollDevice waits the interval, backs off on slow_down, and returns the token once", async () => {
  const answers: (() => Response | object)[] = [
    () => apiError(400, "bad_request", "pending", { reason: "authorization_pending" }),
    () => apiError(400, "bad_request", "slow", { reason: "slow_down" }),
    () => ({ status: "pending" }),
    () => ({ token: "gp_new", user: { id: "usr_x", name: "Ada" } }),
  ];
  server = mockServer({ "POST /api/auth/device/token": () => answers.shift()!() });
  const c = clock();
  const r = await pollDevice(new Client(server.url, null), START, c);
  expect(r).toEqual({ token: "gp_new", user: { id: "usr_x", name: "Ada" } });
  expect(c.slept).toEqual([5000, 5000, 10_000, 10_000]);
  expect(server.calls.every((x) => x.body.deviceCode === "dc_secret")).toBe(true);
});

test("pollDevice: denied and expired end it; the deadline too; other errors pass through", async () => {
  server = mockServer({ "POST /api/auth/device/token": () => apiError(400, "bad_request", "no", { reason: "denied" }) });
  const client = new Client(server.url, null);
  await expect(pollDevice(client, START, clock())).rejects.toThrow("denied");
  server.on("POST /api/auth/device/token", () => apiError(410, "gone", "expired"));
  await expect(pollDevice(client, START, clock())).rejects.toThrow("expired");
  server.on("POST /api/auth/device/token", () => apiError(400, "bad_request", "pending", { reason: "authorization_pending" }));
  const c = clock();
  await expect(pollDevice(client, { ...START, expiresIn: 12 }, c)).rejects.toThrow("expired before anyone approved it");
  expect(c.slept.length).toBe(3);
  server.on("POST /api/auth/device/token", () => apiError(500, "internal", "boom"));
  await expect(pollDevice(client, START, clock())).rejects.toThrow("boom");
});
