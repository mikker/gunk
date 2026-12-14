// The storage limits a deployment sets through MAX_*_BYTES (LIMIT_ENV in
// vitest.config.ts) are the ones the Worker and ItemDO enforce.

import { env, SELF } from "cloudflare:test";
import { LIMITS } from "@goop/shared";
import { describe, expect, it } from "vitest";

const ORIGIN = "https://goop.test";
const admin = { Authorization: `Bearer ${env.BOOTSTRAP_TOKEN}` };

function call(path: string, init?: RequestInit): Promise<Response> {
  return SELF.fetch(ORIGIN + path, { redirect: "manual", ...init });
}

async function createItem(body: Record<string, unknown> = {}): Promise<Response> {
  return call("/api/items", { method: "POST", headers: admin, body: JSON.stringify({ title: "T", ...body }) });
}

async function newItem(): Promise<string> {
  const r = await createItem();
  expect(r.status).toBe(201);
  return ((await r.json()) as { item: { id: string } }).item.id;
}

const putFile = (id: string, path: string, bytes: number) =>
  call(`/api/items/${id}/files/${path}`, { method: "PUT", headers: admin, body: "x".repeat(bytes) });

type ErrorBody = { error: { code: string; message: string; details?: { limit?: number } } };

describe("MAX_FILE_BYTES", () => {
  it("rejects a file over the configured size, and takes one at it", async () => {
    const id = await newItem();
    const over = await putFile(id, "big.bin", 1025);
    expect(over.status).toBe(413);
    expect(((await over.json()) as ErrorBody).error.details?.limit).toBe(1024);
    expect((await putFile(id, "fits.bin", 1024)).status).toBe(200);
  });
});

describe("MAX_ITEM_BYTES", () => {
  it("rejects a file that would take the item's files past the configured total", async () => {
    const id = await newItem();
    expect((await putFile(id, "a.bin", 1000)).status).toBe(200);
    const over = await putFile(id, "b.bin", 600);
    expect(over.status).toBe(413);
    expect(((await over.json()) as ErrorBody).error.message).toContain(`${1536} bytes`);
    // Overwriting counts the old size out.
    expect((await putFile(id, "a.bin", 1024)).status).toBe(200);
    expect((await putFile(id, "b.bin", 512)).status).toBe(200);
  });
});

describe("MAX_BODY_BYTES", () => {
  it("takes a body over the default limit when the deployment raises it", async () => {
    const body = "y".repeat(LIMITS.bodyBytes + 512 * 1024);
    const r = await createItem({ body });
    expect(r.status).toBe(201);
    const id = ((await r.json()) as { item: { id: string } }).item.id;
    const text = await call(`/api/items/${id}/text`, { headers: admin });
    expect((await text.text()).length).toBe(body.length);
    expect((await createItem({ body: "z".repeat(6 * 1024 * 1024 + 1) })).status).toBe(413);
  });
});
