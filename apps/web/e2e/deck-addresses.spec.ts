import { FORESTS_TO_100, KEEP_CARD, SWAP_CARDS, deckWith, expect, fillDecklist, openSwap, test, type Page } from "./fixtures";

/** A recommendation read on a cold server. */
const RECS_WAIT_MS = 60_000;
/** A round, and the visits a test makes to it, on a cold server. */
const ROUND_TEST_MS = 120_000;
const MOCK_SWAPS = "the real catalog has nothing to swap in this deck";

const recs = (page: Page) => page.getByRole("region", { name: "Recommendations" });
const steps = (page: Page) => recs(page).getByRole("navigation", { name: "Deck upgrade steps" });
const swapCards = (page: Page) => recs(page).getByRole("button", { name: SWAP_CARDS });
const decklist = (page: Page) => page.getByRole("textbox", { name: "Decklist" });

/** The step the round shows and the one its address names are the same. */
async function expectStep(page: Page, name: "Review" | "Swap" | "Finish") {
  await expect(page).toHaveURL(new RegExp(`/upgrade/deck\\?step=${name.toLowerCase()}$`), { timeout: RECS_WAIT_MS });
  await expect(steps(page).locator('button[aria-current="step"]')).toHaveText(name);
}

/** A deck at 100 opens its round on Review. */
async function openRound(page: Page) {
  await page.goto("/upgrade");
  await fillDecklist(page, deckWith(FORESTS_TO_100));
  await page.getByRole("button", { name: "Analyze deck" }).click();
  await expect(page).toHaveURL(/\/upgrade\/deck\?step=review$/, { timeout: RECS_WAIT_MS });
  await expectStep(page, "Review");
}

test("Back and Forward walk the steps, an enlarged card first, and a reload stays on its step", async ({ page }) => {
  test.skip(process.env.E2E_LOCAL_DATA === "1", MOCK_SWAPS);
  test.setTimeout(ROUND_TEST_MS);
  await openRound(page);
  await openSwap(page);
  await expectStep(page, "Swap");
  await expect(swapCards(page)).toBeVisible({ timeout: RECS_WAIT_MS });

  // Back closes the enlarged card and stays on the step under it.
  const enlarged = page.getByRole("dialog", { name: /, enlarged$/ });
  await recs(page)
    .getByRole("button", { name: /^Enlarge / })
    .last()
    .click();
  await expect(enlarged).toBeVisible();
  await page.goBack();
  await expect(enlarged).toBeHidden();
  await expectStep(page, "Swap");

  await steps(page).getByRole("button", { name: "Finish" }).click();
  await expectStep(page, "Finish");
  await page.reload();
  await expectStep(page, "Finish");

  await page.goBack();
  await expectStep(page, "Swap");
  await page.goBack();
  await expectStep(page, "Review");
  // From the round's first step Back leaves for the form, on the round's list and with no question about it.
  await page.goBack();
  await expect(page).toHaveURL(/\/upgrade$/);
  await expect(decklist(page)).toHaveValue(/1 Sol Ring/);
  await expect(page.getByRole("button", { name: "Cancel", exact: true })).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await page.goForward();
  await expectStep(page, "Review");
  await page.goForward();
  await expectStep(page, "Swap");
  await page.goForward();
  await expectStep(page, "Finish");
});

test("Edit decklist is a page of its own: Cancel and Back return to the step and its choices", async ({ page }) => {
  test.skip(process.env.E2E_LOCAL_DATA === "1", MOCK_SWAPS);
  test.setTimeout(ROUND_TEST_MS);
  await openRound(page);
  await openSwap(page);
  const kept = recs(page).getByRole("region", { name: "Swipe through cards to replace" }).getByRole("button", { name: KEEP_CARD });
  await expect(kept).toBeVisible({ timeout: RECS_WAIT_MS });
  await kept.click();
  const reviewed = recs(page).getByRole("status").filter({ hasText: "1 reviewed · 0 swapped" });
  await expect(reviewed).toBeVisible();

  await page.getByRole("button", { name: "Edit decklist" }).click();
  await expect(page).toHaveURL(/\/upgrade$/);
  await expect(decklist(page)).toHaveValue(/1 Sol Ring/);
  await expect(recs(page)).toBeHidden();
  await decklist(page).fill("1 Forest");
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expectStep(page, "Swap");
  await expect(reviewed).toBeVisible();

  // The edit given up is gone from the box, and Back does what Cancel does.
  await page.getByRole("button", { name: "Edit decklist" }).click();
  await expect(decklist(page)).toHaveValue(/1 Sol Ring/);
  await page.goBack();
  await expectStep(page, "Swap");
  await expect(reviewed).toBeVisible();
});

test("a deck's page without a deck goes to its form", async ({ page }) => {
  await page.goto("/upgrade/deck?step=swap");
  await expect(page).toHaveURL(/\/upgrade$/, { timeout: RECS_WAIT_MS });
  await expect(decklist(page)).toBeVisible();
  await page.goto("/build/deck");
  await expect(page).toHaveURL(/\/build(\?|$)/, { timeout: RECS_WAIT_MS });
  await expect(page.getByRole("combobox", { name: "Commander", exact: true })).toBeVisible();
});

test("the old addresses redirect to the pages, keeping the rest of the query", async ({ request }) => {
  const moves: [from: string, status: number, to: string][] = [
    ["/deck", 308, "/upgrade"],
    ["/deck?start=build", 308, "/build"],
    ["/deck?start=build&commander=liesa-forgotten-archangel", 308, "/build?commander=liesa-forgotten-archangel"],
    // One visitor's own deck: not for search engines to move over.
    ["/deck?deck=abc12345", 307, "/upgrade/deck?deck=abc12345"],
    ["/deck?resume=save", 307, "/upgrade?resume=save"],
    ["/deck?resume=round", 307, "/upgrade?resume=round"],
    ["/upgrade?deck=abc12345", 307, "/upgrade/deck?deck=abc12345"],
    ["/upgrade?resume=deck&start=save", 307, "/upgrade/deck?resume=deck&start=save"],
    ["/build?resume=build", 307, "/build/deck"],
    ["/build?resume=build&start=save", 307, "/build/deck?start=save"],
  ];
  for (const [from, status, to] of moves) {
    const res = await request.get(from, { maxRedirects: 0 });
    const at = new URL(res.headers()["location"] ?? "", "http://localhost");
    expect({ status: res.status(), to: at.pathname + at.search }, from).toEqual({ status, to });
  }
});
