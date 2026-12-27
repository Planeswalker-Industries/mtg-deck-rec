import { expect, fillDecklist, saveFromRound, DECK_PAGE_URL, type Page } from "./fixtures";
import { signIn } from "./mailpit";

/** Tailwind's `lg` breakpoint, where the deckbuilder shows search beside the deck instead of its own tab. */
const LG_BREAKPOINT_PX = 1024;

/**
 * Saves the supplied list or the sample deck to a new account and opens its deckbuilder. Returns the page's main content.
 */
export async function openDeckbuilder(page: Page, decklist?: string) {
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
export async function openCardSearch(page: Page) {
  const recs = await openDeckbuilder(page);
  const width = page.viewportSize()?.width ?? 0;
  if (width < LG_BREAKPOINT_PX) await recs.getByRole("button", { name: "Edit", exact: true }).click();
  return { recs, search: recs.getByRole("region", { name: "Add cards" }) };
}
