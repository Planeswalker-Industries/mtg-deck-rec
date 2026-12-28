import { expect, test } from "./fixtures";
import { mailpit, signIn } from "./mailpit";

// One after another: the signed-in ones share the seeded admin's inbox, and each empties it before asking for a code.
test.describe.configure({ mode: "default" });

/**
 * The admin area's guard, from outside. The three answers it can give are the point: a redirect when signed out, a
 * real 404 for a signed-in visitor who isn't a platform admin, and the app itself for one who is.
 *
 * The seeded admin (supabase/seed.sql) is the only platform admin locally, so signing in with any other address is
 * enough to be the non-admin case.
 */

test("signed out, /admin redirects to sign in", async ({ page }) => {
  await page.goto("/admin");
  await expect(page).toHaveURL(/\/sign-in\?next=%2Fadmin$/);
});

/** A well-formed id that names nothing: the guard answers before any lookup. */
const ZERO_UUID = "00000000-0000-0000-0000-000000000000";

/** Every admin endpoint, so a new one can't ship without the same guard. */
const ADMIN_API = [
  "/api/admin/users",
  "/api/admin/tags",
  "/api/admin/sync-runs",
  "/api/admin/sync-runs/latest",
  "/api/admin/accept-rates",
  "/api/admin/crawls",
  "/api/admin/crawls/decks?deckId=1",
  "/api/admin/crawls/sources",
  "/api/admin/crawls/runs",
  "/api/admin/worker",
  "/api/admin/reports",
  "/api/admin/errors",
  "/api/admin/errors/1",
  `/api/admin/users/${ZERO_UUID}/decks`,
  `/api/admin/decks/${ZERO_UUID}/cards`,
  `/api/admin/users/${ZERO_UUID}/collection`,
  `/api/admin/users/${ZERO_UUID}/collection/items`,
  "/api/admin/home",
  "/api/admin/open-counts",
  "/api/admin/audit-log",
  "/api/admin/decks",
  "/api/admin/decks?visibility=all",
  "/api/admin/trends",
  "/api/admin/errors/mutes",
  "/api/admin/health",
  "/api/admin/settings",
  "/api/admin/reports/1/errors",
  "/api/admin/topdeck",
  "/api/admin/steps",
  "/api/admin/buy-presses",
  "/api/admin/weekly-builders",
  "/api/admin/game-changers",
  "/api/admin/site-alert",
  "/api/admin/build-explainer",
  "/api/admin/tickets",
] as const;

/** Writes that change something beyond one record, refused signed out before their body is read. */
const ADMIN_WRITES = [
  { method: "PUT", path: "/api/admin/settings", data: { key: "serving_limits", value: {}, expected: {} } },
  { method: "POST", path: "/api/admin/revalidate", data: { path: "/" } },
  { method: "POST", path: "/api/admin/sources/enable", data: { source: "edhrec" } },
] as const;

test("signed out, the admin API refuses", async ({ request }) => {
  for (const path of ADMIN_API) {
    const res = await request.get(path);
    expect(res.status(), path).toBe(401);
    expect((await res.json()).error.code, path).toBe("UNAUTHENTICATED");
  }
  for (const { method, path, data } of ADMIN_WRITES) {
    const res = await request.fetch(path, { method, data });
    expect(res.status(), `${method} ${path}`).toBe(401);
  }
});

test("a signed-in visitor who isn't an admin gets a real 404", async ({ page, request }) => {
  test.skip(!mailpit, "needs the local mail catcher (E2E_MAILPIT_URL)");

  await signIn(page, request, `e2e-admin-${Date.now()}@example.com`, "/decks");

  const res = await page.goto("/admin");
  expect(res?.status()).toBe(404);
  await expect(page.getByRole("heading", { level: 1, name: "Page not found" })).toBeVisible();

  // The screens a link points at directly (the header's badges, a shared link) answer the same: /admin/crawls shows
  // third-party decklists, and a page that streams cannot refuse anyone by itself.
  const crawls = await page.goto("/admin/crawls");
  expect(crawls?.status()).toBe(404);
  const reports = await page.goto("/admin/reports");
  expect(reports?.status()).toBe(404);
  const errors = await page.goto("/admin/errors");
  expect(errors?.status()).toBe(404);

  // The API answers the same way, so nothing about the area is confirmed by either door.
  for (const path of ADMIN_API) {
    const api = await page.request.get(path);
    expect(api.status(), path).toBe(404);
  }
});

/** The first screen after a sign-in warms the whole console. */
const CONSOLE_MS = 60_000;
const READ_MS = 30_000;
/** The site header's refresh after a resolve lands within a few hundred milliseconds. */
const REFRESH_SETTLES_MS = 1_500;
/** Everything tracked about an account, a sortable column each. */
const ACCOUNT_COLUMNS = [
  "Last seen",
  "Decks",
  "Private",
  "Cards owned",
  "Entries",
  "Shared",
  "Last import",
  "Journeys",
  "Pasted",
  "Built",
  "Cards judged",
  "Errors hit",
  "Joined",
  "Email confirmed",
] as const;

