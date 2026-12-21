import { expect, openCollectionFilters, test, type Locator, type Page } from "./fixtures";

/**
 * A still touch held past the zoom's tap limit (TAP_MAX_MS, 350 ms) and lifted before the browser's long press (about
 * 500 ms), which would take the click away whatever the page does. Just above the tap limit, not midway: a slow runner
 * only ever lengthens the hold, so the slack belongs on the long-press side.
 */
const STILL_HOLD_MS = 380;

/** Imports a foil and an etched card and browses the collection, where they show as still foils. */
async function importFoils(page: Page) {
  await page.goto("/collection/import");
  await page.getByLabel("Collection import", { exact: true }).fill("3 Sol Ring *F*\n1 Sol Ring\n1 Arcane Signet *E*");
  await page.getByRole("button", { name: "Import collection" }).click();
  await page.getByRole("link", { name: "Browse your collection" }).click({ timeout: 30_000 });
  await expect(page.getByRole("list", { name: "Artifacts" }).getByText("Foil")).toBeVisible({ timeout: 30_000 });
}

async function enlargeFoil(page: Page) {
  await importFoils(page);
  const enlarge = page.getByRole("button", { name: "Enlarge Sol Ring" });
  if (await page.evaluate(() => navigator.maxTouchPoints > 0)) await enlarge.tap();
  else await enlarge.click();
  const dialog = page.getByRole("dialog", { name: "Sol Ring, enlarged" });
  await expect(dialog.locator('[data-finish="foil"]')).toBeVisible();
  return dialog;
}

test("the enlarged foil follows the mouse across the viewport and respects reduced motion", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const dialog = await enlargeFoil(page);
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

/** An enlarged card's steady sheen, as its surface's `::after` computes it: how it blends, and where its layers sit. */
const sheenOf = (surface: Locator) =>
  surface.evaluate((el) => {
    const sheen = getComputedStyle(el, "::after");
    return { blend: sheen.mixBlendMode, position: sheen.backgroundPosition };
  });

test("an etched card has its own brushed-metal sheen, whose light follows the mouse", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const dialog = await enlargeFoil(page);
  const foil = await sheenOf(dialog.locator('[data-finish="foil"]'));
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await page.getByRole("button", { name: "Enlarge Arcane Signet" }).click();
  const etched = page.getByRole("dialog").locator('[data-finish="etched"]');
  // Not the foil's look in gold: a blend of its own.
  expect((await sheenOf(etched)).blend).not.toBe(foil.blend);
  // Its band of light moves with the tilt: the layers sit elsewhere with the mouse at the other corner.
  await page.mouse.move(10, 12);
  await expect.poll(() => etched.evaluate((el) => (el as HTMLElement).style.getPropertyValue("--foil-x"))).not.toBe("");
  const left = (await sheenOf(etched)).position;
  await page.mouse.move(370, 750);
  await expect.poll(async () => (await sheenOf(etched)).position).not.toBe(left);
});

test("a shiny copy's finish label leads with a sparkle and is set in the finish's ink", async ({ page }) => {
  await importFoils(page);
  const artifacts = page.getByRole("list", { name: "Artifacts" });
  for (const word of ["Foil", "Etched"]) {
    // One element holds the word, exactly as before: the sparkle adds no text.
    const label = artifacts.getByText(word, { exact: true });
    await expect(label).toHaveCount(1);
    await expect(label.locator("xpath=preceding-sibling::*[local-name()='svg']")).toHaveAttribute("aria-hidden", "true");
    // The ink is a gradient clipped to the word (Chromium clips to text).
    expect(await label.evaluate((el) => getComputedStyle(el).backgroundClip)).toMatch(/text/);
  }
});

/**
 * An element's computed box-shadow, its horizontal offset in px: the colour computes first, so it is stripped. Polled,
 * so it reads the shadow once its 120 ms ease has settled.
 */
const shadowX = (el: Locator) => () => el.evaluate((e) => parseFloat(getComputedStyle(e).boxShadow.replace(/^[a-z-]+\([^)]*\)\s*/i, "")));

