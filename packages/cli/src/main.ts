#!/usr/bin/env bun
// The `gunk` CLI (PLAN §7).

import { type FlagSpec, parseArgs, UsageError } from "./args";
import { ApiError } from "./client";
import { comments } from "./commands/comments";
import { append, del, merge, set } from "./commands/data";
import { history, restore } from "./commands/history";
import { backlinks, fork, get, links, ls, newItem, pin, rm, templates } from "./commands/items";
import { invite } from "./commands/invite";
import { kit } from "./commands/kit";
import { login } from "./commands/login";
import { push } from "./commands/push";
import { open, share } from "./commands/share";
import { teams } from "./commands/teams";
import { text } from "./commands/text";
import { tokens } from "./commands/tokens";
import { exportCmd, importCmd } from "./commands/transfer";
import { update } from "./commands/update";
import { watch } from "./commands/watch";
import { config, whoami } from "./commands/whoami";
import { VERSION } from "./build-info";
import { type Command, Ctx, GLOBAL_FLAGS, type Io, processIo } from "./context";
import { terminalSafe } from "./format";
import { noticeEnabled, startNotice } from "./notice";
import { SKILL } from "./skill";

export const COMMANDS: Command[] = [
  login,
  newItem,
  fork,
  templates,
  kit,
  push,
  ls,
  get,
  links,
  backlinks,
  set,
  merge,
  append,
  del,
  text,
  watch,
  comments,
  share,
  open,
  pin,
  history,
  restore,
  exportCmd,
  importCmd,
  rm,
  whoami,
  teams,
  invite,
  tokens,
  config,
  update,
];

export function findCommand(name: string): Command | undefined {
  return COMMANDS.find((c) => c.name === name);
}

export function usage(): string {
  const width = Math.max(...COMMANDS.map((c) => c.name.length));
  return [
    "gunk: share notes, JSON docs and HTML apps on your Gunk server.",
    "",
    "Usage: gunk <command> [args] [--json] [--server <name>]",
    "",
    ...COMMANDS.map((c) => `  ${c.name.padEnd(width)}  ${c.summary}`),
    "",
    "<item> is an ID, a slug, or a dashboard URL. Every command takes --json.",
    "Run `gunk <command> --help` for its options.",
    "`gunk --skill` prints the agent skill (SKILL.md); `gunk kit` the UI guide for apps.",
  ].join("\n");
}

export function commandHelp(c: Command): string {
  return [`Usage: gunk ${c.name} ${c.usage}`, "", c.summary + ".", ...(c.help ? ["", c.help] : []), "", "Global: --json, --server <name>"].join("\n");
}

/** Runs the CLI; returns the exit code (0 ok, 1 error, 2 usage). */
export async function main(argv: string[], io: Io = processIo, env = process.env): Promise<number> {
  const [name, ...rest] = argv;
  if (!name || name === "help" || name === "--help" || name === "-h") {
    const c = rest[0] ? findCommand(rest[0]) : undefined;
    io.stdout((c ? commandHelp(c) : usage()) + "\n");
    return 0;
  }
  if (name === "--skill" || name === "skill") {
    io.stdout(SKILL.endsWith("\n") ? SKILL : SKILL + "\n");
    return 0;
  }
  if (name === "--version" || name === "-v" || name === "version") {
    io.stdout(`${VERSION}\n`);
    return 0;
  }
  const cmd = findCommand(name === "push-data" ? "append" : name);
  const jsonOut = rest.includes("--json");
  if (!cmd) return fail(io, jsonOut, new UsageError(`unknown command "${name}"`), "run `gunk help` for the list");

  let ctx: Ctx;
  try {
    const spec: FlagSpec = { ...GLOBAL_FLAGS, ...cmd.flags };
    const args = parseArgs(rest, spec);
    if (args.flags.help) {
      io.stdout(commandHelp(cmd) + "\n");
      return 0;
    }
    const [min, max] = cmd.args;
    const n = args.positionals.length;
    if (n < min || n > max) throw new UsageError(`usage: gunk ${cmd.name} ${cmd.usage}`);
    ctx = new Ctx(args, io, env);
  } catch (e) {
    return fail(io, jsonOut, e);
  }
  const notice = startNotice({ env, enabled: noticeEnabled(io, ctx.json, cmd.name) }, io.stderr);
  try {
    await cmd.run(ctx);
    await notice();
    return 0;
  } catch (e) {
    return fail(io, ctx.json, e);
  }
}

function fail(io: Io, json: boolean, e: unknown, hint?: string): number {
  const usageErr = e instanceof UsageError;
  const api = e instanceof ApiError ? e : null;
  const code = api ? api.code : usageErr ? "usage" : "error";
  const message = e instanceof Error ? e.message : String(e);
  const h = hint ?? api?.hint;
  if (json) {
    const error: Record<string, unknown> = { code, message };
    if (api?.status) error.status = api.status;
    if (api?.details) error.details = api.details;
    if (h) error.hint = h;
    io.stderr(JSON.stringify({ error }) + "\n");
  } else {
    io.stderr(terminalSafe(`gunk: ${message}${api && api.status ? ` (${api.code})` : ""}\n${h ? `hint: ${h}\n` : ""}`));
  }
  return usageErr ? 2 : 1;
}

if (import.meta.main) {
  process.exit(await main(process.argv.slice(2)));
}
