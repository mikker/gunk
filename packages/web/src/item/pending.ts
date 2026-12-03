// Whether the Yjs body has local edits the server may not have. y-websocket has
// no acks, so: an edit made while not connected-and-synced is unsent until the
// next sync (the sync exchange sends it), and frames still buffered on an open
// socket are unsent too.

import type * as Y from "yjs";

export type ProviderLike = {
  wsconnected: boolean;
  synced: boolean;
  ws: { bufferedAmount: number } | null;
  on(event: "sync", f: (synced: boolean) => void): void;
  off(event: "sync", f: (synced: boolean) => void): void;
};

export function trackPending(doc: Y.Doc, provider: ProviderLike): { pending: () => boolean; stop: () => void } {
  let unsent = false;
  const onUpdate = (_u: Uint8Array, origin: unknown) => {
    if (origin === provider) return; // from the server
    if (!(provider.wsconnected && provider.synced)) unsent = true;
  };
  const onSync = (synced: boolean) => {
    if (synced) unsent = false;
  };
  doc.on("update", onUpdate);
  provider.on("sync", onSync);
  return {
    pending: () => unsent || (provider.ws?.bufferedAmount ?? 0) > 0,
    stop: () => {
      doc.off("update", onUpdate);
      provider.off("sync", onSync);
    },
  };
}
