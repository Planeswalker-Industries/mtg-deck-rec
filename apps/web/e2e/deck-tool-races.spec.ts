import { dismissLookup, DECK_PAGE_URL, expect, openSaveSheet, openSwap, reviewHeadline, test, type Page, pickSampleDeck } from "./fixtures";
import { DRAFTS_KEY } from "../src/lib/deck-storage-keys";
import { mailpit, signIn } from "./mailpit";

/*
 * What the deck tool does with an answer that comes after the player has moved on, and with a second save pressed before
 * the first has landed. The server's answers are held back here, since locally they arrive too fast to race.
 */

test.skip(!process.env.E2E_LOCAL_DATA, "mock answers never leave the browser, so there is nothing to hold back (E2E_LOCAL_DATA)");

/** Recommendations on a cold server take a while. */
const WAIT_MS = 60_000;
/** Longer than anything the page does with an answer it wants. */
const SETTLE_MS = 3_000;
const BUY = /^Buy( on)? (TCGplayer|Mana Pool|Card Kingdom)/;

/** Holds back the server actions whose body has `mark`, until `release`. `held` counts them. */
async function holdBack(page: Page, mark: string) {
  let open: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    open = resolve;
  });
  const seen = { held: 0 };
  await page.route("**/*", async (route) => {
    const request = route.request();
    if (request.method() === "POST" && request.headers()["next-action"] && (request.postData() ?? "").includes(mark)) {
      seen.held += 1;
      await gate;
    }
    await route.fallback();
  });
  return { seen, release: () => open() };
}

const box = (page: Page) => page.locator("#decklist");

async function analyzeSample(page: Page) {
  await page.goto("/upgrade");
  await pickSampleDeck(page);
  await expect(box(page)).not.toHaveValue("");
  await page.getByRole("button", { name: "Analyze deck" }).click();
  await dismissLookup(page);
  await expect(reviewHeadline(page)).toBeVisible({ timeout: WAIT_MS });
}

/** The store's own page is none of this test's business. */
const keepStoresOut = (page: Page) =>
  page.context().route(/tcgplayer|manapool|cardkingdom|impact|sjv\.io|pxf\.io/, (route) => route.abort());

const steps = (page: Page) => page.getByRole("navigation", { name: "Deck upgrade steps" });

/** A swap, so the round has a card to buy, then Finish. */
async function finishWithASwap(page: Page) {
  await openSwap(page);
  const swap = page.getByRole("button", { name: /^Swap cards: / });
  await expect(swap).toBeVisible({ timeout: WAIT_MS });
  await swap.click();
  await steps(page).getByRole("button", { name: "Finish" }).click();
  const list = page.getByRole("region", { name: /^Cart \d+$/ });
  await expect(list.getByRole("link", { name: BUY })).toBeVisible({ timeout: WAIT_MS });
  return list;
}

test("Clear and Cancel let go of a list still being read", async ({ page }) => {
  test.setTimeout(120_000);
  await analyzeSample(page);
  await page.getByRole("button", { name: "Edit decklist" }).click();
  const list = await box(page).inputValue();

  // Cancel goes back to the round, and the late answer doesn't start another.
  const forCancel = await holdBack(page, '"text"');
  await box(page).fill(list.replace(/^1 Sol Ring.*$/m, "1 Mind Stone"));
  await page.getByRole("button", { name: "Analyze deck" }).click();
  await expect.poll(() => forCancel.seen.held).toBe(1);
  // A list read again shuffles like the first one, with the way back on the shuffle.
  await expect(page.getByRole("status", { name: "Reading your decklist" })).toBeVisible();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(box(page)).toBeHidden();
  forCancel.release();
  await page.waitForTimeout(SETTLE_MS);
  await page.getByRole("button", { name: "Edit decklist" }).click();
  await expect(page.getByRole("button", { name: "Analyze deck" })).toBeEnabled();
  await page.unroute("**/*");

  // Clear empties the tool for good: the late answer doesn't bring the deck back, here or in this browser.
  const forClear = await holdBack(page, '"text"');
  await page.getByRole("button", { name: "Analyze deck" }).click();
  await expect.poll(() => forClear.seen.held).toBe(1);
  // Under the shuffle, which takes the taps: Clear is still there for the keyboard.
  await page.getByRole("button", { name: "Clear", exact: true }).press("Enter");
  await expect(box(page)).toHaveValue("");
  forClear.release();
  await page.waitForTimeout(SETTLE_MS);
  await expect(box(page)).toHaveValue("");
  await expect(steps(page)).toHaveCount(0);
  expect(await page.evaluate((key) => localStorage.getItem(key), DRAFTS_KEY)).toBeNull();
});

