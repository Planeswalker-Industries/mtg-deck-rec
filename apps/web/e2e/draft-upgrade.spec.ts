import stored from "../../../packages/core/src/journey/stored-by-browsers.fixture.json" with { type: "json" };
import { BUILT_DECK_KEY, DRAFTS_KEY, JOURNEY_KEY, SAVED_DECK_KEY } from "../src/lib/deck-storage-keys";
import { expect, openSaveSheet, test, type Page } from "./fixtures";
import { mailpit, signIn } from "./mailpit";

/*
 * The first visit after drafts replaced the three values a browser kept: the pasted deck, the built one and the round, each
 * under its own key. What the code of that time wrote is put in the browser, and the deck, its settings and its round have to
 * be on the page. The values are of the mock cards, so this runs on a mock build.
 */

test.skip(Boolean(process.env.E2E_LOCAL_DATA), "the stored decks are made of the mock cards");

const { decks, builds, rounds } = stored;
/** A Deck stats line the page can name: the fixture's own is a word where a role has its tag's id. */
const CURVE_IGNORED = { curve: "ignore" };
/** Not the bracket a deck starts at, so one that was lost shows. */
const BRACKET = 4;
/** Reading a deck and its recommendations on a cold server take a while. */
const WAIT_MS = 60_000;

/** How far the values are moved so that the newest was stored now: they are only good for some days. */
const SHIFT_MS = Date.now() - Math.max(...[decks, builds, rounds].flatMap((kind) => Object.values(kind).map((value) => value.savedAt)));

interface Kept {
  deck?: { savedAt: number };
  build?: { savedAt: number };
  round?: { savedAt: number };
}

const recs = (page: Page) => page.getByRole("region", { name: "Recommendations" });
const steps = (page: Page) => recs(page).getByRole("navigation", { name: "Deck upgrade steps" });
const builtDeck = (page: Page) => page.getByRole("region", { name: "Your built deck" });
const curve = (page: Page) => recs(page).getByRole("region", { name: "Mana curve" });
const question = (page: Page) => page.getByRole("dialog", { name: /^Continue with / });

/** Opens `path` in a browser that holds these values and has not been here since. */
async function comeBack(page: Page, kept: Kept, path: string) {
  const recent = (value: { savedAt: number } | undefined) =>
    value ? JSON.stringify({ ...value, savedAt: value.savedAt + SHIFT_MS }) : null;
  // Any page of the site that doesn't read the decks.
  await page.goto("/privacy");
  await page.evaluate(
    (values) => {
      for (const [key, value] of values) if (value !== null) localStorage.setItem(key!, value!);
    },
    [
      [SAVED_DECK_KEY, recent(kept.deck)],
      [BUILT_DECK_KEY, recent(kept.build)],
      [JOURNEY_KEY, recent(kept.round)],
    ],
  );
  await page.goto(path);
}

/** The old values are gone, and the drafts in their place are these. */
async function expectTakenOver(page: Page, slots: readonly ("built" | "pasted")[]) {
  await expect
    .poll(() =>
      page.evaluate(
        ([drafts, ...old]) => ({
          old: old.filter((key) => localStorage.getItem(key!) !== null),
          slots: Object.keys(JSON.parse(localStorage.getItem(drafts!) ?? "{}"))
            .filter((key) => key !== "version")
            .sort(),
        }),
        [DRAFTS_KEY, SAVED_DECK_KEY, BUILT_DECK_KEY, JOURNEY_KEY],
      ),
    )
    .toEqual({ old: [], slots: [...slots].sort() });
}

/** The round is on the page, with any question over it waved away. */
async function expectRound(page: Page) {
  await expect(recs(page)).toBeVisible({ timeout: WAIT_MS });
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Not now" })
    .click({ timeout: 3_000 })
    .catch(() => undefined);
  await expect(steps(page)).toBeVisible();
}

const goOn = (page: Page) => question(page).getByRole("button", { name: "Yes" }).click({ timeout: WAIT_MS });