test("the enlarged foil's rim catches the light and its shadow falls away from it", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const dialog = await enlargeFoil(page);
  const foil = dialog.locator('[data-finish="foil"]');
  const rim = foil.locator("[data-foil-rim]");
  // Light at the top left: the rim lies along the left edge (an inset shadow pushed right) and the shadow falls right.
  await page.mouse.move(10, 12);
  await expect.poll(shadowX(rim)).toBeGreaterThan(0);
  await expect.poll(shadowX(foil)).toBeGreaterThan(0);
  // Light at the bottom right: both swap sides.
  await page.mouse.move(370, 750);
  await expect.poll(shadowX(rim)).toBeLessThan(0);
  await expect.poll(shadowX(foil)).toBeLessThan(0);
  // Reduced motion lays the card flat: no rim, and the shadow straight under it.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect.poll(shadowX(rim)).toBeCloseTo(0);
  await expect.poll(shadowX(foil)).toBeCloseTo(0);
});

/** The enlarged foil's flash, as its surface's `::before` computes it: "none" while the face is down or turning. */
const flashOf = (foil: Locator) => () => foil.evaluate((el) => getComputedStyle(el, "::before").animationName);

test("the enlarged foil flashes once its face is up, again after another printing, and not with reduced motion", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const dialog = await enlargeFoil(page);
  const foil = dialog.locator('[data-finish="foil"]');
  // The flash's animation stays named while the face is up, so this holds after its 450 ms have run.
  await expect.poll(flashOf(foil)).not.toBe("none");
  await page.keyboard.press("ArrowRight");
  await expect(foil).toHaveCount(0);
  // Back to the foil printing: a fresh surface, dealt face down again, flashes as its face lands.
  await page.keyboard.press("ArrowLeft");
  await expect.poll(flashOf(foil)).not.toBe("none");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect.poll(flashOf(foil)).toBe("none");
});

test("turning the enlarged foil over flashes it again", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/collection/import");
  await page.getByLabel("Collection import", { exact: true }).fill("1 Sea Gate Restoration *F*");
  await page.getByRole("button", { name: "Import collection" }).click();
  await page.getByRole("link", { name: "Browse your collection" }).click({ timeout: 30_000 });
  await page.getByRole("button", { name: /Enlarge Sea Gate Restoration/ }).click();
  const dialog = page.getByRole("dialog", { name: /Sea Gate Restoration/ });
  const foil = dialog.locator('[data-finish="foil"]');
  await expect.poll(flashOf(foil)).not.toBe("none");
  // Counts every flash that starts from here on, so the test never has to catch one mid-run.
  await foil.evaluate((el) => {
    const w = window as Window & { foilFlashes?: number };
    w.foilFlashes = 0;
    el.addEventListener("animationstart", (e) => {
      if ((e as AnimationEvent).pseudoElement === "::before") w.foilFlashes = (w.foilFlashes ?? 0) + 1;
    });
  });
  await dialog.getByRole("button", { name: "Show back" }).click();
  await expect(dialog.locator('[data-finish="foil"] img[alt*="back face"]')).toHaveAttribute("src", /\/back\//);
  await expect.poll(() => page.evaluate(() => (window as Window & { foilFlashes?: number }).foilFlashes ?? 0)).toBeGreaterThan(0);
});

test("a still foil rests as a soft glint that the scroll brightens, and has none with reduced motion", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await importFoils(page);
  const html = page.locator("html");
  // The streak's strength, read once nothing moves: the page at rest, no sweep, the face up and every fade settled.
  const glint = () =>
    page
      .locator('[data-finish="foil"]')
      .first()
      .evaluate((el) => getComputedStyle(el, "::before").opacity);
  await expect.poll(glint, { timeout: 15_000 }).toBe("0.3");
  // The listener sets the attribute as the event is dispatched, so the same call reads it before any rest can pass.
  const scrolling = () =>
    page.evaluate(() => {
      document.dispatchEvent(new Event("scroll"));
      return document.documentElement.hasAttribute("data-foil-scrolling");
    });
  // Polled: the foils' shared listener is added just after they mount.
  await expect.poll(scrolling).toBe(true);
  await expect(html).not.toHaveAttribute("data-foil-scrolling");
  await page.emulateMedia({ reducedMotion: "reduce" });
  expect(await scrolling()).toBe(false);
  await expect.poll(glint).toBe("0");
});

