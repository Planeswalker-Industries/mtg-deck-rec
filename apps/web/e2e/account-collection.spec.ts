import { clearCollectionFromPage, expect, finishCollectionEdits, test, type Page, type Route } from "./fixtures";
import { mailpit, signIn } from "./mailpit";

/** Real local catalog and account actions can take half a minute to finish. */
const SYNC_WAIT_MS = 30_000;
/** The race includes sign-in and two real account imports, so allow three minutes. */
const SYNC_TEST_TIMEOUT_MS = 180_000;
/** Distinct totals identify stale browser rows versus the committed replacement. */
const STALE_BROWSER_COPIES = 3;
/** Two replacement copies make the stale merge's addition observable. */
const REPLACEMENT_COPIES = 2;

/** Whether this browser still holds a collection in IndexedDB. */
const hasBrowserCopy = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<boolean>((resolve) => {
        const open = indexedDB.open("mtg-deck-rec", 1);
        open.onupgradeneeded = () => open.result.createObjectStore("collection");
        open.onerror = () => resolve(false);
        open.onsuccess = () => {
          const get = open.result.transaction("collection").objectStore("collection").get("current");
          get.onsuccess = () => resolve(get.result !== undefined);
          get.onerror = () => resolve(false);
        };
      }),
  );

test("signed in, Cards I own imports into the account inside the build form, and the commander stays", async ({ page, request }) => {
  test.skip(!mailpit, "needs the local mail catcher (E2E_MAILPIT_URL)");
  test.skip(!process.env.E2E_LOCAL_DATA, "account imports match against the real catalog (E2E_LOCAL_DATA)");
  await signIn(page, request, `build-start-${Date.now()}@test.local`, "/build");
  const from = page.getByRole("group", { name: "Build from" });
  await expect(from.getByRole("button", { name: "Any card" })).toHaveAttribute("aria-pressed", "true", { timeout: SYNC_WAIT_MS });
  await page.getByRole("combobox", { name: "Commander", exact: true }).fill("Chulane");
  await page
    .getByRole("option", { name: /Chulane/ })
    .first()
    .click({ timeout: SYNC_WAIT_MS });
  await page.getByRole("combobox", { name: "Bracket" }).click();
  await page.getByRole("option", { name: /^2/ }).click();

  await from.getByRole("button", { name: "Cards I own" }).click();
  await page.getByRole("textbox", { name: "Your collection" }).fill("1 Chulane, Teller of Tales\n3 Sol Ring");
  await page.getByRole("button", { name: "Add my cards" }).click();
  await expect(page.getByText("2 different cards in your collection")).toBeVisible({ timeout: SYNC_WAIT_MS });
  await expect(page.getByRole("combobox", { name: "Bracket" })).toHaveText(/^2/);
  await expect(page.getByText("Chulane, Teller of Tales").first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Build deck" })).toBeEnabled();
  // In the account, not held by the browser.
  expect(await hasBrowserCopy(page)).toBe(false);
  await page.goto("/collection/import");
  const summary = page.getByRole("region", { name: "Saved collection" });
  await expect(summary.getByText(/Saved to your account/)).toBeVisible({ timeout: SYNC_WAIT_MS });
  await expect(summary.locator("dd").nth(1)).toHaveText("4");
});

test("a collection imported before signing in moves to the account and drives owned-only suggestions", async ({ page, request }) => {
  test.skip(!mailpit, "needs the local mail catcher (E2E_MAILPIT_URL)");
  test.setTimeout(180_000);
  const summary = page.getByRole("region", { name: "Saved collection" });
  const copies = summary.locator("dd").nth(1);

  await page.goto("/collection/import");
  await page.getByLabel("Collection import", { exact: true }).fill("3 Sol Ring");
  await page.getByRole("button", { name: "Import collection" }).click();
  await expect(summary.getByText(/Saved in this browser until/)).toBeVisible({ timeout: 30_000 });

  await signIn(page, request, `e2e-collection-${Date.now()}@example.com`, "/collection/import");
  await expect(summary.getByText(/Saved to your account/)).toBeVisible({ timeout: 30_000 });
  await expect(copies).toHaveText("3");
  expect(await hasBrowserCopy(page)).toBe(false);

  await page.reload();
  await expect(summary.getByText(/Saved to your account/)).toBeVisible({ timeout: 30_000 });

  await page.goto("/upgrade");
  await page.getByRole("button", { name: "Use sample deck" }).click();
  await page.getByRole("button", { name: "Analyze deck" }).click();
  const recs = page.getByRole("region", { name: "Recommendations" });
  await expect(recs).toBeVisible({ timeout: 60_000 });
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Not now" })
    .click({ timeout: 3_000 })
    .catch(() => undefined);

  // With a collection, suggestions put owned cards first until the player asks for owned cards only.
  const collectionMode = page.getByRole("combobox", { name: "My collection" });
  await expect(collectionMode).toHaveText("Owned first");
  await collectionMode.click();
  await page.getByRole("option", { name: "Owned only" }).click();
  await expect(collectionMode).toHaveText("Owned only");

  await page.goto("/collection/import");
  await page.getByRole("radio", { name: "Replace my collection", exact: true }).check();
  await page.getByLabel("Replace with a new export").fill("2 Arcane Signet\n1 Definitely Not A Real Card");
  await page.getByRole("button", { name: "Replace collection" }).click();
  await expect(summary.getByText("1 line didn't match a card")).toBeVisible({ timeout: 30_000 });
  await expect(copies).toHaveText("2");

  await clearCollectionFromPage(page);
  await page.reload();
  await expect(page.getByRole("heading", { name: "No collection yet" })).toBeVisible({ timeout: 30_000 });
});

test("edits an account collection by hand, and the edits stay", async ({ page, request }) => {
  test.skip(!mailpit, "needs the local mail catcher (E2E_MAILPIT_URL)");
  await signIn(page, request, `e2e-edit-collection-${Date.now()}@example.com`, "/collection/import");
  await page.getByLabel("Collection import", { exact: true }).fill("2 Sol Ring");
  await page.getByRole("button", { name: /Import collection|Replace collection/ }).click();
  const summary = page.getByRole("region", { name: "Saved collection" });
  await expect(summary.getByText(/Saved to your account/)).toBeVisible({ timeout: 30_000 });

  await page.goto("/collection");
  await page.getByRole("button", { name: "Edit collection" }).click({ timeout: 30_000 });
  await page.getByRole("button", { name: "One fewer Sol Ring" }).click();
  await page.getByRole("searchbox", { name: "Card to add" }).fill("Arcane Signet");
  await page.getByRole("list", { name: "Cards to add" }).getByRole("button", { name: "Add Arcane Signet" }).click({ timeout: 30_000 });
  await finishCollectionEdits(page);

  await page.reload();
  const artifacts = page.getByRole("list", { name: "Artifacts" });
  await expect(artifacts.getByText("Arcane Signet")).toBeVisible({ timeout: 30_000 });
  await expect(artifacts.getByText("Sol Ring")).toBeVisible();
  await expect(artifacts.getByText("×2")).toHaveCount(0);
});

test("an old browser sync cannot restore rows after an explicit account replacement", async ({ page, context, request }) => {
  test.skip(!mailpit, "needs the local mail catcher (E2E_MAILPIT_URL)");
  test.setTimeout(SYNC_TEST_TIMEOUT_MS);
  await page.goto("/collection/import");
  await page.getByLabel("Collection import", { exact: true }).fill(`${STALE_BROWSER_COPIES} Sol Ring`);
  await page.getByRole("button", { name: "Import collection", exact: true }).click();
  await expect(page.getByRole("region", { name: "Saved collection" })).toBeVisible({ timeout: SYNC_WAIT_MS });

  let releaseSync!: () => void;
  let markHeld!: () => void;
  const release = new Promise<void>((resolve) => {
    releaseSync = resolve;
  });
  const held = new Promise<void>((resolve) => {
    markHeld = resolve;
  });
  let intercepted = false;
  // Hold the real merge before it reaches the local server, not a mocked successful write.
  await page.route("**/*", async (route) => {
    const actionRequest = route.request();
    const body = actionRequest.postData() ?? "";
    if (
      !intercepted &&
      actionRequest.headers()["next-action"] &&
      body.includes('"mode":"merge"') &&
      body.includes(`"quantity":${STALE_BROWSER_COPIES}`)
    ) {
      intercepted = true;
      markHeld();
      await release;
    }
    await route.continue();
  });

  try {
    await signIn(page, request, `e2e-replace-sync-${Date.now()}@example.com`, "/collection/import");
    await expect.poll(() => intercepted, { timeout: SYNC_WAIT_MS }).toBe(true);
    await held;
    // A second tab asks for a replacement while the first tab's move is held: it queues behind the move.
    const replacement = await context.newPage();
    await replacement.goto("/collection/import?next=%2Fupgrade");
    await replacement.getByRole("radio", { name: "Replace my collection", exact: true }).check();
    await replacement.getByLabel("Replace with a new export").fill(`${REPLACEMENT_COPIES} Arcane Signet`);
    await replacement.getByRole("button", { name: "Replace collection", exact: true }).click();
    await expect(replacement.getByText("Waiting for another upload of your collection to finish")).toBeVisible({ timeout: SYNC_WAIT_MS });

    // Once the old move lands, the replacement runs after it, so the replaced cards stay gone.
    releaseSync();
    const replacementSummary = replacement.getByRole("region", { name: "Saved collection" });
    await expect(replacementSummary.getByText("Replaced your collection", { exact: true })).toBeVisible({ timeout: SYNC_WAIT_MS });
    await expect(replacementSummary.locator("dd").nth(1)).toHaveText(String(REPLACEMENT_COPIES));
    expect(await hasBrowserCopy(replacement)).toBe(false);
    await page.reload();
    await expect(page.getByRole("region", { name: "Saved collection" }).getByText(/Saved to your account/)).toBeVisible({
      timeout: SYNC_WAIT_MS,
    });
    await expect(page.getByRole("region", { name: "Saved collection" }).locator("dd").nth(1)).toHaveText(String(REPLACEMENT_COPIES));
    await replacement.reload();
    await expect(replacementSummary.locator("dd").nth(1)).toHaveText(String(REPLACEMENT_COPIES), { timeout: SYNC_WAIT_MS });
    await replacement.goto("/collection");
    await expect(replacement.getByRole("list", { name: "Artifacts" }).getByText("Arcane Signet")).toBeVisible({ timeout: SYNC_WAIT_MS });
    await expect(replacement.getByText("Sol Ring", { exact: true })).toBeHidden();
  } finally {
    releaseSync();
  }
});

test("a failed move to the account says so, keeps the browser copy, and the next visit finishes it", async ({ page, request }) => {
  test.skip(!mailpit, "needs the local mail catcher (E2E_MAILPIT_URL)");
  test.setTimeout(SYNC_TEST_TIMEOUT_MS);
  const summary = page.getByRole("region", { name: "Saved collection" });
  await page.goto("/collection/import");
  await page.getByLabel("Collection import", { exact: true }).fill(`${STALE_BROWSER_COPIES} Sol Ring`);
  await page.getByRole("button", { name: "Import collection", exact: true }).click();
  await expect(summary).toBeVisible({ timeout: SYNC_WAIT_MS });

  // Every move fails until the route is lifted.
  const failMoves = async (route: Route) => {
    const body = route.request().postData() ?? "";
    if (route.request().headers()["next-action"] && body.includes('"mode":"merge"')) return route.abort();
    return route.continue();
  };
  await page.route("**/*", failMoves);
  await signIn(page, request, `e2e-failed-move-${Date.now()}@example.com`, "/collection/import");
  await expect(summary.getByText(/Couldn't move it to your account yet/)).toBeVisible({ timeout: SYNC_WAIT_MS });
  await expect(summary.locator("dd").nth(1)).toHaveText(String(STALE_BROWSER_COPIES));
  expect(await hasBrowserCopy(page)).toBe(true);

  await page.unroute("**/*", failMoves);
  await page.reload();
  await expect(summary.getByText(/Saved to your account/)).toBeVisible({ timeout: SYNC_WAIT_MS });
  await expect(summary.locator("dd").nth(1)).toHaveText(String(STALE_BROWSER_COPIES));
  expect(await hasBrowserCopy(page)).toBe(false);
});

test("Upload a collection's return: an account with a collection goes straight back, an empty one stays to import", async ({
  page,
  request,
}) => {
  test.skip(!mailpit, "needs the local mail catcher (E2E_MAILPIT_URL)");
  test.setTimeout(SYNC_TEST_TIMEOUT_MS);
  const returnPath = `/collection/import?next=${encodeURIComponent("/upgrade")}&ifEmpty=1`;

  // A new account has nothing yet, so the import page stays.
  // signIn waits for a bare path, so it lands on the import page and the return path is opened from there.
  await signIn(page, request, `e2e-ifempty-${Date.now()}@example.com`, "/collection/import");
  await page.goto(returnPath);
  await expect(page.getByLabel("Collection import", { exact: true })).toBeVisible({ timeout: SYNC_WAIT_MS });
  expect(new URL(page.url()).pathname).toBe("/collection/import");

  // Importing here stays to show how it went, even with ifEmpty.
  await page.getByLabel("Collection import", { exact: true }).fill("1 Sol Ring");
  await page.getByRole("button", { name: "Import collection" }).click();
  const summary = page.getByRole("region", { name: "Saved collection" });
  await expect(summary.getByText(/Saved to your account/)).toBeVisible({ timeout: SYNC_WAIT_MS });
  expect(new URL(page.url()).pathname).toBe("/collection/import");

  // Coming back with a collection in the account goes straight on to `next`.
  await page.goto(returnPath);
  await page.waitForURL((url) => url.pathname === "/upgrade", { timeout: SYNC_WAIT_MS });
});