async function expectBudget(page: Page, { perCard, spend }: { perCard: string; spend: string }) {
  await page.getByRole("button", { name: /^Budget:/ }).click();
  const budget = page.getByRole("dialog", { name: "Budget" });
  await expect(budget.getByRole("textbox", { name: "Max per card" })).toHaveValue(perCard);
  await expect(budget.getByRole("textbox", { name: "Max to spend" })).toHaveValue(spend);
  await budget.getByRole("button", { name: "Close", exact: true }).click();
}

test("a pasted deck comes back with its settings and its round, and stays after another visit", async ({ page }) => {
  test.setTimeout(180_000);
  const deck = { ...decks.pasted, bracketOverride: BRACKET, statChoices: CURVE_IGNORED };
  await comeBack(page, { deck, round: { ...rounds.pasted, bracket: BRACKET } as typeof rounds.pasted }, "/upgrade");
  for (const visit of ["first", "second"]) {
    await test.step(`${visit} visit`, async () => {
      if (visit === "second") await page.goto("/upgrade");
      await goOn(page);
      await expectRound(page);
      await expectTakenOver(page, ["pasted"]);
      await expect(recs(page).getByRole("combobox", { name: "Bracket" })).toHaveText(`Bracket ${BRACKET}`);
      // On Review, with the round's one card: 17 were pasted.
      await expect(steps(page).locator('button[aria-current="step"]')).toHaveText("Review");
      await expect(recs(page).getByText("82 cards short of 100")).toBeVisible({ timeout: WAIT_MS });
      await expect(curve(page).getByText("Ignored", { exact: true })).toBeVisible();
      await expectBudget(page, { perCard: "10", spend: "100" });
    });
  }
});

test("a pasted deck keeps its name and Private", async ({ page }) => {
  await comeBack(page, { deck: decks.private }, "/upgrade");
  await expect(page.getByRole("dialog", { name: "Continue with Chulane at home?" })).toBeVisible({ timeout: WAIT_MS });
  await goOn(page);
  await expectRound(page);
  const sheet = await openSaveSheet(page);
  await expect(sheet.getByRole("textbox", { name: "Name" })).toHaveValue("Chulane at home");
  await expect(sheet.getByRole("button", { name: "Private", exact: true })).toHaveAttribute("aria-pressed", "true");
});

test("an imported deck names the site it came from", async ({ page }) => {
  await comeBack(page, { deck: decks.imported }, "/upgrade?resume=deck");
  await expectRound(page);
  await expect(page.getByRole("main").getByRole("link", { name: "Archidekt" })).toHaveAttribute("href", decks.imported.importedFrom.url);
});

test("a list with a line that matched nothing is back in the box", async ({ page }) => {
  await comeBack(page, { deck: decks.unmatched }, "/upgrade");
  await expect(question(page)).toBeVisible({ timeout: WAIT_MS });
  await page.keyboard.press("Escape");
  await expect(page.getByRole("textbox", { name: "Decklist" })).toHaveValue(decks.unmatched.text);
  await expectTakenOver(page, ["pasted"]);
});

