import { CARD_ANIMATIONS_KEY } from "../src/lib/constants";
import { closeCollectionFilters, expect, openCollectionFilters, test, type Page } from "./fixtures";
import { mailpit, signIn } from "./mailpit";

/** Every Scryfall card image, answered with a blank pixel so each card loads its face after it is dealt. */
const SCRYFALL_IMAGES = "https://cards.scryfall.io/**";
/** A 1×1 transparent PNG. */
const PIXEL_PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64");

const cardAnimations = (page: Page) => page.getByRole("switch", { name: "Card animations" });
const stored = (page: Page, key: string) => page.evaluate((k) => localStorage.getItem(k), key);

interface Seen {
  /** A dealt card started turning over (`data-dealt-turning`). */
  turned: boolean;
  /** A card plate started painting in (`data-ink`). */
  inked: boolean;
}

/**
 * Lets the cards move (the config runs every test with reduced motion), sets the switch as the account page would,
 * and records whether any card turned over or any plate painted in.
 */
async function watchCards(page: Page, enabled: boolean) {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.route(SCRYFALL_IMAGES, (route) => route.fulfill({ contentType: "image/png", body: PIXEL_PNG }));
  await page.addInitScript(
    ([key, value]) => {
      localStorage.setItem(key, value);
      const seen = { turned: false, inked: false };
      (window as unknown as { cardsSeen: typeof seen }).cardsSeen = seen;
      new MutationObserver((records) => {
        for (const r of records) {
          if (!(r.target instanceof Element) || !r.target.hasAttribute(r.attributeName ?? "")) continue;
          if (r.attributeName === "data-dealt-turning") seen.turned = true;
          if (r.attributeName === "data-ink") seen.inked = true;
        }
      }).observe(document, { subtree: true, attributes: true, attributeFilter: ["data-dealt-turning", "data-ink"] });
    },
    [CARD_ANIMATIONS_KEY, enabled ? "1" : "0"] as const,
  );
}

const seen = (page: Page) => page.evaluate(() => (window as unknown as { cardsSeen: Seen }).cardsSeen);

/** Imports a small collection, browses its images, then shows it as a list, which brings its plates in. */
async function browseCollection(page: Page) {
  await page.goto("/collection/import");
  await page.getByLabel("Collection import", { exact: true }).fill("1 Sol Ring\n1 Arcane Signet\n1 Command Tower");
  await page.getByRole("button", { name: "Import collection" }).click();
  await page.getByRole("link", { name: "Browse your collection" }).click({ timeout: 30_000 });
  const grid = page.locator("[data-dealt]").first();
  await expect(grid).toHaveAttribute("data-dealt", "up", { timeout: 30_000 });
  await openCollectionFilters(page);
  await page.getByRole("button", { name: "List", exact: true }).click();
  await closeCollectionFilters(page);
  await expect(page.locator("[data-ink-name]").first()).toBeVisible();
}

test("cards turn over and plates paint in while the Card animations switch is on", async ({ page }) => {
  await watchCards(page, true);
  await browseCollection(page);
  await expect.poll(() => seen(page)).toEqual({ turned: true, inked: true });
});

test("with the Card animations switch off, cards show their face and plates come in whole", async ({ page }) => {
  await watchCards(page, false);
  await browseCollection(page);
  // A plate that paints in is marked as it mounts (`data-ink`), so the plates on screen are proof enough.
  await expect(page.locator("[data-ink]")).toHaveCount(0);
  expect(await seen(page)).toEqual({ turned: false, inked: false });
});

test("the Card animations switch defaults on, turns off and stays off", async ({ page, request }) => {
  test.skip(!mailpit, "needs the local mail catcher (E2E_MAILPIT_URL)");
  await signIn(page, request, `e2e-card-animations-${Date.now()}@example.com`, "/account");
  await expect(cardAnimations(page)).toBeChecked({ timeout: 30_000 });

  await page.getByRole("button", { name: /^Card animations\s*: What this does$/ }).click();
  await expect(page.getByRole("dialog", { name: "Card animations" })).toContainText("on this device");
  await page.keyboard.press("Escape");

  await cardAnimations(page).click();
  await expect(cardAnimations(page)).not.toBeChecked();
  expect(await stored(page, CARD_ANIMATIONS_KEY)).toBe("0");

  await page.reload();
  await expect(cardAnimations(page)).not.toBeChecked();
  await cardAnimations(page).click();
  expect(await stored(page, CARD_ANIMATIONS_KEY)).toBe("1");
});
