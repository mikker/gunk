// The "update available" line: on stderr after a command, at most once a day,
// only on a terminal, never with --json, only in a release binary.
// GOOP_NO_UPDATE_NOTICE=1 turns it off. State: <config dir>/update-check.json.

import { mkdir, rename } from "node:fs/promises";
import { dirname, join } from "node:path";
import { isCompiled, VERSION } from "./build-info";
import { releaseOrigin } from "./commands/update";
import { configPath, type Env, loadConfig } from "./config";
import { compareVersions, type Fetch, fetchManifest } from "./update";

const DAY = 24 * 60 * 60 * 1000;

export type NoticeState = { checkedAt?: number; latest?: string; notifiedAt?: number };

export function noticePath(env: Env): string {
  return join(dirname(configPath(env)), "update-check.json");
}

/** Whether to fetch the manifest now, and the line to print (if any) given what's known. */
export function noticeDue(state: NoticeState, now: number, current: string): { check: boolean; line: string | null } {
  const check = !state.checkedAt || now - state.checkedAt >= DAY || state.checkedAt > now;
  let line: string | null = null;
  const notified = state.notifiedAt && state.notifiedAt <= now && now - state.notifiedAt < DAY;
  if (state.latest && !notified) {
    try {
      if (compareVersions(state.latest, current) > 0) {
        line = `goop ${state.latest} is available (you have ${current}): run \`goop update\``;
      }
    } catch {
      // a bad cached version: ignore
    }
  }
  return { check, line };
}

export type NoticeOpts = { env: Env; enabled: boolean; fetch?: Fetch; now?: () => number; current?: string };

/**
 * Starts the check (in the background, while the command runs) and returns a
 * function that waits for it and prints the line. Never throws.
 */
export function startNotice(opts: NoticeOpts, stderr: (s: string) => void): () => Promise<void> {
  const { env } = opts;
  if (!opts.enabled || env.GOOP_NO_UPDATE_NOTICE || env.CI) return async () => {};
  const now = opts.now ?? Date.now;
  const current = opts.current ?? VERSION;
  const path = noticePath(env);
  const work = (async () => {
    const f = Bun.file(path);
    let state: NoticeState = {};
    try {
      if (await f.exists()) state = (await f.json()) as NoticeState;
    } catch {
      state = {};
    }
    if (noticeDue(state, now(), current).check) {
      state.checkedAt = now();
      try {
        const origin = releaseOrigin(await loadConfig(configPath(env)));
        state.latest = (await fetchManifest(origin, undefined, { fetch: opts.fetch, timeoutMs: 2_000 })).version;
      } catch {
        // offline or no releases: try again tomorrow
      }
    }
    const { line } = noticeDue(state, now(), current);
    if (line) state.notifiedAt = now();
    try {
      await mkdir(dirname(path), { recursive: true, mode: 0o700 });
      const tmp = `${path}.${process.pid}.tmp`;
      await Bun.write(tmp, JSON.stringify(state) + "\n");
      await rename(tmp, path);
    } catch {
      // can't save: no notice either, rather than one every run
      return null;
    }
    return line;
  })().catch(() => null);
  return async () => {
    const line = await work;
    if (line) stderr(`${line}\n`);
  };
}

export function noticeEnabled(io: { isTTY: boolean }, json: boolean, command: string): boolean {
  return io.isTTY && !json && command !== "update" && isCompiled();
}
