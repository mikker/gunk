// The studio shows every state at once: each :hover, :focus-visible and
// :active in the kit also matches a class (.is-hover, .is-focus, .is-active),
// so a cell can be forced into a state. Only the studio's copy is rewritten.

const STATES: [RegExp, string][] = [
  [/:hover\b/g, ":is(:hover, .is-hover)"],
  [/:focus-visible\b/g, ":is(:focus-visible, .is-focus)"],
  [/:active\b/g, ":is(:active, .is-active)"],
];

export function forceStates(css: string): string {
  // `(hover: hover)` in a media query has no colon before "hover", so it's left alone.
  return STATES.reduce((out, [re, to]) => out.replace(re, to), css);
}
