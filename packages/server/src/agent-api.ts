// /api/agent/* (PLAN-AGENT §2): the caller's own agent. Authenticated like the
// rest of /api by handleApi (bearer token, or the session cookie with its
// same-origin checks; ro tokens only read). A person only: a team token has no
// agent. The Worker resolves the item (ID or slug) and hands AgentDO the
// verified ID, the user and the request's scope; AgentDO checks the item access
// itself (agent-do.ts).
//
//   POST /api/agent/items/:item/prompt      { content, requestId? } -> 202 { conversationId, submissionId }
//   GET  /api/agent/items/:item/transcript  ?limit&before           -> AgentTranscript
//   POST /api/agent/items/:item/abort                               -> { withdrawn }
//   GET  /api/agent/ws                      WebSocket: watch conversations (shared/agent-live.ts)
//   POST /api/agent/signal                  SEAM (Doc agent lane): 501
//
// Without a key, prompt answers 403 { error: { code: "forbidden", details: { reason: "agent_no_key" } } }.

import { type AgentDORpc, type ApiRoute, GunkError, setAgentFetchContext } from "@gunk/shared";
import { resolveItem } from "./api";
import { type Ctx, json, readJsonObject, unwrap } from "./context";
import { type Authed, requireUser } from "./principals";

/** The longest prompt, in UTF-16 code units. */
export const MAX_PROMPT_CHARS = 32_000;

export type AgentRoute = Extract<ApiRoute, { name: "agent.prompt" | "agent.transcript" | "agent.abort" | "agent.ws" | "agent.signal" }>;

export function agentStub(c: Ctx, uid: string): AgentDORpc {
  return c.env.AGENTS.get(c.env.AGENTS.idFromName(uid)) as unknown as AgentDORpc;
}

export async function handleAgent(route: AgentRoute, c: Ctx, a: Authed): Promise<Response> {
  const uid = requireUser(a.p);
  switch (route.name) {
    case "agent.ws": {
      if (c.request.headers.get("Upgrade")?.toLowerCase() !== "websocket") throw new GunkError("bad_request", "expected a WebSocket upgrade");
      // AgentDO checks item access per watch; the user and scope ride along.
      return agentStub(c, uid).fetch(setAgentFetchContext(c.request, { uid, scope: a.p.scope }));
    }
    case "agent.signal":
      throw new GunkError("not_implemented", "parked tools are not implemented yet");
  }

  const itemId = await resolveItem(c, route.item);
  const agent = agentStub(c, uid);
  switch (route.name) {
    case "agent.prompt": {
      const b = await readJsonObject(c.request);
      if (typeof b.content !== "string" || b.content.trim() === "") throw new GunkError("bad_request", "content must be a non-empty string");
      if (b.content.length > MAX_PROMPT_CHARS) throw new GunkError("too_large", `content is longer than ${MAX_PROMPT_CHARS} characters`);
      if (b.requestId !== undefined && (typeof b.requestId !== "string" || b.requestId === "" || b.requestId.length > 200)) {
        throw new GunkError("bad_request", "requestId must be a string of 1 to 200 characters");
      }
      const r = await agent.prompt({
        uid,
        itemId,
        scope: a.p.scope,
        content: b.content,
        ...(b.requestId !== undefined ? { requestId: b.requestId as string } : {}),
      });
      return json(unwrap(r), 202);
    }
    case "agent.transcript": {
      const q = c.url.searchParams;
      return json(unwrap(await agent.transcript(uid, itemId, { ...intParam(q, "limit"), ...intParam(q, "before") })));
    }
    case "agent.abort":
      return json(unwrap(await agent.abort(uid, itemId)));
  }
}

function intParam(q: URLSearchParams, name: "limit" | "before"): { limit?: number; before?: number } {
  const v = q.get(name);
  if (v === null) return {};
  if (!/^\d{1,15}$/.test(v)) throw new GunkError("bad_request", `${name} must be a non-negative integer`);
  return { [name]: Number(v) };
}
