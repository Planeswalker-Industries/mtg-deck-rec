import { expect, test as base, type Locator, type Page } from "@playwright/test";

export * from "@playwright/test";

/** One grey pixel, which the page stretches to a card. */
const CARD_IMAGE = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGNoAAAAggCBd81ytgAAAABJRU5ErkJggg==", "base64");

/**
 * CI asks Scryfall for no pictures: a run would load some five thousand of them, and no check here is about one. Locally
 * they load, so a page looks as it does to a player.
 */
export const test = process.env.CI
  ? base.extend<{ scryfallImages: void }>({
      scryfallImages: [
        async ({ context }, use) => {
          await context.route(/^https:\/\/(cards|svgs)\.scryfall\.io\//, (route) =>
            route.fulfill({ contentType: "image/png", body: CARD_IMAGE }),
          );
          await use();
        },
        { auto: true },
      ],
    })
  : base;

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

/** The Cut swipe's accept button, "Cut <card>"; not the "Cut the rest and move on" link under it. */
export const CUT_CARD = /^Cut (?!the rest and move on$)/;

/** How long one fill waits for "Analyze deck" to enable before filling again. */
const FILL_SETTLE_MS = 2_000;
/** How long the "too few decks" lookup gets to open over a round on the real catalog. */
const LOOKUP_WAIT_MS = 3_000;
/** How long the build page's "Insufficient Budget" popup gets to open: it comes with the built deck, at once. */
const SHORT_POPUP_WAIT_MS = 1_500;

/**
 * Fills a Decklist box until the button that reads it (Upgrade's "Analyze deck") takes it. A fill that lands before the tool has hydrated, or
 * while it is still restoring its state, is dropped and leaves the button disabled, so fill again until it sticks.
 */
export async function fillDecklist(page: Page, text: string, button = "Analyze deck") {
  const box = page.getByRole("textbox", { name: "Decklist" });
  const analyze = page.getByRole("button", { name: button, exact: true });
  await expect(async () => {
    await box.fill(text);
    await expect(analyze).toBeEnabled({ timeout: FILL_SETTLE_MS });
  }).toPass();
}

/** Presses "Use sample deck" until it takes: like a fill, a press that lands before the tool has hydrated is dropped. */
export async function pickSampleDeck(page: Page) {
  await expect(async () => {
    await page.getByRole("button", { name: "Use sample deck" }).click();
    await expect(page.getByRole("button", { name: "Analyze deck", exact: true })).toBeEnabled({ timeout: FILL_SETTLE_MS });
  }).toPass();
}

/**
 * Answers "Not now" to the deck lookup a commander with too few decks opens over the round. Only the full catalog
 * has such commanders: the mocks and `e2e/seed.sql` give every one play data, so there this waits for nothing.
 */
