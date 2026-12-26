// " · Forked from <title>" after a fork's stamp: a link to the original while the
// viewer can still open it, nothing once it's gone or out of their reach.

import { useEffect, useState } from "preact/hooks";
import { Api } from "../lib/api";
import { linkClick } from "../lib/router";

export function ForkedFrom({ id }: { id: string }) {
  const [title, setTitle] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setTitle(null);
    Api.get(id).then(
      (r) => live && setTitle(r.item.title || "Untitled"),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [id]);
  if (title === null) return null;
  return (
    <span class="forked-from">
      {" · Forked from "}
      <a href={`/_/items/${id}`} onClick={(e) => linkClick(e, `/items/${id}`)}>
        {title}
      </a>
    </span>
  );
}
