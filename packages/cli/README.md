# @toilet/cli

`toilet`, the command line for Toilet Store (PLAN §7), and [SKILL.md](SKILL.md), the agent skill that teaches it.

## Install

```bash
cd packages/cli
bun link                 # puts `toilet` in ~/.bun/bin (add it to PATH)
bun run build            # or: a single binary at dist/toilet (bun build --compile)
```

To give agents the skill, link or copy `SKILL.md` into a skills folder, e.g.
`mkdir -p ~/.agents/skills/toilet && ln -s "$PWD/SKILL.md" ~/.agents/skills/toilet/SKILL.md`.

## Use

```bash
toilet login https://gunk.work            # asks for the owner password, mints an API token
toilet login https://gunk.work --token-stdin < token.txt   # or use an existing token
toilet push ./my-app --read               # creates an item, uploads, prints links
toilet help                               # every command; `toilet <cmd> --help` for one
```

- Config: `~/.config/toilet/config.json` (mode 0600; `XDG_CONFIG_HOME` and `TOILET_CONFIG` move it). It holds named
  servers and a default; `--server <name>` picks another, with its own URL and token (the env vars are then ignored).
  Otherwise `TOILET_URL` / `TOILET_TOKEN` override it; `TOILET_URL` alone needs a configured server at that URL.
- Prefer `--token-stdin` over `--token`: a token on the command line ends up in shell history and `ps`.
- `login` without `--token` reads the password from a prompt, `--password-stdin`, or `TOILET_PASSWORD`, then creates
  an `admin` API token (`--scope rw|ro` for less) named `cli-<host>-<random>`.
- Attribution: every request sends `Toilet-Harness: cli` (`TOILET_HARNESS` overrides), and `Toilet-Thread` from
  `TOILET_THREAD` or `SUPEREGO_THREAD` when set.
- `append` is PLAN §7's `push` for JSON arrays, renamed so it doesn't clash with `push` for files (`push-data` is an
  alias).
- `push` skips symlinks that lead outside the pushed folder (with a warning) and symlink loops. `--sync` is for folders
  only; `--dry-run` lists uploads and deletes without doing them.
- `import` makes a private item unless `--read`/`--write`, or `--keep-sharing` for the export's link access. With
  `--id` it overlays files; `--sync` deletes the ones the archive lacks.
- `open` only opens an http(s) link on the configured server. `TOILET_BROWSER` picks the browser command; it may carry
  arguments, split like shell words (no shell runs).
- `--json` on every command prints JSON to stdout; errors go to stderr as `{"error":{code,message,status?,details?,hint?}}`.
  Exit codes: 0 ok, 1 error, 2 usage.

## Layout

```
src/main.ts        entry: command table, help, error output
src/args.ts        argv parser            src/config.ts   config file and server resolution
src/client.ts      /api client, errors    src/context.ts  what commands share (Ctx, item helpers)
src/tar.ts         ustar writer/reader    src/walk.ts     files to push
src/commands/*.ts  one file per command group
```

## Tests

`bun run test` runs the unit tests and `src/cli.e2e.test.ts`, which boots `wrangler dev` with throwaway secrets and
state and drives the CLI end to end. `bun run test:unit` skips it.
