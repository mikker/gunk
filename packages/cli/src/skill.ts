// The agent skill (SKILL.md), embedded so `goop --skill` prints the copy that
// matches this build, also in a compiled binary.

import text from "../SKILL.md" with { type: "text" };

export const SKILL: string = text;
