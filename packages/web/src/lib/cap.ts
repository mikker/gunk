// The owner capability for an item (PLAN §4.2): `POST /api/items/:id/open` mints
// a `/c/<cap>/` root valid for an hour. The editor's sockets, preview images and
// file links all go through it, so it is refreshed ahead of expiry, and when a
// socket says it no longer works (onSocketClose): a share change bumps
// accessVersion, which fences HTTP and closes the sockets with 4003.

import { CLOSE, type CapabilityRole, itemRootOf, relaunchTarget } from "@gunk/shared";
import { ApiError, openBest } from "./api";
import { isGoneError } from "./gone";

/** Refresh this long before expiry; a short-lived capability, at 80% of its life. */
export const REFRESH_AHEAD_MS = 5 * 60_000;
const MIN_DELAY_MS = 5_000;

/** Sockets that failed to open this many times in a row ask for a fresh capability (or learn from `/open` the item is gone). */
export const FAILURES_BEFORE_REFRESH = 3;

export type CapState = { root: string; expiresAt: number; role: CapabilityRole };

export function refreshDelay(expiresAt: number, now: number = Date.now()): number {
  const left = expiresAt - now;
  return Math.max(MIN_DELAY_MS, left - Math.min(REFRESH_AHEAD_MS, left * 0.2));
}

export function isStale(expiresAt: number, now: number = Date.now(), slackMs = 60_000): boolean {
  return expiresAt - now < slackMs;
}

/** The app URL under a fresh capability (`/open`'s url), at the sub-path a relaunch asked for (shared relaunch.ts). */
export function appUrl(openUrl: string, subPath: string | null): string {
  const root = itemRootOf(new URL(openUrl).pathname);
  if (!root?.startsWith("/c/")) throw new Error("not a capability URL");
  return new URL(relaunchTarget(root.slice("/c/".length), subPath), openUrl).href;
}

/** `http(s)://host/c/<cap>/` -> `ws(s)://host/c/<cap>/<name>` */
export function wsUrl(root: string, name: string): string {
  return root.replace(/^http/, "ws") + name;
}

export class Capability {
  state: CapState | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private inflight: Promise<CapState> | null = null;
  private listeners = new Set<(s: CapState) => void>();
  private goneListeners = new Set<() => void>();
  private closed = false;
  /** Set once `/open` answered 404 or 410: the item is gone, and nothing retries. */
  gone = false;

  constructor(readonly itemId: string) {}

  get root(): string | null {
    return this.state?.root ?? null;
  }

  /** The socket URL for `name` under the current capability (after ensure). */
  wsUrl(name: string): string {
    if (!this.state) throw new Error("no capability yet");
    return wsUrl(this.state.root, name);
  }

  /**
   * The one rule for a socket that closed (or never opened) after `attempts`
   * tries in a row: mint a fresh capability when the server fenced this one
   * (4003: expired, or a share change), when it is about to expire, or after a
   * few failures (a socket refused at the upgrade closes with 1006; `/open`
   * then says whether the item is gone). Returns the refresh, or null: just retry.
   */
  onSocketClose(code: number | null, attempts: number): Promise<CapState> | null {
    const stale = !this.state || isStale(this.state.expiresAt);
    if (code !== CLOSE.forbidden && !stale && attempts < FAILURES_BEFORE_REFRESH) return null;
    return this.refresh();
  }

  onChange(f: (s: CapState) => void): () => void {
    this.listeners.add(f);
    return () => void this.listeners.delete(f);
  }

  /** Called once, when `/open` says the item is gone (404 or 410). */
  onGone(f: () => void): () => void {
    this.goneListeners.add(f);
    return () => void this.goneListeners.delete(f);
  }

  /** Mints a fresh capability (deduplicated while one is in flight). */
  refresh(): Promise<CapState> {
    if (this.gone) return Promise.reject(new ApiError(410, "gone", "The item is gone."));
    if (this.inflight) return this.inflight;
    // A viewer can't open a write capability; openBest falls back to read.
    this.inflight = openBest(this.itemId)
      .then((r) => {
        const s: CapState = { root: r.url, expiresAt: Date.parse(r.expiresAt), role: r.role };
        this.state = s;
        this.schedule();
        for (const l of this.listeners) l(s);
        return s;
      })
      .catch((e: unknown) => {
        if (isGoneError(e) && !this.gone) {
          this.gone = true;
          const gone = [...this.goneListeners];
          this.close();
          for (const l of gone) l();
        }
        throw e;
      })
      .finally(() => {
        this.inflight = null;
      });
    return this.inflight;
  }

  /** Refreshes only when missing or about to expire; waits for a refresh in flight. */
  async ensure(): Promise<CapState> {
    if (this.inflight) return this.inflight;
    if (this.state && !isStale(this.state.expiresAt)) return this.state;
    return this.refresh();
  }

  close(): void {
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    this.listeners.clear();
    this.goneListeners.clear();
  }

  private schedule(): void {
    if (this.timer) clearTimeout(this.timer);
    if (this.closed || !this.state) return;
    this.timer = setTimeout(() => void this.refresh().catch(() => this.retryLater()), refreshDelay(this.state.expiresAt));
  }

  private retryLater(): void {
    if (this.closed || this.gone) return;
    this.timer = setTimeout(() => void this.refresh().catch(() => this.retryLater()), 30_000);
  }
}
