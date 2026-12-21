import { FIX_MOVE, expect, fixMovedOn, openFix, openSwap, swapNothingLeft, test, type Locator, type Page } from "./fixtures";

/** Footer button of the docked readout; its name reads "Deck stats Mild, 5 of 17 stats on target". */
const FOOTER_NAME = /^Deck stats/;
/** The Add swipe's gesture buttons, "Add <card>" and "Skip <card>", inside its sitting. */
const ADD_CARD = /^Add /;
const SKIP_CARD = /^Skip /;
/** The Swap step's Swap button ("Swap in <card>") and its next-option arrow. */
const SWAP_IN = /^Swap in /;
const NEXT_OPTION = "Next option";
/** The Fix step's buttons, "Swap <out> for <in>" and "Skip swapping <out> for <in>". */
const FIX_SWAP = /^Swap .+ for /;
const FIX_SKIP = /^Skip swapping /;

/** The round's first step: Add for the mocks' short sample, Fix for the real catalog's 100-card one. */
async function firstStep(page: Page) {
  const steps = page.getByRole("region", { name: "Recommendations" }).getByRole("navigation", { name: "Deck upgrade steps" });
  return (await steps.getByRole("button").first().innerText()).trim();
}
/** Rounding slack for comparing layout boxes, in CSS pixels. */
const LAYOUT_SLACK_PX = 1;

async function analyzeSample(page: Page) {
  await page.goto("/upgrade");
  await page.getByRole("button", { name: "Use sample deck" }).click();
  await page.getByRole("button", { name: "Analyze deck" }).click();
  await expect(page.getByRole("region", { name: "Recommendations" })).toBeVisible({ timeout: 60_000 });
  // With real data the sample commander may have no play data, which offers a deck lookup. Not needed here.
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Not now" })
    .click({ timeout: 3_000 })
    .catch(() => undefined);
}

/** Both buttons sit inside the viewport and above the Deck stats footer: the 390×844 rule in apps/web/CLAUDE.md. */
async function expectAboveFooter(page: Page, buttons: Locator[]) {
  const viewport = page.viewportSize()!;
  const footerBox = (await page.getByRole("button", { name: FOOTER_NAME }).boundingBox())!;
  for (const button of buttons) {
    await expect(button).toBeVisible({ timeout: 60_000 });
    const box = (await button.boundingBox())!;
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height).toBeLessThanOrEqual(Math.min(viewport.height, footerBox.y) + LAYOUT_SLACK_PX);
  }
}