test("Buy pressed twice before its save lands makes one deck", async ({ page, request }) => {
  test.skip(!mailpit, "set E2E_MAILPIT_URL to run the checks that need an account");
  test.setTimeout(180_000);
  await keepStoresOut(page);
  await signIn(page, request, `races-buy-${Date.now()}@test.invalid`, "/decks");
  await analyzeSample(page);
  const list = await finishWithASwap(page);
  const saves = await holdBack(page, '"isPublic"');
  const buy = list.getByRole("link", { name: BUY });
  await buy.click({ modifiers: ["ControlOrMeta"] });
  await expect.poll(() => saves.seen.held).toBe(1);
  await buy.click({ modifiers: ["ControlOrMeta"] });
  await page.waitForTimeout(500);
  saves.release();
  await expect(list.getByText("Saved to")).toBeVisible({ timeout: WAIT_MS });
  await page.waitForTimeout(SETTLE_MS);
  await page.goto("/decks");
  await expect(page.getByRole("listitem")).toHaveCount(1, { timeout: WAIT_MS });
});

test("Buy, then Save as Private before it lands, makes one deck and it is private", async ({ page, request, browser }) => {
  test.skip(!mailpit, "set E2E_MAILPIT_URL to run the checks that need an account");
  test.setTimeout(180_000);
  await keepStoresOut(page);
  await signIn(page, request, `races-private-${Date.now()}@test.invalid`, "/decks");
  await analyzeSample(page);
  const list = await finishWithASwap(page);
  const saves = await holdBack(page, '"isPublic"');
  await list.getByRole("link", { name: BUY }).click({ modifiers: ["ControlOrMeta"] });
  await expect.poll(() => saves.seen.held).toBe(1);
  const sheet = await openSaveSheet(page);
  await sheet.getByRole("button", { name: "Private" }).click();
  await sheet.getByRole("button", { name: "Save", exact: true }).click();
  await page.waitForTimeout(500);
  saves.release();
  await page.waitForURL(DECK_PAGE_URL, { timeout: WAIT_MS });
  const url = page.url();
  await page.goto("/decks");
  await expect(page.getByRole("listitem")).toHaveCount(1, { timeout: WAIT_MS });
  const stranger = await browser.newContext();
  const seen = await (await stranger.newPage()).goto(url);
  expect(seen?.status()).toBe(404);
  await stranger.close();
});

test("Buy with a saved deck open saves the round into it, and the page says so", async ({ page, request }) => {
  test.skip(!mailpit, "set E2E_MAILPIT_URL to run the checks that need an account");
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await keepStoresOut(page);
  await signIn(page, request, `races-open-${Date.now()}@test.invalid`, "/decks");
  await analyzeSample(page);
  const sheet = await openSaveSheet(page);
  await sheet.getByRole("textbox", { name: "Name" }).fill("Races e2e open deck");
  await sheet.getByRole("button", { name: "Save", exact: true }).click();
  await page.waitForURL(DECK_PAGE_URL, { timeout: WAIT_MS });
  await page.goto(`/upgrade?deck=${page.url().split("?")[0]!.split("/").pop()}`);
  await dismissLookup(page);
  await expect(reviewHeadline(page)).toBeVisible({ timeout: WAIT_MS });
  const list = await finishWithASwap(page);
  await list.getByRole("link", { name: BUY }).click({ modifiers: ["ControlOrMeta"] });
  await expect(list.getByText("Saved to")).toBeVisible({ timeout: WAIT_MS });
  expect(errors).toEqual([]);
});
