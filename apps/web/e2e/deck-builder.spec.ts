import { deckWith, expect, fillDecklist, saveFromRound, test, DECK_PAGE_URL, type Page } from "./fixtures";
import { mailpit, signIn } from "./mailpit";

/*
 * The deckbuilder: a saved deck's Edit. Saving needs an account, so these run only where the local mail catcher is up,
 * not in CI: its mock build writes no saved deck to open. What CI covers is the logic under it, the deck edits and the
 * undo history (`builder.test.ts`, `history.test.ts` in @mtg/core).
 */
test.skip(!mailpit, "set E2E_MAILPIT_URL to run the deckbuilder checks");

/** Tailwind's `lg` breakpoint, where the deckbuilder shows search beside the deck instead of its own tab. */
const LG_BREAKPOINT_PX = 1024;
/** Past the deckbuilder's save debounce and the re-read of the deck after it. */
const AUTO_SAVE_WAIT_MS = 3_000;
/** A legendary creature whose full name matches it alone, in the sample commander's colors and not in the sample deck. */
const LONE_MATCH = "Lurrus of the Dream-Den";
/** Each test signs in a new account and saves a deck before it gets to the builder. */
const BUILDER_TEST_TIMEOUT_MS = 120_000;
test.describe.configure({ timeout: BUILDER_TEST_TIMEOUT_MS });

/**
 * Saves the supplied list or the sample deck to a new account and opens its deckbuilder. Returns the page's main content.
 */
async function openDeckbuilder(page: Page, decklist?: string) {
  await signIn(page, page.request, `builder-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@test.invalid`, "/decks");
  await page.goto("/upgrade");
  if (decklist) await fillDecklist(page, decklist);
  else await page.getByRole("button", { name: "Use sample deck" }).click();
  await page.getByRole("button", { name: "Analyze deck" }).click();
  const recs = page.getByRole("region", { name: "Recommendations" });
  // On the real catalog a short list can read above the chosen bracket, which asks first.
  const bracketWarning = page.getByRole("dialog", { name: /^Deck Bracket/ });
  await expect(recs.or(bracketWarning)).toBeVisible({ timeout: 60_000 });
  if (await bracketWarning.isVisible()) await bracketWarning.getByRole("button", { name: "Proceed" }).click();
  await expect(recs).toBeVisible({ timeout: 60_000 });
  // With real data the sample commander may have no play data, which offers a deck lookup. Not needed here.
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Not now" })
    .click({ timeout: 3_000 })
    .catch(() => undefined);
  await saveFromRound(page);
  await page.waitForURL(DECK_PAGE_URL, { timeout: 30_000 });
  await page.getByRole("link", { name: "Edit", exact: true }).click();
  await expect(page.getByRole("link", { name: "Upgrade this deck" })).toBeVisible({ timeout: 30_000 });
  return page.getByRole("main");
}

/** Opens the deckbuilder's card search: its own tab on a phone, beside the deck on a wide screen. */
async function openCardSearch(page: Page) {
  const recs = await openDeckbuilder(page);
  const width = page.viewportSize()?.width ?? 0;
  if (width < LG_BREAKPOINT_PX) await recs.getByRole("button", { name: "Edit", exact: true }).click();
  return { recs, search: recs.getByRole("region", { name: "Add cards" }) };
}

test("the deckbuilder swaps a card for a replacement", async ({ page }) => {
  const recs = await openDeckbuilder(page);
  const deckList = recs.getByRole("region", { name: "Deck list" });
  const replace = deckList.getByRole("button", { name: /^Replace / }).first();
  await expect(replace).toBeVisible({ timeout: 60_000 });
  const target = ((await replace.getAttribute("aria-label")) ?? "").replace(/^Replace /, "");
  await replace.click();

  const sheet = page.getByRole("dialog");
  await expect(sheet.getByRole("heading", { name: `Replace ${target}` })).toBeVisible();
  await expect(sheet.getByText("Cards that do the same job, best fit first.")).toBeVisible();
  const swapIn = sheet.getByRole("button", { name: /^Swap in / });
  const nothing = sheet.getByText(/No legal replacements|No valid swaps right now/);
  await expect(swapIn.or(nothing)).toBeVisible({ timeout: 60_000 });
  if (await nothing.isVisible()) return;

  // Swapping puts the replacement in the deck in the card's place.
  const replacement = ((await swapIn.innerText()) ?? "").replace(/^Swap in /, "");
  await swapIn.click();
  await expect(sheet).toBeHidden();
  await expect(deckList.getByRole("button", { name: `Remove ${replacement}` })).toBeVisible();
  await expect(deckList.getByRole("button", { name: `Remove ${target}` })).toHaveCount(0);
  // A swap is one reversible edit, even though it changes two cards.
  await recs.getByRole("button", { name: /^Undo replacing / }).click();
  await expect(deckList.getByRole("button", { name: `Remove ${target}` })).toBeVisible();
  await expect(deckList.getByRole("button", { name: `Remove ${replacement}` })).toHaveCount(0);
});

