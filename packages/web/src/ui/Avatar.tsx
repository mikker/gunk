// A person's avatar (PLAN-AUTH A10): initials, no remote images, in a palette
// colour by their uid (identity.ts colorOf). "stack" overlaps a row of them.

import { initials } from "@goop/shared";
import { colorOf } from "../lib/identity";

export function Avatar({ name, id, size = "md", title }: { name: string; id: string; size?: "sm" | "md" | "stack"; title?: string }) {
  return (
    <span class={`avatar avatar-${size} tc${colorOf(id)}`} title={title ?? name} aria-hidden={title ? undefined : "true"}>
      {initials(name)}
    </span>
  );
}