test("a deck that is in the account isn't offered as unsaved, and its round comes back when asked for", async ({ page }) => {
  await comeBack(page, { deck: decks.saved, round: rounds.saved }, "/upgrade");
  await expectTakenOver(page, ["pasted"]);
  await expect(page.getByRole("button", { name: "Use sample deck" })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Decklist" })).toHaveValue("");
  await expect(question(page)).toHaveCount(0);

  await page.goto("/upgrade?resume=round");
  await goOn(page);
  await expectRound(page);
  await expect(recs(page).getByText("82 cards short of 100")).toBeVisible({ timeout: WAIT_MS });
});

test("a built deck comes back with its round, with or without the copy Tune deck wrote beside it", async ({ page }) => {
  test.setTimeout(240_000);
  for (const deck of [undefined, decks.taken]) {
    await test.step(deck ? "with the copy" : "without the copy", async () => {
      await page.goto("/privacy");
      await page.evaluate((key) => localStorage.removeItem(key), DRAFTS_KEY);
      await comeBack(page, { deck, build: builds.plain, round: rounds.built }, "/build?resume=build");
      await expect(builtDeck(page).getByText("42 of 99 cards")).toBeVisible({ timeout: WAIT_MS });
      await expectTakenOver(page, ["built"]);
      await builtDeck(page).getByRole("button", { name: "Tune deck" }).click();
      await expectRound(page);
      // The round has nothing left to swap, so it is on Finish with the card it put in.
      await expect(recs(page).getByRole("list", { name: "Cards put in" }).getByRole("listitem")).toHaveText([/Chulane, Teller of Tales/], {
        timeout: WAIT_MS,
      });
    });
  }
});

test("a built deck keeps its bracket, budget, name and Private", async ({ page }) => {
  test.setTimeout(180_000);
  const { request, context } = builds.private;
  const build = {
    ...builds.private,
    ...{ upgrade: builds.improved.upgrade },
    request: { ...request, bracket: BRACKET, choices: CURVE_IGNORED },
    context: { ...context, bracket: BRACKET },
  };
  await comeBack(page, { build }, "/build?resume=build");
  await expect(builtDeck(page).getByRole("combobox", { name: "Bracket" })).toHaveText(`Bracket ${BRACKET}`, { timeout: WAIT_MS });
  await builtDeck(page).getByRole("button", { name: "Save deck" }).click();
  const sheet = page.getByRole("dialog", { name: "Save deck" });
  await expect(sheet.getByRole("textbox", { name: "Name" })).toHaveValue("Quiet build");
  await expect(sheet.getByRole("button", { name: "Private", exact: true })).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Escape");

  await builtDeck(page).getByRole("button", { name: "Tune deck" }).click();
  await expectRound(page);
  await steps(page).getByRole("button", { name: "Review" }).click();
  await page
    .getByRole("dialog", { name: "Deck Under 100" })
    .getByRole("button", { name: "Continue" })
    .click({ timeout: 3_000 })
    .catch(() => undefined);
  await expect(curve(page).getByText("Ignored", { exact: true })).toBeVisible({ timeout: WAIT_MS });
  // The budget approved for Fix Now, not the one the build was asked for with.
  await expectBudget(page, { perCard: "", spend: "300" });
});

test("a deck fitted to the collection comes back on the built page", async ({ page }) => {
  await comeBack(page, { build: builds.fitted }, "/build?resume=build");
  await expect(builtDeck(page).getByText(/^Kept 2 of the list's 2 cards\./)).toBeVisible({ timeout: WAIT_MS });
  await expectTakenOver(page, ["built"]);
});

test("a built and a pasted deck both come back: Home offers the newer, and the other waits on its own page", async ({ page, request }) => {
  test.skip(!mailpit, "set E2E_MAILPIT_URL to run the signed-in homepage");
  test.setTimeout(180_000);
  await signIn(page, request, `upgrade-${Date.now()}@test.invalid`, "/");
  await comeBack(page, { deck: decks.pasted, build: builds.plain, round: rounds.pasted }, "/");
  await page.getByRole("link", { name: "Continue", exact: true }).click({ timeout: WAIT_MS });
  await expect(page).toHaveURL(/\/build\?resume=build$/);
  await expect(builtDeck(page).getByRole("heading", { name: "Lurrus of the Dream-Den" })).toBeVisible({ timeout: WAIT_MS });
  await expectTakenOver(page, ["built", "pasted"]);

  await page.goto("/upgrade");
  await expect(page.getByRole("dialog", { name: "Continue with Chulane, Teller of Tales?" })).toBeVisible({ timeout: WAIT_MS });
  await goOn(page);
  await expectRound(page);
  await expect(recs(page).getByText("82 cards short of 100")).toBeVisible({ timeout: WAIT_MS });
});
