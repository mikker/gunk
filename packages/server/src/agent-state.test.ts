import { expect, test } from "bun:test";
import type { LiveState } from "@earendil-works/pi-durable";
import type { TokenScope } from "@gunk/shared";
import { itemLine, MAX_PROMPT_TITLE_CHARS, MAX_SCOPES, recordScope, runScope } from "./agent-state";

const live = (inputs: number[]) => ({ run: { taskId: 1, inputs, turns: 0 } }) as unknown as LiveState;

test("a run acts with the lowest scope of its prompts, admin capped to rw", () => {
  const scopes: Record<string, TokenScope> = { "1": "admin", "2": "rw", "3": "ro" };
  expect(runScope(live([1]), scopes)).toBe("rw");
  expect(runScope(live([2]), scopes)).toBe("rw");
  expect(runScope(live([1, 2]), scopes)).toBe("rw");
  expect(runScope(live([1, 3]), scopes)).toBe("ro");
});

test("an unknown run or prompt reads as ro", () => {
  expect(runScope(undefined, { "1": "rw" })).toBe("ro");
  expect(runScope({} as LiveState, { "1": "rw" })).toBe("ro");
  expect(runScope(live([]), { "1": "rw" })).toBe("ro");
  expect(runScope(live([1, 9]), { "1": "rw" })).toBe("ro");
});

test("scopes keep the first value per submission and the newest MAX_SCOPES", () => {
  const scopes: Record<string, TokenScope> = {};
  recordScope(scopes, 5, "ro");
  recordScope(scopes, 5, "rw"); // a retried requestId
  expect(scopes).toEqual({ "5": "ro" });
  for (let i = 6; i < 6 + MAX_SCOPES; i++) recordScope(scopes, i, "rw");
  expect(Object.keys(scopes)).toHaveLength(MAX_SCOPES);
  expect(scopes["5"]).toBeUndefined();
  expect(scopes[String(5 + MAX_SCOPES)]).toBe("rw");
});

test("the system prompt quotes the item's title, cut short", () => {
  expect(itemLine({ itemId: "I", title: 'A "quoted"\ntitle', kind: "app" })).toBe('The current item is the app titled "A \\"quoted\\"\\ntitle" (ID I).');
  const line = itemLine({ itemId: "I", title: "t".repeat(5000), kind: "document" });
  expect(line).toContain(`"${"t".repeat(MAX_PROMPT_TITLE_CHARS)}…"`);
  expect(line.length).toBeLessThan(MAX_PROMPT_TITLE_CHARS + 80);
});
