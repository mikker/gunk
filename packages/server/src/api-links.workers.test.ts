import { env, runInDurableObject } from "cloudflare:test";
import { INDEX_DO_NAME, type ItemLinks } from "@gunk/shared";
import { expect, it } from "vitest";
import { admin, body, call, createItem, newUser } from "./testing/http";

it("continues past an empty page without revealing a revoked catalog candidate", async () => {
  const { cookie: headers } = await newUser();
  const ids = [(await createItem(admin)).id, (await createItem(admin)).id].sort();
  const root = await createItem(headers, { body: ids.map(id => `[x](gunk:${id})`).join(" ") });
  const index = env.INDEX.get(env.INDEX.idFromName(INDEX_DO_NAME));
  // Simulate a revoke outrunning its outbox: both rows look readable, but
  // only the second is live-readable. Set that grant through the API first.
  const second = await call(`/api/items/${ids[1]}/share`, {
    method: "POST", headers: admin, body: JSON.stringify({ orgAccess: "read" }),
  });
  expect(second.status).toBe(200);
  await runInDurableObject(index, (_i, state) => {
    state.storage.sql.exec("UPDATE items SET org_access = 'read', title = 'revoked title' WHERE id = ?", ids[0]!);
  });
  const url = `/api/items/${root.id}/links?limit=1`;
  const page = await body<ItemLinks>(await call(url, { headers }));
  expect(page.outgoing).toEqual([]);
  expect(page.outgoingCursor).toBeTruthy();
  expect(JSON.stringify(page)).not.toContain(ids[0]);
  expect(JSON.stringify(page)).not.toContain("revoked title");
  const next = await body<ItemLinks>(await call(`${url}&outgoingCursor=${page.outgoingCursor}`, { headers }));
  expect(next.outgoing.map(row => row.id)).toEqual([ids[1]]);
  expect(next.outgoingCursor).toBeUndefined();
});