test("choosing Foil sweeps the foils in view again, and reduced motion sweeps none", async ({ page }) => {
  // Counts every sweep as it starts (the attribute added, not changed or removed), so nothing has to catch one mid-run.
  await page.addInitScript(() => {
    const w = window as Window & { foilSweeps?: number };
    w.foilSweeps = 0;
    new MutationObserver((records) => {
      for (const r of records) if (r.oldValue === null) w.foilSweeps = (w.foilSweeps ?? 0) + 1;
    }).observe(document, { subtree: true, attributeFilter: ["data-glint-sweep"], attributeOldValue: true });
  });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await importFoils(page);
  const sweeps = () => page.evaluate(() => (window as Window & { foilSweeps?: number }).foilSweeps ?? 0);
  const html = page.locator("html");
  const finish = page.getByRole("combobox", { name: "Finish" });
  async function choose(name: string) {
    await finish.click();
    // A choice made mid-scroll leaves the foils to the scroll glint: choose once the page is at rest.
    await expect(html).not.toHaveAttribute("data-foil-scrolling");
    await page.getByRole("option", { name, exact: true }).click();
  }
  // A card already sweeping is left to finish, so wait out the sweeps the page's first look started (a list row still
  // being painted in holds its sweep until the painting is done).
  await expect(page.locator("[data-glint-sweep]")).toHaveCount(0, { timeout: 15_000 });
  // Only a foil in view sweeps again, and on a phone the Finish filter is inside the filters' overlay.
  await page.getByRole("button", { name: "Enlarge Sol Ring" }).scrollIntoViewIfNeeded();
  await openCollectionFilters(page);
  const before = await sweeps();
  await choose("Foil");
  await expect.poll(sweeps).toBeGreaterThan(before);
  // Once it has crossed, the card is as it was.
  await expect(page.locator("[data-glint-sweep]")).toHaveCount(0, { timeout: 15_000 });

  await page.emulateMedia({ reducedMotion: "reduce" });
  const still = await sweeps();
  await choose("Etched");
  await expect(page.getByRole("list", { name: "Artifacts" }).getByText("Etched")).toBeVisible();
  expect(await sweeps()).toBe(still);
});

