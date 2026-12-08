import type { IndexRow } from "@gunk/shared";
import { audience } from "../lib/access";

// The widest audience of an item, as a word in a card's metadata line
// (PLAN-AUTH §4.4). Private is the default, so it gets none.
// A team's label is its slug, when the list has it.
export function AccessBadge({ item, teamSlug }: { item: Pick<IndexRow, "linkAccess" | "teamId" | "teamAccess" | "orgAccess">; teamSlug?: string | null }) {
  const a = audience(item);
  if (a === "private") return null;
  let label: string;
  let title: string;
  if (a === "link") {
    label = item.linkAccess === "read" ? "View link" : "Edit link";
    title = item.linkAccess === "read" ? "Anyone with the link can view" : "Anyone with the edit link can edit";
  } else if (a === "org") {
    label = "Org";
    title = item.orgAccess === "write" ? "Everyone here can edit" : "Everyone here can view";
  } else {
    label = teamSlug || "Team";
    title = `${teamSlug ? `Team ${teamSlug}` : "The team"} can ${item.teamAccess === "write" ? "edit" : "view"}`;
  }
  return (
    <span class={`badge badge-${a}${a === "team" ? " team-chip" : ""}`} title={title}>
      {label}
    </span>
  );
}
