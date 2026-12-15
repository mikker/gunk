import { useEffect, useMemo } from "preact/hooks";
import { Capability } from "./cap";
import { isCachedOwnerHit } from "./documentSearch";
import { getMe, useMe, type Me } from "./me";
import { hasUnsaved } from "./unsaved";

type Warm = { cap: Capability; owner: Me; until: number };
let picked: Warm | undefined;

// Only an editor-to-editor jump: the chunk is already loaded, so the new
// page takes the capability in the navigation commit. Never keep it for Back.
export function takeJumpOpen(id: string): Capability | undefined {
  if (!picked || picked.cap.itemId !== id || picked.owner !== getMe() || picked.until <= Date.now()) return;
  const { cap } = picked;
  picked = undefined;
  return cap;
}

/** Overlap /open with choosing an owned document. No metadata, Y.Doc or sockets. */
export function useJumpOpen(id: string | undefined, typing: boolean) {
  const owner = useMe();
  // A list refresh or query edit can move the highlight away and back.
  // The dialog owns started requests; the highlight owns only the debounce.
  const warm = useMemo(() => new Map<string, Warm & { expiry: ReturnType<typeof setTimeout> }>(), [owner]);
  useEffect(() => () => {
    for (const { cap, expiry } of warm.values()) {
      clearTimeout(expiry);
      cap.close();
    }
    warm.clear();
  }, [warm]);

  useEffect(() => {
    if (!id || !owner || warm.has(id) || !isCachedOwnerHit(id) || hasUnsaved()) return;
    const start = () => {
      if (owner !== getMe() || !isCachedOwnerHit(id)) return;
      const cap = new Capability(id);
      const drop = () => {
        if (warm.get(id)?.cap !== cap) return;
        clearTimeout(expiry);
        warm.delete(id);
        cap.close();
      };
      const expiry = setTimeout(drop, 5000);
      warm.set(id, { cap, owner, until: Date.now() + 5000, expiry });
      void cap.ensure().catch(drop);
    };
    // Don't mint for every intermediate match while typing or arrowing.
    if (!typing) return start();
    const timer = setTimeout(start, 150);
    return () => clearTimeout(timer);
  }, [id, owner]); // A query change with the same active hit needs no new request.

  return (target: string) => {
    const next = warm.get(target);
    if (!next) return;
    clearTimeout(next.expiry);
    warm.delete(target);
    picked?.cap.close();
    picked = next;
    setTimeout(() => {
      if (picked === next) {
        picked = undefined;
        next.cap.close();
      }
    }, 0);
  };
}
