import { expect, test } from "bun:test";
import { ERROR_STATUS, errorResponse, isErrorBody, ToiletError } from "./errors";

test("ToiletError carries status and envelope", () => {
  const e = new ToiletError("conflict", "stale", { rev: 3 });
  expect(e.status).toBe(409);
  expect(e.toBody()).toEqual({ error: { code: "conflict", message: "stale", details: { rev: 3 } } });
  expect(new ToiletError("gone", "x").toBody()).toEqual({ error: { code: "gone", message: "x" } });
});

test("errorResponse", async () => {
  const r = errorResponse("not_found", "no such item", { headers: { "X-A": "1" } });
  expect(r.status).toBe(404);
  expect(r.headers.get("content-type")).toContain("application/json");
  expect(r.headers.get("x-a")).toBe("1");
  const body = await r.json();
  expect(isErrorBody(body)).toBe(true);
  expect(body).toEqual({ error: { code: "not_found", message: "no such item" } });
});

test("status table", () => {
  expect(ERROR_STATUS.precondition_required).toBe(428);
  expect(ERROR_STATUS.gone).toBe(410);
  expect(ERROR_STATUS.not_implemented).toBe(501);
  expect(isErrorBody({ error: { code: "nope", message: "x" } })).toBe(false);
});
