import { TOURS_ENABLED_KEY, TOURS_SEEN_KEY, TOURS_SYNCED_KEY } from "../src/lib/constants";
import { DRAFTS_KEY } from "../src/lib/deck-storage-keys";
import { MAX_TOUR_STEPS } from "../src/lib/tours";
import {
  CUT_CARD,
  FIX_MOVE,
  FORESTS_OVER_100,
  FORESTS_TO_100,
  KEEP_CARD,
  SWAP_CARDS,
  clearBuildBudget,
  deckWith,
  expect,
  fillDecklist,
  leaveSwap,
  openCorrection,
  openReview,
  openSwap,
  swipe,
  openSaveSheet,
  test,
  type Page,
  pickSampleDeck,
} from "./fixtures";
import { mailpit, signIn } from "./mailpit";

// Every other spec runs with tours off (playwright.config.ts); these start from an empty browser, where they are on.
test.use({ storageState: { cookies: [], origins: [] } });

/** Most tests here walk a deck into the journey and then a tour, each wait up to PAGE_WAIT_MS on a cold server. */
const TOUR_TEST_TIMEOUT_MS = 120_000;
test.describe.configure({ timeout: TOUR_TEST_TIMEOUT_MS });

const tutorials = (page: Page) => page.getByRole("switch", { name: "Tutorials" });
const stored = (page: Page, key: string) => page.evaluate((k) => localStorage.getItem(k), key);

async function signInToAccount(page: Page, request: Parameters<typeof signIn>[1]) {
  await signIn(page, request, `e2e-tours-${Date.now()}@example.com`, "/account");
  await expect(tutorials(page)).toBeVisible({ timeout: 30_000 });
}

test("the Tutorials switch defaults on and turns off", async ({ page, request }) => {
  test.skip(!mailpit, "needs the local mail catcher (E2E_MAILPIT_URL)");
  await signInToAccount(page, request);
  await expect(tutorials(page)).toBeChecked();

  await page.getByRole("button", { name: /^Tutorials\s*: What this does$/ }).click();
  await expect(page.getByRole("dialog", { name: "Tutorials" })).toContainText("on every device you sign in on");
  await page.keyboard.press("Escape");

  await tutorials(page).click();
  await expect(tutorials(page)).not.toBeChecked();
  expect(await stored(page, TOURS_ENABLED_KEY)).toBe("0");

  await page.reload();
  await expect(tutorials(page)).not.toBeChecked();
});

test("turning tutorials on clears the seen list", async ({ page, request }) => {
  test.skip(!mailpit, "needs the local mail catcher (E2E_MAILPIT_URL)");
  await signInToAccount(page, request);
  await page.evaluate((key) => localStorage.setItem(key, JSON.stringify(["commander"])), TOURS_SEEN_KEY);
  await page.reload();

  await tutorials(page).click();
  await expect(tutorials(page)).not.toBeChecked();
  expect(JSON.parse((await stored(page, TOURS_SEEN_KEY)) ?? "null")).toEqual(["commander"]);

  await tutorials(page).click();
  await expect(tutorials(page)).toBeChecked();
  expect(await stored(page, TOURS_ENABLED_KEY)).toBe("1");
  expect(JSON.parse((await stored(page, TOURS_SEEN_KEY)) ?? "null")).toEqual([]);
});

test("blocked storage still renders the switch", async ({ page, request }) => {
  test.skip(!mailpit, "needs the local mail catcher (E2E_MAILPIT_URL)");
  await signInToAccount(page, request);

  // As in private browsing with site data blocked: every touch of localStorage throws.
  await page.addInitScript(() => {
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      get() {
        throw new DOMException("The operation is insecure.", "SecurityError");
      },
    });
  });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    // Vercel serves the analytics script itself, so anywhere else it is a 404 the page rightly ignores.
    if (message.type() === "error" && !message.location().url.includes("/_vercel/")) errors.push(message.text());
  });
  await page.reload();

  await expect(tutorials(page)).toBeChecked();
  await tutorials(page).click();
  await expect(tutorials(page)).not.toBeChecked();
  await tutorials(page).click();
  await expect(tutorials(page)).toBeChecked();
  expect(errors).toEqual([]);
});

// The build start's tour (`lib/tours.ts`), on the mock catalog: no collection, so its budget line leaves out $0.
const BUILD_START = "/build";
/** Longer than the provider's wait for a step's element (`TOUR_TARGET_WAIT_MS`), so a tour that would show has shown. */
const TOUR_SETTLE_MS = 1_800;
/** The lit hole's reach past its element (`TOUR_CUTOUT_PAD_PX`). */
const CUTOUT_PAD_PX = 8;
/** Rounding slack for comparing layout boxes, in CSS pixels. */
const LAYOUT_SLACK_PX = 2;
/** The page loading cold on the production build. */
const PAGE_WAIT_MS = 30_000;
/** A build on a cold server. */
const BUILD_WAIT_MS = 90_000;

