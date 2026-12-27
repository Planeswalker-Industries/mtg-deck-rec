import { HOME_SHOWCASE_SIZE } from "../src/lib/constants";
import { FEATURED_DECKS } from "../src/lib/featured-decks";
import { clearBuildBudget, expect, test, type Page } from "./fixtures";
import { mailpit, signIn } from "./mailpit";

/** A build on a cold server. */
const BUILD_WAIT_MS = 90_000;

test("Commanders & Decks shows the Popular Commanders and the Highlight's seal", async ({ page }) => {
  await page.goto("/");
  const region = page.getByRole("region", { name: "Commanders & Decks" });
  const plates = region.getByRole("list", { name: "Popular Commanders" }).getByRole("button");
  // A full column with play data; with none (CI's empty database, the mocks) the featured commanders, fewer than that.
  await expect(plates.first()).toBeVisible({ timeout: 10_000 });
  expect([HOME_SHOWCASE_SIZE, Math.min(HOME_SHOWCASE_SIZE, FEATURED_DECKS.length)]).toContain(await plates.count());
  await expect(plates.first()).toHaveAttribute("aria-current", "true");
  await expect(region.getByRole("link", { name: /^Build (an? .+ deck|this Commander)/ })).toHaveAttribute("href", /\/build\?commander=/);
});

test("tapping a Popular plate moves the Highlight and its seal", async ({ page }) => {
  await page.goto("/");
  const region = page.getByRole("region", { name: "Commanders & Decks" });
  const plates = region.getByRole("list", { name: "Popular Commanders" }).getByRole("button");
  const seal = region.getByRole("link", { name: /^Build (an? .+ deck|this Commander)/ });
  await expect(plates.first()).toHaveAttribute("aria-current", "true", { timeout: 10_000 });
  const firstHref = await seal.getAttribute("href");

  await plates.nth(1).click();

  await expect(plates.nth(1)).toHaveAttribute("aria-current", "true");
  await expect(plates.first()).toHaveAttribute("aria-current", "false");
  await expect(seal).not.toHaveAttribute("href", firstHref ?? "");
});

test("the Commander starting point opens the commander picker", async ({ page }) => {
  await page.goto("/");
  // The hero and the closing sheet both carry the pair; the link's name includes its sub line.
  const commander = page.getByRole("link", { name: /^Choose Commander/ }).first();
  await expect(commander).toHaveAttribute("href", "/build");
});

test("the hero leads with a commander, then the collection with its example", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1, name: "Build better decks. Spend less." })).toBeVisible();
  const ways = page.getByRole("region", { name: /^Build better decks/ }).getByRole("listitem");
  await expect(ways.getByRole("link")).toHaveText(["Choose Commander", "Discover Decks", "See an example", "Improve Decklist"]);
  await expect(ways.getByRole("link", { name: "Discover Decks", exact: true })).toHaveAttribute("href", "/discover");
  await expect(page.getByRole("link", { name: "See an example" })).toHaveAttribute("href", "/discover/example");
});

async function buildChulane(page: Page) {
  await page.goto("/build");
  await page.getByRole("combobox", { name: "Commander", exact: true }).fill("Chulane");
  await page
    .getByRole("option", { name: /Chulane/ })
    .first()
    .click({ timeout: BUILD_WAIT_MS });
  await clearBuildBudget(page);
  await page.getByRole("button", { name: "Build deck" }).click();
  await expect(page.getByRole("region", { name: "Your built deck" })).toBeVisible({ timeout: BUILD_WAIT_MS });
}

const howItWorks = (page: Page) => page.getByRole("tablist", { name: "How it works" });
const pickUp = (page: Page) => page.getByRole("region", { name: "Pick up where you left off" });

test("signed out, an unsaved deck changes nothing on the homepage, and Build offers it back", async ({ page }) => {
  await buildChulane(page);
  await page.goto("/");
  await expect(howItWorks(page)).toBeVisible();
  await expect(pickUp(page)).toHaveCount(0);

  // Left without tuning or saving: one line over the form leads back, and the form is ready for another deck.
  await page.goto("/build");
  await expect(page.getByRole("combobox", { name: "Commander", exact: true })).toBeVisible();
  await page.getByRole("link", { name: "Continue your Chulane deck" }).click();
  await expect(page.getByRole("region", { name: "Your built deck" })).toBeVisible({ timeout: BUILD_WAIT_MS });
  await expect(page.getByRole("heading", { level: 1, name: "Chulane, Teller of Tales" })).toBeVisible();
});

test("Build offers nothing back to a player with no unsaved deck", async ({ page }) => {
  await page.goto("/build");
  await expect(page.getByRole("combobox", { name: "Commander", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: /^Continue your/ })).toHaveCount(0);
});

test("signed in, an unsaved deck takes How it works' place and nothing else's", async ({ page, request }) => {
  test.skip(!mailpit, "set E2E_MAILPIT_URL to run the signed-in homepage");
  await signIn(page, request, `home-${Date.now()}@test.invalid`, "/");
  // A new account with no deck has nothing to pick up.
  await expect(howItWorks(page)).toBeVisible();

  await buildChulane(page);
  await page.goto("/");
  const section = pickUp(page);
  await expect(section.getByText("Not saved")).toBeVisible();
  await expect(section.getByRole("link", { name: "Continue", exact: true })).toHaveAttribute("href", "/build?resume=build");
  await expect(section.getByRole("link", { name: "Save deck" })).toHaveAttribute("href", "/build?resume=build&start=save");
  await expect(howItWorks(page)).toHaveCount(0);
  await expect(page.getByRole("heading", { level: 1, name: "Build better decks. Spend less." })).toBeVisible();
  await expect(page.getByRole("region", { name: "Commanders & Decks" })).toBeVisible();

  await section.getByRole("link", { name: "Continue", exact: true }).click();
  await expect(page.getByRole("region", { name: "Your built deck" })).toBeVisible({ timeout: BUILD_WAIT_MS });
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("the Latest tab and a swipe move between the two lists", async ({ page }) => {
    await page.goto("/");
    const region = page.getByRole("region", { name: "Commanders & Decks" });
    const popularTab = region.getByRole("tab", { name: "Popular", exact: true });
    const latestTab = region.getByRole("tab", { name: "Latest", exact: true });
    const popularPane = region.getByRole("tabpanel", { name: "Popular", exact: true });
    const latestPane = region.getByRole("tabpanel", { name: "Latest", exact: true });
    await expect(popularTab).toHaveAttribute("aria-selected", "true", { timeout: 10_000 });
    await expect(latestPane).not.toBeInViewport();

    await region.scrollIntoViewIfNeeded();
    await latestTab.click();

    await expect(latestTab).toHaveAttribute("aria-selected", "true");
    await expect(latestPane).toBeInViewport();
    await expect(popularPane).not.toBeInViewport();

    // A swipe back, once the tap's scroll has landed: the strip scrolled by hand moves the tab with it.
    const strip = popularPane.locator("..");
    await expect.poll(() => strip.evaluate((el) => el.scrollLeft === el.scrollWidth - el.clientWidth)).toBe(true);
    await strip.evaluate((el) => el.scrollTo({ left: 0 }));

    await expect(popularTab).toHaveAttribute("aria-selected", "true");
    await expect(popularPane).toBeInViewport();
  });

  test("the page never scrolls sideways", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("region", { name: "Commanders & Decks" }).getByRole("tab", { name: "Popular", exact: true })).toBeVisible({
      timeout: 10_000,
    });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBe(0);
  });
});