export async function dismissLookup(page: Page, wait = LOOKUP_WAIT_MS) {
  if (process.env.E2E_LOCAL_DATA !== "1" || process.env.E2E_SEEDED === "1") return;
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Not now" })
    .click({ timeout: wait })
    .catch(() => undefined);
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
  // Waits for the element to hold still: one still springing back from the last swipe is measured where it won't be.
  await target.scrollIntoViewIfNeeded();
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

/** The pair of a correction opened from Review: one card out, one card in. */
export const FIX_MOVE = { name: "Review: one card out, one card in" } as const;
/**
 * The accept button of a pair, on Swap and on a correction: "Swap cards: <in> in, <out> out". The other answer is "Keep
 * <card>" on Swap and "Skip swapping <out> for <in>" on a correction. Look for them inside the pair's region.
 */
export const SWAP_CARDS = /^Swap cards: /;
export const KEEP_CARD = /^Keep /;
export const SKIP_PAIR = /^Skip swapping /;
/** The accept button of a pair whose deck card is `name`. */
export const swapOut = (name: string) => new RegExp(`^Swap cards: .+ in, ${name} out$`);
/** Review and Swap wait on a recommendation read, which a cold server takes a while over. */
const STEP_WAIT_MS = 60_000;
/** One try at a button that may be about to change. */
const CLICK_TRY_MS = 2_000;

const journeySteps = (page: Page) =>
  page.getByRole("region", { name: "Recommendations" }).getByRole("navigation", { name: "Deck upgrade steps" });

/** The verdict that heads Review's overview. */
const REVIEW_VERDICT = /^(Deck balance (OK|\d+ areas? to review)|Deck legality issue|Above your selected bracket|Not assessed)$/;

/** Review's headline; on screen only while the overview is, not during a correction. */
export const reviewHeadline = (page: Page) =>
  page.getByRole("region", { name: "Recommendations" }).getByRole("heading", { level: 2, name: REVIEW_VERDICT });

/** What Review lists to look at, each line with its Find button. */
export const toReview = (page: Page) => page.getByRole("region", { name: "Recommendations" }).getByRole("region", { name: "To review" });

/** From Add, on to Review through the stepper. The decks these checks use are short of 100, so leaving Add asks first. */
export async function openReview(page: Page) {
  await journeySteps(page).getByRole("button", { name: "Review" }).click();
  await page.getByRole("dialog", { name: "Deck Under 100" }).getByRole("button", { name: "Continue" }).click();
  await expect(reviewHeadline(page)).toBeVisible({ timeout: STEP_WAIT_MS });
}

/**
 * On Review's overview, a correction at a line: the button of that name under "To review" ("Find a replacement" for a
 * card that isn't legal, "Find ramp", "Find a trade"), or the first line's. Waits for the pair.
 */
export async function openCorrection(page: Page, find?: string) {
  const button = find
    ? toReview(page).getByRole("button", { name: find, exact: true })
    : toReview(page)
        .getByRole("button", { name: /^Find / })
        .first();
  await button.click({ timeout: STEP_WAIT_MS });
  await expect(page.getByRole("region", { name: "Recommendations" }).getByRole("region", FIX_MOVE)).toBeVisible({
    timeout: STEP_WAIT_MS,
  });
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

/**
 * On to Swap, from Add (through Review) or from Review, through the stepper. A Swap with nothing to deal goes on to
 * Finish by itself, so the stepper may open it again from there.
 */
export async function openSwap(page: Page) {
  const recs = page.getByRole("region", { name: "Recommendations" });
  const steps = journeySteps(page);
  const current = steps.locator('button[aria-current="step"]');
  if ((await current.innerText()).trim() === "Add") await openReview(page);
  const swap = steps.getByRole("button", { name: "Swap" });
  // With nothing worth swapping, the tab is off and Finish deck is the one way on.
  const finish = recs.getByRole("button", { name: "Finish deck" }).filter({ visible: true }).first();
  const explore = recs.getByRole("button", { name: "Explore swaps" });
  await expect(async () => {
    if ((await swap.getAttribute("aria-current")) === "step") return;
    if (await swap.isEnabled()) return swap.click({ timeout: CLICK_TRY_MS });
    expect(await explore.count()).toBe(0);
    await finish.click({ timeout: CLICK_TRY_MS });
  }).toPass({ timeout: STEP_WAIT_MS });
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
 * Answers every "Not in your collection" line of a built deck with Ignore, so Tune deck opens: a collection build
 * waits for an answer to each line the collection couldn't fill.
 */
export async function ignoreBuildGaps(page: Page) {
  await keepShortBuild(page);
  const gaps = page.getByRole("region", { name: "Your built deck" }).getByRole("list", { name: "What your collection ran out of" });
  for (const ignore of await gaps.getByRole("button", { name: "Ignore", exact: true }).all()) await ignore.click();
}

/**
 * Clears the build start's budget, for tests about something other than the budget: the form fills in a default (or
 * the last one typed) once it knows about the collection, so this waits for that before clearing both fields. Building
 * from a collection the fields are closed until "Up to an amount".
 */
export async function clearBuildBudget(page: Page) {
  // Neither side of Build from is chosen until the collection has been looked for.
  await expect(page.getByRole("group", { name: "Build from" }).locator('[aria-pressed="true"]')).toBeVisible({ timeout: STEP_WAIT_MS });
  const upTo = page.getByRole("button", { name: "Up to an amount" });
  if (await upTo.isVisible()) await upTo.click();
  for (const name of ["Max per card", "Max to spend"]) {
    const field = page.getByRole("textbox", { name });
    await expect(field).not.toHaveValue("", { timeout: STEP_WAIT_MS });
    await field.fill("");
  }
}

/** A saved deck's own page, as a save lands on it (`?saved=1`) or as any link opens it. */
export const DECK_PAGE_URL = /\/decks\/[^/]+\/[A-Za-z0-9]{8,32}(\?saved=1)?$/;

/**
 * The round's Save on a deck that isn't saved yet: the Save sheet over the step, its name filled in for the caller to
 * change or leave. Returns the sheet.
 */
export async function openSaveSheet(page: Page) {
  const recs = page.getByRole("region", { name: "Recommendations" });
  // One Save for the round, beside the step tabs.
  await recs.getByRole("button", { name: "Save", exact: true }).click({ timeout: STEP_WAIT_MS });
  const sheet = page.getByRole("dialog", { name: "Save deck" });
  await expect(sheet.getByRole("textbox", { name: "Name" })).toBeVisible({ timeout: STEP_WAIT_MS });
  return sheet;
}

/** The sheet's Save, signed in, with whatever it holds: a new account lands on the deck's page. */
export async function saveFromRound(page: Page) {
  const sheet = await openSaveSheet(page);
  await sheet.getByRole("button", { name: "Save", exact: true }).click();
}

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