test.describe("touch", () => {
  test.use({ hasTouch: true, isMobile: true, reducedMotion: "no-preference" });
  test("holding the backdrop tilts without changing printing, then a quick swipe flips", async ({ page }) => {
    const dialog = await enlargeFoil(page);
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
    const dialog = await enlargeFoil(page);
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

  test("the phone's tilt moves the enlarged foil, a held finger wins, and reduced motion stops it", async ({ page }) => {
    await permissionCall(page, "absent");
    const dialog = await enlargeFoil(page);
    await expectHeldDevice(page);
    const foil = dialog.locator('[data-finish="foil"]');
    // A browser with no permission call hands readings over without asking, so there is nothing to press.
    await expect(dialog.getByRole("button", { name: "Tilt with your phone" })).toHaveCount(0);
    // The phone as the player holds it: the baseline.
    await expect.poll(followsSensor(page, dialog)).toBe(true);
    // The phone's right edge tipped away, then its left: the light follows, either way.
    await orient(page, 60, 15);
    await expect.poll(foilX(foil)).toBeGreaterThan(0);
    await orient(page, 60, -15);
    await expect.poll(foilX(foil)).toBeLessThan(0);
    // A finger held and slid owns the tilt; let go, the card goes back to the phone's tilt, not flat.
    await orient(page, 60, 15);
    await expect.poll(foilX(foil)).toBeGreaterThan(0);
    const session = await page.context().newCDPSession(page);
    const touch = (type: "touchStart" | "touchMove" | "touchEnd", x = 0, y = 0) =>
      session.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y }] });
    await touch("touchStart", 330, 40);
    await page.waitForTimeout(400);
    await touch("touchMove", 12, 160);
    await expect.poll(foilX(foil)).toBeLessThan(0);
    await touch("touchEnd");
    await expect.poll(foilX(foil)).toBeGreaterThan(0);
    // Reduced motion: the card lies flat and the sensor is no longer heard.
    await page.emulateMedia({ reducedMotion: "reduce" });
    await expect.poll(() => foil.evaluate((el) => (el as HTMLElement).style.getPropertyValue("--foil-x"))).toBe("");
    await orient(page, 60, -15);
    expect(await nextFrame(page, () => foil.evaluate((el) => (el as HTMLElement).style.getPropertyValue("--foil-x")))).toBe("");
  });

  test("where the browser asks first, only the control asks, once, and the answer holds for the next card", async ({ page }) => {
    await permissionCall(page, "grants");
    const asks = () => page.evaluate(() => (window as Window & { sensorAsks?: number }).sensorAsks ?? 0);
    const dialog = await enlargeFoil(page);
    await expectHeldDevice(page);
    const foil = dialog.locator('[data-finish="foil"]');
    const control = dialog.getByRole("button", { name: "Tilt with your phone" });
    await expect(control).toBeVisible();
    // Opening the card asked nothing, and nothing is heard before the player says yes.
    expect(await asks()).toBe(0);
    await orient(page, 60, 0);
    await orient(page, 60, 15);
    expect(await nextFrame(page, () => foil.evaluate((el) => (el as HTMLElement).style.getPropertyValue("--foil-x")))).toBe("");
    await control.tap();
    await expect.poll(asks).toBe(1);
    await expect(control).toHaveCount(0);
    await expect(dialog).toBeVisible();
    await expect.poll(followsSensor(page, dialog)).toBe(true);
    await orient(page, 60, 15);
    await expect.poll(foilX(foil)).toBeGreaterThan(0);
    // The next card opened remembers the answer: no control, no second ask, and it follows the phone.
    // Escape, not Close: a tap that closes the card ignores the next tap for a moment (DISMISS_CLICK_GRACE_MS).
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await page.getByRole("button", { name: "Enlarge Sol Ring" }).tap();
    await expect(dialog.locator('[data-finish="foil"]')).toBeVisible();
    await expect(control).toHaveCount(0);
    await expect.poll(followsSensor(page, dialog)).toBe(true);
    expect(await asks()).toBe(1);
  });
});

/**
 * Sets the sensor's permission call before the page loads: `absent`, a browser that hands readings over without one,
 * or `grants`, one that asks first, stubbed to count its calls and grant. Chromium has a real call, which answers by
 * itself, so neither is left to the browser.
 */
function permissionCall(page: Page, kind: "absent" | "grants") {
  return page.addInitScript((k) => {
    const w = window as Window & { sensorAsks?: number };
    w.sensorAsks = 0;
    Object.defineProperty(DeviceOrientationEvent, "requestPermission", {
      configurable: true,
      writable: true,
      value:
        k === "absent"
          ? undefined
          : () => {
              w.sensorAsks = (w.sensorAsks ?? 0) + 1;
              return Promise.resolve("granted");
            },
    });
  }, kind);
}

/** The sensor is followed only where the primary pointer can't hover: the touch emulation has to say so, not be assumed to. */
async function expectHeldDevice(page: Page) {
  expect(await page.evaluate(() => window.matchMedia("(hover: none)").matches)).toBe(true);
}

/** Sends the window a reading from the phone's orientation sensor: front-to-back (beta) and left-to-right (gamma). */
function orient(page: Page, beta: number, gamma: number) {
  return page.evaluate(([b, g]) => window.dispatchEvent(new DeviceOrientationEvent("deviceorientation", { alpha: 0, beta: b, gamma: g })), [
    beta,
    gamma,
  ] as const);
}

/**
 * Sends a level reading and says whether the enlarged card now follows the sensor (its touch hint says so). Polled: the
 * first reading the card hears is its baseline, and the card starts listening just after it mounts.
 */
const followsSensor = (page: Page, dialog: Locator) => async () => {
  await orient(page, 60, 0);
  return dialog.getByText("Tilt your phone, or hold and slide").isVisible();
};

const foilX = (foil: Locator) => () => foil.evaluate((el) => parseFloat((el as HTMLElement).style.getPropertyValue("--foil-x")));

/** Reads `read` after the next animation frame, when any write the tilt scheduled would have landed. */
async function nextFrame<T>(page: Page, read: () => Promise<T>): Promise<T> {
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  return read();
}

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
