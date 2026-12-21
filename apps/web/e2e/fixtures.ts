import { test as base, expect, type Locator, type Page } from "@playwright/test";

export * from "@playwright/test";

/** The cards every test deck runs beside its commander: one is off-colour (Lightning Bolt), so it breaks a rule. */
export const SPELLS = [
  "1 Sol Ring",
  "1 Arcane Signet",
  "1 Cultivate",
  "1 Counterspell",
  "1 Swords to Plowshares",
  "1 Lightning Bolt",
  "1 Command Tower",
];
/** Forests that bring the deck (a commander and the seven cards above) to exactly 100, and to five over it. */
export const FORESTS_TO_100 = 92;
export const FORESTS_OVER_100 = 97;

/** A Chulane deck of the seven cards above and this many Forests. */
export const deckWith = (forests: number) =>
  ["Commander", "1 Chulane, Teller of Tales", "", "Deck", ...SPELLS, ...(forests > 0 ? [`${forests} Forest`] : [])].join("\n");

/** The pieces of the mocks' stand-in combos the test decks hold (`MOCK_COMBOS`): each is one card short of a combo. */
const COMBO_PIECES = ["1 Sol Ring", "1 Counterspell"];
/** The cards above without the combo pieces: the off-colour Lightning Bolt stays, so Fix still has a rule break. */
const SPELLS_WITHOUT_COMBOS = SPELLS.filter((line) => !COMBO_PIECES.includes(line));
/** Forests that bring the deck without its combo pieces to exactly 100. */
const FORESTS_TO_100_WITHOUT_COMBOS = FORESTS_TO_100 + COMBO_PIECES.length;

/**
 * A Chulane deck with no combo one card short (in the mocks), so its round moves on from Combos to Fix: at 100, or
 * `short` cards under it.
 */
export const deckWithoutCombos = (short = 0) =>
  ["Commander", "1 Chulane, Teller of Tales", "", "Deck", ...SPELLS_WITHOUT_COMBOS, `${FORESTS_TO_100_WITHOUT_COMBOS - short} Forest`].join(
    "\n",
  );

/** The Cut swipe's accept button, "Cut <card>"; not the "Cut the rest and move on" link under it. */
export const CUT_CARD = /^Cut (?!the rest and move on$)/;

/** How long one fill waits for "Analyze deck" to enable before filling again. */
const FILL_SETTLE_MS = 2_000;
/** How long the build page's "Insufficient Budget" popup gets to open: it comes with the built deck, at once. */
const SHORT_POPUP_WAIT_MS = 1_500;

/**
 * Fills the deck tool's Decklist box until "Analyze deck" takes it. A fill that lands before the tool has hydrated, or
 * while it is still restoring its state, is dropped and leaves the button disabled, so fill again until it sticks.
 */
export async function fillDecklist(page: Page, text: string) {
  const box = page.getByRole("textbox", { name: "Decklist" });
  const analyze = page.getByRole("button", { name: "Analyze deck", exact: true });
  await expect(async () => {
    await box.fill(text);
    await expect(analyze).toBeEnabled({ timeout: FILL_SETTLE_MS });
  }).toPass();
}

/**
 * Facebook's link-preview crawler. Next streams a dynamic page's metadata into the body for browsers and blocks on it
 * only for crawlers it knows, so the head a share preview reads is the one this user agent gets.
 */
export const CRAWLER_UA = "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)";

/** The content of one head meta tag, by its `property` (Open Graph) or `name` (X) attribute. */
export const headMeta = (page: Page, key: string) =>
  page.locator(`head meta[property="${key}"], head meta[name="${key}"]`).first().getAttribute("content");

/** Touch moves between a swipe's start and end, so the drag passes the direction check before it lands. */
const SWIPE_MOVES = 5;

/**
 * A real touch swipe across `target`, from its centre by (dx, dy) px, sent through Chrome's input pipeline (CDP), so
 * the browser turns it into pointer events and scrolls a vertical drag itself, as on a phone. Playwright's touchscreen
 * only taps. Needs `hasTouch: true`.
 */
export async function swipe(target: Locator, dx: number, dy: number) {
  const box = await target.boundingBox();
  if (!box) throw new Error("swipe: the target is not on screen");
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  const cdp = await target.page().context().newCDPSession(target.page());
  const touch = (type: "touchStart" | "touchMove" | "touchEnd", px: number, py: number) =>
    cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x: px, y: py }] });
  await touch("touchStart", x, y);
  for (let i = 1; i <= SWIPE_MOVES; i++) await touch("touchMove", x + (dx * i) / SWIPE_MOVES, y + (dy * i) / SWIPE_MOVES);
  await touch("touchEnd", x + dx, y + dy);
  await cdp.detach();
}

