// Users & teams in the browser (PLAN-AUTH §7 Wave 1, step 4): log in with an
// email and password, and with GitHub (the fake GitHub run.ts starts); a team
// item shows on a teammate's dashboard and not on an outsider's.
//
// Skipped until the server has the users & teams routes (GET
// /api/auth/providers answers 200) and the login page has an email field
// (the web UI's half); GitHub also needs GOOP_E2E_GITHUB and github: true.

import { type Page, expect, test } from "@playwright/test";
import { authProviders, invitePerson, type Person, rand, teamOf } from "../lib/auth";
import { fakeGithubClient } from "../lib/fake-github";
import { api, base } from "./env";

let providers: Awaited<ReturnType<typeof authProviders>> = { status: 0, body: null };

test.beforeAll(async () => {
  providers = await authProviders(base());
});

/** Opens the login page; skips the test when the server or the page doesn't do users yet. */
async function loginPage(page: Page): Promise<void> {
  test.skip(providers.status !== 200, `users & teams aren't on this server yet (GET /api/auth/providers -> ${providers.status})`);
  await page.goto(base() + "/_/login");
  const email = page.getByLabel(/email/i);
  await page.waitForLoadState("networkidle");
  test.skip((await email.count()) === 0, "the login page has no email field yet (web UI, PLAN-AUTH Lane B)");
}

async function logInWithPassword(page: Page, p: Person): Promise<void> {
  await loginPage(page);
  await page.getByLabel(/email/i).fill(p.email);
  await page.getByLabel(/^password/i).fill(p.password);
  await page.getByRole("button", { name: /log in|sign in/i }).click();
  await expect(page).not.toHaveURL(/\/_\/login/);
}

test("email + password login; a team item reaches a teammate but not an outsider", async ({ browser }) => {
  test.skip(providers.status !== 200, `users & teams aren't on this server yet (GET /api/auth/providers -> ${providers.status})`);
  const R = rand();
  const admin = api();
  const team = teamOf(await admin.json("POST", "/api/teams", { slug: `ui-${R}`, name: `UI ${R}` }));
  const owner = await invitePerson(admin, { name: "Uma", teamId: team.id, teamRole: "owner" });
  const mate = await invitePerson(admin, { name: "Mo", teamId: team.id, teamRole: "member" });
  const outsider = await invitePerson(admin, { name: "Oz" });
  const title = `Team note ${R}`;
  const secret = `Private note ${R}`;
  await owner.api.create({ title, teamId: team.id, teamAccess: "read" });
  await owner.api.create({ title: secret });

  for (const [who, sees] of [
    [mate, true],
    [outsider, false],
  ] as const) {
    const context = await browser.newContext();
    const page = await context.newPage();
    try {
      await logInWithPassword(page, who);
      if (sees) await expect(page.getByText(title)).toBeVisible({ timeout: 15_000 });
      else {
        await page.waitForTimeout(1500);
        await expect(page.getByText(title)).toHaveCount(0);
      }
      await expect(page.getByText(secret)).toHaveCount(0);
    } finally {
      await context.close();
    }
  }
});

test("Continue with GitHub logs in a user whose verified email matches", async ({ page }) => {
  const githubUrl = process.env.GOOP_E2E_GITHUB;
  test.skip(!githubUrl || providers.body?.github !== true, "no fake GitHub wired to this server (run through run.ts)");
  const R = rand();
  const person = await invitePerson(api(), { name: "Gia" });
  const gh = fakeGithubClient(githubUrl!);
  const login = `gia-${R}`;
  await gh.addUser({ id: 800_000 + Math.floor(Math.random() * 90_000), login, name: "Gia", emails: [{ email: person.email, verified: true, primary: true }] });
  await gh.as(login);
  await loginPage(page);
  await page.getByRole("link", { name: /github/i }).or(page.getByRole("button", { name: /github/i })).first().click();
  await expect(page).toHaveURL(new RegExp(`^${base().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/_/(?!login)`), { timeout: 15_000 });
  const session = (await page.context().cookies(base())).find((c) => c.name === "goop_session");
  expect(session).toBeTruthy();
  const me = await (await page.request.get(base() + "/api/session")).json();
  expect(me.user?.id).toBe(person.id);
});
