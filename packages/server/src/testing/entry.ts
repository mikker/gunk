// Worker entry for the workerd tests (*.workers.test.ts): the real ItemDO, and a
// recording stand-in for IndexDO so ItemDO's outbox can be tested on its own.

import { DurableObject } from "cloudflare:workers";
import type { IndexRow } from "@toilet/shared";
import type { Env } from "../env";

export { ItemDO } from "../item-do";

export class IndexDO extends DurableObject<Env> {
  /** While set, every call throws (to test outbox retries). */
  async setFailing(failing: boolean): Promise<void> {
    await this.ctx.storage.put("failing", failing);
  }
  private async check(): Promise<void> {
    if (await this.ctx.storage.get<boolean>("failing")) throw new Error("index down");
  }
  async upsert(row: IndexRow): Promise<{ applied: boolean }> {
    await this.check();
    if (await this.ctx.storage.get(`tomb:${row.id}`)) return { applied: false };
    const prev = await this.ctx.storage.get<IndexRow>(`row:${row.id}`);
    if (prev && prev.metaVersion >= row.metaVersion) return { applied: false };
    await this.ctx.storage.put(`row:${row.id}`, row);
    return { applied: true };
  }
  async tombstone(id: string, deletedAt: string): Promise<void> {
    await this.check();
    await this.ctx.storage.delete(`row:${id}`);
    await this.ctx.storage.put(`tomb:${id}`, deletedAt);
  }
  async row(id: string): Promise<IndexRow | null> {
    return (await this.ctx.storage.get<IndexRow>(`row:${id}`)) ?? null;
  }
  async tombstoned(id: string): Promise<string | null> {
    return (await this.ctx.storage.get<string>(`tomb:${id}`)) ?? null;
  }
}

export default {
  fetch() {
    return new Response("test entry", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
