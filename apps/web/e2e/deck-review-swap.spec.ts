import {
  FIX_MOVE,
  FORESTS_TO_100,
  KEEP_CARD,
  SKIP_PAIR,
  SPELLS,
  SWAP_CARDS,
  clearBuildBudget,
  deckWith,
  expect,
  fillDecklist,
  ignoreBuildGaps,
  keepShortBuild,
  openCorrection,
  openReview,
  openSwap,
  reviewHeadline,
  swapOut,
  test,
  toReview,
  type Locator,
  type Page,
} from "./fixtures";

/**
 * Review and Swap (T158) on the mocks: what only a browser shows. The sentences, the coverage counts, the verdict order
 * and the meaning of a change have unit tests in `@mtg/core`; these check that the pages say and do them.
 */
test.skip(process.env.E2E_LOCAL_DATA === "1", "These read the mock catalog's cards and counts");

const PHONE = { width: 390, height: 844 };
const TABLET = { width: 768, height: 1024 };
const DESKTOP = { width: 1280, height: 900 };
/** A laptop's window, shorter than Review's side sheet. */
const SHORT_DESKTOP = { width: 1280, height: 720 };
/** A recommendation read on a cold server. */
const RECS_WAIT_MS = 60_000;
/** Rounding slack for comparing layout boxes, in CSS pixels. */
const LAYOUT_SLACK_PX = 1;
/** More than a test deck can have to keep or browse through, so a loop over them always stops. */
const MAX_STEPS = 40;
/** Words the pages never use for what the data can't show (design, "Merge blockers"). */
const UNSUPPORTED_WORDS = /cheaper|too much|too many|ready to play/i;
const LAST_WIPE = "This removes your last board wipe.";
const LAST_DAMAGE_SWEEPER = "This removes your last damage-based sweeper.";
/** A collection far too small for a deck: the commander, two rocks and a land. */
const SMALL_COLLECTION = ["1 Chulane, Teller of Tales", "1 Sol Ring", "1 Arcane Signet", "1 Command Tower"].join("\n");

/** Past the mocks' delay on a store's prices, so a browse that was going to lose its place has. */
const STORE_PRICE_SETTLE_MS = 1_000;

/** Past the card's hover delay (HOVER_DELAY_MS, 450), so a preview that was going to open has. */
const HOVER_SETTLE_MS = 900;

/** A legal 100-card deck of basic lands alone: every count the mock targets ask for is none, or lands. */
const LANDS_ONLY = ["Commander", "1 Chulane, Teller of Tales", "", "Deck", "33 Plains", "33 Island", "33 Forest"].join("\n");
/** The headings "To review" groups its lines under; the last one's lines are closed until asked for. */
const RULES_GROUP = "Legality and bracket";
const ESSENTIALS_GROUP = "Mana and roles";
const OPTIONAL_GROUP = "Card types and optional differences";
/** The smallest touch target on a phone, in CSS pixels. */
const TOUCH_TARGET_PX = 44;
/** The owner's phone and a smaller one: a pair's answers are checked on both. */
const PHONES = [PHONE, { width: 360, height: 780 }];
/** The docked bar's usual height: its 60 px button and the rule over it. */
const DOCK_PX = 61;
/** The windows a compared pair is checked in, and whether both its answers are on screen there before any scroll. */
const PAIR_WINDOWS = [
  { viewport: SHORT_DESKTOP, answersFit: false },
  { viewport: TABLET, answersFit: true },
  { viewport: DESKTOP, answersFit: true },
];
/** The deck's spells of more than one word (their names are quoted keys in the mocks), made long together. */
const LENGTHENED_NAMES = /(\\?")(Sol Ring|Arcane Signet|Swords to Plowshares|Lightning Bolt|Command Tower)(\\?")/g;
/** What each of them gains: enough to wrap a name, a reason and the sentences. */
const LONG_NAME_TAIL = ", Warden of the Unreasonably Long Name";
/** A browser's "200%" text, set on the root that every size hangs from. */
const LARGE_TEXT = "200%";
/** Frames in a row without a change before the page counts as settled at a new text size. */
const SETTLED_FRAMES = 5;

async function analyze(page: Page, deck: string) {
  await page.goto("/upgrade");
  await fillDecklist(page, deck);
  await page.getByRole("button", { name: "Analyze deck" }).click();
  const recs = page.getByRole("region", { name: "Recommendations" });
  await expect(recs).toBeVisible({ timeout: RECS_WAIT_MS });
  return recs;
}

/** A deck at 100 opens on Review's overview. */
async function reviewAt100(page: Page) {
  const recs = await analyze(page, deckWith(FORESTS_TO_100));
  await expect(reviewHeadline(page)).toBeVisible({ timeout: RECS_WAIT_MS });
  return recs;
}

const steps = (recs: Locator) => recs.getByRole("navigation", { name: "Deck upgrade steps" });
const currentStep = (recs: Locator) => steps(recs).locator('button[aria-current="step"]');
const undoButton = (recs: Locator) => recs.getByRole("group", { name: "This round" }).getByRole("button", { name: "Undo" });
/** The line under "To review" whose text starts with `title` ("Lands: ", not "Basic lands: "). */
const issue = (page: Page, title: string) =>
  toReview(page)
    .getByRole("listitem")
    .filter({ hasText: new RegExp(`^${title}`) });
const issueGroup = (page: Page, name: string) => toReview(page).getByRole("region", { name });
const optionalToggle = (page: Page) => toReview(page).getByRole("button", { name: OPTIONAL_GROUP });
/** Opens the group of card types and optional differences, which is closed again each time the overview comes back. */
async function openOptional(page: Page) {
  const toggle = optionalToggle(page);
  if ((await toggle.getAttribute("aria-expanded")) === "false") await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
}
const fundamental = (recs: Locator, name: string) =>
  recs.getByRole("list", { name: "Deck fundamentals" }).getByRole("listitem").filter({ hasText: name });

/** Review's two ways on: drawn twice, one copy laid out at a width. */
const exploreSwaps = (recs: Locator) => recs.getByRole("button", { name: "Explore swaps" });
const finishDeck = (recs: Locator) => recs.getByRole("button", { name: "Finish deck" });

/** Swap's pair and what is around it. */
function swapParts(recs: Locator) {
  const rater = recs.getByRole("region", { name: "Swipe through cards to replace" });
  return {
    rater,
    swap: rater.getByRole("button", { name: SWAP_CARDS }),
    keep: rater.getByRole("button", { name: KEEP_CARD }),
    nextOption: rater.getByRole("button", { name: "Next option" }),
    nextCard: rater.getByRole("button", { name: "Next card to take out" }),
    impact: recs.getByRole("region", { name: "Deck impact" }),
    progress: (reviewed: number, swapped: number) =>
      recs.getByRole("status").filter({ hasText: `${reviewed} reviewed · ${swapped} swapped` }),
  };
}

async function swapAt100(page: Page) {
  const recs = await reviewAt100(page);
  await openSwap(page);
  const parts = swapParts(recs);
  await expect(parts.swap).toBeVisible({ timeout: RECS_WAIT_MS });
  return { recs, ...parts };
}

/** What Deck impact says, read from its table and its lines: each stat now and with the swap, and the score. */
async function readImpact(impact: Locator) {
  return impact.evaluate((section) => {
    const rows = [...section.querySelectorAll("tbody tr")].map((row) => ({
      label: row.querySelector("th > span > span")?.textContent ?? "",
      now: Number(row.querySelectorAll("td")[0]?.textContent),
      after: Number(row.querySelectorAll("td")[1]?.textContent),
    }));
    const score = [...section.querySelectorAll("p")].map((p) => p.textContent ?? "").find((t) => t.startsWith("Checks passed now:"));
    const after = score && /and if you swap:\s*(\d+) of (\d+)/.exec(score);
    return { rows, checks: after ? `${after[1]} of ${after[2]} checks passed` : null };
  });
}

