import { readFile } from "node:fs/promises";
import { clearBuildBudget, expect, test, type Page } from "./fixtures";

/** The production mock build can take this long to deal a deck. */
const BUILD_WAIT_MS = 90_000;
/** Collection parsing and catalog loading may take this long. */
const COLLECTION_WAIT_MS = 30_000;

const noticeOf = (page: Page, text: string) => page.getByRole("status").filter({ hasText: text });

async function buildChulane(page: Page) {
  await page.goto("/build");
  await page.getByRole("combobox", { name: "Commander", exact: true }).fill("Chulane");
  await page
    .getByRole("option", { name: /Chulane/ })
    .first()
    .click({ timeout: 30_000 });
  await clearBuildBudget(page);
  await page.getByRole("button", { name: "Build deck" }).click();
  const built = page.getByRole("region", { name: "Your built deck" });
  await expect(built).toBeVisible({ timeout: BUILD_WAIT_MS });
  return built;
}

test("an unsaved build is copied for a site, or saved as a file", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const built = await buildChulane(page);
  const menu = built.getByRole("button", { name: "Export decklist" });

  await menu.click();
  await page.getByRole("menuitem", { name: /^Archidekt/ }).click();
  const copied = noticeOf(page, "Copied for Archidekt");
  await expect(copied.getByRole("link", { name: "Open Archidekt" })).toHaveAttribute("rel", "noreferrer");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(/^Commander\r?\n1 Chulane, Teller of Tales/);
  // Nothing opens by itself.
  expect(context.pages()).toHaveLength(1);

  await menu.click();
  const download = page.waitForEvent("download");
  await page.getByRole("menuitem", { name: /^CSV/ }).click();
  expect((await download).suggestedFilename()).toBe("Chulane Teller of Tales.csv");
});

test("a copy the browser refuses downloads instead", async ({ page }) => {
  await page.addInitScript(() => {
    navigator.clipboard.writeText = () => Promise.reject(new Error("refused"));
  });
  const built = await buildChulane(page);
  await built.getByRole("button", { name: "Export decklist" }).click();
  const download = page.waitForEvent("download");
  await page.getByRole("menuitem", { name: /^Moxfield/ }).click();
  expect((await download).suggestedFilename()).toBe("Chulane Teller of Tales.txt");
  await expect(noticeOf(page, "Couldn't copy, so it downloaded for Moxfield")).toBeVisible();
});

test("a browser collection exports for a site without a request, and says what to know there", async ({ page }) => {
  await page.goto("/collection/import");
  await page.getByLabel("Collection import", { exact: true }).fill("2 Sol Ring\n1 Arcane Signet");
  await page.getByRole("button", { name: "Import collection", exact: true }).click();
  await expect(page.getByRole("region", { name: "Saved collection" })).toBeVisible({ timeout: COLLECTION_WAIT_MS });
  await page.goto("/collection");
  await page.getByRole("button", { name: "Collection settings" }).click({ timeout: COLLECTION_WAIT_MS });

  const asked: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/collection/export")) asked.push(request.url());
  });
  const download = page.waitForEvent("download");
  await page.getByRole("menuitem", { name: /^Archidekt/ }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe("spellchasm-collection-archidekt.csv");
  expect(await readFile(await file.path(), "utf8")).toMatch(/^Binder Name,Binder Type,Name,/);
  const notice = noticeOf(page, "Downloaded for Archidekt");
  await expect(notice).toContainText("Import it there as ManaBox.");
  await expect(notice).toContainText("2 cards have no set, so Archidekt may skip them or ask about them.");
  expect(asked).toEqual([]);
});
