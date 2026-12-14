// What this build is. A release (scripts/release-cli.ts) compiles the CLI with
// --define __GOOP_VERSION__=… and __GOOP_ORIGIN__=…; from source both fall back.

import pkg from "../package.json" with { type: "json" };

declare const __GOOP_VERSION__: string | undefined;
declare const __GOOP_ORIGIN__: string | undefined;

export const VERSION: string = typeof __GOOP_VERSION__ === "string" ? __GOOP_VERSION__ : pkg.version;

/** Where `goop update` looks for releases when no server is configured. */
export const RELEASE_ORIGIN: string = typeof __GOOP_ORIGIN__ === "string" ? __GOOP_ORIGIN__ : "https://goop.page";

/** True in a `bun build --compile` binary: its entry lives in Bun's embedded filesystem. */
export function isCompiled(main: string = Bun.main): boolean {
  return main.startsWith("/$bunfs/") || /^[A-Za-z]:[\\/]~BUN[\\/]/.test(main);
}