const tour = (page: Page) => page.getByRole("dialog", { name: "Tour" });
const seen = async (page: Page): Promise<string[]> => JSON.parse((await stored(page, TOURS_SEEN_KEY)) ?? "[]");
const commanderBox = (page: Page) => page.getByRole("combobox", { name: "Commander", exact: true });

const help = (page: Page) => page.getByRole("button", { name: "Show the tutorial" });
/**
 * A browser that has had a deck, so a page may start its own tour. The built deck's key, which neither start page reads
 * on arrival.
 */
const withADeck = (page: Page) => page.addInitScript((key) => localStorage.setItem(key, "{}"), DRAFTS_KEY);

/** The build start's tour, which only the help control runs. The box is waited for, so the page is ready to be pressed. */
async function openBuildStartTour(page: Page) {
  await page.goto(BUILD_START);
  await expect(commanderBox(page)).toBeVisible({ timeout: PAGE_WAIT_MS });
  await help(page).click();
  await expect(tour(page)).toContainText("Welcome to BUILD!", { timeout: PAGE_WAIT_MS });
}

/**
 * › until the bubble says `text`. textContent, not innerText: a new bubble is hidden for its first frame while it is
 * measured, and innerText would read it as empty and press › once too often.
 */
async function nextUntil(page: Page, text: string) {
  await expect(async () => {
    if (!((await tour(page).textContent()) ?? "").includes(text)) await tour(page).getByRole("button", { name: "Next step" }).click();
    await expect(tour(page)).toContainText(text, { timeout: 1_000 });
  }).toPass();
}

/** The lit ring sits on the element, the pad out from each edge. */
async function expectRingOn(page: Page, target: string) {
  await expect
    .poll(async () => {
      const ring = await page.locator("[data-tour-ring]").boundingBox();
      const element = await page.locator(`[data-tour="${target}"]:visible`).boundingBox();
      if (!ring || !element) return Infinity;
      return Math.max(
        Math.abs(ring.x - (element.x - CUTOUT_PAD_PX)),
        Math.abs(ring.y - (element.y - CUTOUT_PAD_PX)),
        Math.abs(ring.width - (element.width + 2 * CUTOUT_PAD_PX)),
        Math.abs(ring.height - (element.height + 2 * CUTOUT_PAD_PX)),
      );
    })
    .toBeLessThanOrEqual(LAYOUT_SLACK_PX);
}

/** The bubble is inside the viewport and beside the element, not over it. */
async function expectBubbleBeside(page: Page, target: string) {
  const viewport = page.viewportSize()!;
  await expect
    .poll(async () => {
      const bubble = await tour(page).boundingBox();
      const element = await page.locator(`[data-tour="${target}"]:visible`).boundingBox();
      if (!bubble || !element) return "unmeasured";
      const inside =
        bubble.x >= 0 && bubble.y >= 0 && bubble.x + bubble.width <= viewport.width && bubble.y + bubble.height <= viewport.height;
      const apart = bubble.y >= element.y + element.height || bubble.y + bubble.height <= element.y;
      return inside && apart ? "beside" : JSON.stringify({ bubble, element });
    })
    .toBe("beside");
}

test("the build start opens no tour by itself; the help control runs it, seen before or not", async ({ page }) => {
  await page.goto(BUILD_START);
  await expect(commanderBox(page)).toBeVisible({ timeout: PAGE_WAIT_MS });
  await page.waitForTimeout(TOUR_SETTLE_MS);
  await expect(tour(page)).toHaveCount(0);

  await help(page).click();
  await tour(page).getByRole("button", { name: "Skip" }).click();
  await expect(tour(page)).toBeHidden();
  expect(await seen(page)).toContain("build-start");

  await help(page).click();
  await expect(tour(page)).toContainText("Welcome to BUILD!");
});

