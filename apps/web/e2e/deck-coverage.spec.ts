import {
  FIX_MOVE,
  clearCollectionFromPage,
  expect,
  fillDecklist,
  openCorrection,
  swapOut,
  openReview,
  test,
  toDeckbuilder,
  type Page,
} from "./fixtures";

const DECK = [
  "Commander",
  "1 Chulane, Teller of Tales",
  "",
  "Deck",
  "2 Sol Ring",
  "1 Arcane Signet",
  "1 Cultivate",
  "1 Counterspell",
  "1 Swords to Plowshares",
  "1 Lightning Bolt",
  "1 Command Tower",
].join("\n");
// The collection fixture imports Sol Ring after its commander.
const SOL_RING_ROW_NO = 2;
// One increment of the imported Sol Ring must persist as two copies.
const EDITED_SOL_RING_QUANTITY_COPIES = 2;
// Allow the same persistence window as the saved collection UI before leaving the editor.
const COLLECTION_PERSIST_TIMEOUT_MS = 30_000;
// The optional commander lookup prompt appears immediately after analysis.
const OPTIONAL_LOOKUP_TIMEOUT_MS = 3_000;
// The phone viewport the swipe layout is budgeted for.
const PHONE_VIEWPORT_WIDTH_PX = 390;
const PHONE_VIEWPORT_HEIGHT_PX = 844;
// The desktop viewport exercises the wide swipe and keyboard controls.
const DESKTOP_VIEWPORT_WIDTH_PX = 1440;
const DESKTOP_VIEWPORT_HEIGHT_PX = 900;

async function expectPersistedSolRingQuantity(page: Page) {
  await expect
    .poll(
      () =>
        page.evaluate(async (ringRowNo) => {
          const db = await new Promise<IDBDatabase>((resolve, reject) => {
            const request = indexedDB.open("mtg-deck-rec", 1);
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
          });
          try {
            return await new Promise<number | undefined>((resolve, reject) => {
              const transaction = db.transaction("collection", "readonly");
              const request = transaction.objectStore("collection").get("current");
              let quantity: number | undefined;
              request.onsuccess = () => {
                const stored = request.result as { rows: { rowNo: number; quantity: number }[] } | undefined;
                quantity = stored?.rows.find((row) => row.rowNo === ringRowNo)?.quantity;
              };
              transaction.oncomplete = () => resolve(quantity);
              transaction.onerror = () => reject(transaction.error);
              transaction.onabort = () => reject(transaction.error);
            });
          } finally {
            db.close();
          }
        }, SOL_RING_ROW_NO),
      { timeout: COLLECTION_PERSIST_TIMEOUT_MS },
    )
    .toBe(EDITED_SOL_RING_QUANTITY_COPIES);
}

async function importCollection(page: Page) {
  await page.goto("/collection/import");
  await page.getByLabel("Collection import", { exact: true }).fill("1 Chulane, Teller of Tales\n1 Sol Ring");
  await page.getByRole("button", { name: "Import collection" }).click();
  await expect(page.getByRole("region", { name: "Saved collection" })).toBeVisible({ timeout: 30_000 });
}

async function analyze(page: Page) {
  await page.goto("/upgrade");
  await fillDecklist(page, DECK);
  await page.getByRole("button", { name: "Analyze deck" }).click();
  const recs = page.getByRole("region", { name: "Recommendations" });
  await expect(recs).toBeVisible({ timeout: 60_000 });
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Not now" })
    .click({ timeout: OPTIONAL_LOOKUP_TIMEOUT_MS })
    .catch(() => undefined);
  return recs;
}

test("coverage stays absent without a collection", async ({ page }) => {
  const recs = await analyze(page);
  await expect(recs.getByRole("button", { name: /available:.*owned/ })).toHaveCount(0);
});

