import { openCardSearch } from "./deckbuilder";
import { closeCollectionFilters, expect, openCollectionFilters, test, type Page } from "./fixtures";
import { mailpit } from "./mailpit";

/** A box filled before the page has hydrated reaches nothing, so fill until its answer shows. */
async function fillUntil(fill: () => Promise<void>, shows: () => Promise<void>) {
  await expect(async () => {
    await fill();
    await shows();
  }).toPass({ timeout: 30_000 });
}

// At phone width the header shows a search button that opens a full-screen layer.
test("searches for a card from the header and opens its page", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Search cards" }).click();

  const layer = page.getByRole("dialog", { name: "Search cards" });
  await expect(layer).toBeVisible();

  const field = layer.getByRole("combobox");
  await field.fill("sol");

  const results = layer.getByRole("listbox", { name: "Search results" });
  await expect(results).toBeVisible({ timeout: 30_000 });
  const options = results.getByRole("option");
  await expect(options.first()).toBeVisible();

  await options.first().click();
  // The card page itself needs a synced catalog, so only assert where we were sent.
  await page.waitForURL(/\/card\//, { timeout: 30_000 });
});

test("closes the search layer with Escape without navigating", async ({ page }) => {
  await page.goto("/");
  const before = page.url();
  await page.getByRole("button", { name: "Search cards" }).click();

  const layer = page.getByRole("dialog", { name: "Search cards" });
  await expect(layer).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(layer).toBeHidden();
  expect(page.url()).toBe(before);
});

test("says so when nothing matches", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Search cards" }).click();

  const layer = page.getByRole("dialog", { name: "Search cards" });
  await layer.getByRole("combobox").fill("zzzzzznotacard");
  await expect(layer.getByText("No cards match that name.")).toBeVisible({ timeout: 30_000 });
});

// The header's Enter rule and the results page. The mock catalog answers the searches.
async function searchAndEnter(page: Page, text: string) {
  await page.goto("/");
  await page.getByRole("button", { name: "Search cards" }).click();
  const field = page.getByRole("dialog", { name: "Search cards" }).getByRole("combobox");
  await field.fill(text);
  await field.press("Enter");
}

test("Enter on a commander's name goes to Build", async ({ page }) => {
  await searchAndEnter(page, "chulane");
  await page.waitForURL(/\/build\?commander=chulane-teller-of-tales/, { timeout: 30_000 });
});

test("a second commander's name typed from Build starts Build for that one", async ({ page }) => {
  // The picker is filled from the catalog, which CI's database doesn't hold.
  test.skip(!process.env.E2E_LOCAL_DATA, "set E2E_LOCAL_DATA=1 to run against the real catalog");
  await searchAndEnter(page, "krenko");
  const main = page.getByRole("main");
  await expect(main.getByRole("button", { name: "Change" })).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: "Search cards" }).click();
  const field = page.getByRole("dialog", { name: "Search cards" }).getByRole("combobox");
  await field.fill("atraxa");
  await field.press("Enter");
  await page.waitForURL(/\/build\?commander=atraxa/, { timeout: 30_000 });
  // The picked plate's title is a paragraph; the same names on the tiles further down are not.
  const title = (name: string) => main.locator("p").filter({ hasText: name });
  await expect(title("Atraxa, Praetors' Voice")).toBeVisible({ timeout: 30_000 });
  await expect(title("Krenko, Mob Boss")).toHaveCount(0);
});

test("Enter on part of a name opens the results", async ({ page }) => {
  await searchAndEnter(page, "path to");
  // One card holds it, so its page; "bea" holds two, so the results.
  await page.waitForURL(/\/card\/path-to-exile/, { timeout: 30_000 });
  await searchAndEnter(page, "bea");
  await page.waitForURL(/\/search\?q=bea/, { timeout: 30_000 });
});

test("Enter on a search with codes shows its cards and what was searched", async ({ page }) => {
  await searchAndEnter(page, "t:elf");
  await page.waitForURL(/\/search\?q=t%3Aelf/, { timeout: 30_000 });
  await expect(page.getByRole("heading", { level: 1, name: "Search" })).toBeVisible();
  await expect(page.getByText("Type has “elf”. Commander-legal cards.")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("list", { name: "Cards found" }).getByRole("link", { name: "Llanowar Elves" })).toBeVisible();
});

test("says which codes it can't search, and offers the codes when nothing matches", async ({ page }) => {
  await page.goto("/search?q=t%3Aelf+art%3Acat");
  await expect(page.getByText("SpellChasm can’t search by what the art shows.")).toBeVisible({ timeout: 30_000 });
  await page.goto("/search?q=t%3Anothingatall");
  await expect(page.getByText("No cards match.")).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: "Search codes" }).last().click();
  await expect(page.getByRole("dialog", { name: "Search codes" })).toBeVisible();
});