test("the scrim ignores taps, under the welcome and beside a lit area", async ({ page }) => {
  await openBuildStartTour(page);
  await expectWelcome(page);
  // The whole page is dimmed: a tap on the Commander box neither focuses it nor takes typing.
  const box = (await commanderBox(page).boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await page.keyboard.type("7");
  await expect(commanderBox(page)).toHaveValue("");
  await expect(commanderBox(page)).not.toBeFocused();
  await expect(tour(page)).toContainText("Welcome to BUILD!");
  await nextUntil(page, "Fill the info out here.");
  await expectRingOn(page, "build-start.form");
  const heading = (await page.getByRole("heading", { name: "Build a deck" }).boundingBox())!;
  await page.mouse.click(heading.x + 4, heading.y + 4);
  await expect(tour(page)).toContainText("Fill the info out here.");
  await expect(page).toHaveURL(/\/build(\?|$)/);
});

test("Esc ends the tour", async ({ page }) => {
  await openBuildStartTour(page);
  await page.keyboard.press("Escape");
  await expect(tour(page)).toBeHidden();
  expect(await seen(page)).toContain("build-start");
});

/** A tour's first step: the bubble in the middle of the screen, nothing lit, one of `count` steps when given. */
async function expectWelcome(page: Page, count?: number) {
  await expect(page.locator("[data-tour-ring]")).toHaveCount(0);
  const viewport = page.viewportSize()!;
  await expect
    .poll(async () => {
      const bubble = await tour(page).boundingBox();
      if (!bubble) return Infinity;
      return Math.max(
        Math.abs(bubble.x + bubble.width / 2 - viewport.width / 2),
        Math.abs(bubble.y + bubble.height / 2 - viewport.height / 2),
      );
    })
    .toBeLessThanOrEqual(LAYOUT_SLACK_PX);
  if (count !== undefined) await expect(tour(page)).toContainText(`1/${count}`);
}

/** The last step: what it counts itself as, and Done in place of ›. */
async function expectLastStep(page: Page, count: number) {
  expect(count).toBeLessThanOrEqual(MAX_TOUR_STEPS);
  await expect(tour(page)).toContainText(`${count}/${count}`);
  await expect(tour(page).getByRole("button", { name: "Done" })).toBeVisible();
}

test("build start tour: a welcome, the form, the budget; then the built deck's own", async ({ page }) => {
  await openBuildStartTour(page);
  await expectWelcome(page, 3);
  await nextUntil(page, "Fill the info out here.");
  await expectRingOn(page, "build-start.form");
  await expectBubbleBeside(page, "build-start.form");
  await nextUntil(page, "An empty BUDGET field means NO LIMIT.");
  // No collection here, so nothing about $0.
  await expect(tour(page)).not.toContainText("$0");
  await expectRingOn(page, "build-start.budget-any");
  await expectLastStep(page, 3);
  await tour(page).getByRole("button", { name: "Done" }).click();
  await expect(tour(page)).toBeHidden();
  expect(await seen(page)).toContain("build-start");

  await commanderBox(page).fill("Chulane");
  await page
    .getByRole("option", { name: /Chulane/ })
    .first()
    .click({ timeout: PAGE_WAIT_MS });
  await clearBuildBudget(page);
  await page.getByRole("button", { name: "Build deck" }).click();
  await expect(page.getByRole("region", { name: "Your built deck" })).toBeVisible({ timeout: BUILD_WAIT_MS });
  // The built deck's tour waits to be asked too.
  await page.waitForTimeout(TOUR_SETTLE_MS);
  await expect(tour(page)).toHaveCount(0);
  await help(page).click();

  await expect(tour(page)).toContainText("Here's your new DECK!", { timeout: PAGE_WAIT_MS });
  await expectWelcome(page, 2);
  await nextUntil(page, "You can improve this deck even more by using TUNE DECK");
  await expectRingOn(page, "build-result.actions");
  await expect(page.locator('[data-tour="build-result.actions"]').getByRole("button", { name: "Tune deck" })).toBeVisible();
  await expectLastStep(page, 2);
  await tour(page).getByRole("button", { name: "Done" }).click();
  await expect(tour(page)).toBeHidden();
  expect(await seen(page)).toContain("build-result");
});

test("the overlay follows its element on scroll and resize", async ({ page }) => {
  await openBuildStartTour(page);
  await nextUntil(page, "Fill the info out here.");
  await expectRingOn(page, "build-start.form");
  await expectBubbleBeside(page, "build-start.form");

  await page.evaluate(() => window.scrollBy(0, 100));
  await expectRingOn(page, "build-start.form");

  await page.setViewportSize({ width: 1280, height: 900 });
  await expectRingOn(page, "build-start.form");
  await expectBubbleBeside(page, "build-start.form");
});

// The paste screen's tour (`deck-start`), without a collection: a welcome, the box with its "Where is it from?" list, then the budget.
const DECK_START = "/upgrade";

const decklistBox = (page: Page) => page.getByRole("textbox", { name: "Decklist" });

async function openDeckStartTour(page: Page) {
  await withADeck(page);
  await page.goto(DECK_START);
  await expect(tour(page)).toContainText("Welcome to UPGRADE!", { timeout: PAGE_WAIT_MS });
}

test("the paste screen opens no tour before a first deck", async ({ page }) => {
  await page.goto(DECK_START);
  await expect(decklistBox(page)).toBeVisible({ timeout: PAGE_WAIT_MS });
  await page.waitForTimeout(TOUR_SETTLE_MS);
  await expect(tour(page)).toHaveCount(0);
});

test("the build start's budget step is passed over and not counted where no budget field is on screen", async ({ page }) => {
  await page.goto(BUILD_START);
  const from = page.getByRole("group", { name: "Build from" });
  await expect(from.getByRole("button", { name: "Any card" })).toHaveAttribute("aria-pressed", "true", { timeout: PAGE_WAIT_MS });
  /** The tour as the help control runs it now: how many steps it counts, then away. */
  const stepsCounted = async (count: number) => {
    await help(page).click();
    await expectWelcome(page, count);
    await tour(page).getByRole("button", { name: "Skip" }).click();
    await expect(tour(page)).toBeHidden();
  };

  // "Cards I own" with no collection yet: the import stands where the budget would.
  await from.getByRole("button", { name: "Cards I own" }).click();
  await stepsCounted(2);
  // Only my cards: nothing is spent, so there is still no field.
  await page.getByRole("textbox", { name: "Your collection" }).fill("1 Chulane, Teller of Tales");
  await page.getByRole("button", { name: "Add my cards" }).click();
  const spending = page.getByRole("group", { name: "Spending" });
  await expect(spending.getByRole("button", { name: "Only my cards" })).toHaveAttribute("aria-pressed", "true", { timeout: PAGE_WAIT_MS });
  await stepsCounted(2);

  // Up to an amount: the fields, lit, with the same words as any card's.
  await spending.getByRole("button", { name: "Up to an amount" }).click();
  await help(page).click();
  await expectWelcome(page, 3);
  await nextUntil(page, "An empty BUDGET field means NO LIMIT.");
  await expect(tour(page)).not.toContainText("$0");
  await expectRingOn(page, "build-start.budget-any");
  await expectLastStep(page, 3);
});

test("a tour left half way by a reload doesn't come back", async ({ page }) => {
  await openDeckStartTour(page);
  // No Skip, no Done: as when a new release loads the page again under the player.
  await page.reload();
  await expect(decklistBox(page)).toBeVisible({ timeout: PAGE_WAIT_MS });
  await page.waitForTimeout(TOUR_SETTLE_MS);
  await expect(tour(page)).toHaveCount(0);
  expect(await seen(page)).toEqual(["deck-start"]);
});

test("a list seen before a release keeps its tours away, retired ids and all", async ({ page }) => {
  await withADeck(page);
  await page.addInitScript(
    ([key, value]) => localStorage.setItem(key!, value!),
    [TOURS_SEEN_KEY, JSON.stringify(["deck-start", "journey", "finish"])],
  );
  await page.goto(DECK_START);
  await expect(decklistBox(page)).toBeVisible({ timeout: PAGE_WAIT_MS });
  await page.waitForTimeout(TOUR_SETTLE_MS);
  await expect(tour(page)).toHaveCount(0);
});

test("tours off: no overlay", async ({ page }) => {
  await withADeck(page);
  await page.addInitScript((key) => localStorage.setItem(key, "0"), TOURS_ENABLED_KEY);
  await page.goto(DECK_START);
  await expect(decklistBox(page)).toBeVisible({ timeout: PAGE_WAIT_MS });
  await page.waitForTimeout(TOUR_SETTLE_MS);
  await expect(tour(page)).toHaveCount(0);
});

test("deck start tour runs once", async ({ page }) => {
  await openDeckStartTour(page);
  await tour(page).getByRole("button", { name: "Skip" }).click();
  await expect(tour(page)).toBeHidden();
  expect(await seen(page)).toContain("deck-start");

  await page.reload();
  await expect(page.getByRole("textbox", { name: "Decklist" })).toBeVisible({ timeout: PAGE_WAIT_MS });
  await page.waitForTimeout(TOUR_SETTLE_MS);
  await expect(tour(page)).toHaveCount(0);
});

test("deck start tour: a welcome, then the box with its list of sites", async ({ page }) => {
  await openDeckStartTour(page);
  await expectWelcome(page, 2);
  await nextUntil(page, "PASTE your list or a link here.");
  await expectRingOn(page, "deck-start.paste");
  await expectBubbleBeside(page, "deck-start.paste");
  // What the line names is lit with the box, and the lit box takes typing.
  await expect(page.locator('[data-tour="deck-start.paste"]').getByRole("combobox", { name: "Where is it from?" })).toBeVisible();
  await page.getByRole("textbox", { name: "Decklist" }).fill("Commander\n1 Chulane, Teller of Tales\n\nDeck\n1 Sol Ring");
  // No collection here: the budget fields already say "No limit", so the tour ends on the box.
  await expectLastStep(page, 2);
  await tour(page).getByRole("button", { name: "Done" }).click();
  await expect(tour(page)).toBeHidden();
  await page.getByRole("button", { name: "Analyze deck" }).click();
  await expect(page.getByRole("button", { name: "Edit decklist" })).toBeVisible({ timeout: PAGE_WAIT_MS });
});

// Add's tour (`add`) on the mock sample (under 100, so the round opens on Add): a welcome, the shortage pips,
// then the card with its pips and buttons.
const ADD_FIRST = "Welcome to ADD!";

async function openAddTour(page: Page) {
  await openDeckStartTour(page);
  await tour(page).getByRole("button", { name: "Skip" }).click();
  await pickSampleDeck(page);
  await page.getByRole("button", { name: "Analyze deck" }).click();
  // The round opens straight on its step's tour: no tour of the journey itself comes first.
  await expect(tour(page)).toContainText(ADD_FIRST, { timeout: PAGE_WAIT_MS });
}

/** The swipe card in Add, by the name its Add button gives it. */
const addButton = (page: Page) => page.getByRole("region", { name: "Cards to add" }).getByRole("button", { name: /^Add / });

test("add tour runs once", async ({ page }) => {
  await openAddTour(page);
  await expect(tour(page)).toContainText("Add");
  await tour(page).getByRole("button", { name: "Skip" }).click();
  await expect(tour(page)).toBeHidden();
  expect(await seen(page)).toContain("add");

  await page.getByRole("button", { name: "Edit decklist" }).click();
  await page.getByRole("button", { name: "Analyze deck" }).click();
  await expect(page.getByRole("button", { name: "Edit decklist" })).toBeVisible({ timeout: PAGE_WAIT_MS });
  await page.waitForTimeout(TOUR_SETTLE_MS);
  await expect(tour(page)).toHaveCount(0);
});

// The swipe step needs a touch screen (`swipe`).
test.describe("add tour by touch", () => {
  test.use({ hasTouch: true });

  test("add tour walks the swipe view", async ({ page }) => {
    await openAddTour(page);
    await expectWelcome(page, 3);
    await nextUntil(page, "These show what your DECK needs.");
    await expectRingOn(page, "add.roles");
    await nextUntil(page, "SWIPE to browse, then ADD or SKIP.");
    // The buttons it names are lit with the card, and the bubble covers none of it.
    await expectRingOn(page, "add.swipe");
    await expectBubbleBeside(page, "add.swipe");
    await expect(page.locator('[data-tour="add.swipe"]').getByRole("button", { name: /^Add / })).toBeVisible();
    await expect(tour(page)).toContainText("The pips show what the card changes");

    // The swipe browses: another card, the deck's count unchanged, and the tour stays for more swipes until ›.
    const before = await addButton(page).getAttribute("aria-label");
    const status = page
      .getByRole("region", { name: "Recommendations" })
      .getByText(/^\d+ \/ 100$/)
      .first();
    const count = await status.innerText();
    await swipe(page.locator('[data-tour="add.card"]'), -200, 0);
    await expect(addButton(page)).not.toHaveAttribute("aria-label", before!);
    await expect(status).toHaveText(count);
    await expect(tour(page)).toContainText("SWIPE to browse, then ADD or SKIP.");
    await expectLastStep(page, 3);
    await tour(page).getByRole("button", { name: "Done" }).click();
    await expect(tour(page)).toBeHidden();
    expect(await seen(page)).toContain("add");
  });
});

// Cut's tour (`cut`) on a deck over 100, where the round opens: a welcome, then the card with its pips and buttons.
const CUT_FIRST = "Welcome to CUT!";
const cutButton = (page: Page) => page.getByRole("region", { name: "Cards to cut" }).getByRole("button", { name: CUT_CARD });

async function openCutTour(page: Page) {
  await openDeckStartTour(page);
  await tour(page).getByRole("button", { name: "Skip" }).click();
  await fillDecklist(page, deckWith(FORESTS_OVER_100));
  await page.getByRole("button", { name: "Analyze deck" }).click();
  await expect(tour(page)).toContainText(CUT_FIRST, { timeout: PAGE_WAIT_MS });
}

test.describe("cut tour by touch", () => {
  test.use({ hasTouch: true });

  test("cut tour: a welcome, then the card, whose swipe browses", async ({ page }) => {
    await openCutTour(page);
    await expect(tour(page)).toContainText("Cut");
    await expectWelcome(page, 2);
    await nextUntil(page, "SWIPE to browse, then KEEP or CUT.");
    await expectRingOn(page, "cut.swipe");
    await expectBubbleBeside(page, "cut.swipe");

    // The swipe browses: another card, still to be cut, and the tour stays for more swipes until Done.
    const before = await cutButton(page).getAttribute("aria-label");
    await swipe(page.locator('[data-tour="cut.card"]'), -200, 0);
    await expect(cutButton(page)).not.toHaveAttribute("aria-label", before!);
    await expect(tour(page)).toContainText("SWIPE to browse, then KEEP or CUT.");
    await expectLastStep(page, 2);
    await tour(page).getByRole("button", { name: "Done" }).click();
    await expect(tour(page)).toBeHidden();
    expect(await seen(page)).toContain("cut");
  });
});

// The Save sheet says who can see the deck itself, so it has no tour (`save-deck` is retired).
test("the Save sheet opens with no tour over it", async ({ page }) => {
  await openAddTour(page);
  await tour(page).getByRole("button", { name: "Skip" }).click();
  await openSaveSheet(page);
  await page.waitForTimeout(TOUR_SETTLE_MS);
  await expect(tour(page)).toHaveCount(0);
});

// Deck stats' tour (`deck-stats`): on a phone the first time the player taps the bar, and nowhere else. The bar and
// the rail stamp the same ids, one copy laid out at a time, so the tests read the visible one.
const DECK_STATS_FIRST = "Welcome to DECK STATS!";
const deckStatsBar = (page: Page) => page.locator('[data-tour="deck-stats.bar"]');
const deckStatsSheet = (page: Page) => page.getByRole("dialog", { name: "Deck stats" });

/** The journey on the sample deck with Add's tour skipped. */
async function journeyWithoutTours(page: Page) {
  await openAddTour(page);
  await tour(page).getByRole("button", { name: "Skip" }).click();
  await expect(tour(page)).toBeHidden();
}

const REVIEW_FIRST = "Welcome to REVIEW!";
const SWAP_FIRST = "Welcome to SWAP!";

/** From Add, past its tour, on to Review and its tour. */
async function openReviewTour(page: Page) {
  await openReview(page);
  await expect(tour(page)).toContainText(REVIEW_FIRST, { timeout: PAGE_WAIT_MS });
}

/** On to Swap past Review's tour (Skip), to Swap's tour. */
async function openSwapTour(page: Page) {
  await openReviewTour(page);
  await tour(page).getByRole("button", { name: "Skip" }).click();
  await openSwap(page);
  await expect(tour(page)).toContainText(SWAP_FIRST, { timeout: PAGE_WAIT_MS });
}

/** On to Swap past Review's and Swap's tours. */
async function swapPastItsTour(page: Page) {
  await openSwapTour(page);
  await tour(page).getByRole("button", { name: "Skip" }).click();
}

test("opening Deck stats first runs its tour instead, once", async ({ page }) => {
  await journeyWithoutTours(page);
  await deckStatsBar(page).click();
  await expect(tour(page)).toContainText(DECK_STATS_FIRST);
  await expect(tour(page)).toContainText("Deck Stats");
  await expect(deckStatsSheet(page)).toBeHidden();
  await expectWelcome(page, 2);
  await nextUntil(page, "SWIPE UP for the details");
  await expectRingOn(page, "deck-stats.bar");
  // A tap opens the sheet as a swipe does, and ends the tour.
  await deckStatsBar(page).click();
  await expect(deckStatsSheet(page)).toBeVisible();
  await expect(tour(page)).toBeHidden();
  expect(await seen(page)).toContain("deck-stats");

  // Seen: the bar opens the sheet as usual.
  await page.keyboard.press("Escape");
  await expect(deckStatsSheet(page)).toBeHidden();
  await deckStatsBar(page).click();
  await expect(deckStatsSheet(page)).toBeVisible();
  await expect(tour(page)).toBeHidden();
});

test.describe("deck stats tour by touch", () => {
  test.use({ hasTouch: true });

  test("on a phone deck stats tour waits for a tap on the bar, and ends on a swipe up", async ({ page }) => {
    await journeyWithoutTours(page);
    await swapPastItsTour(page);
    // It doesn't follow Swap's tour (owner, 2026-11-25), and Swap's bar is Deck impact's: a tap opens that, no tour.
    await page.waitForTimeout(TOUR_SETTLE_MS);
    await expect(tour(page)).toBeHidden();
    await page.getByRole("button", { name: /^Deck impact/ }).click();
    const impact = page.getByRole("dialog", { name: "Deck impact" });
    await expect(impact).toBeVisible();
    await expect(tour(page)).toBeHidden();
    await page.keyboard.press("Escape");
    await expect(impact).toBeHidden();
    // Back on Add the bar is Deck stats', and its tour has waited for this tap.
    await page
      .getByRole("region", { name: "Recommendations" })
      .getByRole("navigation", { name: "Deck upgrade steps" })
      .getByRole("button", { name: "Add" })
      .click();
    await deckStatsBar(page).click();
    await expect(tour(page)).toContainText(DECK_STATS_FIRST, { timeout: PAGE_WAIT_MS });
    await expect(deckStatsSheet(page)).toBeHidden();
    await nextUntil(page, "SWIPE UP for the details");
    await expectRingOn(page, "deck-stats.bar");
    await expectBubbleBeside(page, "deck-stats.bar");
    await swipe(deckStatsBar(page), 0, -120);
    await expect(deckStatsSheet(page)).toBeVisible();
    await expect(tour(page)).toBeHidden();
    expect(await seen(page)).toContain("deck-stats");
  });
});

test.describe("deck stats tour on desktop", () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test("the rail has no tour of its own, on Add or after Swap's", async ({ page }) => {
    await journeyWithoutTours(page);
    await expect(page.getByRole("complementary", { name: "Deck stats" })).toBeVisible();
    await page.waitForTimeout(TOUR_SETTLE_MS);
    await expect(tour(page)).toBeHidden();
    await swapPastItsTour(page);
    await page.waitForTimeout(TOUR_SETTLE_MS);
    await expect(tour(page)).toBeHidden();
    expect(await seen(page)).not.toContain("deck-stats");
  });
});

