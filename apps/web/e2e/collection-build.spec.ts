import {
  clearBuildBudget,
  swapNothingLeft,
  expect,
  fillDecklist,
  ignoreBuildGaps,
  keepShortBuild,
  openSwap,
  SWAP_CARDS,
  test,
  type Locator,
  type Page,
} from "./fixtures";

/** Collection parsing and catalog loading may take this long in the production mock build. */
const COLLECTION_WAIT_MS = 30_000;
/** A build or a recommendation list on a cold server. */
const RECS_WAIT_MS = 90_000;
/** Footer button of the docked readout; its name reads "Deck stats Mild, 5 of 8 stats on target". */
const FOOTER_NAME = /^Deck stats/;
/** Rounding slack for comparing layout boxes, in CSS pixels. */
const LAYOUT_SLACK_PX = 1;
/** The build start's Max to spend for Any commander when nothing was typed (`budget-prefs.ts`). */
const ANY_COMMANDER_SPEND_USD = 100;
/** A collection far too small for a deck: the commander, two rocks and a land. */
const SMALL_COLLECTION = ["1 Chulane, Teller of Tales", "1 Sol Ring", "1 Arcane Signet", "1 Command Tower"].join("\n");

/** Both buttons sit inside the viewport and above the Deck stats footer: the 390×844 rule in docs/styleguide.md. */
async function expectAboveFooter(page: Page, buttons: Locator[]) {
  const viewport = page.viewportSize()!;
  const footerBox = (await page.getByRole("button", { name: FOOTER_NAME }).boundingBox())!;
  for (const button of buttons) {
    await expect(button).toBeVisible({ timeout: RECS_WAIT_MS });
    const box = (await button.boundingBox())!;
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height).toBeLessThanOrEqual(Math.min(viewport.height, footerBox.y) + LAYOUT_SLACK_PX);
  }
}

test.use({ viewport: { width: 390, height: 844 } });

test("a short collection build: Add runs out, offers singles, then basics for the holes (T076)", async ({ page }) => {
  await page.goto("/collection/import");
  await page.getByLabel("Collection import", { exact: true }).fill(SMALL_COLLECTION);
  await page.getByRole("button", { name: "Import collection", exact: true }).click();
  await expect(page.getByRole("region", { name: "Saved collection" })).toBeVisible({ timeout: COLLECTION_WAIT_MS });

  // The build takes every owned card it can and leaves the rest open.
  await page.goto("/build");
  await page.getByRole("combobox", { name: "Commander", exact: true }).fill("Chulane");
  await page
    .getByRole("option", { name: /Chulane/ })
    .first()
    .click({ timeout: COLLECTION_WAIT_MS });
  await clearBuildBudget(page);
  await page.getByRole("button", { name: "Build deck" }).click();
  const built = page.getByRole("region", { name: "Your built deck" });
  await expect(built).toBeVisible({ timeout: RECS_WAIT_MS });
  // The collection ran out: a popup asks for a bigger budget (T144). Change budget goes back to the start; Keep this
  // build stays.
  const short = page.getByRole("dialog", { name: "Insufficient Budget" });
  await expect(short).toBeVisible();
  await expect(short.getByRole("button", { name: "Change budget" })).toBeVisible();
  await short.getByRole("button", { name: "Keep this build" }).click();
  await expect(short).toBeHidden();
  // The page leads with what the player has of the deck.
  await expect(built.getByRole("heading", { name: /^You own \d+ of \d+ cards$/ })).toBeVisible({ timeout: RECS_WAIT_MS });
  // A line the collection couldn't fill asks for an answer before Tune deck opens.
  await ignoreBuildGaps(page);
  await built.getByRole("button", { name: "Tune deck" }).click();

  const recs = page.getByRole("region", { name: "Recommendations" });
  await expect(recs).toBeVisible({ timeout: RECS_WAIT_MS });
  const count = recs
    .getByRole("status")
    .getByText(/^\d+ \/ 100$/)
    .first();
  await expect(count).not.toHaveText("100 / 100", { timeout: RECS_WAIT_MS });

  // Kept to owned cards, Add has nothing left to suggest.
  await page.getByRole("combobox", { name: "My collection" }).click();
  await page.getByRole("option", { name: "Owned only" }).click();
  await expect(recs.getByText("Insufficient Collection")).toBeVisible({ timeout: RECS_WAIT_MS });
  await expect(recs.getByText("You don't have a large enough collection.")).toBeVisible();

  // Leaving for Review under 100 asks first; keeping on stays in Add.
  const steps = recs.getByRole("navigation", { name: "Deck upgrade steps" });
  await steps.getByRole("button", { name: "Review" }).click();
  const leave = page.getByRole("dialog", { name: "Deck Under 100" });
  await expect(leave).toBeVisible();
  await leave.getByRole("button", { name: "Keep adding" }).click();
  await expect(leave).toBeHidden();
  await expect(steps.getByRole("button", { name: "Add" })).toHaveAttribute("aria-current", "step");

  // Owned only: basic lands fill every hole in one choice, which Undo takes back.
  await recs.getByRole("button", { name: "Owned only" }).click();
  const fill = recs.getByRole("button", { name: /^Add \d+ basics?$/ });
  await expect(fill).toBeVisible();
  const before = await count.innerText();
  await fill.click();
  await expect(count).toHaveText("100 / 100", { timeout: RECS_WAIT_MS });
  // At 100 Add has nothing left to do, so it moves on by itself (to Combos here, which the mocks have).
  const backToCards = recs.getByRole("button", { name: "Back to cards" });
  await expect(backToCards).toBeVisible({ timeout: RECS_WAIT_MS });
  await recs.getByRole("group", { name: "This round" }).getByRole("button", { name: "Undo" }).click();
  await expect(count).toHaveText(before);
  await backToCards.click();

  // Allow Singles switches the collection setting to Owned first, and Add deals cards to buy, with their price.
  await recs.getByRole("button", { name: "Allow Singles" }).click();
  await expect(page.getByRole("combobox", { name: "My collection" })).toHaveText(/Owned first/);
  const sitting = recs.getByRole("region", { name: "Cards to add" });
  await expectAboveFooter(page, [
    sitting.getByRole("button", { name: /^Add / }).first(),
    sitting.getByRole("button", { name: /^Skip / }).first(),
  ]);
  await expect(sitting.getByText(/^\$/)).toBeVisible();
});

