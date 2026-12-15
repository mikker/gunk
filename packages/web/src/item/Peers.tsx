// Who's here: editors from Yjs awareness, and everyone else (agents, apps,
// guests) from `_ws` presence. Each is coloured by their uid (identity.ts), as
// their cursor is; someone without one by their actor.

import { actorUserId } from "@gunk/shared";
import { useEffect, useState } from "preact/hooks";
import type { JsonSocket } from "../lib/jsonws";
import { actorName } from "../lib/format";
import { Icon } from "../ui/icons";
import { Avatar } from "../ui/Avatar";
import type { ItemSession } from "./session";
import { useSocket } from "./useSocket";

type Face = { key: string; name: string; id: string; you?: boolean };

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
      const u = state.user as { name?: unknown; id?: unknown } | undefined;
      if (!u || typeof u.name !== "string") return;
      faces.push({ key: `y${client}`, name: u.name, id: typeof u.id === "string" ? u.id : u.name, you: client === session.doc.clientID });
    });
  }
  // Web tabs show up through awareness already; list the rest.
  for (const p of sock?.peers ?? []) {
    if (p.state.via === "web") continue;
    // The server's name for a signed-in person beats what the client says it is.
    const name = p.name || (typeof p.state.name === "string" ? p.state.name : actorName(p.actor));
    faces.push({ key: `j${p.id}`, name: `${name}${p.role === "view" ? ", viewing" : ""}`, id: actorUserId(p.actor) ?? p.actor });
  }
  faces.sort((a, b) => Number(!!b.you) - Number(!!a.you));

  const shown = faces.slice(0, 5);
  return (
    <div class="peers" aria-label={`${faces.length} here`}>
      <span class="peer-count"><Icon name="users" size={15} />{faces.length}</span>
      {shown.map((f) => (
        <Avatar key={f.key} size="stack" name={f.name} id={f.id} title={f.you ? `${f.name}, you` : f.name} />
      ))}
      {faces.length > shown.length && <span class="avatar more">+{faces.length - shown.length}</span>}
    </div>
  );
}