test("a platform admin works through accounts: sorts them, reads one in full, renames it", async ({ page, request }) => {
  test.skip(!mailpit, "needs the local mail catcher (E2E_MAILPIT_URL)");
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 1440, height: 900 });

  await signIn(page, request, "admin@test.local", "/decks");
  await page.goto("/admin");
  await expect(page.getByRole("heading", { level: 1, name: "Overview" })).toBeVisible({ timeout: CONSOLE_MS });
  await expect(page.getByRole("heading", { level: 2, name: /needs? you$/ })).toBeVisible({ timeout: READ_MS });

  await page
    .getByRole("navigation", { name: "Admin", exact: true })
    .getByRole("link", { name: "Players" })
    .filter({ visible: true })
    .click();
  await expect(page).toHaveURL(/\/admin\/users$/);
  const accounts = page.getByRole("table", { name: "Accounts" });
  await expect(accounts).toBeVisible({ timeout: READ_MS });
  for (const column of ACCOUNT_COLUMNS) await expect(accounts.getByRole("button", { name: column, exact: true })).toBeAttached();
  await accounts.getByRole("button", { name: "Decks", exact: true }).click();
  await expect(page).toHaveURL(/sort=deck_count&order=desc/);
  await expect(accounts.getByRole("columnheader", { name: "Decks", exact: true })).toHaveAttribute("aria-sort", "descending");

  // Searched rather than read off the first page: every e2e run adds accounts.
  await page.getByPlaceholder("Email, name or id").fill("@test.local");
  await expect(accounts.getByRole("link", { name: "admin@test.local" })).toBeVisible({ timeout: READ_MS });
  await accounts.getByRole("link", { name: "anon@test.local" }).click();
  const record = page.getByRole("article", { name: "anon@test.local" });
  await expect(record.getByText("Journeys started")).toBeVisible({ timeout: READ_MS });

  // Its decks and its collection are one press away, whoever else may see them.
  await record.getByRole("button", { name: /^Decks / }).click();
  await expect(page).toHaveURL(/\/show\/decks/);
  await record.getByRole("button", { name: /^Cards / }).click();
  await expect(page).toHaveURL(/\/show\/collection/);
  await expect(record.getByText(/^(No collection\.|Different cards)$/)).toBeVisible({ timeout: READ_MS });

  // Renaming goes through the API and comes back on the record.
  const name = `Renamed ${Date.now()}`;
  await record.getByRole("button", { name: "Account", exact: true }).click();
  await record.getByRole("button", { name: "Edit" }).click();
  await record.getByLabel("Display name").fill(name);
  await record.getByRole("button", { name: "Save" }).click();
  await expect(record.getByRole("heading", { name })).toBeVisible({ timeout: READ_MS });

  // Put it back, so a rerun starts where this one did.
  const anon = await page.request.get("/api/admin/users?q=anon@test.local");
  const anonId = (await anon.json()).data.users[0].id as string;
  const restore = await page.request.patch(`/api/admin/users/${anonId}`, { data: { displayName: "Test anon" } });
  expect(restore.ok()).toBe(true);

  // The address the admins' list had before the console still leads to it.
  await page.goto("/admin/platform-admins");
  await expect(page).toHaveURL(/\/admin\/users\?show=admins$/, { timeout: CONSOLE_MS });
  await expect(accounts.getByRole("link", { name: "admin@test.local" })).toBeVisible({ timeout: READ_MS });
  await expect(accounts.getByRole("link", { name: "anon@test.local" })).toHaveCount(0);

  // The guard that matters most: nobody can lock themselves out of the area they administer. Asserted in the same
  // test as the rest because every sign-in spends one of the local email budget the whole suite shares.
  const me = await page.request.get("/api/admin/users?adminsOnly=1&q=admin@test.local");
  const myId = (await me.json()).data.users[0].id as string;
  const selfRevoke = await page.request.patch(`/api/admin/users/${myId}`, { data: { isAdmin: false } });
  expect(selfRevoke.status()).toBe(400);
  expect((await selfRevoke.json()).error.message).toContain("your own platform admin access");

  // The jump palette reaches a screen by name from anywhere, and an account's collection by its email.
  await page.keyboard.press("Control+k");
  const jump = page.getByRole("combobox", { name: "Jump to a screen or an account" });
  await jump.fill("audit");
  await jump.press("Enter");
  await expect(page.getByRole("heading", { level: 1, name: "Audit log" })).toBeVisible({ timeout: READ_MS });
  // A link in the site's own header lands on its screen from any other: the console hears Next's navigation.
  await page.locator("header").getByRole("link", { name: "Admin", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Overview" })).toBeVisible({ timeout: READ_MS });
  await page.goBack();
  await expect(page.getByRole("heading", { level: 1, name: "Audit log" })).toBeVisible({ timeout: READ_MS });
  // The looks above were recorded.
  await expect(page.getByText("Viewed an account's collection").first()).toBeVisible({ timeout: READ_MS });
  await page.keyboard.press("Control+k");
  await jump.fill("anon@test.local");
  await expect(page.getByRole("option", { name: /anon@test\.local.*cards?$/ })).toBeVisible({ timeout: READ_MS });
});