/** The Fix step's pair on screen: one card out, one card in. */
export const FIX_MOVE = { name: "Fix: one card out, one card in" } as const;
/** Fix and Swap wait on a recommendation read, which a cold server takes a while over. */
const STEP_WAIT_MS = 60_000;

const journeySteps = (page: Page) =>
  page.getByRole("region", { name: "Recommendations" }).getByRole("navigation", { name: "Deck upgrade steps" });
/** The stepper's tab for the step the round is on. */
const currentStep = (page: Page) => journeySteps(page).locator('button[aria-current="step"]');

/**
 * From Add or Combos on to Fix through the stepper. Leaving a deck short of 100 asks first ("Deck Under 100"), which
 * this confirms; a full deck goes straight on. Already on Fix, it does nothing.
 */
export async function openFix(page: Page) {
  if ((await currentStep(page).innerText()).trim() === "Fix") return;
  await journeySteps(page).getByRole("button", { name: "Fix" }).click();
  const ask = page.getByRole("dialog", { name: "Deck Under 100" });
  const past = currentStep(page).filter({ hasText: /^(Fix|Swap|Finish)$/ });
  await expect(ask.or(past).first()).toBeVisible({ timeout: STEP_WAIT_MS });
  if (await ask.isVisible()) await ask.getByRole("button", { name: "Continue" }).click();
}

/** Finish's heading: the round reached the end. */
const FINISHED = /^(Deck Complete!|Almost ready)$/;

/**
 * Swap with nothing to deal: it moved on to Finish by itself, or, reopened through the stepper, it says so in one line
 * with no button (owner, 2026-12-09).
 */