// Review's tour (`review`) on its overview: a welcome, the list of what to review, then the range bars.
/** A part of Review on screen. */
const part = (page: Page, target: string) => page.locator(`[data-tour="${target}"]:visible`);

/**
 * An area that may be taller than the screen: lit from its top, clear of the sticky deck bar, for as much as fits, with
 * the bubble under the lit part and inside the window.
 */
async function expectAreaLit(page: Page, target: string) {
  await expect
    .poll(async () => {
      const ring = await page.locator("[data-tour-ring]").boundingBox();
      const bubble = await tour(page).boundingBox();
      const element = await part(page, target).boundingBox();
      const bar = await page.locator("[data-deck-bar]").first().boundingBox();
      if (!ring || !bubble || !element || !bar) return "unmeasured";
      const fromTop = Math.abs(ring.y - (element.y - CUTOUT_PAD_PX)) <= LAYOUT_SLACK_PX;
      const within = ring.height <= element.height + 2 * CUTOUT_PAD_PX + LAYOUT_SLACK_PX;
      const clear = ring.y >= bar.y + bar.height - LAYOUT_SLACK_PX;
      const apart = bubble.y >= ring.y + ring.height || bubble.y + bubble.height <= ring.y;
      const inside = bubble.y >= 0 && bubble.y + bubble.height <= page.viewportSize()!.height;
      return fromTop && within && clear && apart && inside ? "lit" : JSON.stringify({ ring, bubble, element, bar });
    })
    .toBe("lit");
}

