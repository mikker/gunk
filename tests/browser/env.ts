// What global-setup.ts left in the env, for the specs.

import type { BrowserContext, ConsoleMessage } from "@playwright/test";
import { Api } from "../lib/api";

export function base(): string {
  const url = process.env.GUNK_E2E_URL;
  if (!url) throw new Error("GUNK_E2E_URL is not set (global-setup.ts sets it)");
  return url;
}

export function api(): Api {
  return new Api(base());
}

/** Logs the browser context in as the owner (the session cookie from global setup). */
export async function logIn(context: BrowserContext): Promise<void> {
  const value = process.env.GUNK_E2E_COOKIE;
  if (!value) throw new Error("GUNK_E2E_COOKIE is not set (global-setup.ts sets it)");
  await context.addCookies([{ name: "gunk_session", value, url: base(), httpOnly: true, sameSite: "Lax" }]);
}

/**
 * True for a console message from an app previewed on a dashboard card (a /c/
 * frame inside a /_/ page): what the app logs isn't the UI's error. Chromium
 * also logs one there when an app tries to focus itself, which a preview may not.
 */
export function fromPreview(m: ConsoleMessage): boolean {
  const at = (u: string | undefined) => (u ? new URL(u, "http://x").pathname : "");
  return at(m.location().url).startsWith("/c/") && at(m.page()?.url()).startsWith("/_/");
}