/** Review's counts by line name, the closed types part opened first; and its "x of y checks passed". */
async function readReview(recs: Locator) {
  await expect(recs.getByRole("list", { name: "Deck fundamentals" })).toBeVisible();
  const types = recs.getByRole("button", { name: "Basic lands and card types" });
  if ((await types.getAttribute("aria-expanded")) === "false") await types.click();
  const lines = await recs.evaluate((section) => {
    const found: Record<string, number> = {};
    for (const list of ["Deck fundamentals", "Basic lands and card types", "Mana sources"]) {
      for (const button of section.querySelectorAll(`ul[aria-label="${list}"] > li > button`)) {
        const name = button.querySelector(":scope > span:nth-child(2) > span")?.textContent ?? "";
        const value = Number(button.querySelector(":scope > .font-mono")?.textContent);
        // A colour row is named by its colour alone; Deck impact names it "Blue sources".
        found[list === "Mana sources" ? `${name} sources` : name] = value;
      }
    }
    // A colour on target is one cell, whose name says it all.
    for (const button of section.querySelectorAll('ul[aria-label="Mana sources on target"] > li > button')) {
      const [, colour, value] = /^(\w+): (\d+) source/.exec(button.getAttribute("aria-label") ?? "") ?? [];
      found[`${colour} sources`] = Number(value);
    }
    return found;
  });
  const checks = await recs
    .getByText(/^\d+ of \d+ checks passed/)
    .first()
    .innerText();
  return { lines, checks: checks.split(" · ")[0]! };
}

/**
 * The mocks answer in the browser, so there is no response to stub: the built chunk that holds their data is rewritten
 * on its way in. Returns a check that every edit found its text, so a changed build fails loudly rather than quietly.
 */
async function rewriteMocks(page: Page, edits: readonly [RegExp, (match: string, ...groups: string[]) => string][]) {
  const applied = new Set<number>();
  await page.route(/\/_next\/static\/.+\.js(\?.*)?$/, async (route) => {
    const response = await route.fetch();
    let body = await response.text();
    if (body.includes("mock-card-advantage")) {
      edits.forEach(([from, to], index) => {
        const next = body.replace(from, to);
        if (next !== body) applied.add(index);
        body = next;
      });
    }
    await route.fulfill({ response, body });
  });
  return () => expect(applied.size, "edits made to the mocks' data").toBe(edits.length);
}

test("a failing overview gives the verdict, the checks, the target ranges and whose decks they come from", async ({ page }) => {
  const recs = await reviewAt100(page);
  await expect(reviewHeadline(page)).toHaveAccessibleName("Deck legality issue");
  await expect(recs.getByText(/^\d+ of \d+ checks passed$/).first()).toBeVisible();
  // The app's own label for the group at this bracket. It counts no decks, so there is nothing to open.
  await expect(recs.getByText("Targets from Typical decks at bracket 3")).toBeVisible();
  await expect(recs.getByRole("button", { name: /^Targets calculated from/ })).toHaveCount(0);
  // A range row and its issue name the same range.
  await expect(fundamental(recs, "Removal")).toContainText("Target range 8–10");
  await expect(issue(page, "Removal: ")).toContainText(/\d+ short\s*Target range 8–10/);
  await expect(fundamental(recs, "Lands")).toContainText(/\d+ over/);
  await openOptional(page);
  await expect(issue(page, "Lands: ")).toContainText(/\d+ over\s*Target range 29–43/);
  // What being over can cost opens from the count.
  await issue(page, "Lands: ")
    .getByRole("button", { name: /^\d+ over$/ })
    .click();
  await expect(page.getByText("You're more likely to be Land Locked from here.")).toBeVisible();
  await page.keyboard.press("Escape");
  // The group's heading says it is optional, so its lines don't.
  await expect(issue(page, "Lands: ")).not.toContainText("· Optional");
});

test("To review comes in groups, with card types and optional differences closed until asked for", async ({ page }) => {
  await page.setViewportSize(PHONE);
  await reviewAt100(page);
  for (const name of [RULES_GROUP, ESSENTIALS_GROUP, OPTIONAL_GROUP]) {
    await expect(toReview(page).getByRole("heading", { level: 4, name })).toBeVisible();
  }
  await expect(issueGroup(page, RULES_GROUP)).toContainText("1 card not legal here");
  await expect(
    issueGroup(page, ESSENTIALS_GROUP)
      .getByRole("listitem")
      .filter({ hasText: /^Removal: / }),
  ).toBeVisible();

  // Closed, the row counts and names what it holds, and none of it is on the page.
  const toggle = optionalToggle(page);
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(toggle).toHaveAccessibleDescription(/^\d+ · [^,]+, .+/);
  await expect(issue(page, "Creatures: ")).toHaveCount(0);
  expect((await toggle.boundingBox())!.height).toBeGreaterThanOrEqual(TOUCH_TARGET_PX);
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(
    issueGroup(page, OPTIONAL_GROUP)
      .getByRole("listitem")
      .filter({ hasText: /^Creatures: / }),
  ).toBeVisible();
});

// A script still on its way through `rewriteMocks` when a test ends would fail that test.
test.afterEach(({ page }) => page.unrouteAll({ behavior: "ignoreErrors" }));

/** Targets a deck of basic lands meets: none of each job, type and curve step, and its 99 lands. */
const NO_SPELL_TARGETS: Parameters<typeof rewriteMocks>[1] = [
  [/(label:"[^"]+",target:)\d+/g, (_, before) => `${before}0`],
  [/("Typical [^"]*",)\d+,\[[^\]]*\]/g, (_, before) => `${before}99,[0,0,0,0,0,0,0,0]`],
];
/** …and as many basic lands as it has; without this one it is above that range, and nothing else is off. */
const EVERY_LAND_BASIC: Parameters<typeof rewriteMocks>[1][number] = [/basicLands:20/g, () => "basicLands:99"];

/** Analyzes the deck of basic lands alone against targets rewritten by `edits`. */
async function reviewLandsOnly(page: Page, edits: Parameters<typeof rewriteMocks>[1]) {
  const rewritten = await rewriteMocks(page, edits);
  await page.goto("/upgrade");
  rewritten();
  await fillDecklist(page, LANDS_ONLY);
  // Bracket 3, the default, reads this deck as under it.
  await page.getByRole("combobox", { name: "Bracket" }).click();
  await page.getByRole("option", { name: /^2/ }).click();
  await page.getByRole("button", { name: "Analyze deck" }).click();
  return page.getByRole("region", { name: "Recommendations" });
}

test("card types and optional differences start closed even when they are all there is", async ({ page }) => {
  await reviewLandsOnly(page, NO_SPELL_TARGETS);
  await expect(reviewHeadline(page)).toHaveAccessibleName("Deck balance 1 area to review", { timeout: RECS_WAIT_MS });
  await expect(toReview(page).getByRole("heading", { level: 4 })).toHaveCount(1);
  // The closed row still says what it holds.
  await expect(optionalToggle(page)).toHaveAttribute("aria-expanded", "false");
  await expect(optionalToggle(page)).toHaveAccessibleDescription(/^1 · Basic lands/);
  await expect(issue(page, "Basic lands: 99")).toHaveCount(0);
  await openOptional(page);
  await expect(issue(page, "Basic lands: 99")).toBeVisible();
});

test("a passing overview says the deck's balance is OK, counts every check, and stays on Review", async ({ page }) => {
  const recs = await reviewLandsOnly(page, [...NO_SPELL_TARGETS, EVERY_LAND_BASIC]);
  await expect(reviewHeadline(page)).toHaveAccessibleName("Deck balance OK", { timeout: RECS_WAIT_MS });
  const checks = await recs
    .getByText(/^\d+ of \d+ checks passed$/)
    .first()
    .innerText();
  const [, passed, counted] = /^(\d+) of (\d+)/.exec(checks)!;
  expect(passed).toBe(counted);
  await expect(recs.getByText("Targets from Typical decks at brackets 1–2")).toBeVisible();
  await expect(fundamental(recs, "Lands")).toContainText("Target range");
  await expect(toReview(page)).toHaveCount(0);
  await expect(currentStep(recs)).toHaveText("Review");
  // A deck of basic lands has nothing to swap: once the look-up ends, Finish deck is the one way on.
  await expect(exploreSwaps(recs)).toHaveCount(0);
  await expect(finishDeck(recs)).toBeVisible();
});

test("a deck short of 100 is a legality issue listed first, and Add cards goes to Add", async ({ page }) => {
  // Seven cards, none of them against a rule: being short is the only thing that stops it being played.
  const short = deckWith(0).replace("1 Lightning Bolt\n", "");
  const recs = await analyze(page, short);
  await openReview(page);
  await expect(reviewHeadline(page)).toHaveAccessibleName("Deck legality issue");
  const first = toReview(page).getByRole("listitem").first();
  await expect(first).toContainText("93 cards short of 100");
  await first.getByRole("button", { name: "Add cards" }).click();
  await expect(currentStep(recs)).toHaveText("Add");
});

test("an ignored check is named apart and not counted as passed", async ({ page }) => {
  await page.goto("/collection/import");
  await page.getByLabel("Collection import", { exact: true }).fill(SMALL_COLLECTION);
  await page.getByRole("button", { name: "Import collection", exact: true }).click();
  await expect(page.getByRole("region", { name: "Saved collection" })).toBeVisible({ timeout: RECS_WAIT_MS });
  await page.goto("/build");
  await page.getByRole("combobox", { name: "Commander", exact: true }).fill("Chulane");
  await page
    .getByRole("option", { name: /Chulane/ })
    .first()
    .click({ timeout: RECS_WAIT_MS });
  await clearBuildBudget(page);
  await page.getByRole("button", { name: "Build deck" }).click();
  const built = page.getByRole("region", { name: "Your built deck" });
  await expect(built).toBeVisible({ timeout: RECS_WAIT_MS });
  await keepShortBuild(page);
  await ignoreBuildGaps(page);
  await built.getByRole("button", { name: "Tune deck" }).click();

  const recs = page.getByRole("region", { name: "Recommendations" });
  await expect(recs).toBeVisible({ timeout: RECS_WAIT_MS });
  await openReview(page);
  await expect(recs.getByText(/^\d+ of \d+ checks passed · 1 ignored$/).first()).toBeVisible();
  await expect(fundamental(recs, "Ramp")).toContainText("Ignored");
  await expect(issue(page, "Ramp: ")).toHaveCount(0);
});

test("Find opens the pair at its line, Swap moves the count, and one Undo takes it back", async ({ page }) => {
  const recs = await reviewAt100(page);
  await openOptional(page);
  await expect(issue(page, "Creatures: 0")).toBeVisible();
  await openCorrection(page, "Find creatures");
  const move = recs.getByRole("region", FIX_MOVE);
  await expect(recs.getByRole("heading", { level: 2, name: "Creatures", exact: true })).toBeVisible();
  await expect(recs.getByText(/^0 in your deck · Target range \d+–\d+$/)).toBeVisible();
  await move.getByRole("button", { name: SWAP_CARDS }).click();
  await expect(recs.getByText(/^1 in your deck · Target range/)).toBeVisible();

  await recs.getByRole("button", { name: "Back to review" }).click();
  await expect(move).toHaveCount(0);
  await openOptional(page);
  await expect(issue(page, "Creatures: 1")).toBeVisible();
  await expect(currentStep(recs)).toHaveText("Review");
  await undoButton(recs).click();
  await expect(issue(page, "Creatures: 0")).toBeVisible();
  await expect(undoButton(recs)).toBeDisabled();
});

test("a browse keeps its place when a store's price for the card arrives", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("mtg-deck-rec:pref-store", "cardkingdom"));
  const recs = await reviewAt100(page);
  await openOptional(page);
  await openCorrection(page, "Find creatures");
  const move = recs.getByRole("region", FIX_MOVE);
  const swap = move.getByRole("button", { name: SWAP_CARDS });
  // Each card browsed to is priced for the first time, a moment after it is shown.
  for (let step = 0; step < 2; step++) {
    const before = (await swap.getAttribute("aria-label"))!;
    await page.keyboard.press("ArrowRight");
    await expect(swap).not.toHaveAccessibleName(before);
    const browsed = (await swap.getAttribute("aria-label"))!;
    await page.waitForTimeout(STORE_PRICE_SETTLE_MS);
    await expect(swap).toHaveAccessibleName(browsed);
  }
});