test("review tour: a welcome, what to review, then how to read a range bar", async ({ page }) => {
  await journeyWithoutTours(page);
  await openReviewTour(page);
  await expect(tour(page)).toContainText("Review");
  await expectWelcome(page, 3);
  await nextUntil(page, "Anything that needs work lands here.");
  await expectAreaLit(page, "review.issues");
  // Both buttons the line names are in the lit area.
  await expect(part(page, "review.issues").getByRole("button", { name: "Preview fixes" })).toBeVisible();
  await expect(
    part(page, "review.issues")
      .getByRole("button", { name: /^Find / })
      .first(),
  ).toBeVisible();
  await nextUntil(page, "The shaded bar is the TARGET RANGE.");
  await expectAreaLit(page, "review.ranges");
  await expectLastStep(page, 3);
  await tour(page).getByRole("button", { name: "Done" }).click();
  await expect(tour(page)).toBeHidden();
  expect(await seen(page)).toContain("review");
});

test("review tour runs once", async ({ page }) => {
  await journeyWithoutTours(page);
  await openReviewTour(page);
  await tour(page).getByRole("button", { name: "Skip" }).click();
  expect(await seen(page)).toContain("review");
  // Away to Add and back to Review.
  const steps = page.getByRole("region", { name: "Recommendations" }).getByRole("navigation", { name: "Deck upgrade steps" });
  await steps.getByRole("button", { name: "Add" }).click();
  await openReview(page);
  await page.waitForTimeout(TOUR_SETTLE_MS);
  await expect(page.getByText(REVIEW_FIRST)).toHaveCount(0);
});

