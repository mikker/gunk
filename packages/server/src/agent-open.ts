// Opening AgentDO's Harness, with a backoff when it keeps failing. Before the
// open, AgentDO arms a fallback alarm a heartbeat out, so an object whose open
// fails is started again. One that fails every time (a storage or migration
// fault that won't clear) would then wake every minute for good: so each
// failure in a row pushes that alarm further out, from 5 minutes to an hour,
// and only the first is logged.
//
// The count is a key in the object's KV storage: the Harness isn't open, so
// there is no pi-durable commit it could interleave with (agent-state.ts).

/** Where the failures in a row are counted. */
export const OPEN_FAILURES_KEY = "gunk.agent.openFailures";

const FIRST_RETRY_MS = 5 * 60_000;
const MAX_RETRY_MS = 60 * 60_000;

/** When to try again after `failures` failed opens in a row (1 or more): 5, 10, 20, 40, then 60 minutes. */
export function openRetryMs(failures: number): number {
  return Math.min(MAX_RETRY_MS, FIRST_RETRY_MS * 2 ** Math.max(0, failures - 1));
}

type Storage = Pick<DurableObjectStorage, "get" | "put" | "delete" | "setAlarm">;

/** Runs `open`; on a throw counts it, arms the next try, logs the first, and throws on. */
export async function openWithBackoff<T>(storage: Storage, open: () => Promise<T>, now: () => number = Date.now): Promise<T> {
  let opened: T;
  try {
    opened = await open();
  } catch (e) {
    const failures = ((await storage.get<number>(OPEN_FAILURES_KEY)) ?? 0) + 1;
    await storage.put(OPEN_FAILURES_KEY, failures);
    await storage.setAlarm(now() + openRetryMs(failures));
    if (failures === 1) console.error("agent open failed; retrying with backoff", String(e));
    throw e;
  }
  if ((await storage.get<number>(OPEN_FAILURES_KEY)) !== undefined) await storage.delete(OPEN_FAILURES_KEY);
  return opened;
}