test("a collection build asks about each gap: Allow buying adds cards to buy, Ignore leaves the line out (T089)", async ({ page }) => {
  await page.goto("/collection/import");
  await page.getByLabel("Collection import", { exact: true }).fill(SMALL_COLLECTION);
  await page.getByRole("button", { name: "Import collection", exact: true }).click();
  await expect(page.getByRole("region", { name: "Saved collection" })).toBeVisible({ timeout: COLLECTION_WAIT_MS });

  await page.goto("/build");
  await page.getByRole("combobox", { name: "Commander", exact: true }).fill("Chulane");
  await page
    .getByRole("option", { name: /Chulane/ })
    .first()
    .click({ timeout: COLLECTION_WAIT_MS });
  await clearBuildBudget(page);
  await page.getByRole("button", { name: "Build deck" }).click();
  const built = page.getByRole("region", { name: "Your built deck" });
  await expect(built).toBeVisible({ timeout: RECS_WAIT_MS });
  await keepShortBuild(page);

  // Tune deck waits for an answer to every line the collection ran out of.
  const gaps = built.getByRole("list", { name: "What your collection ran out of" });
  const answers = gaps.getByRole("group").first();
  // The line's name comes once the built deck's stats are in; until then it reads "A Deck stats line".
  await expect(answers).not.toHaveAttribute("aria-label", /^A Deck stats line/, { timeout: RECS_WAIT_MS });
  const label = (await answers.getAttribute("aria-label"))!.replace(/: ignore it or allow buying$/, "");
  await expect(built.getByRole("button", { name: "Tune deck" })).toBeDisabled();
  await expect(built.getByText("Choose Ignore or Allow buying for each to go on.")).toBeVisible();

  // Allow buying builds again with cards the collection lacks, each marked with its price, and the cost to buy them.
  await answers.getByRole("button", { name: "Allow buying" }).click();
  await expect(answers.getByRole("button", { name: "Allow buying" })).toHaveAttribute("aria-pressed", "true", { timeout: RECS_WAIT_MS });
  await expect(built.getByText(/^Not owned · /).first()).toBeVisible({ timeout: RECS_WAIT_MS });
  // The cart leads the actions: how many cards to buy (their total is Buy's), and Buy beside Tune deck (T102), on
  // whichever store is on.
  await expect(built.getByText(/^\d+ cards? to buy/)).toBeVisible();
  await expect(built.getByRole("link", { name: /^Buy on (TCGplayer|Mana Pool|Card Kingdom)/ }).first()).toBeVisible();

  // Ignore builds from the collection alone again; the line stays listed so the answer can still change.
  await answers.getByRole("button", { name: "Ignore", exact: true }).click();
  await expect(answers.getByRole("button", { name: "Ignore", exact: true })).toHaveAttribute("aria-pressed", "true", {
    timeout: RECS_WAIT_MS,
  });
  await expect(built.getByText(/^Not owned · /)).toHaveCount(0, { timeout: RECS_WAIT_MS });
  // The collection supplies every card now: no Buy at all, never a greyed one.
  await expect(built.getByText(/^\d+ cards? to buy/)).toHaveCount(0);
  await expect(built.getByRole("link", { name: /^Buy on (TCGplayer|Mana Pool|Card Kingdom)/ })).toHaveCount(0);
  await ignoreBuildGaps(page);
  await built.getByRole("button", { name: "Tune deck" }).click();

  // In Deck stats the ignored line is grey, marked Ignored, and out of the score; a refresh brings the answer back.
  const recs = page.getByRole("region", { name: "Recommendations" });
  await expect(recs).toBeVisible({ timeout: RECS_WAIT_MS });
  const ignoredLine = async () => {
    await page.getByRole("button", { name: FOOTER_NAME }).click();
    const sheet = page.getByRole("dialog", { name: "Deck stats" });
    // Each line is a ring named "<line>: <count>, <where it stands>".
    const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    // Relative to the item it filters, so from the page, not the sheet.
    const ring = page.getByRole("button", { name: new RegExp(`^${escaped}: \\d+, ignored`) });
    const line = sheet.getByRole("listitem").filter({ has: ring }).first();
    await expect(line.getByRole("img", { name: "Ignored" })).toBeVisible({ timeout: RECS_WAIT_MS });
    await page.keyboard.press("Escape");
    await expect(sheet).toBeHidden();
  };
  await ignoredLine();
  await page.reload();
  await page
    .getByRole("dialog", { name: /^Continue with / })
    .getByRole("button", { name: "Yes" })
    .click();
  await expect(recs).toBeVisible({ timeout: RECS_WAIT_MS });
  await ignoredLine();
});

