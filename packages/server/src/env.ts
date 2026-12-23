// Bindings and secrets (wrangler.jsonc). FROZEN with the contracts in @gunk/shared.

import type { AgentDO } from "./agent-do";
import type { IndexDO } from "./index-do";
import type { ItemDO } from "./item-do";

export interface Env {
  /** One ItemDO per item, addressed by env.ITEMS.idFromName(id). */
  ITEMS: DurableObjectNamespace<ItemDO>;
  /** The single IndexDO, addressed by env.INDEX.idFromName(INDEX_DO_NAME). */
  INDEX: DurableObjectNamespace<IndexDO>;
  /** One AgentDO per user, addressed by env.AGENTS.idFromName(uid) (PLAN-AGENT G1). */
  AGENTS: DurableObjectNamespace<AgentDO>;
  /** File bytes, at filesKey(id, path). */
  FILES: R2Bucket;
  /** Built web UI (public/_/) and static files. */
  ASSETS: Fetcher;

  /**
   * Optional. The legacy owner password: while non-empty, `POST /api/auth/login`
   * without an email (and `POST /api/session`) signs in as LEGACY_OWNER_ID
   * (PLAN-AUTH §2.4, §2.5). Empty or unset turns it off.
   */
  OWNER_PASSWORD?: string;
  /**
   * Break-glass admin bearer token: acts as LEGACY_OWNER_ID with admin, even if
   * that user was demoted or disabled (PLAN-AUTH A7).
   */
  BOOTSTRAP_TOKEN: string;
  /** HMAC key for IDs, capabilities and session cookies (importSigningKey). */
  SIGNING_KEY: string;
  /**
   * The key that encrypts the agent's model keys at rest (AES-GCM; PLAN-AGENT G6). Separate from
   * SIGNING_KEY so it rotates without touching sessions. Optional: without it no key can be stored
   * or read, and the agent is off. The deploy scripts generate it once, like the others.
   */
  AGENT_KEY_SECRET?: string;

  /**
   * Optional. The origin browsers use to reach this store, e.g.
   * "https://gunk.work". When set it replaces the request URL's origin for the
   * cookie same-origin check, the cookie's `Secure` flag and every URL the
   * server hands out. Set it behind a TLS proxy that celld doesn't trust.
   * Unset or empty: derived from request.url.
   */
  PUBLIC_ORIGIN?: string;
  /** Optional exact HTTPS origin for the second Cloudflare custom domain. */
  SECONDARY_ORIGIN?: string;

  /**
   * Optional GitHub OAuth app (PLAN-AUTH §2.3, §6). Without GITHUB_CLIENT_ID the
   * GitHub button isn't shown and /api/auth/github* answer 404. The app's
   * callback URL is `${origin}/api/auth/github/callback`.
   */
  GITHUB_CLIENT_ID?: string;
  /** Secret: set it like OWNER_PASSWORD (secrets file / `wrangler secret`), never in `vars`. */
  GITHUB_CLIENT_SECRET?: string;
  /** Web base, for GitHub Enterprise Server or a test fake. Default "https://github.com". */
  GITHUB_BASE_URL?: string;
  /** API base. Default "https://api.github.com". */
  GITHUB_API_URL?: string;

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
