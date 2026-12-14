// Types `env` from "cloudflare:workers" / "cloudflare:test" in tests.
import type { Env as GoopEnv } from "../env";

declare global {
  namespace Cloudflare {
    interface Env extends GoopEnv {}
  }
}