test("a correction returns to the overview by itself when its line has no pair left", async ({ page }) => {
  const recs = await reviewAt100(page);
  // The rule break: one move mends it.
  await openCorrection(page, "Find a replacement");
  const move = recs.getByRole("region", FIX_MOVE);
  await move.getByRole("button", { name: swapOut("Lightning Bolt") }).click();
  await expect(move).toHaveCount(0, { timeout: RECS_WAIT_MS });
  await expect(recs.getByRole("status").filter({ hasText: "The cards in your 99 are legal now." })).toBeVisible();
  await expect(reviewHeadline(page)).toBeFocused();
  await undoButton(recs).click();
  await expect(reviewHeadline(page)).toHaveAccessibleName("Deck legality issue");
  await expect(undoButton(recs)).toBeDisabled();

  // A line that stays short: the mocks run out of creatures that can come in without costing a check.
  await openOptional(page);
  await openCorrection(page, "Find creatures");
  const swap = move.getByRole("button", { name: SWAP_CARDS });
  for (let i = 0; i < MAX_STEPS && (await move.count()) > 0; i++) {
    const pair = await swap.getAttribute("aria-label");
    // Past the pause that stops a double tap answering the next pair too.
    await expect(async () => {
      if ((await move.count()) === 0) return;
      await swap.click({ timeout: 1_000 });
      await expect(move.getByRole("button", { name: pair!, exact: true })).toHaveCount(0, { timeout: 1_000 });
    }).toPass();
  }
  await expect(move).toHaveCount(0);
  await expect(reviewHeadline(page)).toBeFocused();
  // Nothing says why: the line is still listed, short, with no button to find it a trade.
  await openOptional(page);
  await expect(issue(page, "Creatures: ")).toBeVisible();
  await expect(toReview(page).getByRole("button", { name: "Find creatures" })).toHaveCount(0);
  await expect(recs.getByRole("status").filter({ hasText: /Creatures/ })).toHaveCount(0);
});

/** A Commander deck's cards beside its one commander. */
const DECK_CARDS_BESIDE_COMMANDER = 99;

/** A full, legal deck with the mock catalog's two Game Changers, which bracket 2 allows none of. */
const TWO_GAME_CHANGERS = (() => {
  const legal = SPELLS.filter((spell) => spell !== "1 Lightning Bolt");
  const changers = ["1 Rhystic Study", "1 Cyclonic Rift"];
  const forests = DECK_CARDS_BESIDE_COMMANDER - legal.length - changers.length;
  return ["Commander", "1 Chulane, Teller of Tales", "", "Deck", ...legal, ...changers, `${forests} Forest`].join("\n");
})();

/** Elements of the round that reach past the window's sides, leaving out what scrolls or clips inside its own box. */
const sticksOut = (page: Page) =>
  page.evaluate((slack) => {
    const clipped = (el: Element) => {
      for (let at = el.parentElement; at && at !== document.body; at = at.parentElement) {
        if (getComputedStyle(at).overflowX !== "visible") return true;
      }
      return false;
    };
    const round = document.querySelector('[aria-label="Recommendations"]')!;
    return [...round.querySelectorAll("*")]
      .filter((el) => {
        const box = el.getBoundingClientRect();
        if (box.width <= 1 || box.height <= 1) return false;
        return (box.right > window.innerWidth + slack || box.left < -slack) && !clipped(el);
      })
      .map((el) => `${el.tagName} ${el.getAttribute("class")}: ${(el.textContent ?? "").slice(0, 40)}`);
  }, LAYOUT_SLACK_PX);

/** A compared pair's two answers: Swap cards, and Keep or Skip. */
const answers = (pair: Locator) => [
  pair.getByRole("button", { name: SWAP_CARDS }),
  pair.getByRole("button", { name: /^(Keep|Skip swapping) / }),
];
const sentencesOf = (pair: Locator) => pair.getByRole("list", { name: "What changes" }).getByRole("listitem");
const bottomOf = async (part: Locator) => {
  const box = (await part.boundingBox())!;
  return box.y + box.height;
};

/** Every sentence and the heading that opens the rest (below lg) end above both answers, at the top of the page and scrolled to its end. */
async function expectReadBeforeAnswering(page: Page, pair: Locator) {
  await expect(sentencesOf(pair).first()).toBeVisible();
  const why = pair.getByRole("button", { name: "What changes" });
  for (const scrollTo of [0, Number.MAX_SAFE_INTEGER]) {
    await page.evaluate((y) => window.scrollTo(0, y), scrollTo);
    const parts = [...(await sentencesOf(pair).all()), ...((await why.isVisible()) ? [why] : [])];
    const top = Math.min(...(await Promise.all(answers(pair).map(async (answer) => (await answer.boundingBox())!.y))));
    for (const part of parts) expect(await bottomOf(part)).toBeLessThanOrEqual(top + LAYOUT_SLACK_PX);
  }
  await page.evaluate(() => window.scrollTo(0, 0));
}

/** Both answers are in the window as the page opens, above the docked bar where there is one. */
async function expectAnswersOnScreen(page: Page, pair: Locator) {
  await page.evaluate(() => window.scrollTo(0, 0));
  const bar = page.getByRole("button", { name: /^Deck impact/ });
  const floor = (await bar.isVisible()) ? (await bar.boundingBox())!.y : page.viewportSize()!.height;
  for (const answer of answers(pair)) expect(await bottomOf(answer)).toBeLessThanOrEqual(floor + LAYOUT_SLACK_PX);
}