test("the console works on a phone: a list, its record, Back, and every screen behind More", async ({ page, request }) => {
  test.skip(!mailpit, "needs the local mail catcher (E2E_MAILPIT_URL)");
  test.setTimeout(120_000);
  await signIn(page, request, "admin@test.local", "/decks");
  await page.goto("/admin/users");
  const list = page.getByRole("list", { name: "Accounts" });
  await list.getByRole("link").first().click({ timeout: CONSOLE_MS });
  const record = page.getByRole("article");
  await expect(record).toBeVisible({ timeout: READ_MS });
  await expect(list).toBeHidden();
  await expect(record).toBeFocused();
  await record.getByRole("button", { name: "Accounts" }).click();
  await expect(list).toBeVisible();
  // A link inside a row is its own: the count of decks opens the decks, not the row's account.
  await page.goto("/admin/users?q=admin@test.local&sort=deck_count&order=desc");
  const decks = list.getByRole("link", { name: /^\d+ decks$/ });
  if (
    await decks
      .first()
      .isVisible({ timeout: READ_MS })
      .catch(() => false)
  ) {
    await decks.first().click();
    await expect(page).toHaveURL(/\/show\/decks/);
    await page.getByRole("article").getByRole("button", { name: "Accounts" }).click();
  }
  // Nothing on a console screen may push the page sideways.
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  await page.getByRole("button", { name: "More" }).click();
  await page.getByRole("option", { name: "Settings" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Settings" })).toBeVisible({ timeout: READ_MS });
});

test("a platform admin switches a tag off and back on, and reads the sync history", async ({ page, request }) => {
  test.skip(!mailpit, "needs the local mail catcher (E2E_MAILPIT_URL)");
  test.skip(!process.env.E2E_LOCAL_DATA, "needs the local catalog's tags (E2E_LOCAL_DATA)");
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });

  await signIn(page, request, "admin@test.local", "/decks");
  // A trivia tag nothing on the site reads, so switching it cannot disturb other tests.
  await page.goto("/admin/tags?show=all&q=alliteration");
  await page.getByRole("table", { name: "Tags" }).getByRole("link", { name: "alliteration", exact: true }).click({ timeout: CONSOLE_MS });
  const record = page.getByRole("article", { name: "alliteration" });

  await record.getByRole("switch", { name: "Switched off" }).click({ timeout: READ_MS });
  await record.getByLabel("Why").fill("e2e: trivia, not a job");
  await record.getByRole("button", { name: "Save" }).click();
  // It says who threw the switch, and keeps why.
  await expect(record.getByText(/Switched off by admin@test\.local/)).toBeVisible({ timeout: READ_MS });
  await expect(record.getByLabel("Why")).toHaveValue("e2e: trivia, not a job");

  // And back on, which clears all of it.
  await record.getByRole("switch", { name: "Switched off" }).click();
  await record.getByRole("button", { name: "Save" }).click();
  await expect(record.getByText(/Switched off by/)).toHaveCount(0, { timeout: READ_MS });

  // The history lists runs, and a run opens beside it with what it counted.
  await page.goto("/admin/sync-runs");
  await page.getByRole("table", { name: "Runs" }).getByRole("row").nth(1).getByRole("link").click({ timeout: CONSOLE_MS });
  await expect(page.getByRole("article", { name: "Run" }).getByText("Rows changed")).toBeVisible({ timeout: READ_MS });
});

test("resolving a ticket keeps the list as it was, and Undo takes it back", async ({ page, request }) => {
  test.skip(!mailpit, "needs the local mail catcher (E2E_MAILPIT_URL)");
  test.skip(!process.env.E2E_LOCAL_DATA, "needs a local database with error tickets (E2E_LOCAL_DATA)");
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await signIn(page, request, "admin@test.local", "/decks");
  // Reached from another screen: the address then differs from the one the server rendered, which is when a refresh
  // of the page would mount the console afresh.
  await page.goto("/admin/tickets");
  await expect(page.getByRole("heading", { level: 1, name: "Tickets" })).toBeVisible({ timeout: CONSOLE_MS });
  await page.getByRole("navigation", { name: "Admin", exact: true }).getByRole("link", { name: "Inbox" }).filter({ visible: true }).click();
  await page.getByLabel("Level").selectOption("warning");
  const open = page.getByRole("article");
  await expect(open).toBeVisible({ timeout: READ_MS });
  const id = (await open.getAttribute("aria-label"))!.replace("Ticket ", "");

  await page.keyboard.press("e");
  const resolved = page.getByText(`Resolved #${id}.`);
  await expect(resolved).toBeVisible({ timeout: READ_MS });
  // Past the refresh that follows, and well inside the notice's own six seconds.
  await page.waitForTimeout(REFRESH_SETTLES_MS);
  await expect(resolved).toBeVisible();
  await expect(page.getByLabel("Level")).toHaveValue("warning");
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByText(`Reopened #${id}.`)).toBeVisible({ timeout: READ_MS });
});
