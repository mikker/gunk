import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installScript } from "./install-sh";

test("bakes in the origin", () => {
  const s = installScript("https://gunk.example");
  expect(s).toContain("GUNK_ORIGIN='https://gunk.example'");
  expect(s).toContain("curl -fsSL https://gunk.example/install.sh | bash");
  expect(s).not.toContain("__ORIGIN__");
  expect(s.trimEnd().endsWith('main "$@"')).toBe(true);
});

test("parses under sh and bash, and passes shellcheck when it's installed", async () => {
  const dir = await mkdtemp(join(tmpdir(), "gunk-install-sh-"));
  try {
    const file = join(dir, "install.sh");
    await Bun.write(file, installScript("https://gunk.example"));
    const shells = ["sh", "bash", "dash"].filter((s) => Bun.which(s));
    for (const sh of shells) {
      const p = Bun.spawnSync([sh, "-n", file], { stderr: "pipe" });
      expect([sh, p.exitCode, p.stderr.toString()]).toEqual([sh, 0, ""]);
    }
    const shellcheck = Bun.which("shellcheck");
    if (shellcheck) {
      for (const dialect of ["sh", "bash"]) {
        const p = Bun.spawnSync([shellcheck, "-s", dialect, file], { stdout: "pipe" });
        expect([dialect, p.stdout.toString()]).toEqual([dialect, ""]);
      }
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
