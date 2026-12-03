import type { LinkAccess } from "@gunk/shared";
import { Icon } from "../ui/icons";

// Private is the default, so it gets no badge.
const LABEL: Record<Exclude<LinkAccess, "none">, string> = { read: "View link", write: "Edit link" };

export function AccessBadge({ access }: { access: LinkAccess }) {
  if (access === "none") return null;
  return (
    <span class={`badge badge-${access}`}>
      <Icon name={access === "read" ? "eye" : "pencil"} size={12} />
      {LABEL[access]}
    </span>
  );
}
