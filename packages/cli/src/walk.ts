// Turns `toilet push <file-or-dir>` into the list of files to upload, with
// their remote paths (POSIX, relative to the pushed dir; a single file lands at
// its basename).
//
// Symlinks are followed only while they stay inside the pushed folder (by real
// path): one that leads out (`leak -> ../secret/id_rsa`) is skipped with a
// warning, so a push never uploads more than the folder holds. A symlinked
// folder that is one of its own ancestors (`self -> .`) is a cycle and skipped.

import { readdir, realpath, stat } from "node:fs/promises";
import { basename, join, relative, sep } from "node:path";
import { normalizeFilePath } from "@toilet/shared";

export type LocalFile = { path: string; abs: string; size: number };

/** Never pushed: VCS and OS litter, and dependency trees. */
export const IGNORED_NAMES = new Set([".git", ".hg", ".svn", ".DS_Store", "Thumbs.db", "node_modules"]);

export type WalkOpts = { warn?: (message: string) => void };

export async function collectFiles(target: string, opts: WalkOpts = {}): Promise<LocalFile[]> {
  const st = await stat(target).catch(() => null);
  if (!st) throw new Error(`no such file or directory: ${target}`);
  const files: LocalFile[] = [];
  if (st.isFile()) {
    files.push({ path: basename(target), abs: target, size: st.size });
  } else if (st.isDirectory()) {
    const rootReal = await realpath(target);
    await walk({ root: target, rootReal, out: files, warn: opts.warn ?? (() => {}) }, target, rootReal, new Set([rootReal]));
  } else {
    throw new Error(`not a file or directory: ${target}`);
  }
  for (const f of files) {
    const r = normalizeFilePath(f.path);
    if (!r.ok) throw new Error(`can't push ${f.abs}: ${r.reason}`);
    f.path = r.path;
  }
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return files;
}

type Walk = { root: string; rootReal: string; out: LocalFile[]; warn: (m: string) => void };

/** True when `p` is `dir` or below it (both real, absolute paths). */
export function isInside(dir: string, p: string): boolean {
  return p === dir || p.startsWith(dir.endsWith(sep) ? dir : dir + sep);
}

/** `ancestors`: the real paths of the folders from the root down to `dir`, to stop cycles. */
async function walk(w: Walk, dir: string, dirReal: string, ancestors: Set<string>): Promise<void> {
  const entries = await readdir(dir, { withFileTypes: true });
  for (const e of entries) {
    if (IGNORED_NAMES.has(e.name)) continue;
    const abs = join(dir, e.name);
    const rel = relative(w.root, abs).split(sep).join("/");
    let real = join(dirReal, e.name);
    let st: Awaited<ReturnType<typeof stat>> | null = null;
    if (e.isSymbolicLink()) {
      const r = await realpath(abs).catch(() => null);
      if (!r) {
        w.warn(`skipping ${rel}: broken symlink`);
        continue;
      }
      if (!isInside(w.rootReal, r)) {
        w.warn(`skipping ${rel}: symlink leads outside the pushed folder (to ${r})`);
        continue;
      }
      real = r;
      st = await stat(abs).catch(() => null);
      if (!st) continue;
    }
    const isDir = st ? st.isDirectory() : e.isDirectory();
    const isFile = st ? st.isFile() : e.isFile();
    if (isDir) {
      if (ancestors.has(real)) {
        w.warn(`skipping ${rel}: symlink loop`);
        continue;
      }
      await walk(w, abs, real, new Set([...ancestors, real]));
    } else if (isFile) {
      const size = st ? st.size : (await stat(abs)).size;
      w.out.push({ path: rel, abs, size });
    }
  }
}
