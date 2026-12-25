import { expect, test } from "bun:test";
import { forceStates } from "./forced";

test("adds a class to each forced pseudo-class, not to media queries", () => {
  const css = "@media (hover: hover) { a:hover { x: 1 } }\nb:focus-visible, c:active { y: 2 }";
  expect(forceStates(css)).toBe(
    "@media (hover: hover) { a:is(:hover, .is-hover) { x: 1 } }\nb:is(:focus-visible, .is-focus), c:is(:active, .is-active) { y: 2 }",
  );
});