test("owned suggestions carry the corner marker where they mix with cards to buy, and none in Owned only", async ({ page }) => {
  await page.goto("/collection/import");
  await page.getByLabel("Collection import", { exact: true }).fill(
    // Creatures near the top of Chulane's Add list in the mocks and the real catalog alike, and no Game Changers,
    // which a low bracket leaves out.
    ["1 Chulane, Teller of Tales", "1 Birds of Paradise", "1 Llanowar Elves", "1 Elvish Mystic", "1 Beast Whisperer"].join("\n"),
  );
  await page.getByRole("button", { name: "Import collection", exact: true }).click();
  await expect(page.getByRole("region", { name: "Saved collection" })).toBeVisible({ timeout: COLLECTION_WAIT_MS });

  await page.goto("/upgrade");
  await fillDecklist(page, ["Commander", "1 Chulane, Teller of Tales", "", "Deck", "1 Sol Ring", "1 Command Tower"].join("\n"));
  await page.getByRole("button", { name: "Analyze deck" }).click();
  const recs = page.getByRole("region", { name: "Recommendations" });
  await expect(recs).toBeVisible({ timeout: RECS_WAIT_MS });
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Not now" })
    .click({ timeout: 3_000 })
    .catch(() => undefined);

  const mode = page.getByRole("combobox", { name: "My collection" });
  await expect(mode).toHaveText("Owned first", { timeout: RECS_WAIT_MS });
  await page.getByRole("button", { name: "Show as a list" }).click();
  const adds = recs.getByRole("list", { name: "Cards to add" });
  await expect(adds.getByRole("img", { name: "Owned" }).first()).toBeVisible({ timeout: RECS_WAIT_MS });

  await mode.click();
  await page.getByRole("option", { name: "Owned only" }).click();
  await expect(mode).toHaveText("Owned only");
  await expect(adds.getByRole("button").first()).toBeVisible({ timeout: RECS_WAIT_MS });
  await expect(adds.getByRole("img", { name: "Owned" })).toHaveCount(0);
});

test("building from a collection spends nothing until asked, and each side of Build from keeps its own budget", async ({ page }) => {
  await page.goto("/collection/import");
  await page.getByLabel("Collection import", { exact: true }).fill(SMALL_COLLECTION);
  await page.getByRole("button", { name: "Import collection", exact: true }).click();
  await expect(page.getByRole("region", { name: "Saved collection" })).toBeVisible({ timeout: COLLECTION_WAIT_MS });

  await page.goto("/build");
  const perCard = page.getByRole("textbox", { name: "Max per card" });
  const spend = page.getByRole("textbox", { name: "Max to spend" });
  const from = page.getByRole("group", { name: "Build from" });
  const spending = page.getByRole("group", { name: "Spending" });
  const anyCard = from.getByRole("button", { name: "Any card" });
  const owned = from.getByRole("button", { name: "Cards I own" });
  const onlyMine = spending.getByRole("button", { name: "Only my cards" });
  const upTo = spending.getByRole("button", { name: "Up to an amount" });
  // With a collection the build is from it, and spends nothing until the player says otherwise.
  await expect(owned).toHaveAttribute("aria-pressed", "true", { timeout: COLLECTION_WAIT_MS });
  await expect(onlyMine).toHaveAttribute("aria-pressed", "true");
  await expect(spend).toHaveCount(0);
  // Any card: $10 a card, $100 in all.
  await anyCard.click();
  await expect(perCard).toHaveValue("10");
  await expect(spend).toHaveValue("100");
  await perCard.fill("25");
  // Back to their cards, spending nothing again; an amount starts from any card's.
  await owned.click();
  await expect(onlyMine).toHaveAttribute("aria-pressed", "true");
  await upTo.click();
  await expect(perCard).toHaveValue("25");
  await spend.fill("40");
  await onlyMine.click();
  await expect(spend).toHaveCount(0);
  await upTo.click();
  await expect(spend).toHaveValue("40");

  // A later visit gets back what was chosen on each side.
  await page.reload();
  await expect(spend).toHaveValue("40", { timeout: COLLECTION_WAIT_MS });
  await anyCard.click();
  await expect(perCard).toHaveValue("25");
  await expect(spend).toHaveValue("100");
});

