import { expect, test } from "bun:test";
import { guardUnsaved, hasUnsaved } from "./unsaved";

test("hasUnsaved asks every registered check, until unregistered", () => {
  expect(hasUnsaved()).toBe(false);
  let dirty = false;
  const off = guardUnsaved(() => dirty);
  const offClean = guardUnsaved(() => false);
  expect(hasUnsaved()).toBe(false);
  dirty = true;
  expect(hasUnsaved()).toBe(true);
  off();
  expect(hasUnsaved()).toBe(false);
  offClean();
});
