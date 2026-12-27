import { bool, str, UsageError } from "../args";
import { isCompiled, RELEASE_ORIGIN, VERSION } from "../build-info";
import { type Config, loadConfig } from "../config";
import type { Command, Ctx } from "../context";
import { checkBinary, compareVersions, currentPlatform, downloadVerified, fetchManifest, normalizeVersion, replaceExecutable } from "../update";

/** Where releases come from: --server's URL, else the default server's, else the server this build was released for. */
export function releaseOrigin(config: Config, server?: string, built: string | undefined = RELEASE_ORIGIN): string {
  if (server) {
    const s = config.servers[server] ?? Object.values(config.servers).find((e) => e.url === server.replace(/\/+$/, ""));
    if (!s) throw new Error(`no server named "${server}" (see \`gunk login\`)`);
    return s.url;
  }
  const def = config.default ? config.servers[config.default] : undefined;
  const origin = def?.url ?? built;
  if (!origin) throw new Error("no server to update from: run `gunk login <url>` first");
  return origin;
}

export async function ctxReleaseOrigin(ctx: Ctx): Promise<string> {
  return releaseOrigin(await loadConfig(ctx.configPath), str(ctx.args, "server"));
}

export const update: Command = {
  name: "update",
  usage: "[--check] [--version <version>]",
  summary: "Update gunk to the latest release",
  help:
    "Downloads the build for this machine from the default server (or --server; with none, the server this build was\n" +
    "released for), checks its sha256 and replaces this binary. --check only reports; --version installs that release,\n" +
    "older or newer.",
  flags: {
    check: { type: "boolean" },
    version: { type: "string" },
  },
  args: [0, 0],
  async run(ctx) {
    const wanted = str(ctx.args, "version");
    let pinned: string | undefined;
    try {
      pinned = wanted === undefined ? undefined : normalizeVersion(wanted);
    } catch (e) {
      throw new UsageError(`--version: ${(e as Error).message}`);
    }
    const origin = await ctxReleaseOrigin(ctx);
    const manifest = await fetchManifest(origin, pinned);
    const latest = manifest.version;
    const newer = compareVersions(latest, VERSION) > 0;
    const base = { current: VERSION, latest, updateAvailable: pinned ? latest !== VERSION : newer, origin };

    if (bool(ctx.args, "check")) {
      ctx.result({ ...base, updated: false }, () =>
        pinned
          ? latest === VERSION
            ? `gunk ${VERSION} is running; ${latest} is available.`
            : `gunk ${latest} is available (you have ${VERSION}).`
          : newer
            ? `gunk ${latest} is available (you have ${VERSION}): run \`gunk update\`.`
            : `gunk ${VERSION} is up to date.`,
      );
      return;
    }
    if (!base.updateAvailable) {
      ctx.result({ ...base, updated: false }, () => `gunk ${VERSION} is up to date.`);
      return;
    }
    if (!isCompiled()) {
      throw new Error(`this gunk runs from source (${Bun.main}): update it with git, not \`gunk update\``);
    }
    const platform = currentPlatform();
    if (!platform) throw new Error(`there is no gunk build for ${process.platform}-${process.arch}`);
    const file = manifest.files[platform];
    if (!file) throw new Error(`release ${latest} has no build for ${platform}`);

    ctx.progress(`Downloading gunk ${latest} for ${platform}...`);
    const bytes = await downloadVerified(origin, file);
    const target = process.execPath;
    await replaceExecutable(target, bytes, (f) => checkBinary(f, latest));
    ctx.result({ ...base, updated: true, path: target }, () => `Updated gunk ${VERSION} → ${latest} (${target}).`);
  },
};
