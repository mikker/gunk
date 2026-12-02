// Test entry for the workerd integration tests while the real ItemDO is
// unavailable: the real Worker and IndexDO, with FakeItem as ItemDO. Selected
// by TOILET_FAKE_ITEMDO=1 (see vitest.config.ts). Test code only.

import { DurableObject } from "cloudflare:workers";
import type { ItemDORpc } from "@toilet/shared";
import type { Env } from "../env";
import worker from "../index";
import { FakeItem } from "./fake-item";

export { IndexDO } from "../index-do";
export default worker;

export class ItemDO extends DurableObject<Env> {
  readonly fake: FakeItem;
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.fake = new FakeItem(env.SIGNING_KEY);
  }
}

// Expose every FakeItem method as an RPC method of the DO class.
for (const name of Object.getOwnPropertyNames(FakeItem.prototype)) {
  if (name === "constructor") continue;
  Object.defineProperty(ItemDO.prototype, name, {
    value: function (this: ItemDO, ...args: unknown[]) {
      return (this.fake as unknown as Record<string, (...a: unknown[]) => unknown>)[name]!(...args);
    },
  });
}

export interface ItemDO extends Omit<ItemDORpc, "fetch"> {}