/** Each sentence, the heading that opens the rest and both answers can be scrolled clear of the deck bar and the docked bar. */
async function expectCanBeBroughtClear(page: Page, pair: Locator) {
  const why = pair.getByRole("button", { name: "What changes" });
  const parts = [...(await sentencesOf(pair).all()), ...((await why.isVisible()) ? [why] : []), ...answers(pair)];
  for (const part of parts) {
    await part.evaluate((el) => el.scrollIntoView({ block: "center" }));
    const deckBar = page.locator("[data-deck-bar]");
    const docked = page.getByRole("button", { name: /^Deck impact/ });
    expect((await part.boundingBox())!.y).toBeGreaterThanOrEqual((await bottomOf(deckBar)) - LAYOUT_SLACK_PX);
    expect(await bottomOf(part)).toBeLessThanOrEqual((await docked.boundingBox())!.y + LAYOUT_SLACK_PX);
  }
  await page.evaluate(() => window.scrollTo(0, 0));
}

/** The docked bar's line is all there: none of it cut off, and all of it in the window. */
async function expectDockLineWhole(page: Page, words: RegExp) {
  const line = page.locator('[data-tour="swap.impact"] span[aria-hidden].wrap-break-word');
  await expect(line).toHaveText(words);
  const fit = await line.evaluate((el) => ({ past: el.scrollWidth - el.clientWidth, overflow: getComputedStyle(el).textOverflow }));
  expect(fit.past).toBeLessThanOrEqual(0);
  expect(fit.overflow).not.toBe("ellipsis");
  const box = (await line.boundingBox())!;
  const window_ = page.viewportSize()!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(window_.width + LAYOUT_SLACK_PX);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(window_.height + LAYOUT_SLACK_PX);
}

/** The page reserves the docked bar's height, whatever it is: scrolled to its end, its last link is above the bar. */
async function expectPageEndClear(page: Page) {
  const dock = page.locator("[data-deck-stats-dock]");
  const height = (await dock.boundingBox())!.height;
  await expect.poll(() => page.evaluate(() => parseFloat(getComputedStyle(document.body).paddingBottom))).toBeCloseTo(height, 0);
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  const last = page.getByRole("contentinfo").getByRole("link").last();
  expect(await bottomOf(last)).toBeLessThanOrEqual((await dock.boundingBox())!.y + LAYOUT_SLACK_PX);
  await page.evaluate(() => window.scrollTo(0, 0));
}

/**
 * Sets the text size and waits for the page to take it. Reduced motion cuts every transition to an instant rather than to
 * none, so a new root size reaches the elements inside each other a frame at a time, and a measure taken meanwhile mixes
 * two layouts. Settled is a few frames in a row with no transition left and the page's height the same.
 */
const setLargeText = (page: Page) =>
  page.evaluate(
    async ([size, frames]) => {
      const root = document.documentElement;
      root.style.fontSize = size;
      let height = -1;
      for (let still = 0; still < frames; still++) {
        await new Promise(requestAnimationFrame);
        if (root.scrollHeight !== height || document.getAnimations().some((a) => a instanceof CSSTransition)) still = -1;
        height = root.scrollHeight;
      }
    },
    [LARGE_TEXT, SETTLED_FRAMES] as const,
  );

/** The deck with two Game Changers at bracket 2, with the bracket's correction open. */
async function openBracketCorrection(page: Page) {
  await page.goto("/upgrade");
  await fillDecklist(page, TWO_GAME_CHANGERS);
  await page.getByRole("combobox", { name: "Bracket" }).click();
  await page.getByRole("option", { name: /^2/ }).click();
  await page.getByRole("button", { name: "Analyze deck" }).click();
  // A deck above the bracket asked for asks first.
  await page
    .getByRole("dialog", { name: /^Deck Bracket/ })
    .getByRole("button", { name: "Proceed" })
    .click({ timeout: RECS_WAIT_MS });
  const recs = page.getByRole("region", { name: "Recommendations" });
  await toReview(page)
    .getByRole("listitem")
    .filter({ hasText: "Above bracket 2" })
    .getByRole("button", { name: "Find a trade" })
    .click({ timeout: RECS_WAIT_MS });
  await expect(recs.getByRole("region", FIX_MOVE)).toBeVisible({ timeout: RECS_WAIT_MS });
  return recs;
}

/**
 * Each side of a pair keeps to its own room, beside the other or, at very large text, above it: a long name or large
 * text wraps there rather than reach across.
 */
async function expectSidesApart(pair: Locator) {
  const out = pair.locator('[data-tour*=".out"]').locator("xpath=..");
  const into = pair.locator('[data-tour$=".in"]').locator("xpath=..");
  // What is drawn (words and pictures): scrollWidth would count the ‹ ›'s unseen 44 px tap area.
  for (const side of [out, into]) {
    const reach = await side.evaluate((column) => {
      const edges = column.getBoundingClientRect();
      const words = document.createTreeWalker(column, NodeFilter.SHOW_TEXT);
      const boxes = [...column.querySelectorAll("img, svg")].map((drawn) => drawn.getBoundingClientRect());
      while (words.nextNode()) {
        // Read out, not drawn.
        if (words.currentNode.parentElement?.closest(".sr-only")) continue;
        const range = document.createRange();
        range.selectNodeContents(words.currentNode);
        boxes.push(...range.getClientRects());
      }
      return Math.max(0, ...boxes.filter((box) => box.width > 1).map((box) => Math.max(box.right - edges.right, edges.left - box.left)));
    });
    expect(reach).toBeLessThanOrEqual(LAYOUT_SLACK_PX);
  }
  const [first, second] = [(await out.boundingBox())!, (await into.boundingBox())!];
  const beside = first.x + first.width <= second.x + LAYOUT_SLACK_PX;
  expect(beside || first.y + first.height <= second.y + LAYOUT_SLACK_PX).toBe(true);
}

test("a correction shows Swap's labels and Deck impact, with the problem first and why", async ({ page }) => {
  await page.setViewportSize(DESKTOP);
  const recs = await reviewAt100(page);
  await openCorrection(page, "Find a replacement");
  const move = recs.getByRole("region", FIX_MOVE);
  await expect(move.getByText("In your deck", { exact: true })).toBeVisible();
  await expect(move.getByText("Suggested", { exact: true })).toBeVisible();
  await expect(move.getByRole("button", { name: SKIP_PAIR })).toHaveText("Skip");
  await expect(move.getByRole("button", { name: swapOut("Lightning Bolt") })).toHaveText("Swap cards");
  await expect(move.getByRole("list", { name: "What this changes" })).toHaveCount(0);

  await expect(recs.getByRole("heading", { level: 2, name: "1 card not legal here" })).toBeVisible();
  await expect(recs.getByText("Lightning Bolt is outside your commander's colors.")).toBeVisible();

  const impact = recs.getByRole("region", { name: "Deck impact" });
  const first = impact.locator("tbody tr").first();
  await expect(first).toContainText("Cards not legal here");
  await expect(first).toContainText("Fixes it");
  await expect(first.locator("td")).toHaveText(["1", "0"]);
  await expect(impact.getByText(/^\d+ other areas? to review$/)).toBeVisible();
  // The mocks have no play data for a correction's cards, so none is claimed.
  await expect(impact.getByRole("heading", { name: "Popularity" })).toHaveCount(0);
  await impact.getByRole("button", { name: "View all deck stats" }).click();
  await expect(page.getByRole("dialog", { name: "Deck stats" })).toBeVisible();
});

test("a bracket correction names why the card is over, and one limit mended is not called a fix", async ({ page }) => {
  await page.setViewportSize(DESKTOP);
  const recs = await openBracketCorrection(page);
  await expect(recs.getByRole("heading", { level: 2, name: "Above bracket 2" })).toBeVisible();
  await expect(recs.getByText(/^(Rhystic Study|Cyclonic Rift) is a Game Changer\.$/)).toBeVisible();
  await expect(recs.getByText("Game Changers 2 of 0", { exact: true })).toBeVisible();

  const impact = recs.getByRole("region", { name: "Deck impact" });
  const first = impact.locator("tbody tr").first();
  await expect(first).toContainText("Bracket 2");
  await expect(first).toContainText("Closer to bracket 2");
  await expect(impact.getByRole("row", { name: /^Game Changers/ }).locator("td")).toHaveText(["2", "1"]);
  await expect(impact.getByText("Fixes it")).toHaveCount(0);
});

