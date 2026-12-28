import {
  dismissLookup,
  closeCollectionFilters,
  expect,
  openCollectionFilters,
  test,
  saveFromRound,
  toggleInWheel,
  type Page,
  pickSampleDeck,
} from "./fixtures";
import { mailpit, signIn } from "./mailpit";

/** How long the deck lookup gets to open here, where the round behind it is still loading. */
const SLOW_LOOKUP_MS = 10_000;

/** A saved deck's own page, by its address. */
const DECK_PAGE_URL = /\/decks\/[^/]+\/[A-Za-z0-9]{8,32}(\?saved=1)?$/;
/** Saving, copying and loading a deck each wait on the local database: as long as the saved deck checks allow. */
const STEP_WAIT_MS = 30_000;
/** Saving a deck runs the whole deck tool first, and finding every card taps each one: room for both. */
const LONG_TEST_MS = 180_000;

/** Every card on Assemble, found or not: the plates' own buttons, inside the group lists (the pips sit outside them). */
const cards = (page: Page) => page.locator("ul[aria-label] button[aria-pressed]");
const foundCards = (page: Page) => page.locator('ul[aria-label] button[aria-pressed="true"]');
const missingCards = (page: Page) => page.locator('ul[aria-label] button[aria-pressed="false"]');

// Saving a deck needs an account, so these run only where the local mail catcher is up. One deck runs through them all.
test.skip(!mailpit, "set E2E_MAILPIT_URL to run the Assemble checks");
test.describe.configure({ mode: "serial" });

const ownerEmail = `assemble-${Date.now()}@test.invalid`;
let deckPath = "";
let deckName = "";

/** Opens the deck's Assemble page from its own page, and waits for the checklist. */
async function openAssemble(page: Page) {
  await page.goto(deckPath);
  await page.getByRole("link", { name: "Assemble", exact: true }).click();
  await page.waitForURL(`${deckPath}/assemble`, { timeout: STEP_WAIT_MS });
  await expect(cards(page).first()).toBeVisible({ timeout: STEP_WAIT_MS });
}

test("the owner saves the sample deck", async ({ page, request }) => {
  test.setTimeout(LONG_TEST_MS);
  await signIn(page, request, ownerEmail, "/decks");
  await page.goto("/upgrade");
  await pickSampleDeck(page);
  await page.getByRole("button", { name: "Analyze deck" }).click();
  await dismissLookup(page, SLOW_LOOKUP_MS);
  await saveFromRound(page);
  await page.waitForURL(DECK_PAGE_URL, { timeout: STEP_WAIT_MS });
  deckPath = new URL(page.url()).pathname;
  // The page's own address: the one a save lands on says "Saved" before the name.
  await page.goto(deckPath);
  deckName = (await page.locator("#deck-heading").textContent())?.trim() ?? "";
  expect(deckName).not.toBe("");
});

test("signed out, Assemble filters the deck, keeps found cards across a reload, and Hide found hides them", async ({ page }) => {
  await openAssemble(page);
  const total = await cards(page).count();

  // A colour and a mana value on the wheels each narrow the list; tapped again, the whole deck is back.
  await openCollectionFilters(page);
  await page.getByRole("button", { name: "Colors", exact: true }).locator("visible=true").click();
  const colour = page.getByRole("dialog", { name: "Colors", exact: true }).getByRole("button").first();
  await colour.click();
  await expect.poll(() => cards(page).count()).toBeLessThan(total);
  await colour.click();
  await expect(cards(page)).toHaveCount(total);
  await page.keyboard.press("Escape");
  await toggleInWheel(page, "Cost", ["Mana value 2"]);
  await expect.poll(() => cards(page).count()).toBeLessThan(total);
  await toggleInWheel(page, "Cost", ["Mana value 2"]);
  await expect(cards(page)).toHaveCount(total);
  await closeCollectionFilters(page);

  // Two cards found; the marks live in this browser, so a reload keeps them.
  await cards(page).nth(0).click();
  await cards(page).nth(1).click();
  await expect(foundCards(page)).toHaveCount(2);
  await page.reload();
  await expect(foundCards(page)).toHaveCount(2, { timeout: STEP_WAIT_MS });

  await openCollectionFilters(page);
  await page.getByRole("switch", { name: "Hide found" }).locator("visible=true").click();
  await expect(foundCards(page)).toHaveCount(0);
  await expect(cards(page)).toHaveCount(total - 2);
});

test("signed in, finding every card marks the deck built", async ({ page, request }) => {
  test.setTimeout(LONG_TEST_MS);
  await signIn(page, request, ownerEmail, deckPath);
  await openAssemble(page);

  // Each tap marks every copy of a card; the last one asks to mark the deck built.
  while ((await missingCards(page).count()) > 0) await missingCards(page).first().click();
  const dialog = page.getByRole("dialog", { name: "Nice Deck!" });
  await dialog.getByRole("button", { name: "BUILT!" }).click();
  await expect(dialog.getByText(/is marked built\./)).toBeVisible({ timeout: STEP_WAIT_MS });

  await page.goto(deckPath);
  await expect(page.getByRole("switch", { name: "Built" })).toBeChecked({ timeout: STEP_WAIT_MS });
});

test("another player's Edit makes a copy whose Changelog links the original", async ({ page, request }) => {
  await signIn(page, request, `assemble-copy-${Date.now()}@test.invalid`, deckPath);
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.waitForURL(/\/decks\/[^/]+\/[A-Za-z0-9]{8,32}\/edit$/, { timeout: STEP_WAIT_MS });

  const copyPath = new URL(page.url()).pathname.replace(/\/edit$/, "");
  expect(copyPath).not.toBe(deckPath);
  await page.goto(copyPath);
  const changelog = page.getByRole("region", { name: "Changelog" });
  await expect(changelog.getByText("Copied from")).toBeVisible({ timeout: STEP_WAIT_MS });
  await expect(changelog.getByRole("link", { name: deckName, exact: true })).toHaveAttribute("href", deckPath);
});

test("another player's BUILT! makes their own built copy and opens it", async ({ page, request }) => {
  test.setTimeout(LONG_TEST_MS);
  await signIn(page, request, `assemble-build-${Date.now()}@test.invalid`, deckPath);
  await openAssemble(page);

  while ((await missingCards(page).count()) > 0) await missingCards(page).first().click();
  const dialog = page.getByRole("dialog", { name: "Nice Deck!" });
  await expect(dialog.getByText(/adds a built copy of this deck/)).toBeVisible();
  await dialog.getByRole("button", { name: "BUILT!" }).click();
  await expect(page.getByRole("status").filter({ hasText: "This copy is in My Decks" })).toBeVisible({ timeout: STEP_WAIT_MS });
  // The toast's ?built=copy goes at once, so a reload won't repeat it.
  await page.waitForURL(DECK_PAGE_URL, { timeout: STEP_WAIT_MS });

  // The copy is this player's own deck: its Built switch is on and its Changelog links the original.
  expect(new URL(page.url()).pathname).not.toBe(deckPath);
  await expect(page.getByRole("switch", { name: "Built" })).toBeChecked({ timeout: STEP_WAIT_MS });
  const changelog = page.getByRole("region", { name: "Changelog" });
  await expect(changelog.getByRole("link", { name: deckName, exact: true })).toHaveAttribute("href", deckPath);
});
