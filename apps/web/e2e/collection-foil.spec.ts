import { expect, test, type Page } from "./fixtures";

/**
 * A still touch held past the zoom's tap limit (TAP_MAX_MS, 350 ms) and lifted before the browser's long press (about
 * 500 ms), which would take the click away whatever the page does. Just above the tap limit, not midway: a slow runner
 * only ever lengthens the hold, so the slack belongs on the long-press side.
 */
const STILL_HOLD_MS = 380;

async function importFoils(page: Page) {
  await page.goto("/collection/import");
  await page.getByLabel("Collection import", { exact: true }).fill("3 Sol Ring *F*\n1 Sol Ring\n1 Arcane Signet *E*");
  await page.getByRole("button", { name: "Import collection" }).click();
  await page.getByRole("link", { name: "Browse your collection" }).click({ timeout: 30_000 });
  await expect(page.getByRole("list", { name: "Artifacts" }).getByText("Foil")).toBeVisible({ timeout: 30_000 });
  const enlarge = page.getByRole("button", { name: "Enlarge Sol Ring" });
  if (await page.evaluate(() => navigator.maxTouchPoints > 0)) await enlarge.tap();
  else await enlarge.click();
  const dialog = page.getByRole("dialog", { name: "Sol Ring, enlarged" });
  await expect(dialog.locator('[data-finish="foil"]')).toBeVisible();
  return dialog;
}

test("the enlarged foil follows the mouse across the viewport and respects reduced motion", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const dialog = await importFoils(page);
  const foil = dialog.locator('[data-finish="foil"]');
  await page.mouse.move(10, 12);
  await expect.poll(() => foil.evaluate((el) => parseFloat((el as HTMLElement).style.getPropertyValue("--foil-x")))).toBeLessThan(0);
  await page.mouse.move(370, 750);
  await expect.poll(() => foil.evaluate((el) => parseFloat((el as HTMLElement).style.getPropertyValue("--foil-x")))).toBeGreaterThan(0);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(foil).toHaveCSS("transform", "none");
  await page.keyboard.press("ArrowRight");
  await expect(foil).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await page.getByRole("button", { name: "Enlarge Arcane Signet" }).click();
  await expect(page.getByRole("dialog").locator('[data-finish="etched"]')).toBeVisible();
});

test.describe("touch", () => {
  test.use({ hasTouch: true, isMobile: true, reducedMotion: "no-preference" });
  test("holding the backdrop tilts without changing printing, then a quick swipe flips", async ({ page }) => {
    const dialog = await importFoils(page);
    const foil = dialog.locator('[data-finish="foil"]');
    const session = await page.context().newCDPSession(page);
    const touch = (type: "touchStart" | "touchMove" | "touchEnd", x = 0, y = 0) =>
      session.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y }] });
    await touch("touchStart", 12, 40);
    // Cross the hold threshold before dragging across the backdrop.
    await page.waitForTimeout(400);
    await touch("touchMove", 330, 160);
    await expect.poll(() => foil.evaluate((el) => parseFloat((el as HTMLElement).style.getPropertyValue("--foil-x")))).toBeGreaterThan(0);
    await touch("touchEnd");
    await expect(foil).toBeVisible();
    await expect.poll(() => foil.evaluate((el) => (el as HTMLElement).style.getPropertyValue("--foil-x"))).toBe("");
    await touch("touchStart", 305, 420);
    await touch("touchMove", 120, 430);
    // Pause before lifting so Chrome does not interpret the next tap as stopping a fling.
    await page.waitForTimeout(100);
    await touch("touchEnd");
    await expect(foil).toHaveCount(0);
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Close" }).tap();
    await expect(dialog).toBeHidden();
  });

  test("a held touch that stays still on Close still closes the enlarged foil", async ({ page }) => {
    const dialog = await importFoils(page);
    const close = await dialog.getByRole("button", { name: "Close" }).boundingBox();
    if (!close) throw new Error("Close is not on screen");
    const session = await page.context().newCDPSession(page);
    const touch = (type: "touchStart" | "touchEnd", x = 0, y = 0) =>
      session.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y }] });
    await touch("touchStart", close.x + close.width / 2, close.y + close.height / 2);
    // Longer than a tap, but the finger never moves: a slow press, not a tilt.
    await page.waitForTimeout(STILL_HOLD_MS);
    await touch("touchEnd");
    await expect(dialog).toBeHidden();
  });
});

test("the collection zoom keeps keyboard focus and shows both faces of a foil", async ({ page }) => {
  await page.goto("/collection/import");
  await page.getByLabel("Collection import", { exact: true }).fill("1 Sea Gate Restoration *F*");
  await page.getByRole("button", { name: "Import collection" }).click();
  await page.getByRole("link", { name: "Browse your collection" }).click({ timeout: 30_000 });
  const trigger = page.getByRole("button", { name: /Enlarge Sea Gate Restoration/ });
  await trigger.press("Enter");
  const dialog = page.getByRole("dialog", { name: /Sea Gate Restoration/ });
  const close = dialog.getByRole("button", { name: "Close" });
  await expect(close).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(dialog.getByRole("link", { name: "Card page", exact: true })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(close).toBeFocused();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await expect(dialog.locator('[data-finish="foil"] img[alt*="back face"]')).toHaveAttribute("src", /\/back\//);
  await dialog.getByRole("button", { name: "Show front" }).click();
  await expect(dialog.locator('[data-finish="foil"] img[alt*="enlarged"]')).toHaveAttribute("src", /\/front\//);
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
});

test("a chosen finish survives a reload when both copies share the same printing", async ({ page }) => {
  test.skip(!process.env.E2E_LOCAL_DATA, "uses a catalog printing with both finishes");
  await page.goto("/collection/import");
  await page.getByLabel("Collection import", { exact: true }).fill("1 Sol Ring (WHO) 245 *F*\n2 Sol Ring (WHO) 245");
  await page.getByRole("button", { name: "Import collection" }).click();
  await page.getByRole("link", { name: "Browse your collection" }).click({ timeout: 30_000 });
  const trigger = page.getByRole("button", { name: "Enlarge Sol Ring" });
  const dialog = page.getByRole("dialog", { name: "Sol Ring, enlarged" });
  await trigger.press("Enter");
  await expect(dialog.getByText(/WHO #245/)).toBeVisible();
  const foil = dialog.locator('[data-finish="foil"]');
  const startedFoil = (await foil.count()) === 1;
  await page.keyboard.press("ArrowRight");
  await expect(foil).toHaveCount(startedFoil ? 0 : 1);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await page.reload();
  await trigger.press("Enter");
  await expect(dialog.getByText(/WHO #245/)).toBeVisible();
  await expect(foil).toHaveCount(startedFoil ? 0 : 1);
});