test("deck history restores removed cards, respects text undo, and forgets a discarded branch", async ({ page }) => {
  const recs = await openDeckbuilder(page);
  const history = recs.getByRole("group", { name: "Deck history" });
  const undo = history.getByRole("button", { name: /^Undo/ });
  const redo = history.getByRole("button", { name: /^Redo/ });
  const deckList = recs.getByRole("region", { name: "Deck list" });
  const ring = deckList.getByRole("button", { name: "Remove Sol Ring" });
  const signet = deckList.getByRole("button", { name: "Remove Arcane Signet" });
  await expect(undo).toBeDisabled();
  await expect(redo).toBeDisabled();
  await ring.click();
  await expect(undo).toHaveAccessibleName("Undo removing Sol Ring");
  // A text field's own undo is left to it: the deck's name, being renamed.
  await recs.getByRole("button", { name: /^Rename deck: / }).click();
  await recs.getByRole("textbox", { name: "Deck name" }).press("Control+z");
  await expect(ring).toHaveCount(0);
  await recs.getByRole("button", { name: "Cancel", exact: true }).click();
  await undo.click();
  await expect(ring).toBeVisible();
  await expect(redo).toHaveAccessibleName("Redo removing Sol Ring");
  await redo.press("Control+Shift+z");
  await expect(ring).toHaveCount(0);
  await undo.press("Control+z");
  await expect(ring).toBeVisible();
  await signet.click();
  await expect(redo).toBeDisabled();
  await expect(undo).toHaveAccessibleName("Undo removing Arcane Signet");
  const commanders = deckList.getByRole("list", { name: "Commanders" });
  const remove = commanders.getByRole("button", { name: /^Remove / }).first();
  await remove.click();
  await expect(deckList.getByText(/No commander yet/)).toBeVisible();
  // Wait past the save debounce: a save of a deck with no commander must not take the editor away.
  await page.waitForTimeout(2_000);
  await undo.click();
  await expect(remove).toBeVisible();
});

test("an undo after the edit was saved still restores the card, and the history survives", async ({ page }) => {
  const recs = await openDeckbuilder(page);
  const history = recs.getByRole("group", { name: "Deck history" });
  const undo = history.getByRole("button", { name: /^Undo/ });
  const redo = history.getByRole("button", { name: /^Redo/ });
  const ring = recs.getByRole("region", { name: "Deck list" }).getByRole("button", { name: "Remove Sol Ring" });
  await ring.click();
  await expect(ring).toHaveCount(0);
  // Every undo in the test above lands before the save; this one comes after it.
  await page.waitForTimeout(AUTO_SAVE_WAIT_MS);
  await expect(undo).toHaveAccessibleName("Undo removing Sol Ring");
  await undo.click();
  await expect(ring).toBeVisible();
  await page.waitForTimeout(AUTO_SAVE_WAIT_MS);
  await expect(ring).toBeVisible();
  await expect(undo).toBeDisabled();
  await expect(redo).toHaveAccessibleName("Redo removing Sol Ring");
  await redo.click();
  await expect(ring).toHaveCount(0);
});

test("the deckbuilder adds the only search result on Enter, then empties the box for the next card", async ({ page }) => {
  const { recs, search } = await openCardSearch(page);
  const results = search.getByRole("list", { name: "Search results" });
  // A creature the deck doesn't run yet, typed in full so it is the only result.
  const name = LONE_MATCH;
  const box = search.getByRole("searchbox", { name: "Card name" });
  await box.fill(name);
  await expect(results.getByRole("listitem")).toHaveCount(1, { timeout: 60_000 });
  await box.press("Enter");
  await expect(box).toHaveValue("");
  await expect(box).toBeFocused();
  // On a phone the deck list is the other tab, so it is looked for hidden too.
  const deckList = recs.getByRole("region", { name: "Deck list", includeHidden: true });
  const added = deckList.getByRole("button", { name: `Remove ${name}`, includeHidden: true });
  await expect(added).toBeAttached();
  // The empty box hands Ctrl+Z to the deck, so "type, Enter, Ctrl+Z" takes the card out again.
  await box.press("Control+z");
  await expect(added).toHaveCount(0);
  await expect(box).toBeFocused();
});

