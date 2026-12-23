import {
  CRAWLER_UA,
  FIX_MOVE,
  expect,
  headMeta,
  openCorrection,
  swapOut,
  openReview,
  leaveSwap,
  openSwap,
  test,
  toDeckbuilder,
  type Page,
} from "./fixtures";
import { mailpit, signIn } from "./mailpit";

/** The open deck's menu in the deck bar, named for whether the deck has reached the account ("Saved deck: Saved"). */
const savedDeckMenu = (page: Page) => page.getByRole("button", { name: /^Saved deck: / });
/** Opens the deck page from the open deck's menu. */
async function openDeckPage(page: Page) {
  await savedDeckMenu(page).click();
  await page.getByRole("menuitem", { name: "Deck page" }).click();
}

/** A saved deck's own page, by its address. */
const DECK_PAGE_URL = /\/decks\/[^/]+\/[A-Za-z0-9]{8,32}$/;

/**
 * Saving a deck lands on its own page; its Edit opens the deckbuilder, at the address it keeps from then on, with
 * nothing left to write. A new account has no collection, so saving goes straight through; an existing collection may
 * prompt about missing cards.
 */
async function expectEditor(page: Page) {
  const prompt = page.getByRole("dialog", { name: /\d+ (?:card isn't|cards aren't) in your collection/ });
  await expect(prompt.or(page.getByRole("link", { name: "Edit", exact: true }))).toBeVisible({ timeout: 30_000 });
  if (await prompt.isVisible()) await prompt.getByRole("button", { name: "Save", exact: true }).click();
  await page.waitForURL(DECK_PAGE_URL, { timeout: 30_000 });
  await page.getByRole("link", { name: "Edit", exact: true }).click();
  await page.waitForURL(/\/decks\/[^/]+\/[A-Za-z0-9]{8,32}\/edit$/, { timeout: 30_000 });
  // "All changes saved" is a toast after each save, not a standing line, so the editor is known by its Upgrade link.
  await expect(page.getByRole("link", { name: "Upgrade this deck" })).toBeVisible({ timeout: 30_000 });
}

// Saving needs an account, so these run only where the local mail catcher is up.
test.skip(!mailpit, "set E2E_MAILPIT_URL to run the saved deck checks");

test("signed out, the deck list asks you to sign in", async ({ page }) => {
  await page.goto("/decks");
  await page.waitForURL(/\/sign-in/);
  expect(new URL(page.url()).searchParams.get("next")).toBe("/decks");
});

test("saves a deck with its last edit, the deckbuilder saves every change, and the list copies and deletes", async ({ page, request }) => {
  const email = `decks-${Date.now()}@test.invalid`;
  await signIn(page, request, email, "/decks");

  // A fresh account has nothing saved.
  await expect(page.getByRole("heading", { name: "No decks saved yet." })).toBeVisible();

  // Build a deck in the tool and save it.
  await page.goto("/upgrade");
  await page.getByRole("button", { name: "Use sample deck" }).click();
  await page.getByRole("button", { name: "Analyze deck" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Not now" })
    .click({ timeout: 10_000 })
    .catch(() => undefined);

  // The round's Save opens the deckbuilder with the name form up.
  const recs = await toDeckbuilder(page);
  // Take a card out and save at once, well inside the pause before the edit would reach the decklist on its own.
  await recs.getByRole("region", { name: "Deck list" }).getByRole("button", { name: "Remove Sol Ring" }).click();
  const name = page.getByRole("textbox", { name: /deck name/i });
  await expect(name).toBeVisible();
  // The name is prefilled from the commander, so saving is one click.
  await expect(name).not.toHaveValue("");
  const deckName = await name.inputValue();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  // Fail here, not on the list, if the save itself was refused. Saving hands the deck to the tool, which says so.
  await expectEditor(page);
  // The saved deck has the edit made just before saving.
  const deckList = page.getByRole("region", { name: "Deck list" });
  const anyRemove = deckList.getByRole("button", { name: /^Remove / }).first();
  await expect(anyRemove).toBeVisible({ timeout: 30_000 });
  await expect(deckList.getByRole("button", { name: "Remove Sol Ring" })).toHaveCount(0);

  // Take another card out (both samples run Arcane Signet); the editor writes it back on its own.
  const signet = deckList.getByRole("button", { name: "Remove Arcane Signet" });
  await signet.click();
  await expect(signet).toHaveCount(0);
  await expect(page.getByText("All changes saved")).toBeVisible({ timeout: 30_000 });
  // Undo and redo still work after an autosave, and each goes through the same save path.
  await page.getByRole("button", { name: "Undo removing Arcane Signet" }).click();
  await expect(signet).toBeVisible();
  await expect(page.getByText("All changes saved")).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: "Redo removing Arcane Signet" }).click();
  await expect(signet).toHaveCount(0);
  await expect(page.getByText("All changes saved")).toBeVisible({ timeout: 30_000 });
  // The account has it: a fresh load no longer has the card.
  await page.reload();
  await expect(anyRemove).toBeVisible({ timeout: 30_000 });
  await expect(signet).toHaveCount(0);

  await page.goto("/decks");
  const list = page.getByRole("listitem");
  await expect(list).toHaveCount(1);

  await expect(page.getByRole("link", { name: deckName, exact: true })).toBeVisible();

  // A mouse shows a tile's actions by hovering it (a touch, by a first tap or the tile's ⋯ button). Copy.
  await page.getByRole("link", { name: deckName, exact: true }).hover();
  await page
    .getByRole("button", { name: /^Copy / })
    .first()
    .click();
  await expect(page.getByRole("listitem")).toHaveCount(2);
  const copy = page.getByRole("link", { name: `${deckName} (copy)`, exact: true });
  await expect(copy).toBeVisible();

  // Delete, which confirms first.
  page.once("dialog", (d) => void d.accept());
  // Off the grid first: the copy took the first tile's place under the pointer, and only a move selects it.
  await page.mouse.move(0, 0);
  await copy.hover();
  await page.getByRole("button", { name: `Delete ${deckName} (copy)`, exact: true }).click();
  await expect(page.getByRole("listitem")).toHaveCount(1);
});