// Codes wherever a card is searched for. The mock catalog answers.
test("the Commanders page takes a typed commander to its page, and a code to the commander results", async ({ page }) => {
  await page.goto("/commanders");
  const box = page.getByRole("combobox", { name: "Find a commander" });
  const option = page.getByRole("option").first();
  await fillUntil(
    () => box.fill("chulane"),
    () => expect(option).toBeVisible({ timeout: 2_000 }),
  );
  await box.press("Enter");
  await page.waitForURL(/\/commander\/chulane-teller-of-tales/, { timeout: 30_000 });

  await page.goto("/commanders");
  await fillUntil(
    () => box.fill("t:creature"),
    () => expect(option).toBeVisible({ timeout: 2_000 }),
  );
  await box.press("Enter");
  await page.waitForURL(/\/search\?q=t%3Acreature&for=commander/, { timeout: 30_000 });
  await expect(page.getByRole("link", { name: "Build Chulane, Teller of Tales" })).toBeVisible({ timeout: 30_000 });
});

test("a code in the build form's commander box counts the matches and picks only a chosen row", async ({ page }) => {
  await page.goto("/build");
  const box = page.getByRole("combobox", { name: "Commander", exact: true });
  await fillUntil(
    () => box.fill("t:creature"),
    () => expect(page.getByRole("option").first()).toBeVisible({ timeout: 2_000 }),
  );
  await expect(page.getByText("2 matches")).toBeVisible();
  await box.press("Enter");
  await expect(box).toHaveValue("t:creature");
  await box.press("ArrowDown");
  await box.press("Enter");
  await expect(box).toBeHidden();
});

test("My Collection narrows by a search code", async ({ page }) => {
  await page.goto("/collection/import");
  await page.getByLabel("Collection import", { exact: true }).fill("1 Sol Ring\n1 Swords to Plowshares\n1 Llanowar Elves");
  await page.getByRole("button", { name: "Import collection", exact: true }).click();
  await expect(page.getByRole("region", { name: "Saved collection" })).toBeVisible({ timeout: 30_000 });
  await page.goto("/collection");
  await expect(page.getByRole("list", { name: "Artifacts" })).toBeVisible({ timeout: 30_000 });
  await openCollectionFilters(page);
  await page.getByRole("searchbox", { name: /^Search your collection/ }).fill("t:instant");
  await closeCollectionFilters(page);
  await expect(page.getByRole("list", { name: "Artifacts" })).toBeHidden({ timeout: 30_000 });
  await expect(page.getByRole("list", { name: "Instants" })).toBeVisible();
});

test("the Deckbuilder's card box reads a code, and keeps it after an add", async ({ page }) => {
  // The Deckbuilder is a saved deck's Edit, so this needs an account.
  test.skip(!mailpit, "set E2E_MAILPIT_URL to run the deckbuilder checks");
  test.setTimeout(120_000);
  const { search } = await openCardSearch(page);
  const box = search.getByRole("searchbox", { name: "Card name" });
  await box.fill("t:instant art:cat");
  await expect(search.getByText("SpellChasm can’t search by what the art shows.")).toBeVisible();
  const results = search.getByRole("list", { name: "Search results" });
  await expect(results.getByRole("listitem").first()).toBeVisible({ timeout: 30_000 });
  const add = results.getByRole("button", { name: /^Add / }).first();
  await add.click();
  await expect(box).toHaveValue("t:instant art:cat");
  await expect(results.getByRole("listitem").first()).toBeVisible();
});

test("a Build link starts its commander over an open form, again after another pick", async ({ page }) => {
  test.skip(!process.env.E2E_LOCAL_DATA, "the linked commander is read from the database (E2E_LOCAL_DATA)");
  await page.goto("/build");
  const change = page.getByRole("button", { name: "Change" });
  /** The header search's Build row, which takes the commander's whole name. */
  const followLink = async () => {
    await page.getByRole("button", { name: "Search cards", exact: true }).click();
    await page.getByLabel("Search cards and commanders").locator("visible=true").fill("Atraxa, Praetors' Voice");
    await page.getByRole("option", { name: /^Build Atraxa/ }).click({ timeout: 30_000 });
    await expect(page.getByText("Atraxa, Praetors' Voice").first()).toBeVisible({ timeout: 30_000 });
  };
  await followLink();
  await expect(page).toHaveURL(/\/build\?commander=atraxa-praetors-voice$/);

  await change.click();
  await expect(page).toHaveURL(/\/build$/);
  await page.getByRole("combobox", { name: "Commander", exact: true }).fill("Chulane");
  await page
    .getByRole("option", { name: /Chulane/ })
    .first()
    .click({ timeout: 30_000 });
  await followLink();
  await expect(change).toBeVisible();
});
