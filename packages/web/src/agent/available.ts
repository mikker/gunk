// Whether to offer the agent at all (PLAN-AGENT §3: hidden without a model key).
// In the item page's chunk; the drawer and its socket (live.ts) are their own.

import { Api } from "../lib/api";

let availability: { uid: string; at: number; available: boolean } | null = null;
// Short, so a key set in Settings in this tab shows the agent soon after.
const AVAILABILITY_MS = 30_000;
const availabilityListeners = new Set<() => void>();

/**
 * Whether `uid` has an agent: GET /api/agent/key names the key it runs on (`active`, theirs or the org's), null
 * when there's none or the agent is off. Remembered briefly per tab.
 */
export async function agentAvailable(uid: string): Promise<boolean> {
  if (availability?.uid === uid && Date.now() - availability.at < AVAILABILITY_MS) return availability.available;
  try {
    const available = (await Api.agentKey()).active !== null;
    setAvailable(uid, available);
    return available;
  } catch {
    // Offline, or signed out: don't offer it now, and ask again next time.
    return false;
  }
}

export function setAvailable(uid: string, available: boolean): void {
  availability = { uid, at: Date.now(), available };
  for (const l of availabilityListeners) l();
}

export function subscribeAvailability(l: () => void): () => void {
  availabilityListeners.add(l);
  return () => void availabilityListeners.delete(l);
}

