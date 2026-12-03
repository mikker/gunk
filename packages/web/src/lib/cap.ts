// The owner capability for an item (PLAN §4.2): `POST /api/items/:id/open` mints
// a `/c/<cap>/` root valid for an hour. The editor's sockets, preview images and
// file links all go through it, so it is refreshed ahead of expiry, after a share
// change (which bumps accessVersion and fences HTTP), and on a failed reconnect.

import { Api } from "./api";

/** Refresh this long before expiry; a short-lived capability, at 80% of its life. */
export const REFRESH_AHEAD_MS = 5 * 60_000;
const MIN_DELAY_MS = 5_000;

export type CapState = { root: string; expiresAt: number };

export function refreshDelay(expiresAt: number, now: number = Date.now()): number {
  const left = expiresAt - now;
  return Math.max(MIN_DELAY_MS, left - Math.min(REFRESH_AHEAD_MS, left * 0.2));
}

export function isStale(expiresAt: number, now: number = Date.now(), slackMs = 60_000): boolean {
  return expiresAt - now < slackMs;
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
  private closed = false;

  constructor(readonly itemId: string) {}

  get root(): string | null {
    return this.state?.root ?? null;
  }

  onChange(f: (s: CapState) => void): () => void {
    this.listeners.add(f);
    return () => void this.listeners.delete(f);
  }

  /** Mints a fresh capability (deduplicated while one is in flight). */
  refresh(): Promise<CapState> {
    if (this.inflight) return this.inflight;
    this.inflight = Api.open(this.itemId, "write")
      .then((r) => {
        const s = { root: r.url, expiresAt: Date.parse(r.expiresAt) };
        this.state = s;
        this.schedule();
        for (const l of this.listeners) l(s);
        return s;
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
  }

  private schedule(): void {
    if (this.timer) clearTimeout(this.timer);
    if (this.closed || !this.state) return;
    this.timer = setTimeout(() => void this.refresh().catch(() => this.retryLater()), refreshDelay(this.state.expiresAt));
  }

  private retryLater(): void {
    if (this.closed) return;
    this.timer = setTimeout(() => void this.refresh().catch(() => this.retryLater()), 30_000);
  }
}
