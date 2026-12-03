// Everything live about one open item: the owner capability, the Yjs body over
// `<cap>/_yjs` (y-websocket), and the JSON socket over `<cap>/_ws` for data and
// presence. Created when the item page mounts, destroyed when it unmounts.
//
// It stops for good when the item is gone: `/open` answers 404 or 410, or a
// socket closes with 1001 (being deleted) or 4004 (not found). Then `onGone`
// listeners fire and the page shows the Missing view.

import { CLOSE } from "@toilet/shared";
import { WebsocketProvider } from "y-websocket";
import * as Y from "yjs";
import { Capability, isStale, wsUrl } from "../lib/cap";
import { isGoneClose } from "../lib/gone";
import { identity } from "../lib/identity";
import { JsonSocket } from "../lib/jsonws";
import { guardUnsaved } from "../lib/unsaved";
import { trackPending } from "./pending";

/** y-websocket's messageQueryAwareness (3), as a one-byte frame. */
const QUERY_AWARENESS = new Uint8Array([3]);

export type BodyStatus = "connecting" | "connected" | "disconnected";

export class ItemSession {
  readonly cap: Capability;
  readonly doc = new Y.Doc();
  readonly text = this.doc.getText("body");
  provider: WebsocketProvider | null = null;
  json: JsonSocket | null = null;
  /** Unmounted: nothing may connect again. */
  private destroyed = false;
  /** The item is gone: the sockets are down for good. */
  gone = false;
  private failures = 0;
  private goneListeners = new Set<() => void>();
  private cleanups: (() => void)[] = [];

  constructor(readonly id: string) {
    this.cap = new Capability(id);
    this.cap.onGone(() => this.markGone());
  }

  /** Called once, when the item turns out to be gone. */
  onGone(f: () => void): () => void {
    this.goneListeners.add(f);
    return () => void this.goneListeners.delete(f);
  }

  private get stopped(): boolean {
    return this.destroyed || this.gone;
  }

  async start(): Promise<void> {
    const { root } = await this.cap.ensure();
    if (this.stopped) return; // unmounted (or gone) while the capability was minted
    const me = identity();
    const provider = new WebsocketProvider(root.replace(/^http/, "ws"), "_yjs", this.doc, {
      // Cross-tab BroadcastChannel would hide server problems; everything goes over the socket.
      disableBc: true,
      maxBackoffTime: 5000,
    });
    provider.awareness.setLocalStateField("user", { name: me.name, color: me.color });
    provider.on("status", ({ status }: { status: string }) => {
      if (status !== "connected") return;
      this.failures = 0;
      // Ask for everyone's awareness now, rather than waiting up to 15 s for their renewals.
      provider.ws?.send(QUERY_AWARENESS);
    });
    // The server closes capability sockets with 4003 when the capability expires
    // or any share change bumps accessVersion; reconnects need a fresh one.
    // Unsynced local edits stay in the Y.Doc and go out on the resync.
    provider.on("connection-close", (event: CloseEvent | null) => {
      if (this.stopped) return;
      if (isGoneClose(event?.code)) return this.markGone();
      this.failures++;
      const st = this.cap.state;
      if (event?.code === CLOSE.forbidden) {
        // Hold the reconnect until the new capability is in. (Deferred: the
        // provider is still tearing this socket down when it emits.)
        queueMicrotask(() => provider.disconnect());
        this.failures = 0;
        void this.cap
          .refresh()
          .catch(() => {})
          .finally(() => {
            // The page may have unmounted (or the item gone) meanwhile: a
            // destroyed provider must not open a socket again.
            if (!this.stopped) provider.connect();
          });
        return;
      }
      // A socket refused at the upgrade (404 once the item is deleted) closes
      // with 1006; after a few, `/open` tells whether the item is gone.
      if (!st || isStale(st.expiresAt) || this.failures >= 3) {
        this.failures = 0;
        void this.cap.refresh().catch(() => {});
      }
    });
    this.cap.onChange((s) => {
      provider.serverUrl = s.root.replace(/^http/, "ws").replace(/\/+$/, "");
    });
    this.provider = provider;

    const pending = trackPending(this.doc, provider);
    this.cleanups.push(pending.stop, guardUnsaved(() => !this.stopped && pending.pending()));

    this.json = new JsonSocket(
      async () => wsUrl((await this.cap.ensure()).root, "_ws?subscribe=data,presence"),
      (attempts, code) => {
        if (isGoneClose(code)) return this.markGone();
        if (code === CLOSE.forbidden || attempts >= 2) void this.cap.refresh().catch(() => {});
      },
    );
    this.json.setPresence({ name: me.name, color: me.color, via: "web" });
  }

  private stopSockets(): void {
    for (const c of this.cleanups) c();
    this.cleanups = [];
    this.provider?.destroy();
    this.json?.close();
    this.cap.close();
  }

  private markGone(): void {
    if (this.stopped) return;
    this.gone = true;
    this.stopSockets();
    const ls = [...this.goneListeners];
    this.goneListeners.clear();
    for (const l of ls) l();
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.goneListeners.clear();
    this.stopSockets();
    this.doc.destroy();
  }
}
