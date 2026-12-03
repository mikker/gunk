// A small argv parser: positionals plus declared flags. Unknown flags are usage errors.
//
//   --flag            boolean
//   --name value      string (also --name=value)
//   --tag a --tag b   repeatable string -> string[]
//   -x                a declared short alias
//   --                everything after is positional
//   -                 a positional (stdin, by convention)
//
// A token like "-5" or "-1.5e3" is a positional, so JSON numbers pass through.

export type FlagType = "boolean" | "string" | "strings";

export type FlagSpec = Record<string, { type: FlagType; short?: string }>;

export type FlagValue = boolean | string | string[];

export type ParsedArgs = {
  positionals: string[];
  flags: Record<string, FlagValue | undefined>;
};

export class UsageError extends Error {
  override readonly name = "UsageError";
}

const NUMBER_RE = /^-\d/;

export function parseArgs(argv: readonly string[], spec: FlagSpec): ParsedArgs {
  const positionals: string[] = [];
  const flags: Record<string, FlagValue | undefined> = {};
  const shorts = new Map<string, string>();
  for (const [name, s] of Object.entries(spec)) if (s.short) shorts.set(s.short, name);

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--") {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (a === "-" || !a.startsWith("-") || NUMBER_RE.test(a)) {
      positionals.push(a);
      continue;
    }
    let name: string;
    let inline: string | undefined;
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      name = eq >= 0 ? a.slice(2, eq) : a.slice(2);
      if (eq >= 0) inline = a.slice(eq + 1);
    } else {
      const long = shorts.get(a.slice(1));
      if (!long) throw new UsageError(`unknown option ${a}`);
      name = long;
    }
    const s = spec[name];
    if (!s) throw new UsageError(`unknown option --${name}`);
    if (s.type === "boolean") {
      if (inline !== undefined) throw new UsageError(`--${name} takes no value`);
      flags[name] = true;
      continue;
    }
    let value = inline;
    if (value === undefined) {
      if (i + 1 >= argv.length) throw new UsageError(`--${name} needs a value`);
      value = argv[++i]!;
    }
    if (s.type === "strings") {
      const prev = flags[name];
      flags[name] = [...(Array.isArray(prev) ? prev : []), value];
    } else {
      if (flags[name] !== undefined) throw new UsageError(`--${name} given twice`);
      flags[name] = value;
    }
  }
  return { positionals, flags };
}

/** Typed accessors over ParsedArgs.flags. */
export function str(a: ParsedArgs, name: string): string | undefined {
  const v = a.flags[name];
  return typeof v === "string" ? v : undefined;
}

export function bool(a: ParsedArgs, name: string): boolean {
  return a.flags[name] === true;
}

export function strs(a: ParsedArgs, name: string): string[] {
  const v = a.flags[name];
  return Array.isArray(v) ? v : [];
}

export function int(a: ParsedArgs, name: string): number | undefined {
  const v = str(a, name);
  if (v === undefined) return undefined;
  if (!/^\d+$/.test(v)) throw new UsageError(`--${name} must be a non-negative integer`);
  return Number(v);
}

/** At most one of the named boolean flags; returns the one given, if any. */
export function oneOf<T extends string>(a: ParsedArgs, names: readonly T[]): T | undefined {
  const given = names.filter((n) => bool(a, n));
  if (given.length > 1) throw new UsageError(`use only one of ${names.map((n) => `--${n}`).join(", ")}`);
  return given[0];
}
