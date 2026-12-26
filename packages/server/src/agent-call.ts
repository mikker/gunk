// What every agent tool call shares (agent-tools.ts, agent-files.ts): the
// user's Caller, rebuilt from IndexDO for each call (PLAN-AGENT G3), the
// conversation's item, and results in the shape pi-durable takes, Gunk
// failures as error results for the model rather than throws.

import type { ToolExecutionApi } from "@earendil-works/pi-durable";
import { LiveDoc } from "@earendil-works/pi-durable";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { type Caller, GunkError, type ItemDORpc, type Json, type RpcError, type TokenScope, userActor } from "@gunk/shared";
import { AgentItemDoc, AgentUserDoc, runScope } from "./agent-state";
import { indexStub, itemStub } from "./context";
import type { Env } from "./env";
import { grantOf, principalFrom } from "./principals";

/** The harness name the agent's writes carry (Attribution.harness). */
export const AGENT_HARNESS = "agent";

/**
 * The Caller for one call as `uid` with `scope`, from IndexDO now. An admin's
 * agent acts as a plain member: "admin" is capped to "rw", so actsAsAdmin is false.
 * Throws unauthorized when the user is gone or disabled.
 */
export async function callerFor(env: Env, uid: string, scope: TokenScope): Promise<Caller> {
  const record = await indexStub(env).principal(uid);
  if (!record) throw new GunkError("unauthorized", "the user is disabled or no longer exists");
  const principal = principalFrom(record, scope === "admin" ? "rw" : scope, "session");
  return { grant: grantOf(principal), by: { actor: userActor(uid), name: principal.name, harness: AGENT_HARNESS } };
}

export type Text = { type: "text"; text: string };
export type Result = { output: Text[]; isError?: boolean; details?: Json };

export const ok = (value: Json, details?: Json): Result => ({
  output: [{ type: "text", text: JSON.stringify(value) }],
  ...(details !== undefined ? { details } : {}),
});
export const fail = (e: RpcError | GunkError): Result => ({
  output: [{ type: "text", text: JSON.stringify({ error: { code: e.code, message: e.message } }) }],
  isError: true,
});

const context = BACKGROUND_CONTEXT;

/**
 * Runs `fn` on the conversation's item with the run's Caller. Every Gunk
 * failure is an error result for the model, never a throw.
 */
export async function onItem(env: Env, api: ToolExecutionApi, fn: (item: ItemDORpc, caller: Caller, itemId: string) => Promise<Result>): Promise<Result> {
  try {
    const [user, item, live] = await Promise.all([
      api.snapshot(AgentUserDoc, context),
      api.snapshot(AgentItemDoc, api.conversationId, context),
      api.snapshot(LiveDoc, api.conversationId, context),
    ]);
    if (!user?.uid || !item?.itemId) return fail(new GunkError("not_found", "this conversation has no item"));
    const caller = await callerFor(env, user.uid, runScope(live, item.scopes));
    return await fn(itemStub(env, item.itemId), caller, item.itemId);
  } catch (e) {
    if (e instanceof GunkError) return fail(e);
    throw e;
  }
}
