// Everything live about one open item: the owner capability, the Yjs body over
// `<cap>/_yjs` (y-websocket), and the JSON socket over `<cap>/_ws` for data and
// presence. Created when the item page mounts, destroyed when it unmounts.
//
// It stops for good when the item is gone: `/open` answers 404 or 410, or a
// socket closes with 4004 (deleted, expired or not found). Then `onGone`
// listeners fire and the page shows the Missing view.

import { WebsocketProvider } from "y-websocket";
import * as Y from "yjs";
import { Capability } from "../lib/cap";
import { isGoneClose } from "../lib/gone";
import { identity } from "../lib/identity";
import { JsonSocket } from "../lib/jsonws";
import { guardUnsaved } from "../lib/unsaved";
import type { ToggleTask } from "./liveMarkdown";
import { trackPending } from "./pending";
import { commentSender } from "./comments/api";
import { CommentStore } from "./comments/store";

/** y-websocket's messageQueryAwareness (3), as a one-byte frame. */
const QUERY_AWARENESS = new Uint8Array([3]);

export type BodyStatus = "connecting" | "connected" | "disconnected";

export class ItemSession {
  readonly doc = new Y.Doc();
  readonly text = this.doc.getText("body");
  /** Comment threads on the body, live over the JSON socket. */
  readonly comments: CommentStore;
  /** Installed by the mounted editor so Preview shares its undo history. */
  toggleTask?: ToggleTask;
  provider: WebsocketProvider | null = null;
  json: JsonSocket | null = null;
  /** Unmounted: nothing may connect again. */
  private destroyed = false;
  /** The item is gone: the sockets are down for good. */
  gone = false;
  private failures = 0;
  private goneListeners = new Set<() => void>();
  private cleanups: (() => void)[] = [];

  constructor(readonly id: string, readonly cap = new Capability(id)) {
    this.cap.onGone(() => this.markGone());
    this.comments = new CommentStore(this.text, ...commentSender(id));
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
    await this.cap.ensure();
    if (this.stopped) return; // unmounted (or gone) while the capability was minted
    const me = identity();
    // y-websocket appends "/_yjs" to the server URL itself.
    const yjsServer = () => this.cap.wsUrl("").replace(/\/+$/, "");
    const provider = new WebsocketProvider(yjsServer(), "_yjs", this.doc, {
      // Cross-tab BroadcastChannel would hide server problems; everything goes over the socket.
      disableBc: true,
      maxBackoffTime: 5000,
    });
    provider.awareness.setLocalStateField("user", { name: me.name, color: me.color, id: me.id });
    provider.on("status", ({ status }: { status: string }) => {
      if (status !== "connected") return;
      this.failures = 0;
      // Ask for everyone's awareness now, rather than waiting up to 15 s for their renewals.
      provider.ws?.send(QUERY_AWARENESS);
    });
    // Unsynced local edits stay in the Y.Doc and go out on the resync.
    provider.on("connection-close", (event: CloseEvent | null) => {
      if (this.stopped) return;
      if (isGoneClose(event?.code)) return this.markGone();
      const refreshing = this.cap.onSocketClose(event?.code ?? null, ++this.failures);
      if (!refreshing) return;
      this.failures = 0;
      // Hold the reconnect until the new capability is in. (Deferred: the
      // provider is still tearing this socket down when it emits.)
      queueMicrotask(() => provider.disconnect());
      void refreshing
        .catch(() => {})
        .finally(() => {
          // The page may have unmounted (or the item gone) meanwhile: a
          // destroyed provider must not open a socket again.
          if (!this.stopped) provider.connect();
        });
    });
    this.cap.onChange(() => {
      provider.serverUrl = yjsServer();
    });
    this.provider = provider;

    const pending = trackPending(this.doc, provider);
    this.cleanups.push(pending.stop, guardUnsaved(() => !this.stopped && pending.pending()));

    this.json = new JsonSocket(
      async () => (await this.cap.ensure(), this.cap.wsUrl("_ws?subscribe=data,presence,comments")),
      (attempts, code) => {
        if (isGoneClose(code)) return this.markGone();
        void this.cap.onSocketClose(code, attempts)?.catch(() => {});
      },
    );
    this.json.setPresence({ name: me.name, color: me.color, via: "web" });
    this.cleanups.push(
      this.json.onFrame((m) => this.comments.receive(m)),
      guardUnsaved(() => !this.stopped && this.comments.pending()),
    );
  }

  private stopSockets(): void {
    for (const c of this.cleanups) c();
    this.cleanups = [];
    this.provider?.destroy();
    this.json?.close();
    this.comments.stop();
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
