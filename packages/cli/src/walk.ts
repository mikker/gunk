// Turns `toilet push <file-or-dir>` into the list of files to upload, with
// their remote paths (POSIX, relative to the pushed dir; a single file lands at
// its basename).

import { readdir, stat } from "node:fs/promises";
import { basename, join, relative, sep } from "node:path";
import { normalizeFilePath } from "@toilet/shared";

export type LocalFile = { path: string; abs: string; size: number };

/** Never pushed: VCS and OS litter, and dependency trees. */
export const IGNORED_NAMES = new Set([".git", ".hg", ".svn", ".DS_Store", "Thumbs.db", "node_modules"]);

export async function collectFiles(target: string): Promise<LocalFile[]> {
  const st = await stat(target).catch(() => null);
  if (!st) throw new Error(`no such file or directory: ${target}`);
  const files: LocalFile[] = [];
  if (st.isFile()) {
    files.push({ path: basename(target), abs: target, size: st.size });
  } else if (st.isDirectory()) {
    await walk(target, target, files);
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

async function walk(root: string, dir: string, out: LocalFile[]): Promise<void> {
  const entries = await readdir(dir, { withFileTypes: true });
  for (const e of entries) {
    if (IGNORED_NAMES.has(e.name)) continue;
    const abs = join(dir, e.name);
    // Follow symlinks: stat what they point at.
    const st = e.isSymbolicLink() ? await stat(abs).catch(() => null) : null;
    const isDir = st ? st.isDirectory() : e.isDirectory();
    const isFile = st ? st.isFile() : e.isFile();
    if (isDir) await walk(root, abs, out);
    else if (isFile) {
      const size = st ? st.size : (await stat(abs)).size;
      out.push({ path: relative(root, abs).split(sep).join("/"), abs, size });
    }
  }
}
