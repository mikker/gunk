import { useEffect, useRef } from "preact/hooks";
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
  const warm = useRef<Warm | undefined>(undefined);
  useEffect(() => {
    if (!id || !owner || !isCachedOwnerHit(id) || hasUnsaved()) return;
    const drop = () => {
      warm.current?.cap.close();
      warm.current = undefined;
    };
    const start = () => {
      if (owner !== getMe() || !isCachedOwnerHit(id)) return;
      const cap = new Capability(id);
      warm.current = { cap, owner, until: Date.now() + 5000 };
      void cap.ensure().catch(() => {
        if (warm.current?.cap === cap) drop();
      });
    };
    // Don't mint for every intermediate match while typing or arrowing.
    const timer = typing ? setTimeout(start, 150) : undefined;
    if (!typing) start();
    const expiry = setTimeout(drop, 5000);
    return () => {
      clearTimeout(timer);
      clearTimeout(expiry);
      drop();
    };
  }, [id, owner]); // A query change with the same active hit needs no new request.

  return (target: string) => {
    const next = warm.current;
    if (!next || next.cap.itemId !== target) return;
    picked?.cap.close();
    picked = next;
    warm.current = undefined;
    setTimeout(() => {
      if (picked === next) {
        picked = undefined;
        next.cap.close();
      }
    }, 0);
  };
}
