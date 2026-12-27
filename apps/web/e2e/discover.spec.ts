import { expect, test, type Page } from "./fixtures";

/** Matching an import's cards, then reading them against every commander, on a cold server. */
const READ_WAIT_MS = 30_000;
/** A build on a cold server. */
const BUILD_WAIT_MS = 90_000;
/** An import, a read and a build in one test, each on a cold server. */
const JOURNEY_TEST_MS = 180_000;
/** Chulane and enough of his colors for him to stand out in the mocks' small catalog. */
const COLLECTION = [
  "1 Chulane, Teller of Tales",
  "1 Sol Ring",
  "1 Arcane Signet",
  "1 Cultivate",
  "1 Counterspell",
  "1 Swords to Plowshares",
].join("\n");
/** The collection setting ("Build from" on Build, "Use my collection" on Upgrade), remembered in this browser. */
const COLLECTION_MODE_KEY = "mtg-deck-rec:owned-only";

async function importCollection(page: Page, text: string) {
  await page.getByLabel("Collection import", { exact: true }).fill(text);
  await page.getByRole("button", { name: "Import collection", exact: true }).click();
  await expect(page.getByRole("status").getByText("Imported your collection")).toBeVisible({ timeout: READ_WAIT_MS });
}

/** The steps the page reports from here on, as "step" or "step+discover". */
function stepsOf(page: Page): string[] {
  const steps: string[] = [];
  page.on("request", (request) => {
    if (!request.url().endsWith("/api/steps")) return;
    const { step, fromDiscovery } = request.postDataJSON() as { step: string; fromDiscovery: boolean };
    steps.push(fromDiscovery ? `${step}+discover` : step);
  });
  return steps;
}

test.setTimeout(JOURNEY_TEST_MS);

test("a new visitor goes from home through an import and a match to a built deck", async ({ page }) => {
  const steps = stepsOf(page);
  await page.goto("/");
  await page
    .getByRole("region", { name: /^Build better decks/ })
    .getByRole("link", { name: "Discover Decks", exact: true })
    .click();
  await expect(page.getByRole("heading", { level: 1, name: "Discover Decks" })).toBeVisible();
  // The import opens where the button was: the same page, with focus on the form.
  await page.getByRole("button", { name: "Import your collection" }).click();
  await expect(page.locator("form", { has: page.getByLabel("Collection import", { exact: true }) })).toBeFocused();
  await importCollection(page, `${COLLECTION}\n1 Old Unknown Card`);
  await expect(page).toHaveURL(/\/discover$/);

  // The results load behind the news, which stays until the player goes on. Discover is the one way on: no "Back to your
  // deck" for a player who came from no deck.
  const summary = page.getByRole("region", { name: "Saved collection" });
  await expect(summary.getByRole("link", { name: "Back to your deck" })).toHaveCount(0);
  await expect(summary.getByText("1 line didn't match a card")).toBeVisible();
  const goOn = summary.getByRole("button", { name: "Discover Decks", exact: true });
  await expect(goOn).toBeFocused();
  await goOn.click();

  const match = page.getByRole("listitem").filter({ has: page.getByRole("link", { name: "Chulane, Teller of Tales", exact: true }) });
  await expect(match).toBeVisible({ timeout: READ_WAIT_MS });
  await expect(match.getByText(/^\d+% collection match$/)).toBeVisible();
  await expect(page.getByRole("heading", { level: 1, name: "Discover Decks" })).toBeFocused();
  await expect(summary).toHaveCount(0);

  const buildNow = match.getByRole("link", { name: "Build Now: Chulane" });
  await expect(buildNow).toHaveAttribute("href", "/build?commander=chulane-teller-of-tales&collection=on&start=build");
  await buildNow.click();
  // The linked commander is looked up in the database, which holds no cards in CI: there the picker opens empty.
  if (!process.env.E2E_LOCAL_DATA) {
    await expect(page).toHaveURL(/\/build\?commander=chulane-teller-of-tales&collection=on&start=build$/);
    return;
  }
  // It builds at once, and the built deck takes its own address.
  await expect(page.getByRole("region", { name: "Your built deck" })).toBeVisible({ timeout: BUILD_WAIT_MS });
  await expect(page).toHaveURL(/\/build\?resume=build$/);

  expect(steps).toEqual([
    "discover_opened",
    "import_started+discover",
    "import_succeeded+discover",
    "matches_viewed",
    "commander_selected+discover",
    "build_finished+discover",
  ]);
});

