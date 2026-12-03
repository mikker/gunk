// When an item is gone for good: deleted, expired or never there. The item page
// stops reconnecting and shows the Missing view.

import { CLOSE } from "@toilet/shared";
import { ApiError } from "./api";

/** A 404 or 410 from the API: the item doesn't exist (any more). */
export function isGoneError(e: unknown): boolean {
  return e instanceof ApiError && (e.status === 404 || e.status === 410);
}

/** A socket close that means the item is gone: 1001 (being deleted) or 4004 (not found). */
export function isGoneClose(code: number | null | undefined): boolean {
  return code === CLOSE.goingAway || code === CLOSE.notFound;
}
