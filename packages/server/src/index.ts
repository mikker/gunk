// Worker entry (PLAN §3, §8).

import type { Env } from "./env";
import { handle } from "./router";

export { AgentDO } from "./agent-do";
export { IndexDO } from "./index-do";
export { ItemDO } from "./item-do";

export default {
  fetch(request, env, ctx) {
    return handle(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
