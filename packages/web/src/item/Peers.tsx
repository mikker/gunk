// Who's here: editors from Yjs awareness, and everyone else (agents, apps,
// guests) from `_ws` presence.

import { useEffect, useState } from "preact/hooks";
import type { JsonSocket } from "../lib/jsonws";
import { actorName, hueIndex, initials } from "../lib/format";
import { PALETTE_SIZE } from "../lib/identity";
import type { ItemSession } from "./session";
import { useSocket } from "./useSocket";

type Face = { key: string; name: string; color: number; you?: boolean };

export function Peers({ session, sock }: { session: ItemSession; sock: JsonSocket | null }) {
  const [, setN] = useState(0);
  useSocket(sock);
  useEffect(() => {
    const aw = session.provider?.awareness;
    if (!aw) return;
    const f = () => setN((n) => n + 1);
    aw.on("change", f);
    return () => aw.off("change", f);
  }, [session]);

  const faces: Face[] = [];
  const aw = session.provider?.awareness;
  if (aw) {
    aw.getStates().forEach((state, client) => {
      const u = state.user as { name?: unknown; color?: unknown } | undefined;
      if (!u || typeof u.name !== "string") return;
      faces.push({
        key: `y${client}`,
        name: u.name,
        color: typeof u.color === "number" ? u.color % PALETTE_SIZE : 0,
        you: client === session.doc.clientID,
      });
    });
  }
  // Web tabs show up through awareness already; list the rest.
  for (const p of sock?.peers ?? []) {
    if (p.state.via === "web") continue;
    // The server's name for a signed-in person beats what the client says it is.
    const name = p.name || (typeof p.state.name === "string" ? p.state.name : actorName(p.actor));
    faces.push({ key: `j${p.id}`, name: `${name}${p.role === "view" ? ", viewing" : ""}`, color: hueIndex(p.actor, PALETTE_SIZE) });
  }
  faces.sort((a, b) => Number(!!b.you) - Number(!!a.you));

  const shown = faces.slice(0, 5);
  return (
    <div class="peers" aria-label={`${faces.length} here`}>
      {shown.map((f) => (
        <span key={f.key} class={`avatar tc${f.color}${f.you ? " you" : ""}`} title={f.you ? `${f.name}, you` : f.name}>
          {initials(f.name)}
        </span>
      ))}
      {faces.length > shown.length && <span class="avatar more">+{faces.length - shown.length}</span>}
    </div>
  );
}
