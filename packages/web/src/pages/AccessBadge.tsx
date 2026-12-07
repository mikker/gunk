import type { IndexRow } from "@gunk/shared";
import { audience } from "../lib/access";
import { Icon, type IconName } from "../ui/icons";

// One badge per card, for the widest audience (PLAN-AUTH §4.4). Private is the
// default, so it gets none.
// A team's badge is its slug, when the list has it.
export function AccessBadge({ item, teamSlug }: { item: Pick<IndexRow, "linkAccess" | "teamId" | "teamAccess" | "orgAccess">; teamSlug?: string | null }) {
  const a = audience(item);
  if (a === "private") return null;
  let icon: IconName;
  let label: string;
  let title: string;
  if (a === "link") {
    icon = item.linkAccess === "read" ? "eye" : "pencil";
    label = item.linkAccess === "read" ? "View link" : "Edit link";
    title = item.linkAccess === "read" ? "Anyone with the link can view" : "Anyone with the edit link can edit";
  } else if (a === "org") {
    icon = "globe";
    label = "Org";
    title = item.orgAccess === "write" ? "Everyone here can edit" : "Everyone here can view";
  } else {
    icon = "users";
    label = teamSlug || "Team";
    title = `${teamSlug ? `Team ${teamSlug}` : "The team"} can ${item.teamAccess === "write" ? "edit" : "view"}`;
  }
  return (
    <span class={`badge badge-${a}${a === "team" ? " team-chip" : ""}`} title={title}>
      <Icon name={icon} size={12} />
      {label}
    </span>
  );
}
