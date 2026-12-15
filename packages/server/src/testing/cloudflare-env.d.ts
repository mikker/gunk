// Types `env` from "cloudflare:workers" / "cloudflare:test" in tests.
import type { Env as GunkEnv } from "../env";

declare global {
  namespace Cloudflare {
    interface Env extends GunkEnv {}
  }
}