test("a full deck opens on Review and its tour", async ({ page }) => {
  await openDeckStartTour(page);
  await tour(page).getByRole("button", { name: "Skip" }).click();
  await fillDecklist(page, deckWith(FORESTS_TO_100));
  await page.getByRole("button", { name: "Analyze deck" }).click();
  await expect(tour(page)).toContainText(REVIEW_FIRST, { timeout: PAGE_WAIT_MS });
});

// A correction has no tour (owner, 2026-12-23): its arrows show, and Swap's tour teaches the same pair.
test("a correction has no tour", async ({ page }) => {
  await journeyWithoutTours(page);
  await openReviewTour(page);
  await tour(page).getByRole("button", { name: "Skip" }).click();
  await openCorrection(page, "Find a replacement");
  await expect(page.getByRole("region", FIX_MOVE)).toBeVisible({ timeout: PAGE_WAIT_MS });
  await page.waitForTimeout(TOUR_SETTLE_MS);
  await expect(tour(page)).toHaveCount(0);
});

// Swap's tour (`swap`): a welcome, the pair, then Deck impact (the docked bar on a phone).
const swapButton = (page: Page) =>
  page.getByRole("region", { name: "Swipe through cards to replace" }).getByRole("button", { name: SWAP_CARDS });
const keepButton = (page: Page) =>
  page.getByRole("region", { name: "Swipe through cards to replace" }).getByRole("button", { name: KEEP_CARD });

