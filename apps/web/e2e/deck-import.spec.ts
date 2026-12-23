import { FORESTS_TO_100, deckWith, expect, fillDecklist, test, type Page } from "./fixtures";
import { clearInbox, latestSignInTokenHash, mailpit, signIn } from "./mailpit";

/** Reading a deck on a cold server takes a while. */
const READ_WAIT_MS = 60_000;
/** Where the browser keeps a save waiting on sign-in (`lib/pending-save.ts`). */
const PENDING_SAVE_KEY = "mtg-deck-rec:pending-save";
const DECK_PAGE_URL = /\/decks\/[^/]+\/[A-Za-z0-9]{8,32}$/;

const confirmation = (page: Page) => page.getByRole("region", { name: "Save your deck" });

/** Pastes a list on the import page and reads it. */
async function importList(page: Page, text: string) {
  await page.goto("/decks/import");
  await fillDecklist(page, text, "Continue");
  await page.getByRole("button", { name: "Continue", exact: true }).click();
}

test("opens signed out, stays out of search results, and has the export steps for a link it can't fetch", async ({ page }) => {
  await page.goto("/decks/import");
  await expect(page.getByRole("heading", { level: 1, name: /^Import a deck/ })).toBeVisible();
  await expect(page.locator('meta[name="robots"]').first()).toHaveAttribute("content", /noindex/);

  const box = page.getByRole("textbox", { name: "Decklist" });
  const guide = page.getByRole("status").filter({ hasText: "Moxfield deck links can't be imported" });
  await expect(async () => {
    await box.fill("https://moxfield.com/decks/example");
    await expect(guide).toBeVisible({ timeout: 2_000 });
  }).toPass();
  await expect(guide.getByRole("listitem")).toHaveCount(3);
  await expect(page.getByRole("button", { name: "Continue", exact: true })).toBeDisabled();
});

test("a file's deck goes to the confirm screen, named for its commander", async ({ page }) => {
  await page.goto("/decks/import");
  const csv = 'Quantity,Name,Category\n1,Sol Ring,Ramp\n1,"Chulane, Teller of Tales",Commander{top}\n';
  await page.locator("input[type=file]").setInputFiles({ name: "deck.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
  await expect(page.getByText("deck.csv")).toBeVisible();
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(confirmation(page)).toBeVisible({ timeout: READ_WAIT_MS });
  await expect(page.getByRole("textbox", { name: "Deck name" })).toHaveValue("Chulane, Teller of Tales");
  await expect(confirmation(page).getByText("2 cards", { exact: true })).toBeVisible();
});

test("bad lines are fixed or skipped, then Save goes through sign-in with the visibility chosen", async ({ page }) => {
  await importList(
    page,
    ["Commander", "1 Chulane, Teller of Tales", "", "Deck", "1 Sol Rimgg", "1 Qzxwvk", "1 Arcane Signet", "1 Lightning Bolt"].join("\n"),
  );
  const bad = page.getByRole("region", { name: "2 lines didn't match a card" });
  await bad.getByRole("button", { name: "Sol Ring for 1 Sol Rimgg", exact: true }).click({ timeout: READ_WAIT_MS });
  await page.getByRole("button", { name: "Skip 1 Qzxwvk", exact: true }).click();

  const confirm = confirmation(page);
  await expect(confirm).toBeVisible({ timeout: READ_WAIT_MS });
  await expect(page.getByText("1 line skipped", { exact: true })).toBeVisible();
  // Four cards, one off-color: said, and in nobody's way.
  await expect(page.getByText(/^\d+ deck issues?$/)).toBeVisible();

  await expect(confirm.getByRole("button", { name: "Public" })).toHaveAttribute("aria-pressed", "true");
  await expect(confirm.getByText("Anyone with the link can see this deck.")).toBeVisible();
  await page.getByRole("textbox", { name: "Deck name" }).fill("T160 private");
  await confirm.getByRole("button", { name: "Private" }).click();
  await expect(confirm.getByText("Only you can see this deck, but its cards still count toward play rates.")).toBeVisible();

  // Back to the list and in again: the name and the choice are still the player's.
  await confirm.getByRole("button", { name: "Edit decklist" }).click();
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(confirm.getByRole("button", { name: "Private" })).toHaveAttribute("aria-pressed", "true", { timeout: READ_WAIT_MS });
  await expect(page.getByRole("textbox", { name: "Deck name" })).toHaveValue("T160 private");
  // Nothing was kept or sent before Save.
  expect(await page.evaluate((key) => localStorage.getItem(key), PENDING_SAVE_KEY)).toBeNull();

  await confirm.getByRole("button", { name: "Save deck" }).click();
  await page.waitForURL(/\/sign-in/);
  expect(new URL(page.url()).searchParams.get("next")).toBe("/decks/import?resume=save");
  const kept = await page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? "null"), PENDING_SAVE_KEY);
  expect(kept).toMatchObject({ name: "T160 private", isPublic: false });
});