test(`nothing a pair changes is under its answers at 1280×720, 768×1024 or 1280×900, on Swap and a correction`, async ({ page }) => {
  await page.setViewportSize(DESKTOP);
  const recs = await reviewAt100(page);
  const check = async (pair: Locator) => {
    for (const { viewport, answersFit } of PAIR_WINDOWS) {
      await page.setViewportSize(viewport);
      await expectReadBeforeAnswering(page, pair);
      if (answersFit) await expectAnswersOnScreen(page, pair);
      // Where the answers take a scroll, the sentences don't.
      else for (const sentence of await sentencesOf(pair).all()) expect(await bottomOf(sentence)).toBeLessThanOrEqual(viewport.height);
    }
    await page.setViewportSize(DESKTOP);
  };

  await openCorrection(page, "Find a replacement");
  await check(recs.getByRole("region", FIX_MOVE));
  await openSwap(page);
  const parts = swapParts(recs);
  await expect(parts.swap).toBeVisible({ timeout: RECS_WAIT_MS });
  await check(parts.rater);
});

test("at 1280×900 a correction shares its controls' row, and What changes shows everything above the answers", async ({ page }) => {
  await page.setViewportSize(DESKTOP);
  const recs = await reviewAt100(page);
  await openCorrection(page, "Find a replacement");
  // The heading shares the controls' row, which keeps the height.
  const [heading, startOver] = [
    (await recs.getByRole("heading", { level: 2, name: "1 card not legal here" }).boundingBox())!,
    (await recs.getByRole("button", { name: "Start over" }).boundingBox())!,
  ];
  expect(startOver.x).toBeGreaterThanOrEqual(heading.x + heading.width - LAYOUT_SLACK_PX);
  expect(startOver.y).toBeLessThan(heading.y + heading.height);

  await openSwap(page);
  const parts = swapParts(recs);
  await expect(parts.swap).toBeVisible({ timeout: RECS_WAIT_MS });
  // Nothing to open: why the card is suggested is in the box with the sentences, over the answers.
  await expect(parts.rater.getByRole("button", { name: "What changes" })).toHaveCount(0);
  const last = parts.rater.getByRole("list", { name: "Why it's suggested" }).locator("li:visible").last();
  await expect(last).toBeVisible();
  expect(await bottomOf(last)).toBeLessThanOrEqual((await parts.swap.boundingBox())!.y + LAYOUT_SLACK_PX);
});

test("long card names wrap in their columns, over nothing and past no side", async ({ page }) => {
  const rewritten = await rewriteMocks(page, [[LENGTHENED_NAMES, (_, open, name, close) => `${open}${name}${LONG_NAME_TAIL}${close}`]]);
  await page.setViewportSize(DESKTOP);
  const deck = SPELLS.reduce(
    (text, spell) => text.replace(spell, spell.replace(/^1 (.+ .+)$/, `1 $1${LONG_NAME_TAIL}`)),
    deckWith(FORESTS_TO_100),
  );
  const recs = await analyze(page, deck);
  rewritten();
  const check = async (pair: Locator) => {
    await expect(pair.getByText(LONG_NAME_TAIL).first()).toBeVisible();
    for (const { viewport } of PAIR_WINDOWS) {
      await page.setViewportSize(viewport);
      await expectReadBeforeAnswering(page, pair);
      await expectSidesApart(pair);
      expect(await sticksOut(page), `${viewport.width}×${viewport.height}`).toEqual([]);
    }
    await page.setViewportSize(DESKTOP);
  };

  await openCorrection(page, "Find a replacement");
  await check(recs.getByRole("region", FIX_MOVE));
  await openSwap(page);
  const parts = swapParts(recs);
  await expect(parts.swap).toBeVisible({ timeout: RECS_WAIT_MS });
  await check(parts.rater);
});

test("at 200% text a pair's words stay above its answers and inside the window", async ({ page }) => {
  await page.setViewportSize(DESKTOP);
  const recs = await reviewAt100(page);
  const check = async (pair: Locator) => {
    await expectReadBeforeAnswering(page, pair);
    await expectSidesApart(pair);
    expect(await sticksOut(page)).toEqual([]);
  };

  await openCorrection(page, "Find a replacement");
  await setLargeText(page);
  await check(recs.getByRole("region", FIX_MOVE));
  await openSwap(page);
  const parts = swapParts(recs);
  await expect(parts.swap).toBeVisible({ timeout: RECS_WAIT_MS });
  await check(parts.rater);
});

for (const viewport of PHONES) {
  test(`at ${viewport.width}×${viewport.height} both answers are on screen under what they change`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const recs = await reviewAt100(page);
    const check = async (pair: Locator) => {
      await expectReadBeforeAnswering(page, pair);
      await expectAnswersOnScreen(page, pair);
    };
    await openCorrection(page, "Find a replacement");
    await check(recs.getByRole("region", FIX_MOVE));
    await openSwap(page);
    const parts = swapParts(recs);
    await expect(parts.swap).toBeVisible({ timeout: RECS_WAIT_MS });
    await check(parts.rater);
  });

  test(`at 200% text on a ${viewport.width} px phone, a Swap reads whole, its board wipe warning with it`, async ({ page }) => {
    const rewritten = await firstCardSweeps(page, "destroys all creatures.");
    await page.setViewportSize(viewport);
    const { keep, rater } = await swapAt100(page);
    rewritten();
    await expect(keep).toHaveAttribute("aria-label", "Keep Sol Ring");
    const dock = page.locator("[data-deck-stats-dock]");
    expect((await dock.boundingBox())!.height).toBe(DOCK_PX);
    await setLargeText(page);
    await expectDockLineWhole(page, /last board wipe/);
    await expectReadBeforeAnswering(page, rater);
    await expectCanBeBroughtClear(page, rater);
    await expectSidesApart(rater);
    await expectPageEndClear(page);
    expect(await sticksOut(page)).toEqual([]);
  });

  test(`at 200% text on a ${viewport.width} px phone, a correction reads whole, its bracket warning with it`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const move = (await openBracketCorrection(page)).getByRole("region", FIX_MOVE);
    await expect(sentencesOf(move).first()).toBeVisible();
    expect((await page.locator("[data-deck-stats-dock]").boundingBox())!.height).toBe(DOCK_PX);
    await setLargeText(page);
    await expectDockLineWhole(page, /(Drops under|Closer to) bracket 2/);
    await expectReadBeforeAnswering(page, move);
    await expectCanBeBroughtClear(page, move);
    await expectSidesApart(move);
    await expectPageEndClear(page);
    expect(await sticksOut(page)).toEqual([]);
  });
}

test("on Swap's list view, the Next bar covers nothing of a dealt pair", async ({ page }) => {
  await page.setViewportSize(DESKTOP);
  const { recs, rater, swap } = await swapAt100(page);
  await recs.getByRole("button", { name: "Show as a list" }).click();
  await recs.getByRole("list", { name: "Cards worth replacing" }).locator("button[aria-pressed]").first().click();
  await expect(swap).toBeVisible({ timeout: RECS_WAIT_MS });
  const next = recs.getByRole("button", { name: "Next: finish" });
  await page.evaluate(() => window.scrollTo(0, 0));
  for (const answer of answers(rater)) expect((await next.boundingBox())!.y).toBeGreaterThanOrEqual(await bottomOf(answer));
});

test("on a phone, a correction's bar says what the move does to its problem, above both buttons", async ({ page }) => {
  await page.setViewportSize(PHONE);
  const recs = await reviewAt100(page);
  await openCorrection(page, "Find a replacement");
  const move = recs.getByRole("region", FIX_MOVE);
  const bar = page.getByRole("button", { name: /^Deck impact/ });
  await expect(bar).toContainText("Fixes legality");

  await page.evaluate(() => window.scrollTo(0, 0));
  const box = async (part: Locator) => (await part.boundingBox())!;
  const barTop = (await box(bar)).y;
  const buttons = [await box(move.getByRole("button", { name: SKIP_PAIR })), await box(move.getByRole("button", { name: SWAP_CARDS }))];
  for (const button of buttons) expect(button.y + button.height).toBeLessThanOrEqual(barTop + LAYOUT_SLACK_PX);
  const buttonsTop = Math.min(...buttons.map((b) => b.y));
  const sentence = move.getByRole("list", { name: "What changes" }).getByRole("listitem").first();
  for (const part of [move.locator('[data-tour^="fix.out"]'), move.locator('[data-tour="fix.in"]'), sentence]) {
    const at = await box(part);
    expect(at.y + at.height).toBeLessThanOrEqual(buttonsTop + LAYOUT_SLACK_PX);
  }

  await bar.click();
  const sheet = page.getByRole("dialog", { name: "Deck impact" });
  await expect(sheet.locator("tbody tr").first()).toContainText("Cards not legal here");
  await sheet.getByRole("button", { name: "View all deck stats" }).click();
  await expect(page.getByRole("dialog", { name: "Deck stats" })).toBeVisible();
});