test("the search box lets the player choose between matches without guessing or losing focus", async ({ page }) => {
  const { recs, search } = await openCardSearch(page);
  const box = search.getByRole("searchbox", { name: "Card name" });
  const results = search.getByRole("list", { name: "Search results" });
  await search.getByRole("button", { name: "Creatures" }).click();
  const additions = results.getByRole("button", { name: /^Add / });
  await expect(additions.nth(1)).toBeVisible({ timeout: 60_000 });
  const second = (await additions.nth(1).getAttribute("aria-label"))!.replace(/^Add /, "");
  await box.press("Enter");
  await expect(additions.nth(1)).toHaveAccessibleName(`Add ${second}`);
  await box.press("ArrowDown");
  await box.press("ArrowDown");
  const picked = results.locator('[aria-current="true"]');
  await expect(picked.getByRole("button", { name: `Add ${second}`, exact: true })).toBeVisible();
  await expect(box).toBeFocused();
  await box.press("Escape");
  await expect(picked).toHaveCount(0);
  await box.press("ArrowUp");
  await expect(picked).toHaveCount(1);
  await box.press("ArrowDown");
  await box.press("ArrowDown");
  await box.press("Enter");
  await expect(box).toBeFocused();
  await expect(search.getByRole("button", { name: "Creatures" })).toHaveAttribute("aria-pressed", "true");
  const deckList = recs.getByRole("region", { name: "Deck list", includeHidden: true });
  await expect(deckList.getByRole("button", { name: `Remove ${second}`, includeHidden: true })).toBeAttached();
});

test("a commander search puts the selected card in the command zone on Enter", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { recs, search } = await openCardSearch(page);
  const commanders = recs.getByRole("list", { name: "Commanders", exact: true });
  await commanders
    .getByRole("button", { name: /^Remove / })
    .first()
    .click();
  await expect(commanders).toHaveCount(0);
  const name = LONE_MATCH;
  const box = search.getByRole("searchbox", { name: "Card name" });
  await box.fill(name);
  await expect(search.getByRole("button", { name: `Make ${name} the commander` })).toBeVisible({ timeout: 60_000 });
  await box.press("Enter");
  await expect(commanders.getByRole("button", { name: `Remove ${name}` })).toBeVisible();
  await expect(box).toHaveValue("");
});

test("basic land shortcuts stay legible without symbols and follow the commander's colours", async ({ page }) => {
  await page.route("https://svgs.scryfall.io/card-symbols/**", (route) => route.abort());
  await page.setViewportSize({ width: 1440, height: 900 });
  const recs = await openDeckbuilder(page, deckWith(0));
  const search = recs.getByRole("region", { name: "Add cards" });
  const lands = search.getByRole("group", { name: "Add a basic land" });
  const island = lands.getByRole("button", { name: "Add Island" });
  await expect(island.locator("img")).toHaveJSProperty("complete", true);
  await expect(island).toHaveText("U");
  await expect(lands.getByRole("button", { name: "Add Forest" })).toHaveText("G");
  await recs
    .getByRole("list", { name: "Commanders", exact: true })
    .getByRole("button", { name: /^Remove / })
    .first()
    .click();
  await expect(lands).toHaveCount(0);

  const box = search.getByRole("searchbox", { name: "Card name" });
  await box.fill("Lurrus of the Dream-Den");
  await search.getByRole("button", { name: "Make Lurrus of the Dream-Den the commander" }).click();
  await expect(lands.getByRole("button", { name: "Add Plains" })).toHaveText("W");
  await expect(lands.getByRole("button", { name: /Island|Forest/ })).toHaveCount(0);
});

test("the deckbuilder's land buttons add a basic land in the commander's colours", async ({ page }) => {
  const { recs, search } = await openCardSearch(page);
  const button = search.getByRole("group", { name: "Add a basic land" }).getByRole("button").first();
  await expect(button).toBeVisible({ timeout: 60_000 });
  const land = ((await button.getAttribute("aria-label")) ?? "").replace(/^Add /, "");
  // On a phone the deck list is the other tab, so it is looked for hidden too.
  const deckList = recs.getByRole("region", { name: "Deck list", includeHidden: true });
  const copies = deckList
    .getByRole("button", { name: `One more ${land}`, includeHidden: true })
    .locator("xpath=..")
    .getByLabel(/ copies$/);
  const before = (await copies.count()) > 0 ? Number(await copies.textContent()) : 0;
  await button.click();
  await expect(copies).toHaveText(String(before + 1));
});

test("the deckbuilder search shows nothing once the name box is emptied, and Clear empties it", async ({ page }) => {
  const { search } = await openCardSearch(page);
  const box = search.getByRole("searchbox", { name: "Card name" });
  const results = search.getByRole("list", { name: "Search results" });

  await box.fill("sol");
  await expect(results).toBeVisible({ timeout: 60_000 });
  // One letter is not a search, and the commander's colours alone are not either.
  await box.fill("s");
  await expect(results).toBeHidden();
  await box.fill("sol");
  await expect(results).toBeVisible({ timeout: 60_000 });
  await box.fill("");
  await expect(results).toBeHidden();
  await expect(search.getByText(/^Type a card name/)).toBeVisible();

  // Clear does the same, and hands the box focus back.
  await box.fill("sol");
  await search.getByRole("button", { name: "Clear" }).click();
  await expect(box).toHaveValue("");
  await expect(box).toBeFocused();
});
