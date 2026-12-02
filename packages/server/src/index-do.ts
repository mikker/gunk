// IndexDO: the global catalog (PLAN §3.2). STUB: Lane C implements it against IndexDORpc.

import { DurableObject } from "cloudflare:workers";
import type { ApiTokenRecord, IndexDORpc, IndexRow, ListPage, ListQuery, RpcResult, TokenScope } from "@toilet/shared";
import type { Env } from "./env";

function notImplemented(method: string): never {
  throw new Error(`IndexDO.${method}: not implemented`);
}

export class IndexDO extends DurableObject<Env> implements IndexDORpc {
  async upsert(_row: IndexRow): Promise<{ applied: boolean }> {
    notImplemented("upsert");
  }
  async tombstone(_id: string, _deletedAt: string): Promise<void> {
    notImplemented("tombstone");
  }
  async isTombstoned(_id: string): Promise<boolean> {
    notImplemented("isTombstoned");
  }
  async list(_query: ListQuery): Promise<ListPage> {
    notImplemented("list");
  }
  async resolveSlug(_slug: string): Promise<string | null> {
    notImplemented("resolveSlug");
  }
  async claimSlug(_slug: string, _id: string): Promise<RpcResult<{ slug: string }>> {
    notImplemented("claimSlug");
  }
  async releaseSlug(_slug: string, _id: string): Promise<void> {
    notImplemented("releaseSlug");
  }
  async createToken(_input: { name: string; scope: TokenScope }): Promise<RpcResult<{ token: string; record: ApiTokenRecord }>> {
    notImplemented("createToken");
  }
  async listTokens(): Promise<ApiTokenRecord[]> {
    notImplemented("listTokens");
  }
  async deleteToken(_id: string): Promise<RpcResult<{ deleted: true }>> {
    notImplemented("deleteToken");
  }
  async verifyToken(_tokenHash: string): Promise<ApiTokenRecord | null> {
    notImplemented("verifyToken");
  }
  async touchToken(_id: string, _at: string): Promise<void> {
    notImplemented("touchToken");
  }
}
