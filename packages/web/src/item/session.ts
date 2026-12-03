// Everything live about one open item: the owner capability, the Yjs body over
// `<cap>/_yjs` (y-websocket), and the JSON socket over `<cap>/_ws` for data and
// presence. Created when the item page mounts, destroyed when it unmounts.

import { CLOSE } from "@toilet/shared";
import { WebsocketProvider } from "y-websocket";
import * as Y from "yjs";
import { Capability, isStale, wsUrl } from "../lib/cap";
import { identity } from "../lib/identity";
import { JsonSocket } from "../lib/jsonws";

/** y-websocket's messageQueryAwareness (3), as a one-byte frame. */
const QUERY_AWARENESS = new Uint8Array([3]);

export type BodyStatus = "connecting" | "connected" | "disconnected";

export class ItemSession {
  readonly cap: Capability;
  readonly doc = new Y.Doc();
  readonly text = this.doc.getText("body");
  provider: WebsocketProvider | null = null;
  json: JsonSocket | null = null;
  private failures = 0;

  constructor(readonly id: string) {
    this.cap = new Capability(id);
  }

  async start(): Promise<void> {
    const { root } = await this.cap.ensure();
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
          .finally(() => provider.connect());
        return;
      }
      if (!st || isStale(st.expiresAt) || this.failures >= 3) {
        this.failures = 0;
        void this.cap.refresh().catch(() => {});
      }
    });
    this.cap.onChange((s) => {
      provider.serverUrl = s.root.replace(/^http/, "ws").replace(/\/+$/, "");
    });
    this.provider = provider;

    this.json = new JsonSocket(
      async () => wsUrl((await this.cap.ensure()).root, "_ws?subscribe=data,presence"),
      (attempts, code) => {
        if (code === CLOSE.forbidden || attempts >= 2) void this.cap.refresh().catch(() => {});
      },
    );
    this.json.setPresence({ name: me.name, color: me.color, via: "web" });
  }

  destroy(): void {
    this.provider?.destroy();
    this.json?.close();
    this.cap.close();
    this.doc.destroy();
  }
}