test("Explore swaps goes to Swap, Finish deck to Finish, and a reload on Review resumes on the overview", async ({ page }) => {
  const recs = await reviewAt100(page);
  // One of each at every width: the bar's on a phone, the side sheet's from lg.
  for (const viewport of [PHONE, DESKTOP]) {
    await page.setViewportSize(viewport);
    await expect(exploreSwaps(recs)).toHaveCount(1);
    await expect(finishDeck(recs)).toHaveCount(1);
    await exploreSwaps(recs).click();
    await expect(currentStep(recs)).toHaveText("Swap");
    await steps(recs).getByRole("button", { name: "Review" }).click();
    await expect(reviewHeadline(page)).toBeVisible();
  }
  await page.setViewportSize(PHONE);
  await finishDeck(recs).click();
  await expect(currentStep(recs)).toHaveText("Finish");
  await expect(recs.getByRole("heading", { name: "Deck Complete!" })).toBeVisible({ timeout: RECS_WAIT_MS });

  // Left in a correction, the round comes back to Review's overview, not to a pair.
  await steps(recs).getByRole("button", { name: "Review" }).click();
  await openCorrection(page);
  await page.reload();
  await expect(reviewHeadline(page)).toBeVisible({ timeout: RECS_WAIT_MS });
  await expect(currentStep(recs)).toHaveText("Review");
  await expect(recs.getByRole("region", FIX_MOVE)).toHaveCount(0);
});

test("from lg both ways on are in the window without scrolling, and the controls share the verdict's row", async ({ page }) => {
  const recs = await reviewAt100(page);
  const startOver = recs.getByRole("button", { name: "Start over" });
  const verdict = recs.locator('[data-tour="review.verdict"]');
  for (const viewport of [DESKTOP, SHORT_DESKTOP]) {
    await page.setViewportSize(viewport);
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect(exploreSwaps(recs)).toBeInViewport({ ratio: 1 });
    await expect(finishDeck(recs)).toBeInViewport({ ratio: 1 });
    await expect(startOver).toHaveCount(1);
    const [words, control] = [(await verdict.boundingBox())!, (await startOver.boundingBox())!];
    expect(control.x).toBeGreaterThanOrEqual(words.x + words.width - LAYOUT_SLACK_PX);
    expect(control.y).toBeLessThan(words.y + words.height);
  }
  // Below lg the controls keep a row of their own above the verdict.
  await page.setViewportSize(PHONE);
  await expect(startOver).toHaveCount(1);
  const [words, control] = [(await verdict.boundingBox())!, (await startOver.boundingBox())!];
  expect(control.y + control.height).toBeLessThanOrEqual(words.y + LAYOUT_SLACK_PX);
});

test("under Mana sources a short color keeps its row, and one on target is named in full and opens its cards", async ({ page }) => {
  const recs = await reviewAt100(page);
  await expect(recs.getByRole("list", { name: "Mana sources", exact: true }).getByRole("listitem")).toHaveCount(2);
  const green = recs.getByRole("button", { name: /^Green: \d+ sources, need \d+, on target$/ });
  await expect(green).toBeVisible();
  expect((await green.boundingBox())!.height).toBeGreaterThanOrEqual(TOUCH_TARGET_PX);
  await expect(green).toHaveAttribute("aria-expanded", "false");
  await green.click();
  await expect(green).toHaveAttribute("aria-expanded", "true");
  await expect(recs.getByRole("list", { name: "Green: cards in your deck" })).toBeVisible();
});

test("on a phone, Swap's bar still shows Deck impact for a deck with no stat targets", async ({ page }) => {
  await page.setViewportSize(PHONE);
  const rewritten = await rewriteMocks(page, [[/statTargets:\s*(?=[\w$.]+\.length\s*>\s*0\s*\?)/g, () => "statTargets:null&&"]]);
  const recs = await analyze(page, deckWith(FORESTS_TO_100));
  rewritten();
  await openSwap(page);
  await expect(swapParts(recs).swap).toBeVisible({ timeout: RECS_WAIT_MS });
  const bar = page.getByRole("button", { name: /^Deck impact/ });
  await expect(bar).toContainText("No deck stats to compare");
  await expect(page.getByRole("button", { name: /^Deck stats/ })).toHaveCount(0);
  await bar.click();
  const sheet = page.getByRole("dialog", { name: "Deck impact" });
  await expect(sheet.locator("dt", { hasText: "Price difference" })).toBeVisible();
  await expect(sheet.getByRole("button", { name: "View all deck stats" })).toHaveCount(0);
});

test("one Save sits beside the tabs on every step", async ({ page }) => {
  const recs = await analyze(page, deckWith(0));
  const save = recs.getByRole("button", { name: "Save", exact: true });
  await expect(recs.getByRole("region", { name: "Cards to add" })).toBeVisible({ timeout: RECS_WAIT_MS });
  await expect(save).toHaveCount(1);
  await openReview(page);
  await expect(save).toHaveCount(1);
  await openSwap(page);
  await expect(currentStep(recs)).toHaveText("Swap");
  await expect(save).toHaveCount(1);
  await steps(recs).getByRole("button", { name: "Finish" }).click();
  await expect(currentStep(recs)).toHaveText("Finish");
  await expect(save).toHaveCount(1);
});

test("on Swap, another option changes Deck impact and not the deck; Swap cards does what it said", async ({ page }) => {
  await page.setViewportSize(DESKTOP);
  const { recs, rater, swap, nextOption, nextCard, impact, progress } = await swapAt100(page);
  await expect(progress(0, 0)).toBeVisible();
  await expect(undoButton(recs)).toBeDisabled();
  await expect(impact.getByRole("heading", { name: "Deck impact" })).toBeVisible();
  await expect(impact.getByRole("table")).toBeVisible();

  // Another option: Deck impact follows it, and nothing is decided.
  const firstPair = await swap.getAttribute("aria-label");
  const firstImpact = await impact.innerText();
  await expect(nextOption).toHaveAttribute("aria-disabled", "false");
  await nextOption.click();
  await expect(swap).not.toHaveAttribute("aria-label", firstPair!);
  await expect.poll(() => impact.innerText()).not.toBe(firstImpact);
  await expect(progress(0, 0)).toBeVisible();
  await expect(undoButton(recs)).toBeDisabled();

  // Find a pair that moves a stat, so there is something to hold the result to.
  let said = await readImpact(impact);
  for (let i = 0; i < MAX_STEPS && !said.rows.some((r) => r.label !== "Mana value"); i++) {
    const pair = (await swap.getAttribute("aria-label"))!;
    if ((await nextOption.getAttribute("aria-disabled")) === "false") await nextOption.click();
    else await nextCard.click();
    await expect(rater.getByRole("button", { name: pair, exact: true })).toHaveCount(0);
    await expect(swap).toBeVisible();
    said = await readImpact(impact);
  }
  const stats = said.rows.filter((r) => r.label !== "Mana value");
  expect(stats.length).toBeGreaterThan(0);

  // What the deck's stats read before, then after the swap.
  await steps(recs).getByRole("button", { name: "Review" }).click();
  const before = await readReview(recs);
  for (const row of stats) expect(before.lines[row.label], `${row.label} now`).toBe(row.now);
  await openSwap(page);
  await expect(swap).toBeVisible();
  // Coming back deals the card's first option again: browse to the pair that was read, if it isn't the one up.
  for (let i = 0; i < MAX_STEPS; i++) {
    const now = await readImpact(impact);
    if (JSON.stringify(now) === JSON.stringify(said)) break;
    const pair = (await swap.getAttribute("aria-label"))!;
    if ((await nextOption.getAttribute("aria-disabled")) === "false") await nextOption.click();
    else await nextCard.click();
    await expect(rater.getByRole("button", { name: pair, exact: true })).toHaveCount(0);
  }
  expect(await readImpact(impact)).toEqual(said);
  const chosen = (await swap.getAttribute("aria-label"))!;
  await swap.click();
  await expect(progress(1, 1)).toBeVisible();

  await steps(recs).getByRole("button", { name: "Review" }).click();
  const after = await readReview(recs);
  for (const row of stats) expect(after.lines[row.label], `${row.label} after the swap`).toBe(row.after);
  // Every other line holds, and the score reads as said.
  const moved = new Set(stats.map((r) => r.label));
  for (const [label, value] of Object.entries(before.lines)) if (!moved.has(label)) expect(after.lines[label], label).toBe(value);
  expect(after.checks).toBe(said.checks ?? before.checks);

  // Undo puts the card back, lowers "reviewed" and restores the stats.
  await openSwap(page);
  await undoButton(recs).click();
  await expect(progress(0, 0)).toBeVisible();
  await expect(undoButton(recs)).toBeDisabled();
  await steps(recs).getByRole("button", { name: "Review" }).click();
  expect((await readReview(recs)).lines).toEqual(before.lines);
  expect(chosen).toMatch(SWAP_CARDS);
});