test.describe("deck stats on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("the footer opens the readout and leaves the swipe controls on screen", async ({ page }) => {
    await analyzeSample(page);
    const footer = page.getByRole("button", { name: FOOTER_NAME });
    await expect(footer).toBeVisible();
    await expect(footer).toContainText(/(OK|Mild|Urgent)/);
    // Colour rows join the count, so the total depends on the commander's colours.
    await expect(footer).toContainText(/\d+\/\d+/);

    await footer.click();
    const sheet = page.getByRole("dialog", { name: "Deck stats" });
    await expect(sheet).toBeVisible();
    // It opens on its summary: the card on screen, or the deck's score when none is.
    await expect(sheet.getByRole("region", { name: /^(On the table|Deck score)$/ })).toBeVisible();
    await sheet.getByRole("button", { name: "Close deck stats", exact: true }).click();
    await expect(sheet).toBeHidden();

    // The browser's Back button closes the readout and stays on the page.
    const url = page.url();
    await footer.click();
    await expect(sheet).toBeVisible();
    await page.goBack();
    await expect(sheet).toBeHidden();
    expect(page.url()).toBe(url);
    await expect(footer).toBeVisible();

    // Add swipe, the first step of a short deck (the mocks' sample), which also covers the open slots it has to fill.
    test.skip((await firstStep(page)) !== "Add", "the sample deck is at 100, so the round has no Add step");
    const sitting = page.getByRole("region", { name: "Cards to add" });
    await expectAboveFooter(page, [
      sitting.getByRole("button", { name: ADD_CARD }).first(),
      sitting.getByRole("button", { name: SKIP_CARD }).first(),
    ]);
  });

  test("the Fix step keeps both cards and its buttons above the footer, and the footer shows the score it would give", async ({ page }) => {
    await analyzeSample(page);
    const recs = page.getByRole("region", { name: "Recommendations" });
    // The mocks' sample is short and opens on Add; the real catalog's is at 100 and opens on Combos.
    await openFix(page);
    const move = recs.getByRole("region", FIX_MOVE);
    const nothingToFix = fixMovedOn(page);
    await expect(move.or(nothingToFix).first()).toBeVisible({ timeout: 60_000 });
    test.skip(!(await move.isVisible()), "no Fix move in this data");
    await expectAboveFooter(page, [
      move.getByRole("button", { name: FIX_SWAP }),
      move.getByRole("button", { name: FIX_SKIP }),
      move.getByRole("button", { name: "Auto-Fix" }),
    ]);
    // Closed, the footer reads one score (T091): the result the move on screen would give, or the score now when it
    // changes nothing. No per-line text.
    await expect(page.getByRole("button", { name: FOOTER_NAME })).toContainText(/\d+\/\d+/);
    await expect(page.getByRole("button", { name: FOOTER_NAME })).not.toContainText(/\d+\/\d+.*\d+\/\d+/s);
  });

  test("the readout shows the colours estimate with the hardest cards to cast", async ({ page }) => {
    await analyzeSample(page);
    await page.getByRole("button", { name: FOOTER_NAME }).click();
    const sheet = page.getByRole("dialog", { name: "Deck stats" });
    const colours = sheet.getByRole("region", { name: "Colours" });
    await expect(colours).toBeVisible();
    await expect(colours.getByText(/An estimate/)).toBeVisible();
    // One ring per colour, marked by its mana symbol.
    await expect(colours.getByRole("list", { name: "Colour sources" }).getByRole("listitem").first()).toBeVisible();
    // The land-drop odds sit in the Lands ring's tip.
    const lands = sheet.getByRole("list", { name: "Mana and roles" }).getByRole("button", { name: /^Lands:/ });
    await lands.click();
    await expect(page.getByText(/^Odds: 3 lands by turn 3 \d+%/)).toBeVisible();
    await lands.click();
    // Hard to cast opens from its count.
    const hardToggle = colours.getByRole("button", { name: /^Hard to cast \(\d+\)$/ });
    await expect(hardToggle).toHaveAttribute("aria-expanded", "false");
    await hardToggle.click();
    await expect(hardToggle).toHaveAttribute("aria-expanded", "true");
    const hard = colours.getByRole("list", { name: "Hard to cast on curve" }).getByRole("listitem");
    await expect(hard.first()).toBeVisible();
    // Each thumbnail is dealt face down until its image loads (`DealtCard`): the face and the back are both images.
    await expect(hard.first().locator("[data-dealt]")).toBeVisible();
    await colours.getByRole("button", { name: "About the colour estimate" }).click();
    await expect(page.getByRole("link", { name: "Karsten's article" })).toBeVisible();
  });

  test("the Swap step keeps both rows and its buttons above the footer", async ({ page }) => {
    await analyzeSample(page);
    const recs = page.getByRole("region", { name: "Recommendations" });
    // Swap comes after Fix; a short sample asks before leaving Add.
    await openSwap(page);

    const rater = recs.getByRole("region", { name: "Swipe through cards to replace" });
    const swapIn = rater.getByRole("button", { name: SWAP_IN });
    const nothingLeft = swapNothingLeft(recs);
    await expect(swapIn.or(nothingLeft)).toBeVisible({ timeout: 20_000 });
    test.skip(await nothingLeft.isVisible(), "no replacements in this data");
    await expectAboveFooter(page, [swapIn, rater.getByRole("button", { name: NEXT_OPTION })]);
  });
});

test.describe("deck stats on a desktop", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("the rail is open beside the journey", async ({ page }) => {
    await analyzeSample(page);
    await expect(page.getByRole("complementary", { name: "Deck stats" })).toBeVisible();
    await expect(page.getByRole("button", { name: FOOTER_NAME })).toBeHidden();
  });
});

test.describe("the round's budget (T091)", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("the money slot appears after the first priced add", async ({ page }) => {
    await analyzeSample(page);
    test.skip((await firstStep(page)) !== "Add", "the sample deck is at 100, so the round has no Add step");
    const footer = page.getByRole("button", { name: FOOTER_NAME });
    await expect(footer).not.toContainText("$");
    const sitting = page.getByRole("region", { name: "Cards to add" });
    const add = sitting.getByRole("button", { name: ADD_CARD }).first();
    await expect(add).toBeVisible({ timeout: 60_000 });
    await add.click();
    // Without a collection every card brought in is bought; the mocks' cards are priced.
    await expect(footer).toContainText(/\$\d/, { timeout: 30_000 });
  });

  test("editing the budget in the sheet re-ranks", async ({ page }) => {
    await analyzeSample(page);
    test.skip((await firstStep(page)) !== "Add", "the sample deck is at 100, so the round has no Add step");
    const sitting = page.getByRole("region", { name: "Cards to add" });
    const add = sitting.getByRole("button", { name: ADD_CARD }).first();
    await expect(add).toBeVisible({ timeout: 60_000 });
    const before = await add.getAttribute("aria-label");

    await page.getByRole("button", { name: FOOTER_NAME }).click();
    const sheet = page.getByRole("dialog", { name: "Deck stats" });
    // Budget is behind the gear in the summary's corner, in a dialog over the sheet.
    await sheet.getByRole("button", { name: /^Budget:/ }).click();
    const budget = page.getByRole("dialog", { name: "Budget" });
    await expect(budget).toBeVisible();
    // $0 a card leaves only basics and owned cards: Add asks again within it, and the priced card on screen goes.
    await budget.getByRole("textbox", { name: "Max per card" }).fill("0");
    await budget.getByRole("button", { name: "Close", exact: true }).click();
    await sheet.getByRole("button", { name: "Close deck stats", exact: true }).click();
    await expect(sitting.getByRole("button", { name: before ?? "", exact: true })).toBeHidden({ timeout: 30_000 });
  });
});