test("a build with the default budget stays within it", async ({ page }) => {
  await page.goto("/build");
  await page.getByRole("combobox", { name: "Commander", exact: true }).fill("Chulane");
  await page
    .getByRole("option", { name: /Chulane/ })
    .first()
    .click({ timeout: COLLECTION_WAIT_MS });
  // No collection: Any commander's default, left as it is.
  const spend = page.getByRole("textbox", { name: "Max to spend" });
  await expect(spend).toHaveValue(String(ANY_COMMANDER_SPEND_USD), { timeout: COLLECTION_WAIT_MS });
  await page.getByRole("button", { name: "Build deck" }).click();
  const built = page.getByRole("region", { name: "Your built deck" });
  await expect(built).toBeVisible({ timeout: RECS_WAIT_MS });
  // The total is on Buy, or in the line over it where TCGplayer is the only store. Found by its text, not its role: the
  // "Insufficient budget" popup this build opens hides the page behind it from role lookups.
  const cart = built
    .locator("a")
    .filter({ hasText: /^Buy .*\$\d/ })
    .or(built.getByText(/^\d+ cards? to buy, \$/))
    .first();
  await expect(cart).toBeVisible({ timeout: RECS_WAIT_MS });
  const total = Number((await cart.textContent())!.match(/\$([\d,.]+)/)![1]!.replace(/,/g, ""));
  expect(total).toBeLessThanOrEqual(ANY_COMMANDER_SPEND_USD);
});

