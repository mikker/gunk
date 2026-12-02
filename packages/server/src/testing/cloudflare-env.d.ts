// Types `env` from "cloudflare:workers" / "cloudflare:test" in tests.
import type { Env as ToiletEnv } from "../env";

declare global {
  namespace Cloudflare {
    interface Env extends ToiletEnv {}
  }
}
