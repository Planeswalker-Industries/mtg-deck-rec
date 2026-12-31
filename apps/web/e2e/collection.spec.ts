import { readFile } from "node:fs/promises";
import {
  dismissLookup,
  clearCollectionFromPage,
  closeCollectionFilters,
  expect,
  finishCollectionEdits,
  openCollectionFilters,
  toggleInWheel,
  test,
  pickSampleDeck,
  type Route,
} from "./fixtures";

/** Collection parsing and catalog loading may take this long in the production mock build. */
const COLLECTION_WAIT_MS = 30_000;
/** A new browser collection keeps the usual seven-day lifetime. */
const COLLECTION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

test("starts an empty browser collection by name without storing an empty collection", async ({ page }) => {
  await page.goto("/collection");
  await page.getByRole("button", { name: "Add cards by name" }).click();
  await expect(page.getByRole("searchbox", { name: "Card to add" })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("heading", { name: "No collection yet" })).toBeVisible();
  await page.getByRole("button", { name: "Add cards by name" }).click();
  await page.getByRole("searchbox", { name: "Card to add" }).fill("Sol Ring");
  await page.getByRole("button", { name: "Add Sol Ring", exact: true }).click({ timeout: COLLECTION_WAIT_MS });
  await expect(page.getByRole("list", { name: "Artifacts" }).getByText("Sol Ring")).toBeVisible({ timeout: COLLECTION_WAIT_MS });
  // Phones show the counts beside the heading as unique / total; the label spells them out.
  await expect(page.getByRole("button", { name: "1 unique cards of a total 1" })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("list", { name: "Artifacts" }).getByText("Sol Ring")).toBeVisible({ timeout: COLLECTION_WAIT_MS });
  const lifetime = await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("mtg-deck-rec", 1);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      return await new Promise<number>((resolve, reject) => {
        const request = db.transaction("collection").objectStore("collection").get("current");
        request.onsuccess = () => resolve(request.result.expiresAt - request.result.importedAt);
        request.onerror = () => reject(request.error);
      });
    } finally {
      db.close();
    }
  });
  expect(lifetime).toBe(COLLECTION_TTL_MS);
  await page.goto("/upgrade");
  // With a collection, the paste screen starts on upgrading with the cards it holds.
  await expect(page.getByRole("switch", { name: "Use my collection" })).toBeChecked();
});

