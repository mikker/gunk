// Boots a server unless TOILET_E2E_URL names one, and logs the owner in once
// (the login limiter allows 5 a minute per IP). Tests read both from the env.

import { SECRETS, useServer } from "../lib/server";

export default async function globalSetup(): Promise<() => Promise<void>> {
  const server = await useServer();
  process.env.TOILET_E2E_URL = server.base;
  const res = await fetch(`${server.base}/api/session`, {
    method: "POST",
    headers: { Origin: server.base, "Sec-Fetch-Site": "same-origin", "Content-Type": "application/json" },
    body: JSON.stringify({ password: SECRETS.OWNER_PASSWORD }),
    signal: AbortSignal.timeout(15_000),
  });
  const cookie = /^gunk_session=([^;]+)/.exec(res.headers.get("set-cookie") ?? "")?.[1];
  if (res.status !== 200 || !cookie) throw new Error(`owner login failed: ${res.status} ${await res.text()}`);
  process.env.TOILET_E2E_COOKIE = cookie;
  return server.stop;
}
