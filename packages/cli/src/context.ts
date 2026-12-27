// What every command gets: parsed args, output helpers, config and a client.

import type { CapabilityRole, FileEntry, ItemResponse, OpenResponse, OwnerItemMeta } from "@gunk/shared";
import { bool, type FlagSpec, type ParsedArgs, str } from "./args";
import { ApiError, attributionHeaders, Client, itemPath } from "./client";
import { configPath, type Env, loadConfig, type Resolved, resolveServer } from "./config";
import { terminalSafe } from "./format";

export type Command = {
  name: string;
  /** e.g. "<item> <pointer> <json>" */
  usage: string;
  summary: string;
  flags: FlagSpec;
  /** [min, max] positionals; max Infinity for "any". */
  args: [number, number];
  /** One or two lines of extra help. */
  help?: string;
  run(ctx: Ctx): Promise<void>;
};

export const GLOBAL_FLAGS: FlagSpec = {
  json: { type: "boolean" },
  server: { type: "string", short: "s" },
  help: { type: "boolean", short: "h" },
};

export type Io = {
  stdout: (s: string) => void;
  stderr: (s: string) => void;
  stdin: () => Promise<string>;
  isTTY: boolean;
};

export const processIo: Io = {
  stdout: (s) => void process.stdout.write(s),
  stderr: (s) => void process.stderr.write(s),
  stdin: () => Bun.stdin.text(),
  isTTY: !!process.stderr.isTTY,
};

export class Ctx {
  readonly json: boolean;
  private resolvedServer?: Resolved;

  constructor(
    readonly args: ParsedArgs,
    readonly io: Io = processIo,
    readonly env: Env = process.env,
  ) {
    this.json = bool(args, "json");
  }

  get configPath(): string {
    return configPath(this.env);
  }

  async server(): Promise<Resolved> {
    if (!this.resolvedServer) {
      const config = await loadConfig(this.configPath);
      const server = str(this.args, "server");
      this.resolvedServer = resolveServer(config, server ? { server, env: this.env } : { env: this.env });
    }
    return this.resolvedServer;
  }

  async client(): Promise<Client> {
    const s = await this.server();
    return new Client(s.url, s.token, attributionHeaders(this.env));
  }

  /**
   * Prints the result: JSON with --json, else the human rendering, with control characters shown
   * escaped (terminalSafe). `raw` prints the rendering as it is: for content asked for as such
   * (a body), which `> file` must get exact.
   */
  result(value: unknown, human: () => string | string[] | void, opts: { raw?: boolean } = {}): void {
    if (this.json) {
      this.io.stdout(JSON.stringify(value, null, 2) + "\n");
      return;
    }
    const h = human();
    if (h === undefined) return;
    const text = Array.isArray(h) ? h.join("\n") : h;
    if (text === "") return;
    const out = opts.raw ? text : terminalSafe(text);
    this.io.stdout(out.endsWith("\n") ? out : out + "\n");
  }

  /** One line (watch): an NDJSON line with --json, else a human one, made terminal-safe. */
  line(s: string): void {
    this.io.stdout((this.json ? s : terminalSafe(s)) + "\n");
  }

  /** Progress chatter: stderr, only on a terminal and not with --json. */
  progress(s: string): void {
    if (this.io.isTTY && !this.json) this.io.stderr(terminalSafe(s) + "\n");
  }

  warn(s: string): void {
    this.io.stderr(`warning: ${terminalSafe(s)}\n`);
  }

  async readStdin(): Promise<string> {
    return this.io.stdin();
  }
}

/**
 * An `<item>` argument: an ID or slug, or a dashboard URL (`…/_/items/<id>`),
 * which is reduced to its ID.
 */
export function itemRef(arg: string): string {
  const m = /^https?:\/\/[^/]+\/_\/items\/([^/?#]+)/.exec(arg);
  return m ? decodeURIComponent(m[1]!) : arg;
}

export async function getItem(client: Client, item: string, opts: { body?: boolean; data?: boolean } = {}): Promise<ItemResponse> {
  return client.json<ItemResponse>("GET", itemPath(item), {
    query: { body: opts.body ? undefined : 0, data: opts.data ? undefined : 0 },
  });
}

/** View/edit URLs from the owner meta's tokens (null while inactive). */
export function shareUrls(baseUrl: string, item: OwnerItemMeta): { viewUrl: string | null; editUrl: string | null } {
  return {
    viewUrl: item.viewToken ? `${baseUrl}/s/${item.viewToken}/` : null,
    editUrl: item.editToken ? `${baseUrl}/s/${item.editToken}/` : null,
  };
}

type OpenOptions = { role?: CapabilityRole; ttl?: string };

export async function openCapability(client: Client, item: string, opts: OpenOptions = {}): Promise<OpenResponse> {
  return client.json<OpenResponse>("POST", itemPath(item, "/open"), { json: opts });
}

/**
 * openCapability, or null when the server won't mint one for this caller (403:
 * a team token, which acts for a team and can't open capabilities). For commands
 * that already did their work and only offer the owner link on top.
 */
export async function tryOpenCapability(client: Client, item: string, opts: OpenOptions = {}): Promise<OpenResponse | null> {
  try {
    return await openCapability(client, item, opts);
  } catch (e) {
    if (e instanceof ApiError && (e.status === 403 || e.code === "forbidden")) return null;
    throw e;
  }
}

export type { FileEntry };