test("a store picked after a build judges its budget at that store's prices", async ({ page }) => {
  // A limit the mock deck fits at TCGplayer's prices and passes at Card Kingdom's, which the mocks ask a tenth more.
  await page.addInitScript(() => localStorage.setItem("mtg-deck-rec:pref-any-deck-max", "62"));
  await page.goto("/build");
  await page.getByRole("combobox", { name: "Commander", exact: true }).fill("Chulane");
  await page
    .getByRole("option", { name: /Chulane/ })
    .first()
    .click({ timeout: COLLECTION_WAIT_MS });
  await expect(page.getByRole("textbox", { name: "Max to spend" })).toHaveValue("62", { timeout: COLLECTION_WAIT_MS });
  await page.getByRole("button", { name: "Build deck" }).click();
  const built = page.getByRole("region", { name: "Your built deck" });
  await expect(built).toBeVisible({ timeout: RECS_WAIT_MS });
  await page
    .getByRole("button", { name: "Keep this build" })
    .click({ timeout: 3_000 })
    .catch(() => undefined);
  await page.keyboard.press("Escape");

  const chevron = built.getByRole("button", { name: /^Choose a store \(buying on / });
  // CI builds with placeholder store codes; a local build without them has TCGplayer alone and no list.
  if (!process.env.CI && (await chevron.count()) === 0) test.skip(true, "this build has no Mana Pool or Card Kingdom code");
  await expect(built.getByRole("link", { name: /^Buy on TCGplayer/ })).toBeVisible();
  await chevron.click();
  await page.getByRole("menuitemradio", { name: /Card Kingdom/ }).click();
  await expect(built.getByRole("link", { name: /^Buy on Card Kingdom/ })).toBeVisible();

  await built.getByRole("button", { name: "Tune deck", exact: true }).click();
  const recs = page.getByRole("region", { name: "Recommendations" });
  await expect(recs).toBeVisible({ timeout: RECS_WAIT_MS });
  // The build leaves slots open, so the round opens on Add; Review carries the budget.
  await recs.getByRole("navigation", { name: "Deck upgrade steps" }).getByRole("button", { name: "Review" }).click();
  await page.getByRole("dialog", { name: "Deck Under 100" }).getByRole("button", { name: "Continue" }).click();
  await expect(recs.getByText("Over budget")).toBeVisible({ timeout: RECS_WAIT_MS });
});

test("a built deck shows its bracket estimate, and a card's score on tap", async ({ page }) => {
  await page.goto("/build");
  await page.getByRole("combobox", { name: "Commander", exact: true }).fill("Chulane");
  await page
    .getByRole("option", { name: /Chulane/ })
    .first()
    .click({ timeout: COLLECTION_WAIT_MS });
  await clearBuildBudget(page);
  await page.getByRole("button", { name: "Build deck" }).click();
  const built = page.getByRole("region", { name: "Your built deck" });
  await expect(built).toBeVisible({ timeout: RECS_WAIT_MS });
  // The estimate has its own line, not the bracket picker above it, which reads the same. A commander with targets to
  // check against (not the mocks') has it among the checks.
  const line = built.getByRole("paragraph").filter({ hasText: /^(Over bracket|Bracket) \d$/ });
  const checks = built.getByRole("button", { name: "See the checks" });
  await expect(line.or(checks)).toBeVisible({ timeout: RECS_WAIT_MS });
  if (await checks.isVisible()) {
    await checks.click();
    await expect(built.getByText(/^(Fits|Over|Under) bracket \d, estimated$/)).toBeVisible();
  }

  await built.getByRole("list", { name: "Creatures" }).getByRole("button").first().click();
  const zoom = page.getByRole("dialog", { name: /, enlarged$/ });
  await expect(zoom).toBeVisible();
  await expect(zoom.getByRole("button", { name: "Close" })).toHaveCount(0);
  await zoom.getByText("Why this card").click();
  await expect(zoom.getByText(/of the score$/).first()).toBeVisible();
  await expect(zoom.getByText(/^Not counted/)).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(zoom).toBeHidden();
});

test("a refresh after Tune deck offers the deck back with its choices", async ({ page }) => {
  await page.goto("/build");
  await page.getByRole("combobox", { name: "Commander", exact: true }).fill("Chulane");
  await page
    .getByRole("option", { name: /Chulane/ })
    .first()
    .click({ timeout: COLLECTION_WAIT_MS });
  await clearBuildBudget(page);
  await page.getByRole("button", { name: "Build deck" }).click();
  const built = page.getByRole("region", { name: "Your built deck" });
  await expect(built).toBeVisible({ timeout: RECS_WAIT_MS });
  await built.getByRole("button", { name: "Tune deck" }).click();

  const recs = page.getByRole("region", { name: "Recommendations" });
  await expect(recs).toBeVisible({ timeout: RECS_WAIT_MS });
  await expect(page).toHaveURL(/\/upgrade$/);
  const ask = page.getByRole("dialog", { name: /^Continue with / });
  const steps = recs.getByRole("navigation", { name: "Deck upgrade steps" });
  if ((await steps.getByRole("button").first().innerText()).trim() !== "Add") {
    // The real catalog's build is a full deck, so its round has no Add: the choice to bring back is a swap.
    await openSwap(page);
    const swapIn = recs.getByRole("region", { name: "Swipe through cards to replace" }).getByRole("button", { name: SWAP_CARDS });
    const nothingLeft = swapNothingLeft(recs);
    await expect(swapIn.or(nothingLeft)).toBeVisible({ timeout: RECS_WAIT_MS });
    test.skip(await nothingLeft.isVisible(), "no replacements in this data, so no choice to bring back");
    await swapIn.click();
    const swaps = recs.getByRole("list", { name: "Swaps picked" }).getByRole("button");
    await expect(swaps).toHaveCount(1);
    await page.reload();
    await ask.getByRole("button", { name: "Yes" }).click();
    await expect(swaps).toHaveCount(1, { timeout: RECS_WAIT_MS });
    return;
  }
  const count = recs
    .getByRole("status")
    .getByText(/^\d+ \/ 100$/)
    .first();
  // The mocks' build is short and has no card to add, so it offers basics for the holes.
  const addIt = recs.getByRole("region", { name: "Cards to add" }).getByRole("button", { name: /^Add / }).first();
  const fill = recs.getByRole("button", { name: /^Add \d+ basics?$/ });
  await expect(addIt.or(fill).first()).toBeVisible({ timeout: RECS_WAIT_MS });
  const before = Number((await count.innerText()).split(" / ")[0]);
  const viaFill = await fill.isVisible();
  const after = viaFill ? "100 / 100" : `${before + 1} / 100`;
  /**
   * The count, read on Add. At 100 Add has nothing left to do and moves on by itself (to Combos, or on to Review), so the
   * stepper brings it back; reopened, it stays.
   */
  const addCount = async () => {
    if (viaFill) {
      const onReview = steps.locator('button[aria-current="step"]', { hasText: /^Review$/ });
      const atHundred = recs.getByRole("status").getByText("The deck is at 100.");
      await expect(
        onReview
          .or(recs.getByRole("button", { name: "Back to cards" }))
          .or(atHundred)
          .first(),
      ).toBeVisible({
        timeout: RECS_WAIT_MS,
      });
      if (await onReview.isVisible()) await steps.getByRole("button", { name: "Add" }).click();
    }
    await expect(count).toHaveText(after, { timeout: RECS_WAIT_MS });
  };
  await (viaFill ? fill : addIt).click();
  await addCount();

  await page.reload();
  await ask.getByRole("button", { name: "Yes" }).click();
  await addCount();
});

test("Any card builds from every card, and the paste screen shares the setting", async ({ page }) => {
  await page.goto("/collection/import");
  await page.getByLabel("Collection import", { exact: true }).fill(SMALL_COLLECTION);
  await page.getByRole("button", { name: "Import collection", exact: true }).click();
  await expect(page.getByRole("region", { name: "Saved collection" })).toBeVisible({ timeout: COLLECTION_WAIT_MS });

  await page.goto("/build");
  const from = page.getByRole("group", { name: "Build from" });
  await expect(from.getByRole("button", { name: "Cards I own" })).toHaveAttribute("aria-pressed", "true", { timeout: COLLECTION_WAIT_MS });
  await from.getByRole("button", { name: "Any card" }).click();
  await page.getByRole("combobox", { name: "Commander", exact: true }).fill("Chulane");
  await page
    .getByRole("option", { name: /Chulane/ })
    .first()
    .click({ timeout: COLLECTION_WAIT_MS });
  // Any card's own budget, not the collection's $0, which would leave nothing to buy.
  await expect(page.getByRole("textbox", { name: "Max to spend" })).toHaveValue(String(ANY_COMMANDER_SPEND_USD));
  await page.getByRole("button", { name: "Build deck" }).click();
  const built = page.getByRole("region", { name: "Your built deck" });
  await expect(built).toBeVisible({ timeout: RECS_WAIT_MS });
  // Every card drawn on (no count of the collection's), and no offer to import what the player has already imported.
  await expect(built.getByRole("heading", { name: /^You own / })).toHaveCount(0);
  await expect(built.getByRole("link", { name: "Import your collection" })).toHaveCount(0);

  // One setting for both start screens.
  await page.goto("/upgrade");
  await expect(page.getByRole("switch", { name: "Use my collection" })).not.toBeChecked({ timeout: COLLECTION_WAIT_MS });
});

/**
 * A collection the build is supplied from in full: in the mocks a basic land lets the basics fill every slot. Nature's
 * Lore has a card that does the same job in more decks, Kodama's Reach.
 */
const FULL_COLLECTION = [
  "1 Chulane, Teller of Tales",
  "1 Sol Ring",
  "1 Arcane Signet",
  "1 Command Tower",
  "1 Llanowar Elves",
  "1 Elvish Mystic",
  "1 Cultivate",
  "1 Nature's Lore",
  "1 Swords to Plowshares",
  "30 Forest",
].join("\n");

test("a collection build under its bracket says why, and Fix Now adds the cards", async ({ page }) => {
  // Mock builds read power at bracket 4 only (from price), so this one lands under it with lift cards to offer.
  test.skip(process.env.NEXT_PUBLIC_USE_MOCKS !== "1", "the under-bracket offer is set up in the mock catalog");
  await page.goto("/collection/import");
  await page.getByLabel("Collection import", { exact: true }).fill(FULL_COLLECTION);
  await page.getByRole("button", { name: "Import collection", exact: true }).click();
  await expect(page.getByRole("region", { name: "Saved collection" })).toBeVisible({ timeout: COLLECTION_WAIT_MS });

  await page.goto("/build");
  await page.getByRole("combobox", { name: "Commander", exact: true }).fill("Chulane");
  await page
    .getByRole("option", { name: /Chulane/ })
    .first()
    .click({ timeout: COLLECTION_WAIT_MS });
  await page.getByRole("group", { name: "Spending" }).getByRole("button", { name: "Up to an amount" }).click();
  await clearBuildBudget(page);
  await page.getByRole("combobox", { name: "Bracket" }).click();
  await page.getByRole("option", { name: /^4/ }).click();
  await page.getByRole("button", { name: "Build deck" }).click();
  const built = page.getByRole("region", { name: "Your built deck" });
  await expect(built).toBeVisible({ timeout: RECS_WAIT_MS });

  const alert = built.getByRole("group", { name: "Sub Bracket 4" });
  await expect(alert.getByText("Insufficient Collection")).toBeVisible();
  const fixNow = alert.getByRole("button", { name: /^Fix Now/ });
  await expect(fixNow).not.toHaveAttribute("aria-disabled", "true", { timeout: RECS_WAIT_MS });
  await fixNow.click();
  await page.getByRole("dialog", { name: "Sub Bracket 4" }).getByRole("button", { name: "Approve" }).click();
  await expect(built.getByRole("group", { name: "Cards added" })).toBeVisible();
});

test("an upgrade picked on the built page is in the deck there, on Finish and after a reload", async ({ page }) => {
  await page.goto("/collection/import");
  await page.getByLabel("Collection import", { exact: true }).fill(FULL_COLLECTION);
  await page.getByRole("button", { name: "Import collection", exact: true }).click();
  await expect(page.getByRole("region", { name: "Saved collection" })).toBeVisible({ timeout: COLLECTION_WAIT_MS });

  await page.goto("/build");
  await page.getByRole("combobox", { name: "Commander", exact: true }).fill("Chulane");
  await page
    .getByRole("option", { name: /Chulane/ })
    .first()
    .click({ timeout: COLLECTION_WAIT_MS });
  await page.getByRole("button", { name: "Build deck" }).click();
  const built = page.getByRole("region", { name: "Your built deck" });
  await expect(built).toBeVisible({ timeout: RECS_WAIT_MS });
  await ignoreBuildGaps(page);

  // Everything is owned: the page leads with that and offers no Buy, and Upgrades waits closed until it is read.
  await expect(built.getByRole("heading", { name: /^You own all \d+ cards$/ })).toBeVisible({ timeout: RECS_WAIT_MS });
  await expect(built.getByRole("link", { name: /^Buy/ })).toHaveCount(0);
  const summary = built.locator("summary", { hasText: "Upgrades" });
  await expect(summary).not.toHaveAttribute("aria-disabled", "true", { timeout: RECS_WAIT_MS });
  await summary.click();
  await built.getByRole("group", { name: "Total budget" }).getByRole("button", { name: "Any" }).click();
  const box = built.getByRole("checkbox", { name: "Nature's Lore out, Kodama's Reach in" });
  await expect(box).toBeVisible({ timeout: RECS_WAIT_MS });
  // Picking it stays on the built page.
  await box.check();
  await expect(page).toHaveURL(/\/build\?resume=build$/);
  await expect(built.getByRole("heading", { name: /^You own \d+ of \d+ cards$/ })).toBeVisible();
  await expect(built.getByText("Kodama's Reach is in your deck")).toBeVisible();
  await expect(built.getByRole("link", { name: /^Buy/ })).toHaveCount(1);

  await page.reload();
  await expect(summary).not.toHaveAttribute("aria-disabled", "true", { timeout: RECS_WAIT_MS });
  await summary.click();
  await expect(box).toBeChecked({ timeout: RECS_WAIT_MS });

  await built.getByRole("button", { name: "Tune deck" }).click();
  const recs = page.getByRole("region", { name: "Recommendations" });
  // Review, with a $0 budget and every card but the pick owned: the pick is the player's own choice, never over it.
  await expect(recs.getByRole("button", { name: "Finish deck" }).first()).toBeVisible({ timeout: RECS_WAIT_MS });
  await expect(recs.getByText(/in upgrades$/).first()).toBeAttached({ timeout: RECS_WAIT_MS });
  await expect(recs.getByText("Over budget")).toHaveCount(0);
  await recs.getByRole("button", { name: "Finish deck" }).first().click();
  const onFinish = recs.getByRole("checkbox", { name: "Nature's Lore out, Kodama's Reach in" });
  await expect(onFinish).toBeChecked({ timeout: RECS_WAIT_MS });

  // Unticked there, it is out of the built deck too.
  await onFinish.uncheck();
  await page.goBack();
  await expect(built.getByRole("heading", { name: /^You own all \d+ cards$/ })).toBeVisible({ timeout: RECS_WAIT_MS });
  await expect(built.getByText("Kodama's Reach is in your deck")).toHaveCount(0);
});

test("Finish offers upgrades to a deck built from a collection: a pick swaps in, joins the cart and moves its total", async ({ page }) => {
  await page.goto("/collection/import");
  await page.getByLabel("Collection import", { exact: true }).fill(FULL_COLLECTION);
  await page.getByRole("button", { name: "Import collection", exact: true }).click();
  await expect(page.getByRole("region", { name: "Saved collection" })).toBeVisible({ timeout: COLLECTION_WAIT_MS });

  await page.goto("/build");
  await page.getByRole("combobox", { name: "Commander", exact: true }).fill("Chulane");
  await page
    .getByRole("option", { name: /Chulane/ })
    .first()
    .click({ timeout: COLLECTION_WAIT_MS });
  await page.getByRole("button", { name: "Build deck" }).click();
  const built = page.getByRole("region", { name: "Your built deck" });
  await expect(built).toBeVisible({ timeout: RECS_WAIT_MS });

  // The built page offers the same upgrades, closed until they are read and the player opens them.
  await expect(built.getByRole("heading", { name: "Upgrades" })).toBeVisible({ timeout: RECS_WAIT_MS });
  await expect(built.getByRole("group", { name: "Total budget" })).toHaveCount(0);
  await ignoreBuildGaps(page);
  await built.getByRole("button", { name: "Tune deck" }).click();
  const recs = page.getByRole("region", { name: "Recommendations" });
  await recs.getByRole("button", { name: "Finish deck" }).first().click({ timeout: RECS_WAIT_MS });
  await expect(recs.getByRole("heading", { name: "Deck Complete!" })).toBeVisible({ timeout: RECS_WAIT_MS });

  // Closed until asked: no budget, no cards and, with every card owned, no cart.
  const totals = recs.getByRole("group", { name: "Total budget" });
  const cart = recs.getByRole("region", { name: /^Cart \d+$/ });
  await expect(recs.getByRole("heading", { name: "Upgrades" })).toBeVisible();
  await expect(totals).toHaveCount(0);
  await expect(cart).toHaveCount(0);
  await recs.getByRole("heading", { name: "Upgrades" }).click();
  await expect(totals.getByRole("button", { name: "$10" })).toHaveAttribute("aria-pressed", "true");
  // The cart stands ready for the first pick, with nothing to buy yet.
  await expect(cart).toHaveAccessibleName("Cart 0", { timeout: RECS_WAIT_MS });
  await expect(cart.getByRole("link", { name: /^Buy/ })).toHaveCount(0);

  await totals.getByRole("button", { name: "Any" }).click();
  const upgrades = recs.getByRole("region", { name: "Swaps" });
  await expect(upgrades).toBeVisible({ timeout: RECS_WAIT_MS });
  await expect(upgrades.getByText(/^[\d,]+ of [\d,]+ decks$/).first()).toBeVisible();
  await expect(upgrades.getByRole("checkbox", { checked: true })).toHaveCount(0);
  // Land ramp for land ramp. Nothing else here is one card's better: not the other land ramp for Cultivate, which would
  // cost the deck a card of its Ramp, nor anything for the mana rocks, the elves or the removal.
  await expect(upgrades.getByRole("checkbox")).toHaveCount(1);
  await expect(upgrades.getByRole("checkbox", { name: "Nature's Lore out, Kodama's Reach in" })).toBeVisible();

  // The whole tile picks it (here its outgoing card's word, clear of the magnifier).
  const first = upgrades.getByRole("listitem").first();
  const box = first.getByRole("checkbox");
  const [out, into] = (await box.getAttribute("aria-label"))!.replace(/ in$/, "").split(" out, ") as [string, string];
  // Its place on the page, whatever a click scrolls.
  const top = () => first.evaluate((tile) => Math.round(tile.getBoundingClientRect().top + window.scrollY));
  const before = await top();
  await first.getByText("Out", { exact: true }).click();
  await expect(box).toBeChecked();
  // On the cart with its Buy, and swapped in the deck and its changes.
  await expect(cart).toHaveAccessibleName("Cart 1");
  await expect(cart.getByRole("listitem").getByText(into, { exact: true })).toBeVisible();
  await expect(cart.getByRole("link", { name: /^Buy/ }).first()).toBeVisible();
  // The cart grows below the tiles, so the one just picked stays under the thumb.
  expect(await top()).toBe(before);
  const decklist = recs.getByRole("region", { name: "Decklist" });
  await expect(decklist.getByText(into, { exact: true })).toBeVisible();
  await expect(decklist.getByText(out, { exact: true })).toHaveCount(0);
  await expect(recs.getByRole("list", { name: "Cards put in" }).getByText(into, { exact: true })).toBeVisible();

  // Another budget keeps the pick, in the deck and at the head of the offer.
  await totals.getByRole("button", { name: "$25" }).click();
  await expect(upgrades.getByRole("listitem").first().getByRole("checkbox")).toBeChecked({ timeout: RECS_WAIT_MS });
  await expect(upgrades.getByRole("listitem").first().getByText(into, { exact: true })).toBeVisible();

  // Undo takes it back everywhere: the tile, the cart and the deck.
  await recs.getByRole("group", { name: "This round" }).getByRole("button", { name: "Undo" }).click();
  await expect(upgrades.getByRole("checkbox", { checked: true })).toHaveCount(0);
  await expect(cart).toHaveAccessibleName("Cart 0");
  await expect(decklist.getByText(out, { exact: true })).toBeVisible();
  await expect(decklist.getByText(into, { exact: true })).toHaveCount(0);

  // A line taken off the cart comes back when its card is picked again.
  const again = upgrades.getByRole("listitem").first().getByRole("checkbox");
  await again.check();
  await cart.getByRole("button", { name: /^Remove / }).click();
  const armed = cart.getByRole("button", { name: /, tap again to confirm$/ });
  if (await armed.isVisible()) await armed.click();
  await expect(cart).toHaveAccessibleName("Cart 0");
  await again.uncheck();
  await again.check();
  await expect(cart).toHaveAccessibleName("Cart 1");
  await again.uncheck();

  // Whatever is picked, one after another, the deck's score never goes down.
  const score = async () =>
    /(\d+) of (\d+) stats on target/.exec((await page.getByRole("button", { name: FOOTER_NAME }).textContent()) ?? "")!;
  let [, met, total] = await score();
  for (const pick of await upgrades.getByRole("checkbox").all()) {
    await pick.check();
    const [, now, of] = await score();
    expect(Number(now)).toBeGreaterThanOrEqual(Number(met));
    expect(of).toBe(total);
    [met, total] = [now, of];
  }
});