test("Keep counts as reviewed, Undo lowers it, and keeping every card ends on Finish", async ({ page }) => {
  const { recs, keep, progress } = await swapAt100(page);
  const first = (await keep.getAttribute("aria-label"))!;
  await keep.click();
  await expect(progress(1, 0)).toBeVisible();
  // The rule under the heading fills with it.
  const bar = recs.getByRole("progressbar", { name: "Swap progress" });
  await expect(bar).toHaveAttribute("aria-valuetext", /^1 of \d+ cards reviewed$/);
  await undoButton(recs).click();
  await expect(progress(0, 0)).toBeVisible();
  await expect(bar).toHaveAttribute("aria-valuetext", /^0 of \d+ cards reviewed$/);
  await expect(recs.getByRole("button", { name: first, exact: true })).toBeVisible();

  const finished = recs.getByRole("heading", { name: "Deck Complete!" });
  for (let i = 0; i < MAX_STEPS && !(await finished.isVisible()); i++) {
    const card = (await keep.getAttribute("aria-label").catch(() => null)) ?? "";
    await expect(async () => {
      if (await finished.isVisible()) return;
      await keep.click({ timeout: 1_000 });
      await expect(recs.getByRole("button", { name: card, exact: true })).toHaveCount(0, { timeout: 1_000 });
    }).toPass();
  }
  await expect(finished).toBeVisible();
});

/**
 * The mock catalog tags no card as a sweeper and gives none a rule of its own, so the first card Swap deals is given the
 * tag here, and every card's mock text starts with `rules` (only a tagged card's is read for its kind).
 */
const firstCardSweeps = (page: Page, rules: string) =>
  rewriteMocks(page, [
    // Quoted either way: a build writes the map's keys one way, a dev server another.
    [
      /((?:\\?["'])Sol Ring(?:\\?["']):\s*\[)/,
      (_, before) => `${before}{id:'3fb7e4fd-5304-4120-b7c4-8a89f70ad3f0',slug:'sweeper',label:'Board wipe'},`,
    ],
    [/does what its type line says/g, (match) => `${rules} It ${match}`],
  ]);

test("a swap that takes the last board wipe says so, on the side sheet and the phone's bar", async ({ page }) => {
  const rewritten = await firstCardSweeps(page, "destroys all creatures.");
  await page.setViewportSize(DESKTOP);
  const { recs, keep, impact } = await swapAt100(page);
  rewritten();
  await expect(keep).toHaveAttribute("aria-label", "Keep Sol Ring");
  await expect(impact.getByText(LAST_WIPE)).toBeVisible();
  await expect(impact.getByRole("row", { name: /^Board wipes/ })).toBeVisible();

  await page.setViewportSize(PHONE);
  const bar = page.getByRole("button", { name: /^Deck impact/ });
  await expect(bar).toBeVisible();
  await bar.click();
  const sheet = page.getByRole("dialog", { name: "Deck impact" });
  await expect(sheet.getByText(LAST_WIPE)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  await expect(recs.getByRole("region", { name: "Swipe through cards to replace" })).toBeVisible();
});

test("a sweeper that only deals damage is not called a board wipe", async ({ page }) => {
  const rewritten = await firstCardSweeps(page, "deals 1 damage to each creature.");
  await page.setViewportSize(DESKTOP);
  const { keep, impact } = await swapAt100(page);
  rewritten();
  await expect(keep).toHaveAttribute("aria-label", "Keep Sol Ring");
  await expect(impact.getByText(LAST_DAMAGE_SWEEPER)).toBeVisible();
  await expect(impact.getByRole("row", { name: /^Damage-based sweepers/ })).toBeVisible();
  await expect(impact.getByText(/board wipe/i)).toHaveCount(0);
});

test("Deck impact says when a price is unknown, names popularity's decks, and no ownership without a collection", async ({ page }) => {
  await page.setViewportSize(DESKTOP);
  const { swap, nextOption, impact } = await swapAt100(page);
  await expect(impact.getByText(/^In [\d,]+ of 1,204 Chulane decks$/).first()).toBeVisible();
  await expect(impact.getByText("You own it")).toHaveCount(0);
  // Mind Stone has no price in the mocks.
  for (let i = 0; i < MAX_STEPS; i++) {
    const pair = (await swap.getAttribute("aria-label"))!;
    if (pair.startsWith("Swap cards: Mind Stone in")) break;
    await expect(nextOption, "Mind Stone is among the first card's options").toHaveAttribute("aria-disabled", "false");
    await nextOption.click();
    await expect(swap).not.toHaveAttribute("aria-label", pair);
  }
  await expect(swap).toHaveAttribute("aria-label", /^Swap cards: Mind Stone in/);
  await expect(impact.locator("dt", { hasText: "Price difference" }).locator("+ dd")).toHaveText("Price unknown");
  await expect(impact.locator("dt", { hasText: "To buy Mind Stone" }).locator("+ dd")).toHaveText("Price unknown");
});

test("with a collection, Deck impact says which suggested card is owned", async ({ page }) => {
  await page.goto("/collection/import");
  await page.getByLabel("Collection import", { exact: true }).fill("1 Sol Ring\n1 Talisman of Unity");
  await page.getByRole("button", { name: "Import collection", exact: true }).click();
  await expect(page.getByRole("region", { name: "Saved collection" })).toBeVisible({ timeout: RECS_WAIT_MS });
  await page.setViewportSize(DESKTOP);
  const { swap, nextOption, impact } = await swapAt100(page);
  for (let i = 0; i < MAX_STEPS; i++) {
    const pair = (await swap.getAttribute("aria-label"))!;
    if (pair.startsWith("Swap cards: Talisman of Unity in")) break;
    await expect(nextOption, "the owned card is among the first card's options").toHaveAttribute("aria-disabled", "false");
    await nextOption.click();
    await expect(swap).not.toHaveAttribute("aria-label", pair);
  }
  await expect(impact.locator("dt", { hasText: "To buy Talisman of Unity" }).locator("+ dd")).toHaveText("You own it");
});

test("Review's budget line reads the limit, or says there is none", async ({ page }) => {
  const recs = await reviewAt100(page);
  await page.setViewportSize(DESKTOP);
  await expect(recs.getByText(/^Budget \$[\d,.]+ to buy · no limit$/)).toBeVisible();

  await page.getByRole("button", { name: /^Budget:/ }).click();
  const dialog = page.getByRole("dialog", { name: "Budget" });
  await dialog.getByRole("textbox", { name: "Max to spend" }).fill("50");
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(recs.getByText(/^Budget \$[\d,.]+ of \$50\.00 to buy$/)).toBeVisible();
});

test("Review and Swap never claim more than the data: no cheaper, too much, too many or ready to play", async ({ page }) => {
  await page.setViewportSize(DESKTOP);
  const recs = await reviewAt100(page);
  const claims = async (where: string) => expect(await recs.textContent(), where).not.toMatch(UNSUPPORTED_WORDS);
  // Every part and row opened, so their words are on the page. The parts first: they hold rows of their own.
  const parts = recs.locator(':is(h3, h4) > button[aria-expanded="false"]:not([aria-haspopup])');
  for (const closed of [parts, recs.locator('li > button[aria-expanded="false"]:not([aria-label])')]) {
    await expect(closed.first()).toBeVisible();
    for (let i = 0; i < MAX_STEPS && (await closed.count()) > 0; i++) await closed.first().click();
    await expect(closed).toHaveCount(0);
  }
  // The colours on target open one at a time, so each is read as it opens.
  for (const colour of await recs.getByRole("list", { name: "Mana sources on target" }).getByRole("button").all()) {
    await colour.click();
    await claims("a colour on target");
  }
  await claims("Review's overview");
  await openCorrection(page);
  await claims("a correction");
  await openSwap(page);
  const { swap, rater } = swapParts(recs);
  await expect(swap).toBeVisible({ timeout: RECS_WAIT_MS });
  await expect(rater.getByRole("list", { name: "Why it's suggested" })).toBeVisible();
  await claims("Swap");
});

test("by keyboard: Find, Back to review and the headline after it, and What changes", async ({ page }) => {
  const recs = await reviewAt100(page);
  await optionalToggle(page).focus();
  await page.keyboard.press("Enter");
  await expect(optionalToggle(page)).toHaveAttribute("aria-expanded", "true");
  const find = toReview(page).getByRole("button", { name: "Find creatures" });
  await expect(find).toBeEnabled({ timeout: RECS_WAIT_MS });
  await find.focus();
  await page.keyboard.press("Enter");
  const back = recs.getByRole("button", { name: "Back to review" });
  await expect(back).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(reviewHeadline(page)).toBeFocused();

  await openSwap(page);
  const why = recs.getByRole("button", { name: "What changes" });
  await expect(why).toBeVisible({ timeout: RECS_WAIT_MS });
  await why.focus();
  await expect(why).toHaveAttribute("aria-expanded", "false");
  await page.keyboard.press("Enter");
  await expect(why).toHaveAttribute("aria-expanded", "true");
  await expect(
    recs
      .getByText(/Chulane decks$/)
      .locator("visible=true")
      .first(),
  ).toBeVisible();
  await page.keyboard.press("Space");
  await expect(why).toHaveAttribute("aria-expanded", "false");
});

for (const viewport of [PHONE, TABLET, DESKTOP]) {
  test(`nothing runs off the side at ${viewport.width} px on Review, a correction or Swap`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const recs = await reviewAt100(page);
    await expect(
      toReview(page)
        .getByRole("button", { name: /^Find / })
        .first(),
    ).toBeEnabled({ timeout: RECS_WAIT_MS });
    await openOptional(page);
    expect(await sticksOut(page), "Review").toEqual([]);
    await openCorrection(page);
    expect(await sticksOut(page), "a correction").toEqual([]);
    await openSwap(page);
    await expect(swapParts(recs).swap).toBeVisible({ timeout: RECS_WAIT_MS });
    expect(await sticksOut(page), "Swap").toEqual([]);
  });
}

test("at 390×844 both cards, the first sentence and both buttons sit above the docked bar", async ({ page }) => {
  await page.setViewportSize(PHONE);
  const { rater, swap, keep } = await swapAt100(page);
  const sentence = rater.getByRole("list", { name: "What changes" }).getByRole("listitem").first();
  await expect(sentence).toBeVisible();
  // As the page stands at its top: nothing scrolled out of the way first.
  await page.evaluate(() => window.scrollTo(0, 0));
  const bar = (await page.getByRole("button", { name: /^Deck impact/ }).boundingBox())!;
  const box = async (part: Locator) => (await part.boundingBox())!;
  const buttons = [await box(keep), await box(swap)];
  for (const button of buttons) expect(button.y + button.height).toBeLessThanOrEqual(bar.y + LAYOUT_SLACK_PX);
  const buttonsTop = Math.min(...buttons.map((b) => b.y));
  for (const part of [rater.locator('[data-tour="swap.out"]'), rater.locator('[data-tour="swap.in"]'), sentence]) {
    const at = await box(part);
    expect(at.y).toBeGreaterThanOrEqual(0);
    expect(at.y + at.height).toBeLessThanOrEqual(buttonsTop + LAYOUT_SLACK_PX);
  }
});

test("under a phone's round only wood shows above the docked bar: no help sheet, and the site footer starts behind it", async ({
  page,
}) => {
  await page.setViewportSize(PHONE);
  await page.goto("/upgrade");
  const about = page.locator("#tool-about");
  await expect(about).toBeVisible();
  await swapAt100(page);
  // The form stays in the document, hidden, while the round is a page of its own.
  await expect(about).toBeHidden();
  // Scrolled until the header is gone and the deck bar meets the top of the window, as a player holds it.
  const footer = page.getByRole("contentinfo");
  await page.evaluate(() => window.scrollTo(0, document.querySelector("[data-under-shroud]")!.getBoundingClientRect().top));
  const dock = (await page.locator("[data-deck-stats-dock]").boundingBox())!;
  expect((await footer.boundingBox())!.y).toBeGreaterThanOrEqual(dock.y - LAYOUT_SLACK_PX);
  await expectPageEndClear(page);
  // The page left stays in the document, hidden: its round no longer sets the next page's height.
  await footer.getByRole("link", { name: "Privacy policy" }).click();
  await expect(page).toHaveURL(/\/privacy$/);
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.body).getPropertyValue("--page-body-min-height"))).toBe("");
});

