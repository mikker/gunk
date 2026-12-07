// Bindings and secrets (wrangler.jsonc). FROZEN with the contracts in @gunk/shared.

import type { IndexDO } from "./index-do";
import type { ItemDO } from "./item-do";

export interface Env {
  /** One ItemDO per item, addressed by env.ITEMS.idFromName(id). */
  ITEMS: DurableObjectNamespace<ItemDO>;
  /** The single IndexDO, addressed by env.INDEX.idFromName(INDEX_DO_NAME). */
  INDEX: DurableObjectNamespace<IndexDO>;
  /** File bytes, at filesKey(id, path). */
  FILES: R2Bucket;
  /** Built web UI (public/_/) and static files. */
  ASSETS: Fetcher;

  /** Dashboard login password. */
  OWNER_PASSWORD: string;
  /** Admin bearer token that works on first run. */
  BOOTSTRAP_TOKEN: string;
  /** HMAC key for IDs, capabilities and session cookies (importSigningKey). */
  SIGNING_KEY: string;

  /**
   * Optional. The origin browsers use to reach this store, e.g.
   * "https://gunk.work". When set it replaces the request URL's origin for the
   * cookie same-origin check, the cookie's `Secure` flag and every URL the
   * server hands out. Set it behind a TLS proxy that celld doesn't trust.
   * Unset or empty: derived from request.url.
   */
  PUBLIC_ORIGIN?: string;

  /**
   * Optional storage limits (limits.ts), each a byte count (104857600) or a
   * size with a binary unit ("500MB", "2.5GB"). Unset, empty or invalid:
   * the default in LIMITS. Not secret.
   */
  /** One file. Default LIMITS.fileBytes (100 MB). */
  MAX_FILE_BYTES?: string | number;
  /** All files of one item. Default LIMITS.itemBytes (500 MB). */
  MAX_ITEM_BYTES?: string | number;
  /** An item's `data` JSON. Default LIMITS.dataBytes (2 MB). */
  MAX_DATA_BYTES?: string | number;
  /** An item's body (Yjs state). Default LIMITS.bodyBytes (5 MB). */
  MAX_BODY_BYTES?: string | number;
}