test("a line left out as a heading is named, an ordinary heading is not, and a skipped line joins it", async ({ page }) => {
  await importList(
    page,
    [
      "Commander",
      "1 Chulane, Teller of Tales",
      "",
      "Deck",
      "Ramp",
      "1 Sol Ring",
      "Cyc Rift",
      "1 Arcane Signet",
      "1 Qzxwvk",
      "1 Cultivate",
    ].join("\n"),
  );
  await page.getByRole("button", { name: "Skip 1 Qzxwvk", exact: true }).click({ timeout: READ_WAIT_MS });
  await page.getByText("2 lines skipped", { exact: true }).click({ timeout: READ_WAIT_MS });
  await expect(page.getByText("Cyc Rift", { exact: true })).toBeVisible();
  await expect(page.getByText("1 Qzxwvk", { exact: true })).toBeVisible();
  await expect(page.getByText("Ramp", { exact: true })).toHaveCount(0);
});

test("a list with no commander asks for one before the confirm screen", async ({ page }) => {
  await importList(page, ["Commander", "1 Sol Ring", "", "Deck", "1 Arcane Signet", "1 Chulane, Teller of Tales"].join("\n"));
  await page
    .getByRole("region", { name: "Pick your commander" })
    .getByRole("button", { name: "Chulane, Teller of Tales", exact: true })
    .click({ timeout: READ_WAIT_MS });
  await expect(page.getByRole("textbox", { name: "Deck name" })).toHaveValue("Chulane, Teller of Tales", { timeout: READ_WAIT_MS });
});

test("signed in, My decks imports a deck, which saves private to its own page", async ({ page, request }) => {
  test.skip(!mailpit, "set E2E_MAILPIT_URL to run the saved deck checks");
  await signIn(page, request, `import-${Date.now()}@test.invalid`, "/decks");
  await page.getByRole("link", { name: "Import a deck" }).click();
  await page.waitForURL("**/decks/import");
  await fillDecklist(page, deckWith(FORESTS_TO_100), "Continue");
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await confirmation(page).getByRole("button", { name: "Private" }).click({ timeout: READ_WAIT_MS });
  await page.getByRole("button", { name: "Save deck" }).click();

  await page.waitForURL(DECK_PAGE_URL, { timeout: READ_WAIT_MS });
  await expect(page.getByRole("switch", { name: "Public" })).not.toBeChecked();
  await expect(page.getByRole("link", { name: "Upgrade", exact: true })).toBeVisible();

  // Importing another starts with an empty box, not with the deck just saved.
  await page.goto("/decks");
  await expect(page.getByRole("listitem")).toHaveCount(1);
  await page.getByRole("link", { name: "Import a deck" }).click();
  await expect(page.getByRole("textbox", { name: "Decklist" })).toHaveValue("");
});

test("a private deck saved signed out is still private after sign-in, on its own page", async ({ page, request }) => {
  test.skip(!mailpit, "set E2E_MAILPIT_URL to run the saved deck checks");
  const email = `import-out-${Date.now()}@test.invalid`;
  await importList(page, deckWith(FORESTS_TO_100));
  await confirmation(page).getByRole("button", { name: "Private" }).click({ timeout: READ_WAIT_MS });
  await page.getByRole("button", { name: "Save deck" }).click();
  await page.waitForURL(/\/sign-in/);

  await clearInbox(request, email);
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Email me a code" }).click();
  const hash = await latestSignInTokenHash(request, email);
  await page.goto(`/auth/confirm?next=${encodeURIComponent("/decks/import?resume=save")}&token_hash=${hash}&type=email`);

  await page.waitForURL(DECK_PAGE_URL, { timeout: READ_WAIT_MS });
  await expect(page.getByRole("switch", { name: "Public" })).not.toBeChecked();
  await expect(page.getByRole("link", { name: "Upgrade", exact: true })).toBeVisible();
});