test.describe("swap tour by touch", () => {
  test.use({ hasTouch: true });

  test("swap tour: both cards swipe under the pair's step, then Deck impact", async ({ page }) => {
    await journeyWithoutTours(page);
    await openSwapTour(page);
    await expect(tour(page)).toContainText("Swap");
    await expectWelcome(page, 3);
    await nextUntil(page, "Yours on the left, ours on the right.");
    await expectRingOn(page, "swap.pair");

    // A swipe on the deck's card shows another card to upgrade, one on the suggested card its next option; the tour waits.
    const before = await keepButton(page).getAttribute("aria-label");
    await swipe(part(page, "swap.out"), -200, 0);
    await expect(keepButton(page)).not.toHaveAttribute("aria-label", before!);
    await expect(swapButton(page)).toBeVisible({ timeout: PAGE_WAIT_MS });
    const option = await swapButton(page).getAttribute("aria-label");
    await swipe(part(page, "swap.in"), -200, 0);
    await expect(swapButton(page)).not.toHaveAttribute("aria-label", option!);
    await expect(tour(page)).toContainText("Yours on the left, ours on the right.", { timeout: PAGE_WAIT_MS });

    await nextUntil(page, "DECK IMPACT shows what the trade changes");
    await expectRingOn(page, "swap.impact");
    await expectLastStep(page, 3);
    // On a phone Done ends it: Deck stats' tour waits for a tap on its bar.
    await tour(page).getByRole("button", { name: "Done" }).click();
    await expect(tour(page)).toBeHidden();
    expect(await seen(page)).toContain("swap");
    await page.waitForTimeout(TOUR_SETTLE_MS);
    await expect(tour(page)).toBeHidden();
  });
});

