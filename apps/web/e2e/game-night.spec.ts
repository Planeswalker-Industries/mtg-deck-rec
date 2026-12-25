import { expect, test, type Page } from "./fixtures";
import { clearInbox, latestSignInCode, mailpit } from "./mailpit";

/** Matching an import's cards, then reading them against every commander, on a cold server. */
const READ_WAIT_MS = 30_000;
/** Eight builds or more, on a cold server. */
const DEAL_WAIT_MS = 90_000;
const TABLE_TEST_MS = 180_000;
/** A collection export with 500 or more different cards; the seeded one isn't in the repo. */
const COLLECTION_FILE = process.env.E2E_COLLECTION_FILE;

async function importCollection(page: Page, text: string) {
  await page.getByLabel("Collection import", { exact: true }).fill(text);
  await page.getByRole("button", { name: "Import collection", exact: true }).click();
  await expect(page.getByRole("status").getByText("Imported your collection")).toBeVisible({ timeout: READ_WAIT_MS });
}

test.setTimeout(TABLE_TEST_MS);

test("a visitor with no collection is sent to import one, and back to Game Night", async ({ page }) => {
  await page.goto("/game-night");
  await expect(page.getByRole("heading", { level: 1, name: "Game Night" })).toBeVisible();
  await page.getByRole("link", { name: "Import your collection" }).click();
  await importCollection(page, "1 Chulane, Teller of Tales\n1 Sol Ring");
  const back = page.getByRole("region", { name: "Saved collection" }).getByRole("link", { name: "Back to Game Night" });
  await expect(back).toHaveAttribute("href", "/game-night");
  // One commander can't seat two players.
  await back.click();
  await expect(page.getByText("A table needs two commanders")).toBeVisible({ timeout: READ_WAIT_MS });
  await expect(page.getByRole("button", { name: "Deal the decks" })).toHaveCount(0);
});

test("a table address that could never be one is a real 404", async ({ request }) => {
  for (const path of ["/game-night/nope", "/game-night/aaaaaaaaaaaa-bbbbbbbbbbbb"])
    expect((await request.get(path)).status(), path).toBe(404);
});

test("a signed-out host deals a table, signs in with the emailed code to save it, and gets the link", async ({ page, request }) => {
  test.skip(!process.env.E2E_LOCAL_DATA || !COLLECTION_FILE, "needs the real catalog and a collection file (E2E_COLLECTION_FILE)");
  await page.goto("/collection/import?next=%2Fgame-night");
  await page
    .locator('input[type="file"]')
    .first()
    .setInputFiles(COLLECTION_FILE ?? "");
  await page.getByRole("button", { name: "Import collection", exact: true }).click();
  await page.getByRole("link", { name: "Back to Game Night" }).click({ timeout: DEAL_WAIT_MS });

  await page.getByRole("button", { name: "Deal the decks" }).click({ timeout: READ_WAIT_MS });
  const table = page.getByRole("list", { name: "Decks at the table" });
  await expect(table.getByRole("button")).toHaveCount(4, { timeout: DEAL_WAIT_MS });
  const first = await table.getByRole("button").evaluateAll((seats) => seats.map((seat) => seat.getAttribute("aria-label")));

  // Dealing again brings other commanders.
  await page.getByRole("button", { name: "Deal again" }).click();
  await expect(table).toHaveCount(0);
  await expect(table.getByRole("button").first()).toBeVisible({ timeout: DEAL_WAIT_MS });
  const second = await table.getByRole("button").evaluateAll((seats) => seats.map((seat) => seat.getAttribute("aria-label")));
  expect(second.filter((name) => first.includes(name))).toEqual([]);

  await page.getByRole("button", { name: /^Save \d public decks and get the link$/ }).click();
  await expect(page).toHaveURL(/\/sign-in\?next=%2Fgame-night%3Fresume%3Dsave$/, { timeout: READ_WAIT_MS });
  if (!mailpit) return;

  // The code brings the player back to the same page, still mounted, which has to notice it is to finish the save.
  const email = `e2e-table-${Date.now()}@example.com`;
  await clearInbox(request, email);
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Email me a code" }).click();
  await page.getByLabel("Code").fill(await latestSignInCode(request, email));
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Your table is set" })).toBeVisible({ timeout: DEAL_WAIT_MS });
  const codes = new URL(page.url()).pathname.split("/").at(-1)?.split("-") ?? [];
  expect(codes).toHaveLength(second.length);

  // Back is a page to use again, not one still saving.
  await page.goBack();
  await expect(page.getByRole("button", { name: "Deal the decks" })).toBeEnabled({ timeout: DEAL_WAIT_MS });
  await page.goForward();

  // A guest without an account sees the same decks and can say which is theirs.
  await page.context().clearCookies();
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto(`/game-night/${codes.join("-")}`);
  await expect(page.getByRole("heading", { level: 1, name: "Pick your deck for game night" })).toBeVisible();
  await table.getByRole("button").nth(1).click();
  await page.getByRole("button", { name: /^I'm playing / }).click();
  await expect(page.getByRole("status").getByText("Copied. Paste it in your group chat.")).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(new RegExp(`^I'm playing .+/decks/[^/]+/${codes[1]}$`));
});