test("browser quantities and a live round update the two-line summary and the keyboard sheet", async ({ page }) => {
  await page.setViewportSize({ width: PHONE_VIEWPORT_WIDTH_PX, height: PHONE_VIEWPORT_HEIGHT_PX });
  await importCollection(page);

  const recs = await analyze(page);
  const trigger = recs.getByRole("button", { name: /available:.*owned/ });
  await expect(trigger).toHaveText("2/9 available", { timeout: 60_000 });
  const move = recs.getByRole("region", FIX_MOVE);
  const swapControl = move.getByRole("button", { name: swapOut("Lightning Bolt") });
  const skipControl = move.getByRole("button", { name: /^Skip swapping Lightning Bolt for / });
  await trigger.focus();
  await page.keyboard.press("Enter");
  const sheet = page.getByRole("dialog", { name: "Your collection and this deck" });
  await expect(sheet).toBeVisible();
  await expect(sheet.getByText("1× Sol Ring")).toHaveCount(2);
  await expect(sheet.getByRole("region", { name: "Not owned" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();

  // Both imported card ids remain the same; changing only a quantity must refresh the deck tool's input.
  await page.goto("/collection");
  await page.getByRole("button", { name: "Edit collection" }).click();
  await page.getByRole("button", { name: "One more Sol Ring" }).click();
  await expect(page.getByLabel("2 copies of Sol Ring")).toBeVisible();
  await expectPersistedSolRingQuantity(page);
  // Returning to the tool offers the remembered deck before its editor is accessible.
  await page.goto("/upgrade");
  await page
    .getByRole("dialog", { name: "Continue with Chulane, Teller of Tales?" })
    .getByRole("button", { name: "Yes", exact: true })
    .click();
  await expect(recs).toBeVisible();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Not now" })
    .click({ timeout: OPTIONAL_LOOKUP_TIMEOUT_MS })
    .catch(() => undefined);
  await expect(trigger).toHaveText("3/9 available", { timeout: 60_000 });
  await expect(trigger).toHaveAttribute("aria-label", /3 owned, 0 stand-in, 0 basic lands, 0 conflicts, 6 missing/);

  // Check desktop controls on a correction: the rule break's, where the off-colour Bolt goes out. The deck is short of
  // 100, so leaving Add asks first.
  await openReview(page);
  await openCorrection(page, "Find a replacement");
  await page.setViewportSize({ width: DESKTOP_VIEWPORT_WIDTH_PX, height: DESKTOP_VIEWPORT_HEIGHT_PX });
  await expect(swapControl).toBeVisible({ timeout: 60_000 });
  await expect(swapControl).toBeInViewport();
  await expect(skipControl).toBeVisible();
  await expect(skipControl).toBeInViewport();
  await trigger.focus();
  await page.keyboard.press("Space");
  await expect(sheet).toBeVisible();
  await expect(sheet.getByText("1× Lightning Bolt").first()).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  await page.setViewportSize({ width: PHONE_VIEWPORT_WIDTH_PX, height: PHONE_VIEWPORT_HEIGHT_PX });

  // A correction changes the deck the summary reads: Bolt goes out for a card that is legal here, one for one.
  await swapControl.click();
  await expect(swapControl).toBeHidden({ timeout: 60_000 });
  await expect(trigger).toHaveText(/^\d\/9 available$/, { timeout: 60_000 });
  await trigger.click();
  await expect(sheet).toBeVisible();
  await expect(sheet.getByText("1× Lightning Bolt")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  // Undo puts Bolt back, and the summary with it.
  await recs.getByRole("group", { name: "This round" }).getByRole("button", { name: "Undo" }).click();
  await expect(trigger).toHaveText("3/9 available", { timeout: 60_000 });

  // Save opens the deckbuilder, which has no summary; cancelling the save goes back to Upgrade, and it returns.
  await toDeckbuilder(page);
  await expect(trigger).toHaveCount(0);
  await recs.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(trigger).toHaveText("3/9 available", { timeout: 60_000 });
});

test("same-tab quantity-only source notification refreshes live coverage", async ({ page }) => {
  await importCollection(page);
  const recs = await analyze(page);
  const trigger = recs.getByRole("button", { name: /available:.*owned/ });
  await expect(trigger).toHaveText("2/9 available", { timeout: 60_000 });

  // Edit the existing IndexedDB row without changing the set of card ids, then use the same notification as hand edits.
  await page.evaluate(async (ringRowNo) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("mtg-deck-rec", 1);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      await new Promise<void>((resolve, reject) => {
        const transaction = db.transaction("collection", "readwrite");
        const store = transaction.objectStore("collection");
        const request = store.get("current");
        request.onsuccess = () => {
          const stored = request.result;
          // The import above puts Sol Ring in its second parsed row.
          const ring = stored.rows.find((row: { rowNo: number }) => row.rowNo === ringRowNo);
          ring.quantity = 2;
          store.put(stored, "current");
        };
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error);
      });
    } finally {
      db.close();
    }
    window.dispatchEvent(new Event("mtg-deck-rec:collection-changed"));
  }, SOL_RING_ROW_NO);

  await expect(trigger).toHaveText("3/9 available", { timeout: 60_000 });
});

test("cross-tab edits and clearing the collection are read again on focus", async ({ page, context }) => {
  await importCollection(page);
  const recs = await analyze(page);
  const trigger = recs.getByRole("button", { name: /available:.*owned/ });
  await expect(trigger).toHaveText("2/9 available", { timeout: 60_000 });

  const other = await context.newPage();
  await other.goto("/collection");
  await other.getByRole("button", { name: "Edit collection" }).click();
  await other.getByRole("button", { name: "One more Sol Ring" }).click();
  await expect(other.getByLabel("2 copies of Sol Ring")).toBeVisible();
  await expectPersistedSolRingQuantity(other);
  await other.reload();
  await expect(other.getByText("×2")).toBeVisible({ timeout: 30_000 });

  await page.bringToFront();
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(trigger).toHaveText("3/9 available", { timeout: 60_000 });

  await clearCollectionFromPage(other);
  await page.bringToFront();
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(trigger).toHaveCount(0);
  await other.close();
});

test("a pasted deck whose missing cards cost more than Max to spend warns, and Raise starts the round on the new budget", async ({
  page,
}) => {
  await importCollection(page);
  await page.goto("/upgrade");
  await fillDecklist(page, DECK);
  // The collection lacks a Sol Ring and every other main-deck card: far more than $1.
  await page.getByRole("textbox", { name: "Max to spend" }).fill("1");
  await page.getByRole("button", { name: "Analyze deck" }).click();
  const warning = page.getByRole("dialog", { name: "Over budget" });
  await expect(warning).toBeVisible({ timeout: 60_000 });
  await expect(warning.getByText(/^Cards you don't own cost \$[\d,]+\.\d{2} \(.+\), over your \$1\.00 budget\.$/)).toBeVisible();
  const raise = warning.getByRole("button", { name: /^Raise to \$[\d,]+\.00$/ });
  const raised = Number(/\$([\d,]+)\.00/.exec(await raise.innerText())?.[1]?.replace(/,/g, ""));
  expect(raised).toBeGreaterThan(1);
  await raise.click();
  await expect(warning).toBeHidden();
  await expect(page.getByRole("navigation", { name: "Deck upgrade steps" })).toBeVisible({ timeout: 60_000 });
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Not now" })
    .click({ timeout: OPTIONAL_LOOKUP_TIMEOUT_MS })
    .catch(() => undefined);

  // The Deck stats sheet's Budget shows the raised amount, and the cart is within it.
  await page.getByRole("button", { name: /^Deck stats/ }).click();
  const sheet = page.getByRole("dialog", { name: "Deck stats" });
  await sheet.getByRole("button", { name: /^Budget:/ }).click();
  const budget = page.getByRole("dialog", { name: "Budget" });
  await expect(budget.getByRole("textbox", { name: "Max to spend" })).toHaveValue(String(raised));
  await expect(budget.getByText("Over budget")).toHaveCount(0);
});
