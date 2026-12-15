// CLI releases: where the `gunk` binaries live in R2, what their manifest
// says, and which names the public /cli/… routes accept. Used by the Worker
// (routes.ts), the CLI (`gunk update`) and scripts/release-cli.ts.
//
// R2 layout (beside items/…, never overlapping it):
//
//   cli/latest.json                    the newest release's manifest (written last)
//   cli/<version>/manifest.json        each release's manifest
//   cli/<version>/gunk-<os>-<arch>     the binaries

/** Platforms a release is built for: `<os>-<arch>`, as install.sh and `gunk update` name them. */
export const CLI_PLATFORMS = ["darwin-arm64", "darwin-x64", "linux-x64", "linux-arm64"] as const;
export type CliPlatform = (typeof CLI_PLATFORMS)[number];

export const CLI_LATEST_KEY = "cli/latest.json";
export const CLI_MANIFEST_FILE = "manifest.json";

/** A release version: semver, with an optional prerelease and no build metadata. */
export const CLI_VERSION_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

/** A file in a release folder: its manifest, or a binary `gunk-<os>-<arch>`. */
export const CLI_FILE_RE = /^(?:manifest\.json|gunk-[a-z0-9]+-[a-z0-9]+)$/;

export function cliBinaryName(platform: string): string {
  return `gunk-${platform}`;
}

/** The R2 key of a file in a release folder. Both names must already be valid. */
export function cliKey(version: string, file: string): string {
  return `cli/${version}/${file}`;
}

export type CliFile = { key: string; sha256: string; size: number };

export type CliManifest = {
  version: string;
  publishedAt: string;
  /** By platform, `<os>-<arch>`. */
  files: Record<string, CliFile>;
};

/** Validates a manifest from the wire. Throws an Error saying what's wrong. */
export function parseCliManifest(raw: unknown): CliManifest {
  const bad = (why: string): never => {
    throw new Error(`bad release manifest: ${why}`);
  };
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) bad("not an object");
  const o = raw as Record<string, unknown>;
  const version = o.version;
  if (typeof version !== "string" || !CLI_VERSION_RE.test(version)) bad(`version ${JSON.stringify(version)}`);
  const v = version as string;
  if (typeof o.publishedAt !== "string" || Number.isNaN(Date.parse(o.publishedAt))) bad("publishedAt");
  const rf = o.files;
  if (typeof rf !== "object" || rf === null || Array.isArray(rf)) bad("files is not an object");
  const files: Record<string, CliFile> = {};
  for (const [platform, f] of Object.entries(rf as Record<string, unknown>)) {
    const name = cliBinaryName(platform);
    if (!CLI_FILE_RE.test(name) || name === CLI_MANIFEST_FILE) bad(`platform ${JSON.stringify(platform)}`);
    const e = f as Partial<CliFile> | null;
    if (!e || typeof e !== "object") bad(`files.${platform}`);
    const { key, sha256, size } = e as Partial<CliFile>;
    if (key !== cliKey(v, name)) bad(`files.${platform}.key ${JSON.stringify(key)}`);
    if (typeof sha256 !== "string" || !/^[0-9a-f]{64}$/.test(sha256)) bad(`files.${platform}.sha256`);
    if (typeof size !== "number" || !Number.isSafeInteger(size) || size <= 0) bad(`files.${platform}.size`);
    files[platform] = { key: key!, sha256: sha256!, size: size! };
  }
  return { version: v, publishedAt: o.publishedAt as string, files };
}
