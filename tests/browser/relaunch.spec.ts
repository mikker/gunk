// An app opened from a private link that expired (a home-screen app, after its
// capability's 30 days or a member's 24 hours) relaunches: the page navigation
// goes to /_/open/<id>, which signs in when needed and comes back to the same
// page of the app under a fresh capability. Fetches keep the 403.

import { expect, test, type Page } from "@playwright/test";
import { importSigningKey, signCapability } from "@gunk/shared";
import { clientIpHeaders, invitePerson, type Person, rand } from "../lib/auth";
import { fakeGithubClient } from "../lib/fake-github";
import { SECRETS } from "../lib/server";
import { api, base } from "./env";

const INDEX = `<!doctype html><html><head><meta charset="utf-8"><title>Tally</title></head><body><h1>Tally</h1></body></html>`;
const LEVEL = `<!doctype html><html><head><meta charset="utf-8"><title>Level</title></head><body><h1>Level</h1><p id="q"></p>
<script>document.getElementById("q").textContent = location.search</script></body></html>`;

/** A phone-sized window: the home-screen case. */
test.use({ viewport: { width: 390, height: 760 } });

// Parallel sign-ins should not share the suite's per-client login quota.
test.beforeEach(async ({ page }) => {
  await page.setExtraHTTPHeaders(clientIpHeaders());
});

let owner: Person;
let id: string;
let accessVersion: number;

test.beforeAll(async () => {
  owner = await invitePerson(api(), { name: "Rae" });
  const created = await owner.api.create({ title: "Tally" });
  id = created.item.id;
  await owner.api.putFile(id, "index.html", INDEX, "text/html");
  await owner.api.putFile(id, "games/level.html", LEVEL, "text/html");
  const meta = (await owner.api.json("GET", `/api/items/${id}?body=0&data=0`)) as { item: { accessVersion: number } };
  accessVersion = meta.item.accessVersion;
});

/** A capability for the owner that expired a minute ago, signed as the server would. */
async function expiredCap(): Promise<string> {
  const key = await importSigningKey(SECRETS.SIGNING_KEY);
  return signCapability(key, { i: id, r: "owner", v: accessVersion, e: Math.floor(Date.now() / 1000) - 60, u: owner.id });
}

async function shot(page: Page, name: string): Promise<void> {
  const dir = process.env.GUNK_E2E_SHOTS;
  if (dir) await page.screenshot({ path: `${dir}/${name}.png` });
}

const appAt = (path: string) => new RegExp(`^${base().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/c/[^/]+${path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`);

test("an expired private link signs in and comes back to the same page of the app", async ({ page }) => {
  const cap = await expiredCap();
  // The app's own requests still see the 403.
  const res = await page.request.get(`${base()}/c/${cap}/_meta`);
  expect(res.status()).toBe(403);

  await page.goto(`${base()}/c/${cap}/games/level.html?x=1`);
  await expect(page).toHaveURL(/\/_\/login\?next=/);
  expect(new URL(page.url()).searchParams.get("next")).toBe(
    `/_/open/${id}?path=${encodeURIComponent("/games/level.html?x=1")}`,
  );
  await page.getByLabel("Email").fill(owner.email);
  await page.getByLabel("Password").fill(owner.password);
  await shot(page, "relaunch-login");
  await page.getByRole("button", { name: "Log in" }).click();

  await expect(page).toHaveURL(appAt("/games/level.html?x=1"));
  await expect(page.locator("h1")).toHaveText("Level");
  await expect(page.locator("#q")).toHaveText("?x=1");
  expect(new URL(page.url()).pathname).not.toContain(cap);
  expect(await page.evaluate(() => self.origin)).toBe("null"); // still the sandbox

  // The fresh capability works for the app's own requests too.
  const fresh = await (await page.request.get(page.url().replace(/games\/.*$/, "_meta"))).json();
  expect(fresh.title).toBe("Tally");
});

test("GitHub sign-in comes back to the app too", async ({ page }) => {
  const githubUrl = process.env.GUNK_E2E_GITHUB;
  const providers = await (await page.request.get(`${base()}/api/auth/providers`)).json();
  test.skip(!githubUrl || providers.github !== true, "no fake GitHub wired to this server (run through run.ts)");
  const gh = fakeGithubClient(githubUrl!);
  const login = `rae-${rand()}`;
  await gh.addUser({ id: 700_000 + Math.floor(Math.random() * 90_000), login, name: "Rae", emails: [{ email: owner.email, verified: true, primary: true }] });
  await gh.as(login);
  await page.goto(`${base()}/c/${await expiredCap()}/games/level.html`);
  await page.getByRole("link", { name: "Continue with GitHub" }).click();
  await expect(page).toHaveURL(appAt("/games/level.html"));
  await expect(page.locator("h1")).toHaveText("Level");
});

test("signed in, an expired link goes straight back into the app, without the web UI", async ({ page }) => {
  await signIn(page, owner);
  await page.goto("about:blank");
  const cap = await expiredCap();
  const res = await page.goto(`${base()}/c/${cap}/`);
  await expect(page).toHaveURL(appAt("/"));
  await expect(page.locator("h1")).toHaveText("Tally");
  // Two redirects on the server, the expired link to /_/open and that to a fresh link: no web UI on the way.
  const chain: string[] = [];
  for (let r = res!.request(); r; r = r.redirectedFrom()!) chain.unshift(new URL(r.url()).pathname);
  expect(chain).toEqual([`/c/${cap}/`, `/_/open/${id}`, new URL(page.url()).pathname]);
});

test("someone without access gets a message, not the app", async ({ page }) => {
  const outsider = await invitePerson(api(), { name: "Oz" });
  await signIn(page, outsider);
  await page.goto(`${base()}/c/${await expiredCap()}/`);
  await expect(page).toHaveURL(new RegExp(`/_/open/${id}$`));
  await expect(page.getByRole("heading", { name: "Couldn't open this app" })).toBeVisible();
  await expect(page.getByText(`It was deleted, or ${outsider.email} has no access to it.`)).toBeVisible();
  await shot(page, "relaunch-denied");
});

async function signIn(page: Page, p: Person): Promise<void> {
  await page.goto(`${base()}/_/login`);
  await page.getByLabel("Email").fill(p.email);
  await page.getByLabel("Password").fill(p.password);
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page).not.toHaveURL(/\/_\/login/);
}