export const swapNothingLeft = (recs: Locator) =>
  recs
    .getByRole("heading", { name: FINISHED })
    .or(recs.getByRole("status").getByText(/^(Nothing to swap\.|That's every card worth a second look\.)$/));

/** Fix with no move left: it moved on to Swap by itself (and Swap, with nothing to deal, on to Finish). */
export const fixMovedOn = (page: Page) => journeySteps(page).locator('button[aria-current="step"]', { hasText: /^(Swap|Finish)$/ });

/**
 * On to Swap, from Add, Combos or Fix. Fix goes on to Swap by itself when it has no move for the deck; with a pair on
 * offer the stepper goes there. A Swap with nothing to deal goes on to Finish by itself, so the stepper may open it
 * again from there.
 */
export async function openSwap(page: Page) {
  const recs = page.getByRole("region", { name: "Recommendations" });
  const steps = journeySteps(page);
  if (["Add", "Combos"].includes((await currentStep(page).innerText()).trim())) await openFix(page);
  // Fix has its pool once it shows a pair, shows its end panel, or has gone on to Swap.
  const settled = recs.getByRole("region", FIX_MOVE).or(fixMovedOn(page));
  await expect(settled.first()).toBeVisible({ timeout: STEP_WAIT_MS });
  const swap = steps.getByRole("button", { name: "Swap" });
  if ((await swap.getAttribute("aria-current")) !== "step") await swap.click();
  // A Swap with nothing to deal goes straight on to Finish.
  const onSwap = steps.locator('button[aria-current="step"]', { hasText: /^Swap$/ });
  await expect(onSwap.or(recs.getByRole("heading", { name: FINISHED })).first()).toBeVisible({ timeout: STEP_WAIT_MS });
}

/**
 * From Swap on to Finish: the stepper's Finish while a card is dealt (the card has no Finish of its own) or on a Swap
 * the stepper reopened with nothing left, the list's "Next: finish", or nothing when an empty Swap already moved the
 * round on by itself.
 */
export async function leaveSwap(page: Page) {
  const recs = page.getByRole("region", { name: "Recommendations" });
  const rater = recs.getByRole("region", { name: "Swipe through cards to replace" });
  const toReview = recs.getByRole("button", { name: "Next: finish" });
  const finished = recs.getByRole("heading", { name: FINISHED });
  const nothing = swapNothingLeft(recs);
  await expect(rater.or(toReview).or(nothing).first()).toBeVisible({ timeout: STEP_WAIT_MS });
  if (await toReview.isVisible()) await toReview.click();
  else if (!(await finished.isVisible())) await journeySteps(page).getByRole("button", { name: "Finish" }).click();
  await expect(finished).toBeVisible({ timeout: STEP_WAIT_MS });
}

/**
 * Closes the "Insufficient Budget" popup a collection build opens when the collection ran out (T144),
 * keeping the build. It opens with the built deck, so a short wait tells a build that has it from one that doesn't.
 */
export async function keepShortBuild(page: Page) {
  const popup = page.getByRole("dialog", { name: "Insufficient Budget" });
  if (
    await popup.waitFor({ timeout: SHORT_POPUP_WAIT_MS }).then(
      () => true,
      () => false,
    )
  ) {
    await popup.getByRole("button", { name: "Keep this build" }).click();
    await expect(popup).toBeHidden();
  }
}

/**
 * Answers every "Not in your collection" line of a built deck with Ignore, so Next Steps opens: a collection build
 * waits for an answer to each line the collection couldn't fill.
 */
export async function ignoreBuildGaps(page: Page) {
  await keepShortBuild(page);
  const gaps = page.getByRole("region", { name: "Your built deck" }).getByRole("list", { name: "What your collection ran out of" });
  for (const ignore of await gaps.getByRole("button", { name: "Ignore", exact: true }).all()) await ignore.click();
}

/**
 * Clears the build start's budget, for tests about something other than the budget: the picker fills in a default (or
 * the last one typed) once it knows about the collection, so this waits for that before clearing both fields.
 */
export async function clearBuildBudget(page: Page) {
  for (const name of ["Max per card", "Max to spend"]) {
    const field = page.getByRole("textbox", { name });
    await expect(field).not.toHaveValue("", { timeout: STEP_WAIT_MS });
    await field.fill("");
  }
}

/**
 * From Upgrade into the deckbuilder: the round's Save is the only way there for a deck that isn't saved yet. It
 * opens with the deck name form up in the deck bar, which the caller may fill or leave. Returns the recommendations
 * region.
 */
export async function toDeckbuilder(page: Page) {
  const recs = page.getByRole("region", { name: "Recommendations" });
  await recs.getByRole("group", { name: "This round" }).getByRole("button", { name: "Save", exact: true }).click({ timeout: STEP_WAIT_MS });
  await expect(page.getByRole("textbox", { name: "Deck name" })).toBeVisible({ timeout: STEP_WAIT_MS });
  return recs;
}

/** The deck tool's import offer, made on every visit by a player with no collection. */
const COLLECTION_OFFER = { name: "Hold up — got cards already?" } as const;

/** Answers the deck tool's collection offer with Continue whenever it covers the page, so a check can go on. */
export async function skipCollectionOffer(page: Page) {
  await page.addLocatorHandler(page.getByRole("dialog", COLLECTION_OFFER), async (dialog) => {
    await dialog.getByRole("button", { name: "Continue", exact: true }).click();
  });
}

/** `test` from Playwright, with the collection offer waved away on the default page. */
export const test = base.extend({
  page: async ({ page }, provide) => {
    await skipCollectionOffer(page);
    await provide(page);
  },
});

/** A card list's filters (the collection, Assemble): on a phone they open from the floating button; from sm up they are on the page. */
export async function openCollectionFilters(page: Page) {
  const button = page.getByRole("button", { name: /^Filter (your|this) (collection|deck)/ });
  if (await button.isVisible().catch(() => false)) await button.click();
}

/** Folds a phone's filter overlay back into its button, so it covers nothing; nothing to do from sm up. */
export async function closeCollectionFilters(page: Page) {
  const close = page.getByRole("button", { name: "Close filters" });
  if (await close.isVisible().catch(() => false)) await close.click();
}

/**
 * Opens a filter wheel ("Colors" or "Cost") from its button, taps each named toggle on it (a name, or a
 * pattern for the Multicolor hub), and closes it again. The filters must be open (`openCollectionFilters`).
 */
export async function toggleInWheel(page: Page, wheel: "Colors" | "Cost", toggles: readonly (string | RegExp)[]) {
  await page.getByRole("button", { name: wheel, exact: true }).locator("visible=true").click();
  const dialog = page.getByRole("dialog", { name: wheel, exact: true });
  for (const name of toggles) await dialog.getByRole("button", { name, exact: typeof name === "string" }).click();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
}

/** Clears the visitor's collection from /collection: the settings wheel, then the confirmation. */
export async function clearCollectionFromPage(page: Page) {
  await page.goto("/collection");
  await page.getByRole("button", { name: "Collection settings" }).click({ timeout: 30_000 });
  await page.getByRole("menuitem", { name: /Clear collection/ }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Clear collection" }).click();
  await expect(page.getByRole("heading", { name: "No collection yet" })).toBeVisible({ timeout: 30_000 });
}

/** Ends editing on /collection, which writes every waiting change, and waits for the toast to say they are saved. */
export async function finishCollectionEdits(page: Page) {
  await page.getByRole("button", { name: "Done editing" }).first().click();
  await expect(page.getByRole("status").getByText("Saved", { exact: true })).toBeVisible({ timeout: 15_000 });
}