test("a saved deck has its own page, and hiding it keeps strangers out", async ({ page, request, browser }) => {
  const email = `deckpage-${Date.now()}@test.invalid`;
  await signIn(page, request, email, "/decks");

  await page.goto("/upgrade");
  await page.getByRole("button", { name: "Use sample deck" }).click();
  await page.getByRole("button", { name: "Analyze deck" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Not now" })
    .click({ timeout: 10_000 })
    .catch(() => undefined);
  await toDeckbuilder(page);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expectEditor(page);

  await page.goto("/decks");
  await page.getByRole("listitem").getByRole("link").first().click();
  // /decks/<commander-slug>/<code>: the code identifies the deck, the slug is decoration.
  await page.waitForURL(/\/decks\/[^/]+\/[A-Za-z0-9]{8,32}$/);
  const url = page.url();

  // The deck's cards are on the page, grouped by type.
  await expect(page.getByRole("heading", { name: "Lands", level: 2 })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("heading", { name: "Creatures", level: 2 })).toBeVisible();
  const builtSwitch = page.getByRole("switch", { name: "Built" });
  await expect(builtSwitch).toBeVisible();
  await expect(builtSwitch).not.toBeChecked();

  // A new deck is public, so a signed-out visitor can read it.
  const stranger = await browser.newContext();
  const strangerPage = await stranger.newPage();
  const asPublic = await strangerPage.goto(url);
  expect(asPublic?.status()).toBe(200);
  await expect(strangerPage.getByRole("link", { name: "Report it" })).toBeVisible();
  await expect(strangerPage.getByRole("switch", { name: "Built" })).toHaveCount(0);
  // Anyone who can see the page can download it, with the commander on its own board.
  const exportUrl = `${url}/export?format=csv`;
  const publicCsv = await stranger.request.get(exportUrl);
  expect(publicCsv.status()).toBe(200);
  expect(publicCsv.headers()["content-disposition"]).toMatch(/^attachment; filename=".+\.csv"$/);
  const csv = await publicCsv.text();
  expect(csv.split("\r\n")[0]).toBe("Quantity,Name,Set code,Collector number,Board");
  expect(csv).toMatch(/,commander\r\n/);
  expect(csv).toContain("Sol Ring");
  // A site's list comes from the same address; an unknown destination is refused.
  const siteUrl = `${url}/export?format=moxfield`;
  const siteList = await stranger.request.get(siteUrl);
  expect(siteList.status()).toBe(200);
  expect(siteList.headers()["cache-control"]).toContain("no-store");
  expect(await siteList.text()).toMatch(/^Commander\n1 /);
  expect((await stranger.request.get(`${url}/export?format=other`)).status()).toBe(400);

  // Export copies for a site and offers the way there, without opening it.
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.getByRole("button", { name: "Export decklist" }).click();
  await page.getByRole("menuitem", { name: /^Moxfield/ }).click();
  const notice = page.getByRole("status").filter({ hasText: "Copied for Moxfield" });
  await expect(notice).toBeVisible();
  await expect(notice.getByRole("link", { name: "Open Moxfield" })).toHaveAttribute("target", "_blank");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(/^Commander\r?\n1 /);
  await notice.getByRole("button", { name: "Dismiss" }).click();
  await expect(notice).toBeHidden();

  // Its link preview names the deck and shows its plate.
  const deckName = (await page.locator("#deck-heading").innerText()).trim();
  const crawler = await browser.newContext({ userAgent: CRAWLER_UA });
  const crawlerPage = await crawler.newPage();
  await crawlerPage.goto(url);
  expect(await headMeta(crawlerPage, "og:title")).toBe(deckName);
  expect(await headMeta(crawlerPage, "og:image")).toContain(`${new URL(url).pathname}/opengraph-image`);

  // Hiding it takes the page away from everyone else.
  const publicSwitch = page.getByRole("switch", { name: "Public" });
  await expect(publicSwitch).toBeChecked();
  await publicSwitch.click();
  await expect(publicSwitch).not.toBeChecked({ timeout: 30_000 });
  const asPrivate = await strangerPage.goto(url);
  expect(asPrivate?.status()).toBe(404);
  // And the content must not leak either way.
  await expect(strangerPage.getByRole("heading", { name: "Lands", level: 2 })).toBeHidden();
  const leaked = await strangerPage.evaluate(() => document.body.innerText);
  expect(leaked).not.toContain("Sol Ring");
  // The download goes with the page.
  expect((await stranger.request.get(exportUrl)).status()).toBe(404);
  expect((await stranger.request.get(siteUrl)).status()).toBe(404);
  await stranger.close();
  // Nor its name through the link preview. A hidden deck 404s in proxy.ts, so its head is the not-found page's.
  await crawlerPage.goto(url);
  expect(await crawlerPage.locator("head").innerHTML()).not.toContain(deckName);
  expect(await headMeta(crawlerPage, "robots")).toContain("noindex");
  await crawler.close();
  // Its owner can still download it.
  const ownerText = await page.request.get(`${url}/export?format=txt`);
  expect(ownerText.status()).toBe(200);
  expect(await ownerText.text()).toMatch(/^Commander\n1 /);

  // The owner still sees it.
  await page.reload();
  await expect(page.getByRole("switch", { name: "Public" })).not.toBeChecked();
});

test("reopens a saved deck in the tool, and edits go back to it", async ({ page, request }) => {
  const email = `reopen-${Date.now()}@test.invalid`;
  await signIn(page, request, email, "/decks");

  await page.goto("/upgrade");
  await page.getByRole("button", { name: "Use sample deck" }).click();
  const decklist = await page.getByRole("textbox", { name: "Decklist" }).inputValue();
  await page.getByRole("button", { name: "Analyze deck" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Not now" })
    .click({ timeout: 10_000 })
    .catch(() => undefined);
  await toDeckbuilder(page);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expectEditor(page);

  // Come back to it from the list, by its own link rather than the deck page.
  await page.goto("/decks");
  await page.getByRole("listitem").first().hover();
  await page.getByRole("link", { name: /^Upgrade .* in the deck tool$/ }).click();
  await page.waitForURL(/\/upgrade\?deck=[A-Za-z0-9]{8,32}$/);

  await expect(savedDeckMenu(page)).toHaveAccessibleName("Saved deck: Saved", { timeout: 60_000 });
  // The deck came back analysed, not as an empty box.
  await expect(page.getByRole("region", { name: "Recommendations" })).toBeVisible({ timeout: 60_000 });

  // An edit is written back to the same deck, without another Save.
  await page.getByRole("button", { name: "Edit decklist" }).click();
  const box = page.getByRole("textbox", { name: "Decklist" });
  await box.fill(
    decklist
      .split("\n")
      .filter((line) => line.trim() !== "1 Sol Ring")
      .join("\n"),
  );
  await page.getByRole("button", { name: "Analyze deck" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Not now" })
    .click({ timeout: 10_000 })
    .catch(() => undefined);
  await expect(savedDeckMenu(page)).toHaveAccessibleName("Saved deck: Saved", { timeout: 60_000 });

  // And the stored deck really did change: the deck page is a card short, and no longer has the cut card.
  await openDeckPage(page);
  await page.waitForURL(/\/decks\/[^/]+\/[A-Za-z0-9]{8,32}$/);
  // Scoped to the deck page itself: a client navigation keeps the tool it came from in the DOM for a moment.
  const deckPage = page.getByRole("article");
  await expect(deckPage.getByRole("button", { name: "99/100 cards", exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(deckPage.getByText("Sol Ring")).toHaveCount(0);
});

test("saving a journey's result keeps the original, which the deck page compares and restores", async ({ page, request }) => {
  const email = `original-${Date.now()}@test.invalid`;
  await signIn(page, request, email, "/decks");

  // A short Chulane deck with one off-colour card, which Review's correction trades out.
  await page.goto("/upgrade");
  await page
    .getByRole("textbox", { name: "Decklist" })
    .fill(
      ["Commander", "1 Chulane, Teller of Tales", "", "Deck", "1 Sol Ring", "1 Arcane Signet", "1 Lightning Bolt", "1 Command Tower"].join(
        "\n",
      ),
    );
  await page.getByRole("button", { name: "Analyze deck" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Not now" })
    .click({ timeout: 10_000 })
    .catch(() => undefined);

  const recs = page.getByRole("region", { name: "Recommendations" });
  const steps = recs.getByRole("navigation", { name: "Deck upgrade steps" });
  // On the real catalog so few cards can read as a higher bracket than the one picked, which asks first.
  const bracketWarning = page.getByRole("dialog", { name: /^Deck Bracket/ });
  await expect(steps.or(bracketWarning)).toBeVisible({ timeout: 60_000 });
  if (await bracketWarning.isVisible()) await bracketWarning.getByRole("button", { name: "Proceed" }).click();
  await expect(steps).toBeVisible({ timeout: 60_000 });
  // The deck is short of 100, so leaving Add asks first.
  await openReview(page);
  await openCorrection(page, "Find a replacement");
  await recs
    .getByRole("region", FIX_MOVE)
    .getByRole("button", { name: swapOut("Lightning Bolt") })
    .click({ timeout: 60_000 });
  await openSwap(page);
  await leaveSwap(page);

  // Save from Finish opens the name form in the editor, prefilled.
  await recs.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByRole("button", { name: "Save", exact: true }).click({ timeout: 60_000 });
  await expectEditor(page);

  // The deck page shows what changed since the original. The editor links to it from its header.
  await page.getByRole("link", { name: "Deck page", exact: true }).click();
  await page.waitForURL(/\/decks\/[^/]+\/[A-Za-z0-9]{8,32}$/);
  const changes = page.getByRole("region", { name: "Changelog" });
  await expect(changes).toBeVisible({ timeout: 30_000 });
  await expect(changes.getByRole("list", { name: "Cards taken out since the original" }).getByText("Lightning Bolt")).toBeVisible();

  // Restoring puts the original back, after asking.
  await changes.getByRole("button", { name: "Restore original" }).click();
  await changes.getByRole("button", { name: "Restore original" }).click();
  await expect(changes.getByText(/matches the list it started from/)).toBeVisible({ timeout: 30_000 });
  // Next keeps the editor mounted but hidden, with its own copy of the card: only a shown one counts.
  await expect(page.getByRole("article").getByText("Lightning Bolt").filter({ visible: true }).first()).toBeVisible();
});

test("signed out, the deckbuilder asks you to sign in", async ({ page }) => {
  await page.goto("/decks/some-commander/abcdefgh1234/edit");
  await page.waitForURL(/\/sign-in/);
  expect(new URL(page.url()).searchParams.get("next")).toBe("/decks/some-commander/abcdefgh1234/edit");
});

test("saving asks to add the cards the collection lacks, and explicit add adds them", async ({ page, request }) => {
  const email = `owned-${Date.now()}@test.invalid`;
  await signIn(page, request, email, "/decks");

  await page.goto("/collection/import");
  await page.getByLabel("Collection import", { exact: true }).fill("1 Arcane Signet");
  await page.getByRole("button", { name: "Import collection" }).click();
  const summary = page.getByRole("region", { name: "Saved collection" });
  await expect(summary.getByText(/Saved to your account/)).toBeVisible({ timeout: 30_000 });

  await page.goto("/upgrade");
  await page.getByRole("button", { name: "Use sample deck" }).click();
  await page.getByRole("button", { name: "Analyze deck" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Not now" })
    .click({ timeout: 10_000 })
    .catch(() => undefined);
  await toDeckbuilder(page);
  await page.getByRole("button", { name: "Save", exact: true }).click();

  const prompt = page.getByRole("dialog", { name: /\d+ (?:card isn't|cards aren't) in your collection/ });
  await expect(prompt.getByText("Sol Ring")).toBeVisible({ timeout: 30_000 });
  await prompt.getByRole("button", { name: "I own these — add them and save" }).click();
  await page.waitForURL(DECK_PAGE_URL, { timeout: 30_000 });

  // The new account now owns the deck's cards.
  await page.goto("/collection");
  await expect(page.getByText("Sol Ring").first()).toBeVisible({ timeout: 30_000 });
});

test("a saved deck shows its owner's collection coverage in its deckbuilder, not on its page", async ({ page, request }) => {
  await signIn(page, request, `deckcoverage-${Date.now()}@test.invalid`, "/collection/import");
  await page.getByLabel("Collection import", { exact: true }).fill("1 Sol Ring\n1 Command Tower");
  await page.getByRole("button", { name: "Import collection", exact: true }).click();
  await expect(page.getByText(/Saved to your account/)).toBeVisible({ timeout: 30_000 });

  await page.goto("/upgrade");
  await page.getByRole("button", { name: "Use sample deck" }).click();
  await page.getByRole("button", { name: "Analyze deck" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Not now" })
    .click({ timeout: 10_000 })
    .catch(() => undefined);
  await toDeckbuilder(page);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expectEditor(page);

  // The deckbuilder's summary row carries it.
  await expect(page.getByRole("button", { name: /available/ })).toBeVisible({ timeout: 30_000 });

  await page.goto("/decks");
  await page.getByRole("listitem").getByRole("link").first().click();
  await page.waitForURL(/\/decks\/[^/]+\/[A-Za-z0-9]{8,32}$/);
  // The deck page's header already gives the card count, so the page leaves the coverage to the deckbuilder.
  await expect(page.getByRole("heading", { name: "Lands", level: 2 })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("button", { name: /available/ })).toHaveCount(0);
});

test("a saved deck page offers its missing cards to buy", async ({ page, request, browser }) => {
  await signIn(page, request, `deckshop-${Date.now()}@test.invalid`, "/collection/import");
  await page.getByLabel("Collection import", { exact: true }).fill("1 Sol Ring\n1 Command Tower");
  await page.getByRole("button", { name: "Import collection", exact: true }).click();
  await expect(page.getByText(/Saved to your account/)).toBeVisible({ timeout: 30_000 });

  await page.goto("/upgrade");
  await page.getByRole("button", { name: "Use sample deck" }).click();
  await page.getByRole("button", { name: "Analyze deck" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Not now" })
    .click({ timeout: 10_000 })
    .catch(() => undefined);
  await toDeckbuilder(page);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expectEditor(page);
  await page.goto("/decks");
  await page.getByRole("listitem").getByRole("link").first().click();
  await page.waitForURL(/\/decks\/[^/]+\/[A-Za-z0-9]{8,32}$/);
  const url = page.url();

  // The owner's collection holds Sol Ring, so the list leaves it out; basics are never listed. The panel leads with
  // the count, the total and Buy; the lines open under "Show the N cards".
  const missing = page.getByRole("region", { name: "Complete This Deck!" });
  await expect(missing).toBeVisible({ timeout: 30_000 });
  await expect(missing.getByText(/^\d+ cards? missing from your collection\.$/)).toBeVisible();
  // Buy names its store: whichever is on and has the lowest total.
  await expect(missing.getByRole("link", { name: /^\$[\d,.]+ on (TCGplayer|Mana Pool|Card Kingdom)$/ })).toHaveAttribute(
    "rel",
    /sponsored/,
  );
  // Assemble partners Buy; the owner has a collection, so the header offers no upload.
  await expect(missing.getByRole("link", { name: "Assemble", exact: true })).toHaveAttribute("href", /\/assemble$/);
  await expect(page.getByRole("link", { name: "Upload collection" })).toHaveCount(0);
  await missing.getByRole("button", { name: /^Show the \d+ cards?$/ }).click();
  await expect(missing.getByText("Sol Ring", { exact: true })).toBeHidden();

  // A stranger with no collection is offered the whole deck, the upload as the header's pill, and Edit through sign-in.
  const stranger = await browser.newContext();
  const strangerPage = await stranger.newPage();
  await strangerPage.goto(url);
  const whole = strangerPage.getByRole("region", { name: "Build this Deck!" });
  await expect(whole).toBeVisible({ timeout: 30_000 });
  await expect(whole.getByRole("link", { name: "Assemble", exact: true })).toBeVisible();
  await expect(strangerPage.getByRole("link", { name: "Upload collection" })).toHaveAttribute("href", /collection\/import/);
  await expect(strangerPage.getByRole("link", { name: "Edit", exact: true })).toHaveAttribute("href", /sign-in\?next=.*edit%3D1/);
  await whole.getByRole("button", { name: /^Show the \d+ cards?$/ }).click();
  await expect(whole.getByText("Sol Ring", { exact: true })).toBeVisible();
  await stranger.close();
});
