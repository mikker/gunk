// Pages with work the server doesn't have yet register a check here, so an
// expired session doesn't navigate them away (and lose it).

const checks = new Set<() => boolean>();

/** Registers a check; returns the unregister function. */
export function guardUnsaved(check: () => boolean): () => void {
  checks.add(check);
  return () => void checks.delete(check);
}

export function hasUnsaved(): boolean {
  for (const c of checks) if (c()) return true;
  return false;
}