/** Swap's suggested card dealt where the mouse already rests: nothing has pointed at it. */
async function dealUnderRestingMouse(page: Page) {
  await page.setViewportSize(DESKTOP);
  const { recs, rater, swap } = await swapAt100(page);
  const card = rater.locator('[data-tour="swap.in"]');
  const enlarged = page.getByRole("dialog", { name: /, enlarged$/ });
  await page.evaluate(() => window.scrollTo(0, 0));
  const box = (await card.boundingBox())!;
  const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };

  // Away to Review and back by keyboard, the mouse left at rest where the suggested card is dealt.
  await steps(recs).getByRole("button", { name: "Review" }).press("Enter");
  await expect(reviewHeadline(page)).toBeVisible();
  await page.mouse.move(point.x, point.y);
  // The browser does say the pointer is over the new card, though nothing moved.
  await page.evaluate(() => {
    document.addEventListener("pointerover", (e) => {
      if ((e.target as Element).closest('[data-tour="swap.in"]')) document.documentElement.dataset.pointerOverCard = "";
    });
  });
  await steps(recs).getByRole("button", { name: "Swap" }).press("Enter");
  await expect(swap).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect(page.locator("html")).toHaveAttribute("data-pointer-over-card", "");
  return { point, enlarged };
}

test("a card dealt under a resting mouse stays shut, and pointing at it again enlarges it", async ({ page }) => {
  const { point, enlarged } = await dealUnderRestingMouse(page);
  await page.waitForTimeout(HOVER_SETTLE_MS);
  await expect(enlarged).toHaveCount(0);

  // Off the card and back on: an ordinary hover, so the check above was of a card that can open.
  await page.mouse.move(0, point.y, { steps: 5 });
  await page.mouse.move(point.x, point.y, { steps: 5 });
  await expect(enlarged).toBeVisible();
});

test("a card dealt under a resting mouse enlarges on the first move over it", async ({ page }) => {
  // The browser raises no enter event for a card that arrives under the mouse, so the move alone has to be enough.
  const { point, enlarged } = await dealUnderRestingMouse(page);
  await page.mouse.move(point.x + 10, point.y + 10, { steps: 5 });
  await expect(enlarged).toBeVisible();
});

test("without card images, and with a double-faced card, the cards are still named", async ({ page }) => {
  await page.route("https://cards.scryfall.io/**", (route) => route.abort());
  const deck = ["Commander", "1 Chulane, Teller of Tales", "", "Deck", ...SPELLS, "1 Sea Gate Restoration", "91 Forest"].join("\n");
  const recs = await analyze(page, deck);
  await expect(reviewHeadline(page)).toBeVisible({ timeout: RECS_WAIT_MS });
  await openSwap(page);
  const { rater, keep, nextCard } = swapParts(recs);
  await expect(keep).toBeVisible({ timeout: RECS_WAIT_MS });
  // The front face's name, never the "A // B" pair.
  const doubleFaced = rater.getByRole("button", { name: "Keep Sea Gate Restoration", exact: true });
  for (let i = 0; i < MAX_STEPS && !(await doubleFaced.isVisible()); i++) {
    const card = (await keep.getAttribute("aria-label"))!;
    await expect(nextCard, "the double-faced card is among the cards to replace").toHaveAttribute("aria-disabled", "false");
    await nextCard.click();
    await expect(rater.getByRole("button", { name: card, exact: true })).toHaveCount(0);
  }
  await expect(doubleFaced).toBeVisible();
  await expect(rater.getByText("Sea Gate Restoration", { exact: true })).toBeVisible();
  await expect(rater.getByText(/\/\//)).toHaveCount(0);
});

test("the round marks the page as the deck workspace, where the site alert holds still; other pages don't", async ({ page }) => {
  const root = page.locator("html");
  await page.goto("/upgrade");
  await expect(root).not.toHaveAttribute("data-deck-workspace");
  await reviewAt100(page);
  await expect(root).toHaveAttribute("data-deck-workspace", "");
  await page.getByRole("button", { name: "Edit decklist" }).click();
  await page.goto("/collection");
  await expect(root).not.toHaveAttribute("data-deck-workspace");
});
