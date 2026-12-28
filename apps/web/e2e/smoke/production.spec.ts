import { expect, test, type Page } from "@playwright/test";

/**
 * Read-only smoke run against a deployed site (T082): `yarn workspace @mtg/web smoke`, production by default. It only
 * loads pages, as an anonymous visitor would. It never signs in, fills a form or calls a recommendation route, and it
 * stops and reports any request but a plain read, unless it is known to only read (LOAD_ACTION_PATHS and READ_POSTS below).
 * Those save nothing of a visitor's; the price route counts them against its rate limit.
 */

/**
 * Pages whose load sends Server Actions with no arguments, to ask what a signed-in visitor chose: the collection and
 * tours on the deck tool, the store wherever a price shows. For a signed-out visitor each reads only the session cookie.
 */
const LOAD_ACTION_PATHS = new Set(["/build", "/upgrade", "/card/sol-ring", "/commander/liesa-forgotten-archangel"]);
const READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
/** Routes that only read, and take a POST because a list of cards doesn't belong in an address. */
const READ_POSTS = new Set(["/api/cards/store-prices"]);

/** Cold serverless starts on production can take several seconds per page. */
const PAGE_TIMEOUT_MS = 30_000;

const PAGES = [
  { path: "/", heading: "Build better decks." },
  { path: "/build", heading: null },
  { path: "/upgrade", heading: null },
  { path: "/card/sol-ring", heading: "Sol Ring" },
  { path: "/commander/liesa-forgotten-archangel", heading: "Liesa, Forgotten Archangel" },
  { path: "/privacy", heading: null },
  { path: "/sign-in", heading: "Sign in" },
] as const;

const MISSING = ["/card/not-a-real-card", "/commander/not-a-commander", "/no-such-page"];

test.describe.configure({ timeout: PAGE_TIMEOUT_MS * 2 });

/** Collects page errors, failed console errors and any POST the page sends, for the checks after a load. */
async function watch(page: Page, path: string) {
  const problems: string[] = [];
  page.on("pageerror", (err) => problems.push(`page error: ${err.message}`));
  page.on("console", (msg) => {
    if (msg.type() === "error") problems.push(`console error: ${msg.text()}`);
  });
  await page.route("**/*", (route) => {
    const req = route.request();
    if (READ_METHODS.has(req.method())) return route.fallback();
    const { pathname } = new URL(req.url());
    const loadAction = LOAD_ACTION_PATHS.has(path) && pathname === path && req.postData() === "[]";
    if (req.method() === "POST" && (loadAction || READ_POSTS.has(pathname))) return route.fallback();
    problems.push(`${req.method()} ${req.url()} ${req.postData() ?? ""}`);
    return route.abort();
  });
  return problems;
}

/** The first card image has loaded, and no other that has finished came back empty (one off screen waits to be asked for). */
async function expectImagesLoaded(page: Page) {
  const images = page.locator('img[src*="cards.scryfall.io"]');
  await expect(images.first()).toBeVisible({ timeout: PAGE_TIMEOUT_MS });
  await expect
    .poll(
      () =>
        images.evaluateAll((imgs) => {
          const loaded = (img: HTMLImageElement) => img.complete && img.naturalWidth > 0;
          const cards = imgs as HTMLImageElement[];
          return cards.slice(0, 1).some(loaded) && cards.every((img) => !img.complete || loaded(img));
        }),
      { timeout: PAGE_TIMEOUT_MS },
    )
    .toBe(true);
}

for (const { path, heading } of PAGES) {
  test(`${path} loads without errors or writes`, async ({ page }) => {
    const problems = await watch(page, path);
    const res = await page.goto(path, { waitUntil: "load", timeout: PAGE_TIMEOUT_MS });
    expect(res?.status(), path).toBe(200);
    const h1 = page.getByRole("heading", { level: 1 }).first();
    await expect(h1).toBeVisible({ timeout: PAGE_TIMEOUT_MS });
    if (heading) await expect(h1).toContainText(heading);
    // T090: TCGplayer links are plain deep links; no affiliate script runs on our pages.
    expect(await page.locator("script#impact-affiliate").count(), path).toBe(0);
    await page.waitForLoadState("networkidle", { timeout: PAGE_TIMEOUT_MS });
    expect(problems, path).toEqual([]);
  });
}

test("card and commander pages show their card images", async ({ page }) => {
  for (const path of ["/card/sol-ring", "/commander/liesa-forgotten-archangel"]) {
    await page.goto(path, { timeout: PAGE_TIMEOUT_MS });
    await expectImagesLoaded(page);
  }
});

test("the card page links its price to a store", async ({ page }) => {
  await page.goto("/card/sol-ring", { timeout: PAGE_TIMEOUT_MS });
  // The card's own price link only: substitutes' links read "$0.99 for Fellwar Stone on TCGplayer". Buy opens on the
  // visitor's store or the lowest price, so any of the stores that are on.
  const link = page.getByRole("link", { name: /^\$[\d,.]+ on (TCGplayer|Mana Pool|Card Kingdom)$/ });
  await expect(link).toBeVisible({ timeout: PAGE_TIMEOUT_MS });
  expect(await link.getAttribute("rel")).toContain("sponsored");
});

test("the deck tool offers the decklist box", async ({ page }) => {
  await page.goto("/upgrade", { timeout: PAGE_TIMEOUT_MS });
  await expect(page.getByRole("textbox", { name: "Decklist" })).toBeVisible({ timeout: PAGE_TIMEOUT_MS });
  await expect(page.getByRole("button", { name: "Analyze deck", exact: true })).toBeVisible();
});

test("sign-in offers Google and an emailed code (T033)", async ({ page }) => {
  await page.goto("/sign-in", { timeout: PAGE_TIMEOUT_MS });
  await expect(page.getByRole("button", { name: "Continue with Google" })).toBeVisible({ timeout: PAGE_TIMEOUT_MS });
  await expect(page.getByLabel("Email")).toBeVisible();
});

for (const path of MISSING) {
  // The status alone keeps a page out of search: the live site leaves out the noindex tag a local build sends with it.
  test(`${path} returns a real 404`, async ({ request }) => {
    const res = await request.get(path, { timeout: PAGE_TIMEOUT_MS });
    expect(res.status()).toBe(404);
  });
}

test("robots.txt and the sitemap list the public pages", async ({ request }) => {
  const robots = await request.get("/robots.txt");
  expect(robots.status()).toBe(200);
  expect(await robots.text()).toContain("sitemap.xml");

  // An index of one file per section.
  const index = await request.get("/sitemap.xml", { timeout: PAGE_TIMEOUT_MS });
  expect(index.status()).toBe(200);
  expect(await index.text()).toContain("/sitemap-cards.xml</loc>");

  const commanders = await request.get("/sitemap-commanders.xml", { timeout: PAGE_TIMEOUT_MS });
  expect(commanders.status()).toBe(200);
  expect(await commanders.text()).toContain("/commander/");
  const cards = await request.get("/sitemap-cards.xml", { timeout: PAGE_TIMEOUT_MS });
  expect(cards.status()).toBe(200);
  expect(await cards.text()).toContain("/card/sol-ring</loc>");
});
