import type { LinkAccess } from "@toilet/shared";
import { Icon } from "../ui/icons";

const LABEL: Record<LinkAccess, string> = { none: "Private", read: "Read link", write: "Write link" };

export function AccessBadge({ access }: { access: LinkAccess }) {
  return (
    <span class={`badge badge-${access}`} title={LABEL[access]}>
      <Icon name={access === "none" ? "lock" : access === "read" ? "eye" : "pencil"} size={12} />
      {access === "none" ? "Private" : access === "read" ? "Read" : "Write"}
    </span>
  );
}