test("a Discover build uses the collection for that visit only, whatever the switch was left at", async ({ page }) => {
  await page.goto("/collection/import");
  await importCollection(page, COLLECTION);
  await page.evaluate((key) => localStorage.setItem(key, "off"), COLLECTION_MODE_KEY);

  const from = page.getByRole("group", { name: "Build from" });
  await page.goto("/build?commander=chulane-teller-of-tales&collection=on");
  await expect(from.getByRole("button", { name: "Cards I own" })).toHaveAttribute("aria-pressed", "true", { timeout: READ_WAIT_MS });
  await page.goto("/build");
  await expect(from.getByRole("button", { name: "Any card" })).toHaveAttribute("aria-pressed", "true", { timeout: READ_WAIT_MS });
});

test("a player who imports for a deck goes back to it first, and can still discover", async ({ page }) => {
  await page.goto(`/collection/import?next=${encodeURIComponent("/upgrade?resume=round")}`);
  await importCollection(page, COLLECTION);
  const summary = page.getByRole("region", { name: "Saved collection" });
  const ways = await summary.getByRole("link").allInnerTexts();
  expect(ways.indexOf("Back to your deck")).toBeGreaterThanOrEqual(0);
  expect(ways.indexOf("Discover Decks")).toBe(ways.indexOf("Back to your deck") + 1);
  await expect(summary.getByRole("link", { name: "Discover Decks", exact: true })).toHaveAttribute("href", "/discover");
});

test("a visitor with no collection can look at an example, which stores nothing and counts no step", async ({ page }) => {
  const steps = stepsOf(page);
  await page.goto("/discover");
  await expect(page.getByRole("link", { name: "No collection? Choose a commander" })).toHaveAttribute("href", "/build");
  await expect(page.getByRole("region", { name: "An example" }).getByText("Key cards owned:")).toBeVisible();
  await page.getByRole("link", { name: "See the whole example" }).click();
  await expect(page).toHaveURL(/\/discover\/example$/);
  await expect(page.getByRole("heading", { level: 1, name: "An example collection" })).toBeVisible();
  await expect(page.getByRole("heading", { level: 2, name: "The best fit" })).toBeVisible();
  // The result first, then its cards, then the other commanders.
  const sections = await page.getByRole("heading", { level: 2 }).allInnerTexts();
  expect(sections.slice(0, 3)).toEqual(["The best fit", "The decklist", "Other matches"]);
  // The best fit isn't listed again among the others.
  const best = await page.getByRole("region", { name: "The best fit" }).getByRole("heading", { level: 3 }).innerText();
  const others = page.getByRole("list", { name: "Other matches" });
  await expect(others.getByRole("listitem").first()).toBeVisible();
  await expect(others.getByRole("link", { name: best, exact: true })).toHaveCount(0);

  const deck = page.getByRole("region", { name: "The decklist" });
  await expect(deck.getByRole("list", { name: "Some of the deck's cards" })).toBeVisible();
  await deck.getByRole("button", { name: "Show the whole deck" }).click();
  await expect(deck.getByRole("heading", { level: 3 }).first()).toBeVisible();
  await expect(deck.getByRole("button", { name: "Show fewer" })).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByRole("region", { name: "Other matches" }).getByRole("link", { name: /^Build / })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Import your collection" }).first()).toHaveAttribute(
    "href",
    "/collection/import?next=%2Fdiscover",
  );
  // Nothing past the discover page's own opening (which a mock build reports nowhere): the example counts no step.
  expect(steps.filter((step) => step !== "discover_opened")).toEqual([]);
});

test("a collection without a commander says so and leads to more cards or the commander search", async ({ page }) => {
  await page.goto("/collection/import");
  await importCollection(page, "1 Sol Ring\n1 Cultivate");
  await page.goto("/discover");
  await expect(page.getByRole("heading", { name: "No commanders to compare yet" })).toBeVisible({ timeout: READ_WAIT_MS });
  await expect(page.getByRole("link", { name: "Import more cards" })).toHaveAttribute("href", "/collection/import?next=%2Fdiscover");
  await expect(page.getByRole("link", { name: "Search commanders" })).toHaveAttribute("href", "/build");
});
