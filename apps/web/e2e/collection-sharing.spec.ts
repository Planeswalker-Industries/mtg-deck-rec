import { expect, test } from "@playwright/test";
import { CRAWLER_UA, headMeta } from "./fixtures";
import { mailpit, signIn } from "./mailpit";

/** Real local catalog and account actions can take half a minute to finish. */
const SYNC_WAIT_MS = 30_000;

test("a shared collection is read-only to others, sends its owner home and 404s once unshared", async ({
  page,
  request,
  browser,
  context,
}) => {
  test.skip(!mailpit, "needs the local mail catcher (E2E_MAILPIT_URL)");
  test.setTimeout(120_000);
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);

  await signIn(page, request, `e2e-share-collection-${Date.now()}@example.com`, "/collection/import");
  await page.getByLabel("Collection import", { exact: true }).fill("3 Sol Ring");
  await page.getByRole("button", { name: /Import collection|Replace collection/ }).click();
  await expect(page.getByRole("region", { name: "Saved collection" }).getByText(/Saved to your account/)).toBeVisible({
    timeout: SYNC_WAIT_MS,
  });

  // Public and the share link live in the collection's settings menu, which stays open while Public is toggled.
  await page.goto("/collection");
  const settings = page.getByRole("button", { name: "Collection settings" });
  const share = page.getByRole("menuitemcheckbox", { name: /^Public link/ });
  const copyLink = page.getByRole("menuitem", { name: "Copy share link" });
  await settings.click({ timeout: SYNC_WAIT_MS });
  await expect(share).not.toHaveAttribute("data-disabled", { timeout: SYNC_WAIT_MS });
  await share.click();
  await expect(share).toBeChecked();
  await copyLink.click();
  await expect(page.getByRole("status").getByText("Link copied")).toBeVisible();
  const link = await page.evaluate(() => navigator.clipboard.readText());
  expect(link).toMatch(/\/collection\/[A-Za-z0-9]{8,32}$/);
  const path = new URL(link).pathname;

  // The owner's own link goes to their collection, where they can edit it.
  await page.goto(path);
  await expect(page).toHaveURL(/\/collection$/);

  // Signed out, the link shows the cards and nothing that changes them.
  const stranger = await browser.newContext();
  const visitor = await stranger.newPage();
  await visitor.goto(path);
  await expect(visitor.getByRole("heading", { name: "Shared collection", level: 1 })).toBeVisible({ timeout: SYNC_WAIT_MS });
  await expect(visitor.getByRole("button", { name: "1 unique cards of a total 3" })).toBeVisible({ timeout: SYNC_WAIT_MS });
  await expect(visitor.getByRole("button", { name: "Edit collection" })).toHaveCount(0);
  await expect(visitor.getByRole("button", { name: "Collection settings" })).toHaveCount(0);
  await expect(visitor.getByRole("link", { name: "Use in the deck tool" })).toHaveCount(0);
  await expect(visitor.getByRole("menuitemcheckbox", { name: /^Public link/ })).toHaveCount(0);

  // A link preview shows the most valuable cards and the value. Only known crawlers get dynamic metadata in the head.
  const crawler = await browser.newContext({ userAgent: CRAWLER_UA });
  const preview = await crawler.newPage();
  await preview.goto(path);
  expect(await headMeta(preview, "og:title")).toBe("View my Magic: The Gathering collection on Spell Chasm!");
  expect(await headMeta(preview, "og:description")).toMatch(/^3 cards worth \$[\d,.]+ \(\w+ \d+, \d{4}\)$/);
  const image = `${path}/opengraph-image`;
  const plate = await stranger.request.get(image);
  expect(plate.status()).toBe(200);
  expect(plate.headers()["content-type"]).toBe("image/jpeg");
  await crawler.close();

  // Off, the link is a real 404; on again, the same link works.
  await page.goto("/collection");
  await settings.click({ timeout: SYNC_WAIT_MS });
  await expect(share).toBeChecked({ timeout: SYNC_WAIT_MS });
  await share.click();
  await expect(share).not.toBeChecked();
  // The check moves at once and is disabled until the change is saved.
  await expect(share).not.toHaveAttribute("data-disabled");
  await expect(copyLink).toHaveCount(0);
  expect((await stranger.request.get(path)).status()).toBe(404);
  // The picture goes with it at once, whatever a cache still holds.
  expect((await stranger.request.get(image)).status()).toBe(404);

  await share.click();
  await expect(share).not.toHaveAttribute("data-disabled");
  await expect(copyLink).toBeVisible();
  expect((await stranger.request.get(path)).status()).toBe(200);
  await stranger.close();
});

test("a collection link that was never shared is a real 404", async ({ request }) => {
  expect((await request.get("/collection/zzzzzzzzzzzz")).status()).toBe(404);
});
