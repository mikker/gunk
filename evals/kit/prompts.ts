// The prompts. Three without design direction, one control that gives it.
export const PROMPTS = {
  todo: "Make a little todo app and put it on gunk.",
  poll: "Build a poll for picking a team lunch spot and share it on gunk.",
  dashboard: "Publish a dashboard showing this week's fake sales numbers on gunk.",
  control:
    "Build a poll for picking a team lunch spot and share it on gunk. Make it neon cyberpunk with a dark purple gradient.",
} as const;

export type PromptId = keyof typeof PROMPTS;
