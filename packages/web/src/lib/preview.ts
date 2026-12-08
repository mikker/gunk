// The dashboard's live app previews (pages/AppPreview): each app card frames
// its app at a desktop size, scaled down. Pure parts here: the scale, a cap on
// how many previews load at once, and a cache of the read capabilities they
// load through, so a card that re-mounts (a filter, a search) doesn't mint
// another.

import type { Opened } from "./api";

/** The size an app is laid out at before it's scaled into the card. */
export const FRAME_W = 960;
export const FRAME_H = 600;

/** Previews loading at once: each one mints a capability and boots an app. */
export const MAX_LOADING = 3;

/** A preview that hasn't fired `load` by then gives up its slot (it may still finish). */
export const LOAD_TIMEOUT_MS = 8_000;

/** The scale that fits a FRAME_W-wide app into a box `width` px wide. */
export function previewScale(width: number): number {
  return width > 0 ? width / FRAME_W : 0;
}

/** Runs at most `max` tasks at once, the rest in the order they came. */
export function limiter(max: number): <T>(task: () => Promise<T>) => Promise<T> {
  let running = 0;
  const waiting: (() => void)[] = [];
  const next = () => {
    running--;
    waiting.shift()?.();
  };
  return <T>(task: () => Promise<T>) =>
    new Promise<T>((resolve, reject) => {
      const go = () => {
        running++;
        task().then(resolve, reject).finally(next);
      };
      if (running < max) go();
      else waiting.push(go);
    });
}

/**
 * Read capabilities by item, kept until a minute before they expire. A failed
 * mint isn't kept, so the next mount tries again.
 */
export function capCache(open: (id: string) => Promise<Opened>, now: () => number = Date.now): (id: string) => Promise<string> {
  const caps = new Map<string, Promise<Opened>>();
  const mint = (id: string) => {
    const p = open(id);
    caps.set(id, p);
    p.catch(() => caps.get(id) === p && caps.delete(id));
    return p;
  };
  return async (id) => {
    const o = await (caps.get(id) ?? mint(id));
    return Date.parse(o.expiresAt) - now() > 60_000 ? o.url : (await mint(id)).url;
  };
}
