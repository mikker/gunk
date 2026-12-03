// What global-setup.ts left in the env, for the specs.

import type { BrowserContext } from "@playwright/test";
import { Api } from "../lib/api";

export function base(): string {
  const url = process.env.TOILET_E2E_URL;
  if (!url) throw new Error("TOILET_E2E_URL is not set (global-setup.ts sets it)");
  return url;
}

export function api(): Api {
  return new Api(base());
}

/** Logs the browser context in as the owner (the session cookie from global setup). */
export async function logIn(context: BrowserContext): Promise<void> {
  const value = process.env.TOILET_E2E_COOKIE;
  if (!value) throw new Error("TOILET_E2E_COOKIE is not set (global-setup.ts sets it)");
  await context.addCookies([{ name: "gunk_session", value, url: base(), httpOnly: true, sameSite: "Lax" }]);
}