test("adds imports by default, preserves unmatched lines, and replaces only when chosen", async ({ page }) => {
  await page.goto("/collection/import");
  await page.getByLabel("Collection import", { exact: true }).fill("2 Sol Ring\n1 Old Unknown Card");
  await page.getByRole("button", { name: "Import collection", exact: true }).click();
  const summary = page.getByRole("region", { name: "Saved collection" });
  await expect(summary).toBeVisible({ timeout: COLLECTION_WAIT_MS });
  // The form folds away once an import is in.
  await page.getByRole("button", { name: "Add another export" }).click();
  await expect(page.getByRole("radio", { name: "Add to my collection", exact: true })).toBeChecked();
  await page.getByLabel("Add a new export").fill("3 Sol Ring\n1 Arcane Signet\n1 New Unknown Card");
  await page.getByRole("button", { name: "Add to collection", exact: true }).click();
  await expect(summary.getByText("Added 4 cards", { exact: true })).toBeVisible({ timeout: COLLECTION_WAIT_MS });
  await expect(summary.getByText("6", { exact: true })).toBeVisible();
  await summary.getByText("2 lines didn't match a card").click();
  await expect(summary.getByText(/Old Unknown Card/)).toBeVisible();
  await expect(summary.getByText(/New Unknown Card/)).toBeVisible();
  await summary.getByRole("link", { name: "Browse your collection" }).click();
  await expect(page.getByRole("list", { name: "Artifacts" }).getByText("×5")).toBeVisible({ timeout: COLLECTION_WAIT_MS });
  await page.goto("/collection/import?next=%2Fupgrade%3Fdeck%3Dknown-code");
  await expect(page.getByRole("link", { name: "Back to your deck" })).toBeHidden();
  await page.getByRole("radio", { name: "Replace my collection", exact: true }).check();
  await page.getByLabel("Replace with a new export").fill("1 Chulane, Teller of Tales");
  await page.getByRole("button", { name: "Replace collection", exact: true }).click();
  await expect(summary.getByText("Replaced your collection", { exact: true })).toBeVisible({ timeout: COLLECTION_WAIT_MS });
  await expect(summary.getByRole("link", { name: "Back to your deck" })).toHaveAttribute("href", "/upgrade?deck=known-code");
  await expect(summary.getByText(/didn't match a card/)).toBeHidden();
  await summary.getByRole("link", { name: "Browse your collection" }).click();
  await expect(page.getByRole("list", { name: "Legendary creatures" }).getByText("Chulane, Teller of Tales")).toBeVisible({
    timeout: COLLECTION_WAIT_MS,
  });
  await expect(page.getByRole("list", { name: "Artifacts" })).toBeHidden();
});

test("returns to the initiating deck only after a successful import and rejects unsafe next", async ({ page }) => {
  await page.goto("/upgrade");
  // The tool's own way back carries on with the deck (`?resume=round`); any other link to /upgrade starts a new one.
  const returnHref = "/collection/import?next=%2Fupgrade%3Fresume%3Dround";
  const firstLink = page.getByRole("link", { name: "Import your collection" });
  await expect(firstLink).toHaveAttribute("href", returnHref);
  await pickSampleDeck(page);
  await page.getByRole("button", { name: "Analyze deck", exact: true }).click();
  const barLink = page.getByRole("link", { name: "Add collection", exact: true });
  await expect(barLink).toHaveAttribute("href", "/collection/import?next=%2Fupgrade%2Fdeck%3Fresume%3Dround", {
    timeout: COLLECTION_WAIT_MS,
  });
  await barLink.click();
  await page.getByLabel("Collection import", { exact: true }).fill("1 Sol Ring");
  await page.getByRole("button", { name: "Import collection", exact: true }).click();
  const back = page.getByRole("link", { name: "Back to your deck" });
  await expect(back).toHaveAttribute("href", "/upgrade/deck?resume=round", { timeout: COLLECTION_WAIT_MS });
  await back.click();
  await expect(page).toHaveURL(/\/upgrade\/deck\?/);
  await expect(page.getByRole("navigation", { name: "Deck upgrade steps" })).toBeVisible({ timeout: COLLECTION_WAIT_MS });
  await page.goto("/collection/import?next=https%3A%2F%2Fevil.example");
  await expect(back).toBeHidden();
  await page.getByLabel("Add a new export").fill("1 Definitely Not A Real Card");
  await page.getByRole("button", { name: "Add to collection", exact: true }).click();
  await expect(page.getByText(/None of those lines matched/)).toBeVisible({ timeout: COLLECTION_WAIT_MS });
  await expect(back).toBeHidden();
  await expect(page.getByRole("region", { name: "Saved collection" }).getByText("1", { exact: true })).toHaveCount(2);
  await page.getByLabel("Add a new export").fill("1 Arcane Signet");
  await page.getByRole("button", { name: "Add to collection", exact: true }).click();
  await expect(back).toHaveAttribute("href", "/upgrade", { timeout: COLLECTION_WAIT_MS });
});

test("imports a collection and limits suggestions to owned cards", async ({ page }) => {
  await page.goto("/collection/import");
  await page.getByLabel("Collection import", { exact: true }).fill("1 Sol Ring\n1 Definitely Not A Real Card");
  await page.getByRole("button", { name: "Import collection" }).click();

  const summary = page.getByRole("region", { name: "Saved collection" });
  await expect(summary).toBeVisible({ timeout: 30_000 });
  await expect(summary.getByText("Uniques")).toBeVisible();
  await expect(summary.getByText("1 line didn't match a card")).toBeVisible();

  await summary.getByRole("link", { name: "Use in the deck tool" }).click();
  await pickSampleDeck(page);
  await page.getByRole("button", { name: "Analyze deck" }).click();

  const recs = page.getByRole("region", { name: "Recommendations" });
  await expect(recs).toBeVisible({ timeout: 60_000 });
  // With real data the sample commander may prompt for a deck lookup; not needed here.
  await dismissLookup(page);

  // With a collection, suggestions put owned cards first until the player asks for owned cards only.
  const collectionMode = page.getByRole("combobox", { name: "My collection" });
  await expect(collectionMode).toHaveText("Owned first");
  await collectionMode.click();
  await page.getByRole("option", { name: "Owned only" }).click();
  await expect(collectionMode).toHaveText("Owned only");

  await clearCollectionFromPage(page);
});

// Only links the app can't read are exercised here: an Archidekt link would make a real request to Archidekt, which
// tests must never do. The Archidekt path is covered by the parser tests in @mtg/core and checked by hand.
test("a link the app can't read shows how to export instead, without asking the server", async ({ page }) => {
  const sent: string[] = [];
  page.on("request", (request) => {
    if (request.postData()?.includes("moxfield.com")) sent.push(request.url());
  });
  await page.goto("/collection/import");
  const box = page.getByLabel("Collection import", { exact: true });
  const guide = page.getByRole("status").filter({ hasText: "Moxfield collection links can't be imported" });
  // Filled again until React has the box: text put in before then never reaches it.
  await expect(async () => {
    await box.fill("");
    await box.fill("https://moxfield.com/collection/example");
    await expect(guide).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 30_000 });
  await expect(guide.getByRole("listitem")).toHaveText([
    "On your Collection page, open More.",
    "Choose Export CSV.",
    "Upload the file here.",
  ]);
  await expect(page.getByRole("button", { name: "Import collection" })).toBeDisabled();
  expect(sent).toEqual([]);

  // A deck's link belongs in the deck tool.
  await box.fill("https://moxfield.com/decks/example");
  await expect(page.getByRole("link", { name: "Upgrade a deck", exact: true })).toHaveAttribute("href", "/upgrade");

  // Changing the text clears the steps, and a plain export gets the button back.
  await box.fill("1 Sol Ring");
  await expect(page.getByText("That's a link to a deck")).toBeHidden();
  await expect(page.getByRole("button", { name: /Import collection|Replace collection/ })).toBeEnabled();
});

test("imports a CSV export from a file, keeping its Scryfall ids", async ({ page }) => {
  await page.goto("/collection/import");

  /*
   * A ManaBox-shaped CSV. Both real cards are in the mock pool as well as the real catalog, so the counts below hold
   * whether CI runs this against mocks or a laptop runs it against the catalog. Chulane earns its place by having a
   * comma in its name: unquoted, the CSV reader would split it into two broken fields.
   */
  const csv = [
    "Name,Set code,Set name,Collector number,Foil,Rarity,Quantity,ManaBox ID,Scryfall ID,Purchase price,Condition,Language",
    '"Chulane, Teller of Tales",ELD,Throne of Eldraine,326,normal,mythic,1,1,8c6fecfd-8241-4cf0-b1eb-19472b99e0ed,4.20,near_mint,en',
    "Sol Ring,C21,Commander 2021,263,normal,uncommon,3,2,,0.99,near_mint,en",
    "Definitely Not A Real Card,ZZZ,Nowhere,1,normal,common,1,3,,0.00,near_mint,en",
  ].join("\n");

  await page.locator("input[type=file]").setInputFiles({ name: "manabox_export.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
  // The file is read in the browser and stands in for the text box, so Import stays in reach whatever its length.
  await expect(page.getByText("manabox_export.csv")).toBeVisible();
  await expect(page.getByText("4 lines")).toBeVisible();

  await page.getByRole("button", { name: "Import collection" }).click();
  const summary = page.getByRole("region", { name: "Saved collection" });
  await expect(summary).toBeVisible({ timeout: 30_000 });
  // Two of the three rows are cards, and Sol Ring's quantity of 3 survived the CSV: 1 + 3 copies.
  await expect(summary.getByText("2", { exact: true })).toBeVisible();
  await expect(summary.getByText("4", { exact: true })).toBeVisible();
  await expect(summary.getByText("1 line didn't match a card")).toBeVisible();
});

test("leaves ManaBox lists out of an import until asked to include them", async ({ page }) => {
  await page.goto("/collection/import");
  const csv = ["Binder Name,Binder Type,Name,Quantity", "Trade box,binder,Sol Ring,3", 'Wants,list,"Chulane, Teller of Tales",2'].join(
    "\n",
  );
  await page.locator("input[type=file]").setInputFiles({ name: "manabox.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
  await page.getByRole("button", { name: "Import collection" }).click();

  const summary = page.getByRole("region", { name: "Saved collection" });
  await expect(summary.getByText("3", { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("2 cards left out")).toBeVisible();

  await page.getByRole("button", { name: "Include them" }).click();
  await expect(summary.getByText("5", { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("2 cards left out")).toBeHidden();
});

test("keeps tokens beside the cards: shown by printing, searched, turned over, exported and taken out", async ({ page }) => {
  await page.goto("/collection/import");
  // A real two-faced token, which the mocks know too: one named by its Scryfall id, one by its set and number.
  const csv = [
    "Name,Set code,Collector number,Foil,Quantity,Scryfall ID,Condition,Language",
    "Sol Ring,,,normal,3,,near_mint,en",
    "Incubator // Phyrexian,TFRC,13,normal,1,7b7f2e3a-ec43-4408-affd-a09338566ce3,near_mint,en",
    "Incubator // Phyrexian,TFRC,13,normal,1,,good,en",
  ].join("\n");
  await page.locator("input[type=file]").setInputFiles({ name: "manabox.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
  await page.getByRole("button", { name: "Import collection" }).click();
  const summary = page.getByRole("region", { name: "Saved collection" });
  await expect(summary).toBeVisible({ timeout: COLLECTION_WAIT_MS });
  // Matched, but no part of the counts: 1 card, 3 copies.
  await expect(summary.getByText(/didn't match a card/)).toBeHidden();
  await expect(summary.locator("dd")).toHaveText(["1", "3"]);
  await summary.getByRole("link", { name: "Browse your collection" }).click();

  const tokens = page.getByRole("list", { name: "Tokens and emblems" });
  await expect(tokens.getByText("TFRC #13")).toBeVisible({ timeout: COLLECTION_WAIT_MS });
  await expect(tokens.getByText("×2")).toBeVisible();
  await expect(page.getByRole("button", { name: "1 unique cards of a total 3" })).toBeVisible();
  await tokens.getByRole("button", { name: "Enlarge Incubator" }).click();
  await page.getByRole("button", { name: "Show back" }).click();
  await expect(page.getByRole("img", { name: "Incubator, back face, enlarged" })).toHaveAttribute("src", /\/back\//);
  await page.keyboard.press("Escape");

  // The search box reads a token's name and type; any other filter hides the group.
  await openCollectionFilters(page);
  await page.getByRole("searchbox", { name: /Search your collection/ }).fill("phyrexian");
  await expect(page.getByRole("list", { name: "Artifacts" })).toBeHidden();
  await expect(tokens).toBeVisible();
  await page.getByRole("searchbox", { name: /Search your collection/ }).fill("");
  await page.getByRole("combobox", { name: "Finish" }).click();
  await page.getByRole("option", { name: "Nonfoil" }).click();
  await expect(tokens).toBeHidden();
  await closeCollectionFilters(page);
  await page.getByRole("button", { name: "Clear filters" }).first().click();

  await page.getByRole("button", { name: "Collection settings" }).click();
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("menuitem", { name: /^CSV/ }).click()]);
  expect(await readFile(await download.path(), "utf8")).toContain("Incubator // Phyrexian,TFRC,13,normal,1,7b7f2e3a");

  await page.getByRole("button", { name: "Edit collection" }).click();
  const remove = tokens.getByRole("button", { name: "Remove Incubator, TFRC #13" });
  await remove.click();
  await expect(remove).toBeHidden();
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await remove.click();
  await finishCollectionEdits(page);
  await expect(tokens).toBeHidden();
  await page.reload();
  await expect(page.getByRole("list", { name: "Artifacts" }).getByText("Sol Ring")).toBeVisible({ timeout: COLLECTION_WAIT_MS });
  await expect(tokens).toBeHidden();
});

test("browses a collection by name, color and type", async ({ page }) => {
  await page.goto("/collection");
  await expect(page.getByRole("heading", { name: "No collection yet" })).toBeVisible({ timeout: 30_000 });

  await page.goto("/collection/import");
  await page.getByLabel("Collection import", { exact: true }).fill("2 Sol Ring\n1 Chulane, Teller of Tales");
  await page.getByRole("button", { name: "Import collection" }).click();
  const summary = page.getByRole("region", { name: "Saved collection" });
  await summary.getByRole("link", { name: "Browse your collection" }).click({ timeout: 30_000 });

  const legends = page.getByRole("list", { name: "Legendary creatures" });
  const artifacts = page.getByRole("list", { name: "Artifacts" });
  await expect(legends.getByText("Chulane, Teller of Tales")).toBeVisible({ timeout: 30_000 });
  await expect(artifacts.getByText("Sol Ring")).toBeVisible();
  await expect(artifacts.getByText("×2")).toBeVisible();

  await openCollectionFilters(page);
  const search = page.getByRole("searchbox", { name: /Search your collection/ });
  await search.fill("chulane");
  await expect(artifacts).toBeHidden();
  await expect(legends.getByText("Chulane, Teller of Tales")).toBeVisible();
  await search.fill("");

  // Colorless keeps Sol Ring; Chulane is green-white-blue.
  await toggleInWheel(page, "Colors", ["Colorless"]);
  await expect(artifacts.getByText("Sol Ring")).toBeVisible();
  await expect(legends).toBeHidden();

  // Multicolor with green: Chulane has green among several colors; Sol Ring has none.
  await toggleInWheel(page, "Colors", ["Colorless", "Green", /^Multicolor/]);
  await expect(legends.getByText("Chulane, Teller of Tales")).toBeVisible();
  await expect(artifacts).toBeHidden();

  await page.getByRole("button", { name: "Clear filters" }).first().click();
  await closeCollectionFilters(page);
  await page.getByRole("button", { name: /^Artifacts/ }).click();
  await expect(artifacts).toBeHidden();
  await expect(legends).toBeVisible();

  await clearCollectionFromPage(page);
});

test("filters mixed finishes by copy and restores the full card when cleared", async ({ page }) => {
  await page.goto("/collection/import");
  await page.getByLabel("Collection import", { exact: true }).fill("3 Sol Ring\n2 Sol Ring *F*\n1 Arcane Signet *E*");
  await page.getByRole("button", { name: "Import collection" }).click();
  await page.getByRole("link", { name: "Browse your collection" }).click({ timeout: COLLECTION_WAIT_MS });
  const artifacts = page.getByRole("list", { name: "Artifacts" });
  await expect(artifacts.getByText("×5")).toBeVisible({ timeout: COLLECTION_WAIT_MS });

  await expect(artifacts.getByText("Also foil")).toBeVisible();
  // Copies imported by name can have different finishes even without a printing id.
  await page.getByRole("button", { name: "Enlarge Sol Ring" }).click();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByText(/Foil · ×2/)).toBeVisible();
  await page.keyboard.press("Escape");

  await openCollectionFilters(page);
  const finish = page.getByRole("combobox", { name: "Finish" });
  await finish.click();
  await page.getByRole("option", { name: "Foil", exact: true }).click();
  await expect(artifacts.getByText("×2")).toBeVisible();
  await expect(artifacts.getByText("Arcane Signet")).toBeHidden();
  const price = await artifacts.getByText(/^\$/).innerText();
  const twoCopies = (2 * Number(price.slice(1))).toFixed(2);
  await expect(page.getByText(`2 copies · $${twoCopies}`, { exact: true })).toBeVisible();
  await finish.click();
  await page.getByRole("option", { name: "Etched" }).click();
  await expect(artifacts.getByText("Arcane Signet")).toBeVisible();
  await expect(artifacts.getByText("Sol Ring")).toBeHidden();
  await expect(page.getByText(/^1 copy · \$/)).toBeVisible();
  await finish.click();
  await page.getByRole("option", { name: "Nonfoil" }).click();
  await expect(artifacts.getByText("×3")).toBeVisible();
  await expect(page.getByText(/^3 copies · \$/)).toBeVisible();
  // A filter that matches nothing still says so: the count stays, with no subtotal to add up.
  await page.getByRole("searchbox", { name: /Search your collection/ }).fill("no card is called this");
  await closeCollectionFilters(page);
  await expect(page.getByText(/^Showing 0 of \d+ cards\.$/)).toBeVisible();
  await expect(page.getByText(/^\d+ (copy|copies) · /)).toBeHidden();
  await page.getByRole("button", { name: "Clear filters" }).first().click();
  await expect(artifacts.getByText("×5")).toBeVisible();
  await expect(page.getByText(/^3 copies · \$/)).toBeHidden();
  await expect(artifacts.getByText("Arcane Signet")).toBeVisible();
});

test("edits a browser collection by hand, and the edits stay", async ({ page }) => {
  await page.goto("/collection/import");
  await page.getByLabel("Collection import", { exact: true }).fill("2 Sol Ring\n1 Chulane, Teller of Tales");
  await page.getByRole("button", { name: "Import collection" }).click();
  await page
    .getByRole("region", { name: "Saved collection" })
    .getByRole("link", { name: "Browse your collection" })
    .click({ timeout: 30_000 });

  await page.getByRole("button", { name: "Edit collection" }).click({ timeout: 30_000 });
  // One more Sol Ring, Chulane out, Arcane Signet in by name.
  await page.getByRole("button", { name: "One more Sol Ring" }).click();
  await expect(page.getByLabel("3 copies of Sol Ring")).toBeVisible();
  await page.getByRole("button", { name: "Remove Chulane, Teller of Tales" }).click();
  await page.getByRole("searchbox", { name: "Card to add" }).fill("Arcane Signet");
  await page.getByRole("list", { name: "Cards to add" }).getByRole("button", { name: "Add Arcane Signet" }).click({ timeout: 30_000 });
  await finishCollectionEdits(page);

  // A fresh load reads the collection back from the browser.
  await page.reload();
  const artifacts = page.getByRole("list", { name: "Artifacts" });
  await expect(artifacts.getByText("×3")).toBeVisible({ timeout: 30_000 });
  await expect(artifacts.getByText("Arcane Signet")).toBeVisible();
  await expect(page.getByRole("list", { name: "Legendary creatures" })).toBeHidden();

  await clearCollectionFromPage(page);
});

test("a collection check that fails offers another try, not an import", async ({ page }) => {
  // The account is asked by a server action; on these pages nothing else a player waits for is one.
  const dropActions = (route: Route) => (route.request().headers()["next-action"] ? route.abort() : route.fallback());
  const importLink = page.getByRole("link", { name: "Import your collection" });
  const problem = page.getByText("Couldn't check your collection.");
  const again = page.getByRole("button", { name: "Try again" });

  for (const path of ["/upgrade", "/collection", "/discover", "/build?collection=on"]) {
    await page.route("**/*", dropActions);
    await page.goto(path);
    await expect(problem, path).toBeVisible({ timeout: COLLECTION_WAIT_MS });
    await expect(importLink, path).toHaveCount(0);
    await page.unroute("**/*", dropActions);
    await again.click();
    await expect(problem, path).toHaveCount(0);
  }
});

test("a card back whose art never comes is a plain one, not a broken picture", async ({ page }) => {
  await page.route(/card_back/, (route) => route.abort());
  await page.goto("/upgrade");
  await pickSampleDeck(page);
  await page.getByRole("button", { name: "Analyze deck" }).click();
  const shuffle = page.locator("[data-shuffle]").first();
  await expect(shuffle.locator(".card-back-plain")).toHaveCount(5);
  await expect(shuffle.locator("img")).toHaveCount(0);
});

test("every screen draws the card back from one file the browser keeps", async ({ page }) => {
  const asked = new Set<string>();
  page.on("request", (request) => {
    if (request.url().includes("card_back")) asked.add(request.url());
  });
  for (const path of ["/", "/upgrade", "/build", "/collection"]) await page.goto(path, { waitUntil: "load" });
  expect([...asked]).toEqual([new URL("/card_back.webp", page.url()).href]);
  const art = await page.request.get("/card_back.webp");
  expect(art.headers()["cache-control"]).toBe("public, max-age=31536000, immutable");
});