// Pages that explain themselves have no tour (owner, 2026-12-23): Finish and the empty collection had one.
test("Finish has no tour", async ({ page }) => {
  await journeyWithoutTours(page);
  await swapPastItsTour(page);
  await leaveSwap(page);
  await page.waitForTimeout(TOUR_SETTLE_MS);
  await expect(tour(page)).toHaveCount(0);
});

test("the empty collection has no tour", async ({ page }) => {
  await page.goto("/collection");
  await expect(page.getByRole("heading", { name: "No collection yet" })).toBeVisible({ timeout: PAGE_WAIT_MS });
  await page.waitForTimeout(TOUR_SETTLE_MS);
  await expect(tour(page)).toHaveCount(0);
});

// Tours kept with the account (v58). They need a real account and the real server: the mocks have neither.
test.describe("tours follow the account", () => {
  test.skip(!mailpit || !process.env.E2E_LOCAL_DATA, "needs E2E_MAILPIT_URL and E2E_LOCAL_DATA=1 (a build without mocks)");

  const email = () => `e2e-tours-account-${Date.now()}@example.com`;
  /** One account's sign-in codes come at least a second apart (`max_frequency`, supabase/config.toml), or are refused. */
  const NEXT_CODE_WAIT_MS = 1_500;
  /** The paste screen on a browser that has had a deck, once the account has answered. */
  const settled = async (page: Page) => {
    await withADeck(page);
    await page.goto(DECK_START);
    await expect(decklistBox(page)).toBeVisible({ timeout: PAGE_WAIT_MS });
    await page.waitForTimeout(TOUR_SETTLE_MS);
  };

  test("a tour finished signed out goes to the account, and stays away on another device", async ({ page, request, browser }) => {
    const player = email();
    await openDeckStartTour(page);
    await tour(page).getByRole("button", { name: "Skip" }).click();
    await signIn(page, request, player, "/account");
    // The account page reads the account's tours, and sends it what this browser had.
    await expect(tutorials(page)).toBeVisible({ timeout: PAGE_WAIT_MS });
    await expect.poll(() => stored(page, TOURS_SYNCED_KEY)).toContain("deck-start");

    const other = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    const phone = await other.newPage();
    await page.waitForTimeout(NEXT_CODE_WAIT_MS);
    await signIn(phone, request, player, "/account");
    await settled(phone);
    await expect(tour(phone)).toHaveCount(0);
    expect(await seen(phone)).toContain("deck-start");

    // Restarted on the first device, it shows again on the other, though that one had it as seen.
    await page.reload();
    await tutorials(page).click();
    await expect(tutorials(page)).not.toBeChecked();
    await tutorials(page).click();
    await expect(tutorials(page)).toBeChecked();
    await page.waitForLoadState("networkidle");
    await phone.reload();
    await expect(tour(phone)).toContainText("Welcome to UPGRADE!", { timeout: PAGE_WAIT_MS });
    await other.close();
  });

  test("the switch turned off on one device is off on another", async ({ page, request, browser }) => {
    const player = email();
    await signIn(page, request, player, "/account");
    await expect(tutorials(page)).toBeChecked({ timeout: PAGE_WAIT_MS });
    await tutorials(page).click();
    await expect(tutorials(page)).not.toBeChecked();
    await page.waitForLoadState("networkidle");

    const other = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    const phone = await other.newPage();
    await page.waitForTimeout(NEXT_CODE_WAIT_MS);
    await signIn(phone, request, player, "/account");
    await expect(tutorials(phone)).not.toBeChecked({ timeout: PAGE_WAIT_MS });
    await settled(phone);
    await expect(tour(phone)).toHaveCount(0);
    await other.close();
  });

  test("when the account can't be read, no tour shows", async ({ page }) => {
    // Every Server Action on this page fails, the account's read among them.
    await page.route("**/upgrade", (route) => (route.request().method() === "POST" ? route.abort() : route.continue()));
    await settled(page);
    await expect(tour(page)).toHaveCount(0);
    expect(await seen(page)).toEqual([]);
  });
});
