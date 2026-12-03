// Bindings and secrets (wrangler.jsonc). FROZEN with the contracts in @toilet/shared.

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
}
