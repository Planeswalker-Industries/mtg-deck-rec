import { test as withoutOfferSkip } from "@playwright/test";
import { BUILD_POPULAR_TILES } from "../src/lib/constants";
import { clearBuildBudget, deckWith, expect, fillDecklist, openSwap, test, toDeckbuilder, type Page } from "./fixtures";

/** Tailwind's `lg` breakpoint, where the deckbuilder shows search beside the deck instead of its own tab. */
const LG_BREAKPOINT_PX = 1024;
/** One try at the first budget value waits this long for its error before filling again. */
const BUDGET_TRY_MS = 1_000;
/** The tries at the first budget value give up after this long: the collection offer opens within it. */
const BUDGET_RETRY_MS = 15_000;
/** Past the deckbuilder's 1.5 s auto-commit (COMMIT_DEBOUNCE_MS) and the re-read of the deck it sends. */
const AUTO_COMMIT_WAIT_MS = 3_000;

/** Analyzes the supplied list or sample deck and opens the deckbuilder through Save. Returns the recommendations region. */
async function openDeckbuilder(page: Page, decklist?: string) {
  await page.goto("/upgrade");
  if (decklist) await fillDecklist(page, decklist);
  else await page.getByRole("button", { name: "Use sample deck" }).click();
  await page.getByRole("button", { name: "Analyze deck" }).click();
  const recs = page.getByRole("region", { name: "Recommendations" });
  await expect(recs).toBeVisible({ timeout: 60_000 });
  // With real data the sample commander may have no play data, which offers a deck lookup. Not needed here.
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Not now" })
    .click({ timeout: 3_000 })
    .catch(() => undefined);
  return toDeckbuilder(page);
}

/** Opens the deckbuilder's card search: its own tab on a phone, beside the deck on a wide screen. */
async function openCardSearch(page: Page) {
  const recs = await openDeckbuilder(page);
  const width = page.viewportSize()?.width ?? 0;
  if (width < LG_BREAKPOINT_PX) await recs.getByRole("button", { name: "Edit", exact: true }).click();
  return { recs, search: recs.getByRole("region", { name: "Add cards" }) };
}

test("a list led by a card that can't be a commander asks for one, and the pick starts the round", async ({ page }) => {
  await page.goto("/upgrade");
  await page
    .getByRole("textbox", { name: "Decklist" })
    .fill(["Commander", "1 Sol Ring", "", "Deck", "1 Arcane Signet", "1 Chulane, Teller of Tales"].join("\n"));
  await page.getByRole("button", { name: "Analyze deck" }).click();

  // No recommendations until the deck has a commander: the picker offers the deck's own cards that can lead it.
  const picker = page.getByRole("region", { name: "Pick your commander" });
  await expect(picker).toBeVisible({ timeout: 60_000 });
  await expect(picker.getByText("Sol Ring can't be your commander.", { exact: false })).toBeVisible();
  await expect(page.getByRole("region", { name: "Recommendations" })).toHaveCount(0);
  await picker
    .getByRole("list", { name: "Commanders in your deck" })
    .getByRole("button", { name: "Chulane, Teller of Tales", exact: true })
    .click();

  // The deck is read again with Chulane leading it and Sol Ring back in the deck, and the round starts.
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Not now" })
    .click({ timeout: 3_000 })
    .catch(() => undefined);
  const recs = page.getByRole("region", { name: "Recommendations" });
  await expect(recs.getByRole("navigation", { name: "Deck upgrade steps" })).toBeVisible({ timeout: 60_000 });
  await expect(picker).toHaveCount(0);
});

test("a line that matches no card is fixed with a tap or skipped, and the skipped one is named after", async ({ page }) => {
  await page.goto("/upgrade");
  await fillDecklist(
    page,
    ["Commander", "1 Chulane, Teller of Tales", "", "Deck", "1 Sol Rimgg", "1 Qzxwvk", "1 Arcane Signet", "1 Cultivate"].join("\n"),
  );
  await page.getByRole("button", { name: "Analyze deck" }).click();

  const bad = page.getByRole("region", { name: "2 lines didn't match a card" });
  await expect(bad.getByRole("listitem")).toHaveCount(2, { timeout: 60_000 });
  await expect(page.getByRole("region", { name: "Recommendations" })).toHaveCount(0);
  await bad.getByRole("button", { name: "Sol Ring for 1 Sol Rimgg", exact: true }).click();
  // One left: the heading counts down, Skip all goes, and focus is on the line that is left.
  const last = page.getByRole("region", { name: "1 line didn't match a card" });
  await expect(last.getByRole("listitem")).toBeFocused();
  await expect(last.getByRole("button", { name: "Skip all" })).toHaveCount(0);
  await last.getByRole("button", { name: "Skip 1 Qzxwvk", exact: true }).click();

  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Not now" })
    .click({ timeout: 3_000 })
    .catch(() => undefined);
  await expect(page.getByRole("region", { name: "Recommendations" })).toBeVisible({ timeout: 60_000 });
  await page.getByText("1 line skipped", { exact: true }).click();
  await expect(page.getByText("1 Qzxwvk", { exact: true })).toBeVisible();
});

test("skipping a commander nobody can read asks for one instead of taking the next card", async ({ page }) => {
  await page.goto("/upgrade");
  await fillDecklist(page, ["Commander", "1 Qzxwvk", "", "Deck", "1 Chulane, Teller of Tales", "1 Sol Ring", "1 Jfpqx"].join("\n"));
  await page.getByRole("button", { name: "Analyze deck" }).click();
  await page.getByRole("button", { name: "Skip all" }).click({ timeout: 60_000 });
  await expect(page.getByRole("region", { name: "Pick your commander" })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText("2 lines skipped", { exact: true })).toBeVisible();
});

test("Cancel on the name form leaves no Save to press until Upgrade is back", async ({ page }) => {
  const recs = await openDeckbuilder(page);
  // Watched from inside the page: the gap between Cancel and Upgrade is shorter than a click from here can hit reliably.
  const pressable = await recs.evaluate(async (region) => {
    const buttons = (name: string) =>
      [...region.querySelectorAll<HTMLButtonElement>("button")].filter((b) => b.textContent?.trim() === name);
    buttons("Cancel")[0]!.click();
    const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve));
    let seen = 0;
    // From the first frame on: until then the name form, with its own Save, is still in the page.
    await nextFrame();
    while (!region.querySelector('nav[aria-label="Deck upgrade steps"]')) {
      seen += buttons("Save").filter((b) => !b.disabled).length;
      await nextFrame();
    }
    return seen;
  });
  expect(pressable).toBe(0);
  // The round's own Save works again once Upgrade is back.
  await toDeckbuilder(page);
});

test("analyzes the sample deck, and the deckbuilder swaps a card for a replacement", async ({ page }) => {
  await page.goto("/upgrade");
  await page.getByRole("button", { name: "Use sample deck" }).click();
  await page.getByRole("button", { name: "Analyze deck" }).click();

  const recs = page.getByRole("region", { name: "Recommendations" });
  await expect(recs).toBeVisible({ timeout: 60_000 });
  // The upgrade journey is what opens, with no control to switch to the deckbuilder; Save opens it.
  await expect(recs.getByRole("navigation", { name: "Deck upgrade steps" })).toBeVisible({ timeout: 60_000 });
  await expect(recs.getByRole("button", { name: "Deckbuilder" })).toHaveCount(0);

  // With real data the sample commander may have no play data, which offers a deck lookup. Not needed here.
  const notNow = page.getByRole("dialog").getByRole("button", { name: "Not now" });
  await notNow.click({ timeout: 3_000 }).catch(() => undefined);

  await toDeckbuilder(page);
  const deckList = recs.getByRole("region", { name: "Deck list" });
  const replace = deckList.getByRole("button", { name: /^Replace / }).first();
  await expect(replace).toBeVisible({ timeout: 60_000 });
  const target = ((await replace.getAttribute("aria-label")) ?? "").replace(/^Replace /, "");
  await replace.click();

  const sheet = page.getByRole("dialog");
  await expect(sheet.getByRole("heading", { name: `Replace ${target}` })).toBeVisible();
  await expect(sheet.getByText("Cards that do the same job, best fit first.")).toBeVisible();
  const swapIn = sheet.getByRole("button", { name: /^Swap in / });
  const nothing = sheet.getByText(/No legal replacements|No valid swaps right now/);
  await expect(swapIn.or(nothing)).toBeVisible({ timeout: 60_000 });
  if (await nothing.isVisible()) return;

  // Swapping puts the replacement in the deck in the card's place.
  const replacement = ((await swapIn.innerText()) ?? "").replace(/^Swap in /, "");
  await swapIn.click();
  await expect(sheet).toBeHidden();
  await expect(deckList.getByRole("button", { name: `Remove ${replacement}` })).toBeVisible();
  await expect(deckList.getByRole("button", { name: `Remove ${target}` })).toHaveCount(0);
  // A swap is one reversible edit, even though it changes two cards.
  await recs.getByRole("button", { name: /^Undo replacing / }).click();
  await expect(deckList.getByRole("button", { name: `Remove ${target}` })).toBeVisible();
  await expect(deckList.getByRole("button", { name: `Remove ${replacement}` })).toHaveCount(0);
});

test("deck history restores removed cards, respects text undo, and forgets a discarded branch", async ({ page }) => {
  const recs = await openDeckbuilder(page);
  const history = recs.getByRole("group", { name: "Deck history" });
  const undo = history.getByRole("button", { name: /^Undo/ });
  const redo = history.getByRole("button", { name: /^Redo/ });
  const deckList = recs.getByRole("region", { name: "Deck list" });
  const ring = deckList.getByRole("button", { name: "Remove Sol Ring" });
  const signet = deckList.getByRole("button", { name: "Remove Arcane Signet" });
  await expect(undo).toBeDisabled();
  await expect(redo).toBeDisabled();
  await ring.click();
  await expect(undo).toHaveAccessibleName("Undo removing Sol Ring");
  await page.getByRole("textbox", { name: "Deck name" }).press("Control+z");
  await expect(ring).toHaveCount(0);
  await undo.click();
  await expect(ring).toBeVisible();
  await expect(redo).toHaveAccessibleName("Redo removing Sol Ring");
  await redo.press("Control+Shift+z");
  await expect(ring).toHaveCount(0);
  await undo.press("Control+z");
  await expect(ring).toBeVisible();
  await signet.click();
  await expect(redo).toBeDisabled();
  await expect(undo).toHaveAccessibleName("Undo removing Arcane Signet");
  const commanders = deckList.getByRole("list", { name: "Commanders" });
  const remove = commanders.getByRole("button", { name: /^Remove / }).first();
  await remove.click();
  await expect(deckList.getByText(/No commander yet/)).toBeVisible();
  // Wait past the editor's 1.5s auto-commit. A premature parse would replace the editor with the picker.
  await page.waitForTimeout(2_000);
  await undo.click();
  await expect(remove).toBeVisible();
});

test("an undo after the deck tool has taken the edit still restores the card, and the history survives", async ({ page }) => {
  const recs = await openDeckbuilder(page);
  const history = recs.getByRole("group", { name: "Deck history" });
  const undo = history.getByRole("button", { name: /^Undo/ });
  const redo = history.getByRole("button", { name: /^Redo/ });
  const ring = recs.getByRole("region", { name: "Deck list" }).getByRole("button", { name: "Remove Sol Ring" });
  await ring.click();
  await expect(ring).toHaveCount(0);
  // Every undo in the test above lands before the auto-commit; this one comes after it.
  await page.waitForTimeout(AUTO_COMMIT_WAIT_MS);
  await expect(undo).toHaveAccessibleName("Undo removing Sol Ring");
  await undo.click();
  await expect(ring).toBeVisible();
  await page.waitForTimeout(AUTO_COMMIT_WAIT_MS);
  await expect(ring).toBeVisible();
  await expect(undo).toBeDisabled();
  await expect(redo).toHaveAccessibleName("Redo removing Sol Ring");
  await redo.click();
  await expect(ring).toHaveCount(0);
});

test("the deckbuilder adds the only search result on Enter, then empties the box for the next card", async ({ page }) => {
  const { recs, search } = await openCardSearch(page);
  const results = search.getByRole("list", { name: "Search results" });
  // A creature the deck doesn't run yet, found by browsing, then typed in full so it is the only result.
  await search.getByRole("button", { name: "Creatures" }).click();
  const add = results.getByRole("button", { name: /^Add / }).first();
  await expect(add).toBeVisible({ timeout: 60_000 });
  const name = ((await add.getAttribute("aria-label")) ?? "").replace(/^Add /, "");
  await search.getByRole("group", { name: "Card type" }).getByRole("button", { name: "All" }).click();

  const box = search.getByRole("searchbox", { name: "Card name" });
  await box.fill(name);
  await expect(results.getByRole("listitem")).toHaveCount(1, { timeout: 60_000 });
  await box.press("Enter");
  await expect(box).toHaveValue("");
  await expect(box).toBeFocused();
  // On a phone the deck list is the other tab, so it is looked for hidden too.
  const deckList = recs.getByRole("region", { name: "Deck list", includeHidden: true });
  const added = deckList.getByRole("button", { name: `Remove ${name}`, includeHidden: true });
  await expect(added).toBeAttached();
  // The empty box hands Ctrl+Z to the deck, so "type, Enter, Ctrl+Z" takes the card out again.
  await box.press("Control+z");
  await expect(added).toHaveCount(0);
  await expect(box).toBeFocused();
});

test("the search box lets the player choose between matches without guessing or losing focus", async ({ page }) => {
  const { recs, search } = await openCardSearch(page);
  const box = search.getByRole("searchbox", { name: "Card name" });
  const results = search.getByRole("list", { name: "Search results" });
  await search.getByRole("button", { name: "Creatures" }).click();
  const additions = results.getByRole("button", { name: /^Add / });
  await expect(additions.nth(1)).toBeVisible({ timeout: 60_000 });
  const second = (await additions.nth(1).getAttribute("aria-label"))!.replace(/^Add /, "");
  await box.press("Enter");
  await expect(additions.nth(1)).toHaveAccessibleName(`Add ${second}`);
  await box.press("ArrowDown");
  await box.press("ArrowDown");
  const picked = results.locator('[aria-current="true"]');
  await expect(picked.getByRole("button", { name: `Add ${second}`, exact: true })).toBeVisible();
  await expect(box).toBeFocused();
  await box.press("Escape");
  await expect(picked).toHaveCount(0);
  await box.press("ArrowUp");
  await expect(picked).toHaveCount(1);
  await box.press("ArrowDown");
  await box.press("ArrowDown");
  await box.press("Enter");
  await expect(box).toBeFocused();
  await expect(search.getByRole("button", { name: "Creatures" })).toHaveAttribute("aria-pressed", "true");
  const deckList = recs.getByRole("region", { name: "Deck list", includeHidden: true });
  await expect(deckList.getByRole("button", { name: `Remove ${second}`, includeHidden: true })).toBeAttached();
});

test("a commander search puts the selected card in the command zone on Enter", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { recs, search } = await openCardSearch(page);
  const commanders = recs.getByRole("list", { name: "Commanders", exact: true });
  const remove = commanders.getByRole("button", { name: /^Remove / }).first();
  const name = (await remove.getAttribute("aria-label"))!.replace(/^Remove /, "");
  await remove.click();
  await expect(commanders).toHaveCount(0);
  const box = search.getByRole("searchbox", { name: "Card name" });
  await box.fill(name);
  await expect(search.getByRole("button", { name: `Make ${name} the commander` })).toBeVisible({ timeout: 60_000 });
  await box.press("Enter");
  await expect(commanders.getByRole("button", { name: `Remove ${name}` })).toBeVisible();
  await expect(box).toHaveValue("");
});

test("basic land shortcuts stay legible without symbols and follow the commander's colours", async ({ page }) => {
  await page.route("https://svgs.scryfall.io/card-symbols/**", (route) => route.abort());
  await page.setViewportSize({ width: 1440, height: 900 });
  const recs = await openDeckbuilder(page, deckWith(0));
  const search = recs.getByRole("region", { name: "Add cards" });
  const lands = search.getByRole("group", { name: "Add a basic land" });
  const island = lands.getByRole("button", { name: "Add Island" });
  await expect(island.locator("img")).toHaveJSProperty("complete", true);
  await expect(island).toHaveText("U");
  await expect(lands.getByRole("button", { name: "Add Forest" })).toHaveText("G");
  await recs
    .getByRole("list", { name: "Commanders", exact: true })
    .getByRole("button", { name: /^Remove / })
    .first()
    .click();
  await expect(lands).toHaveCount(0);

  const box = search.getByRole("searchbox", { name: "Card name" });
  await box.fill("Lurrus of the Dream-Den");
  await search.getByRole("button", { name: "Make Lurrus of the Dream-Den the commander" }).click();
  await expect(lands.getByRole("button", { name: "Add Plains" })).toHaveText("W");
  await expect(lands.getByRole("button", { name: /Island|Forest/ })).toHaveCount(0);
});

test("the deckbuilder's land buttons add a basic land in the commander's colours", async ({ page }) => {
  const { recs, search } = await openCardSearch(page);
  const button = search.getByRole("group", { name: "Add a basic land" }).getByRole("button").first();
  await expect(button).toBeVisible({ timeout: 60_000 });
  const land = ((await button.getAttribute("aria-label")) ?? "").replace(/^Add /, "");
  // On a phone the deck list is the other tab, so it is looked for hidden too.
  const deckList = recs.getByRole("region", { name: "Deck list", includeHidden: true });
  const copies = deckList
    .getByRole("button", { name: `One more ${land}`, includeHidden: true })
    .locator("xpath=..")
    .getByLabel(/ copies$/);
  const before = (await copies.count()) > 0 ? Number(await copies.textContent()) : 0;
  await button.click();
  await expect(copies).toHaveText(String(before + 1));
});

test("the deckbuilder search shows nothing once the name box is emptied, and Clear empties it", async ({ page }) => {
  const { search } = await openCardSearch(page);
  const box = search.getByRole("searchbox", { name: "Card name" });
  const results = search.getByRole("list", { name: "Search results" });

  await box.fill("sol");
  await expect(results).toBeVisible({ timeout: 60_000 });
  // One letter is not a search, and the commander's colours alone are not either.
  await box.fill("s");
  await expect(results).toBeHidden();
  await box.fill("sol");
  await expect(results).toBeVisible({ timeout: 60_000 });
  await box.fill("");
  await expect(results).toBeHidden();
  await expect(search.getByText(/^Type a card name/)).toBeVisible();

  // Clear does the same, and hands the box focus back.
  await box.fill("sol");
  await search.getByRole("button", { name: "Clear" }).click();
  await expect(box).toHaveValue("");
  await expect(box).toBeFocused();
});

test("puts the last decklist back in the box without analyzing it, and remembers the list view", async ({ page }) => {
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
  // Swipe or list is a choice on Add, Cut and Swap. The mocks' sample is short and opens on Add; the real catalog's is
  // at 100 and opens on Review, which has one view, so the choice is made (and looked for again) on Swap.
  const steps = recs.getByRole("navigation", { name: "Deck upgrade steps" });
  const opensOnAdd = (await steps.getByRole("button").first().innerText()).trim() === "Add";
  if (!opensOnAdd) await openSwap(page);
  await recs.getByRole("button", { name: "Show as a list" }).click();

  // A reload brings the deck back into the box and asks whether to carry on: opening the tool never analyzes an old
  // deck by itself. Waving the question away leaves the deck in the box.
  await page.reload();
  const resume = page.getByRole("dialog", { name: /^Continue with .+\?$/ });
  await expect(resume).toBeVisible({ timeout: 30_000 });
  await page.keyboard.press("Escape");
  await expect(resume).toBeHidden();
  const box = page.getByRole("textbox", { name: "Decklist" });
  await expect(box).not.toHaveValue("", { timeout: 30_000 });
  const note = page.getByText("Your last decklist is still here.");
  await expect(note).toBeVisible();
  await expect(recs).toBeHidden();

  // Editing the restored text hides the note: it stops describing the box the moment the box changes.
  const restoredText = await box.inputValue();
  await box.press("End");
  await box.type("\n");
  await expect(note).toBeHidden();
  // Putting the exact restored text back brings the note back, before analyzing.
  await box.fill(restoredText);
  await expect(note).toBeVisible();

  // Analyzing it picks up where the player left off, list view included.
  await page.getByRole("button", { name: "Analyze deck" }).click();
  await expect(recs).toBeVisible({ timeout: 60_000 });
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Not now" })
    .click({ timeout: 3_000 })
    .catch(() => undefined);
  // On a phone the view toggle now offers the swipe view back. The round picks up on the step it was left on.
  await expect(recs.getByRole("button", { name: "Swipe one card at a time" })).toBeVisible({ timeout: 60_000 });
  if (opensOnAdd) await expect(recs.getByRole("list", { name: "Cards to add" })).toBeVisible({ timeout: 60_000 });

  // Clearing the box forgets it, and the note goes with it.
  await page.getByRole("button", { name: "Edit decklist" }).click();
  await page.getByRole("button", { name: "Clear" }).click();
  await expect(box).toHaveValue("");
  await expect(page.getByText("Your last decklist is still here.")).toBeHidden();
});

test("asks whether to carry on with the last deck: yes analyzes it, no starts a new one", async ({ page }) => {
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

  // The question names the deck by its commander.
  await page.goto("/upgrade");
  const resume = page.getByRole("dialog", { name: /^Continue with .+\?$/ });
  await expect(resume).toBeVisible({ timeout: 30_000 });
  await resume.getByRole("button", { name: "Yes" }).click();
  await expect(recs).toBeVisible({ timeout: 60_000 });

  await page.goto("/upgrade");
  await expect(resume).toBeVisible({ timeout: 30_000 });
  await resume.getByRole("button", { name: "No" }).click();
  await expect(page.getByRole("textbox", { name: "Decklist" })).toHaveValue("");
  // No forgets the deck, so the next visit asks nothing.
  await page.reload();
  await expect(page.getByRole("textbox", { name: "Decklist" })).toHaveValue("");
  await expect(resume).toBeHidden();
});

test("renames a deck from its name in the deck bar, and remembers the name for the next visit", async ({ page }) => {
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

  await recs.getByRole("button", { name: /^Rename deck: / }).click();
  const field = recs.getByRole("textbox", { name: "Deck name" });
  await field.fill("Kitchen Table Brew");
  await field.press("Enter");
  await expect(recs.getByRole("button", { name: "Rename deck: Kitchen Table Brew" })).toBeVisible();

  // Escape puts the name back.
  await recs.getByRole("button", { name: "Rename deck: Kitchen Table Brew" }).click();
  await field.fill("Not this");
  await field.press("Escape");
  await expect(recs.getByRole("button", { name: "Rename deck: Kitchen Table Brew" })).toBeVisible();

  await page.reload();
  await expect(page.getByRole("dialog", { name: "Continue with Kitchen Table Brew?" })).toBeVisible({ timeout: 30_000 });
});

test("takes a decklist as a file, and turns a CSV export into decklist lines", async ({ page }) => {
  await page.goto("/upgrade");

  // An Archidekt-shaped deck CSV, with one card in two printings.
  const csv = [
    "Quantity,Name,Finish,Edition Code,Collector Number,Condition",
    "1,Sol Ring,Normal,C21,263,NM",
    "1,Sol Ring,Foil,LTC,284,NM",
    '1,"Liesa, Forgotten Archangel",Normal,MID,238,NM',
  ].join("\n");

  await page.locator("input[type=file]").setInputFiles({ name: "deck.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
  // The file stands in for the decklist box, so Analyze stays right under it; its text is a tap away.
  await expect(page.getByText("deck.csv")).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Decklist" })).toBeHidden();
  await page.getByRole("button", { name: "Show text" }).click();
  // The two Sol Ring rows are one card the deck runs twice, in the first printing listed.
  await expect(page.getByRole("textbox", { name: "Decklist" })).toHaveValue("2 Sol Ring (C21) 263\n1 Liesa, Forgotten Archangel (MID) 238");
});

test("reads a CSV pasted into the decklist box as it would a file", async ({ page }) => {
  await page.goto("/upgrade");
  // Chulane and Sol Ring are in the mock pool and the real catalog alike.
  await page
    .getByRole("textbox", { name: "Decklist" })
    .fill('Quantity,Name,Category\n1,Sol Ring,Ramp\n1,"Chulane, Teller of Tales",Commander{top}\n');
  await page.getByRole("button", { name: "Analyze deck" }).click();
  // The Category column names the commander: with Sol Ring taken for it, the page would ask for one instead.
  await expect(page.getByRole("region", { name: "Recommendations" })).toBeVisible({ timeout: 60_000 });
});

test("a pasted Moxfield link shows how to export the deck, and the list then takes its place", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const sent: string[] = [];
  page.on("request", (request) => {
    if (request.postData()?.includes("moxfield.com")) sent.push(request.url());
  });
  await page.goto("/upgrade");
  const guide = page.getByRole("status").filter({ hasText: "Moxfield deck links can't be imported" });
  // Not `fillDecklist`, which waits for "Analyze deck": a link that can't be imported keeps it disabled. Filled again
  // until the page has hydrated and answers.
  await expect(async () => {
    await page.getByRole("textbox", { name: "Decklist" }).fill("https://moxfield.com/decks/example");
    await expect(guide).toBeVisible({ timeout: 2_000 });
  }).toPass();
  await expect(guide.getByRole("listitem")).toHaveCount(3);
  await expect(page.getByRole("combobox", { name: "Where is it from?" })).toHaveText("Moxfield");
  await expect(page.getByRole("button", { name: "Analyze deck" })).toBeDisabled();
  expect(sent).toEqual([]);

  await page.evaluate(() => navigator.clipboard.writeText("1 Sol Ring"));
  const box = page.getByRole("textbox", { name: "Decklist" });
  await box.focus();
  await page.keyboard.press("End");
  await page.keyboard.press("ControlOrMeta+V");
  await expect(box).toHaveValue("1 Sol Ring");
  await expect(guide).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Analyze deck" })).toBeEnabled();
});

test("Where is it from? opens a site's steps without a link", async ({ page }) => {
  await page.goto("/upgrade");
  await fillDecklist(page, "1 Sol Ring");
  await page.getByRole("combobox", { name: "Where is it from?" }).click();
  await page.getByRole("option", { name: "ManaBox" }).click();
  const guide = page.getByRole("status").filter({ hasText: "From ManaBox" });
  await expect(guide.getByRole("listitem")).toHaveText([
    "Open the deck, then the three-dot menu at the top right.",
    "Choose Export and save the CSV file.",
    "Upload the file here.",
  ]);
});

test("a name search's next page continues the list rather than repeating it", async ({ request }) => {
  // Sorted, as the deckbuilder pages: without a sort the first page and later ones rank differently when the index is down.
  const page = async (offset: number) => {
    const res = await request.get(`/api/cards/search?q=angel&limit=5&offset=${offset}&sort=name_asc`);
    const body = (await res.json()) as { ok: boolean; data: { id: number }[] };
    expect(body.ok).toBe(true);
    return body.data.map((c) => c.id);
  };
  const first = await page(0);
  // CI's database has no catalog, so there is nothing to page there.
  test.skip(first.length === 0, "no catalog loaded");
  const second = await page(first.length);
  expect(second.filter((id) => first.includes(id))).toEqual([]);
});

test("builds a deck for a picked commander, then goes through it card by card", async ({ page }) => {
  await page.goto("/build");
  // Chulane is the mock catalog's one commander, and a popular one in the real catalog.
  const build = page.getByRole("button", { name: "Build deck" });
  // Nothing to build until a commander is picked; the pick alone builds nothing.
  await expect(build).toBeDisabled();
  await page.getByRole("combobox", { name: "Commander", exact: true }).fill("Chulane");
  await page
    .getByRole("option", { name: /Chulane/ })
    .first()
    .click({ timeout: 30_000 });
  await clearBuildBudget(page);
  await build.click();
  const built = page.getByRole("region", { name: "Your built deck" });
  await expect(built).toBeVisible({ timeout: 90_000 });
  // Without a collection the build draws on every card, and says how to build from owned cards instead.
  await expect(built.getByText(/picked from every card in print/)).toBeVisible();
  await expect(built.getByRole("link", { name: "Import your collection" })).toBeVisible();
  await built.getByRole("button", { name: "Next Steps" }).click();
  await expect(page.getByRole("region", { name: "Recommendations" })).toBeVisible({ timeout: 90_000 });
});

/** Builds Chulane, the mock catalog's commander, at `bracket`, with no budget. Returns the built deck. */
/** `tournament`: at bracket 5, checks the cEDH switch starts off, and turns it on when true. */
async function buildChulaneAt(page: Page, bracket: number, tournament?: boolean) {
  await page.goto("/build");
  await page.getByRole("combobox", { name: "Commander", exact: true }).fill("Chulane");
  await page
    .getByRole("option", { name: /Chulane/ })
    .first()
    .click({ timeout: 30_000 });
  await page.getByRole("combobox", { name: "Bracket" }).click();
  await page.getByRole("option", { name: new RegExp(`^${bracket}`) }).click();
  if (tournament !== undefined) {
    const toggle = page.getByRole("switch", { name: "cEDH" });
    await expect(toggle).not.toBeChecked();
    if (tournament) await toggle.click();
  }
  await clearBuildBudget(page);
  await page.getByRole("button", { name: "Build deck" }).click();
  const built = page.getByRole("region", { name: "Your built deck" });
  await expect(built).toBeVisible({ timeout: 90_000 });
  return built;
}

test("a build under its bracket offers Fix Now, and Approve adds the cards", async ({ page }) => {
  // Mock builds read power at bracket 4 only (from price), so this one lands under it with lift cards to offer.
  test.skip(process.env.NEXT_PUBLIC_USE_MOCKS !== "1", "the under-bracket offer is set up in the mock catalog");
  const built = await buildChulaneAt(page, 4);
  const alert = built.getByRole("group", { name: "Sub Bracket 4" });
  await expect(alert).toBeVisible();
  // Fix Now holds its place while the offer is checked, then opens it.
  const fixNow = alert.getByRole("button", { name: /^Fix Now/ });
  await expect(fixNow).not.toHaveAttribute("aria-disabled", "true", { timeout: 30_000 });
  await fixNow.click();
  const modal = page.getByRole("dialog", { name: "Sub Bracket 4" });
  // The card list opens expanded (T140); its summary folds it and opens it again.
  const cards = modal.getByRole("list", { name: "Cards to add" });
  await expect(cards).toBeVisible();
  const summary = modal.getByText(/^Add \d+ cards? ·/);
  await summary.click();
  await expect(cards).toBeHidden();
  await summary.click();
  await expect(cards).toBeVisible();
  await expect(modal.getByText(/^Brings deck to bracket \d!$/)).toBeVisible();

  // Dismiss closes the modal and keeps the alert, with focus back on Fix Now.
  await modal.getByRole("button", { name: "Dismiss" }).click();
  await expect(modal).toBeHidden();
  await expect(fixNow).toBeFocused();

  // Approve adds the cards: the alert turns green, then leaves, and focus moves on to Next Steps.
  await fixNow.click();
  await page.getByRole("dialog", { name: "Sub Bracket 4" }).getByRole("button", { name: "Approve" }).click();
  await expect(built.getByRole("group", { name: "Cards added" })).toBeVisible();
  await expect(built.getByRole("group", { name: "Cards added" })).toBeHidden({ timeout: 10_000 });
  await expect(built.getByRole("button", { name: "Next Steps" })).toBeFocused();
});

test("a tournament build under bracket 5 says it is as close as it gets, with Dismiss alone", async ({ page }) => {
  test.skip(process.env.NEXT_PUBLIC_USE_MOCKS !== "1", "the under-bracket build is set up in the mock catalog");
  await page.goto("/build");
  // The Tournament switch shows only at bracket 5.
  await expect(page.getByRole("switch", { name: "cEDH" })).toHaveCount(0);
  const built = await buildChulaneAt(page, 5, true);
  // Mock builds at 5 read by the rules alone, never 5: the green notice, not the Sub Bracket warning, and no Fix Now.
  const notice = built.getByRole("group", { name: /^We only rate tournament decks at Bracket 5/ });
  await expect(notice).toBeVisible();
  await expect(notice.getByRole("button", { name: /^Fix Now/ })).toHaveCount(0);
  await expect(built.getByRole("link", { name: "TopDeck.gg" })).toBeVisible();

  // Off, bracket 5 is Unlimited: built again with no tournament notice and no TopDeck.gg credit.
  const toggle = page.getByRole("switch", { name: "cEDH" });
  await toggle.click();
  const unlimited = page.getByRole("region", { name: "Your built deck" });
  await expect(unlimited).toBeVisible({ timeout: 90_000 });
  await expect(toggle).not.toBeChecked();
  await expect(unlimited.getByRole("group", { name: /^We only rate tournament decks/ })).toHaveCount(0);
  await expect(unlimited.getByRole("link", { name: "TopDeck.gg" })).toHaveCount(0);

  await toggle.click();
  await expect(notice).toBeVisible({ timeout: 90_000 });
  await notice.getByRole("button", { name: "Dismiss" }).click();
  await expect(notice).toBeHidden();
  await expect(built.getByRole("button", { name: "Next Steps" })).toBeFocused();
});

test("a built deck survives Back from its round and a reload", async ({ page }) => {
  await page.goto("/build");
  await page.getByRole("combobox", { name: "Commander", exact: true }).fill("Chulane");
  await page
    .getByRole("option", { name: /Chulane/ })
    .first()
    .click({ timeout: 30_000 });
  await clearBuildBudget(page);
  await page.getByRole("button", { name: "Build deck" }).click();
  const built = page.getByRole("region", { name: "Your built deck" });
  await expect(built).toBeVisible({ timeout: 90_000 });
  await expect(page).toHaveURL(/\/build\?resume=build$/);

  await built.getByRole("button", { name: "Next Steps" }).click();
  const recs = page.getByRole("region", { name: "Recommendations" });
  await expect(recs).toBeVisible({ timeout: 90_000 });
  await expect(page).toHaveURL(/\/upgrade$/);
  await page.goBack();
  await expect(built).toBeVisible();
  await expect(recs).toBeHidden();
  await page.goForward();
  await expect(recs).toBeVisible();

  await page.goBack();
  await page.reload();
  await expect(built).toBeVisible({ timeout: 30_000 });
  // Changing commander is back to the form, and stays there over a reload.
  await built.getByRole("button", { name: "Change commander" }).click();
  await expect(page.getByRole("combobox", { name: "Commander", exact: true })).toBeVisible();
  await expect(page).toHaveURL(/\/build$/);
});

test("commander page builds its commander", async ({ page }) => {
  test.skip(!process.env.E2E_LOCAL_DATA, "commander pages need the corpus (E2E_LOCAL_DATA)");
  await page.goto("/commander/liesa-forgotten-archangel");
  await page.getByRole("link", { name: "Build a Liesa deck" }).click();
  await expect(page).toHaveURL(/\/build\?commander=liesa-forgotten-archangel/);
  // The plate shows the linked commander in place of the search box, ready to build. Next keeps the commander page
  // mounted but hidden, its heading and art credit carrying the name too, so only the shown plate counts.
  await expect(page.getByRole("button", { name: "Build deck" })).toBeEnabled({ timeout: 30_000 });
  await expect(page.locator("p").getByText("Liesa, Forgotten Archangel", { exact: true }).filter({ visible: true })).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Commander", exact: true })).toHaveCount(0);
});

test("Build's Popular commanders are links to Build, and a tap picks the commander in place, both of a pair", async ({ page }) => {
  test.skip(!process.env.E2E_LOCAL_DATA, "Popular commanders need the corpus (E2E_LOCAL_DATA)");
  await page.goto("/build");
  const popular = page.getByRole("region", { name: "Popular commanders" });
  // The tiles alone: the section also links to Discover and credits its deck sources.
  const tiles = popular.getByRole("list", { name: "Most built commanders" }).getByRole("link");
  await expect(tiles).toHaveCount(BUILD_POPULAR_TILES);
  // Real links in the page's HTML, for crawlers and a new tab.
  for (const href of await tiles.evaluateAll((links) => links.map((link) => link.getAttribute("href")))) {
    expect(href).toMatch(/^\/build\?commander=[a-z0-9-]+$/);
  }
  // A pair's tile: the first commander's name, then "with" its partner.
  const pair = tiles.filter({ has: page.getByText(/^with /) }).first();
  const [lead, partner] = (await pair.innerText()).split("\n");
  await pair.click();
  await expect(page.getByRole("button", { name: "Build deck" })).toBeEnabled();
  await expect(page).toHaveURL(/\/build$/);
  await expect(page.locator("p").getByText(`${lead} and ${partner?.replace(/^with /, "")}`, { exact: true })).toBeVisible();
  await expect(popular).toHaveCount(0);
  // Change brings the picker and the tiles back.
  await page.getByRole("button", { name: "Change" }).click();
  await expect(page.getByRole("combobox", { name: "Commander", exact: true })).toBeVisible();
  await expect(tiles).toHaveCount(BUILD_POPULAR_TILES);
});

test("with a collection, Popular commanders lists the ones it owns, as the setting was when the page loaded", async ({ page }) => {
  test.skip(!process.env.E2E_LOCAL_DATA, "Popular commanders need the corpus (E2E_LOCAL_DATA)");
  // Six popular commanders (the fewest that replace the default list), one of them past the default tiles (its card is
  // read on the page), a pair, and half of another pair.
  const owned = ["Sam, Loyal Attendant", "Frodo, Adventurous Hobbit", "Kratos, Stoic Father", "The Ur-Dragon", "Krenko, Mob Boss"];
  await page.goto("/collection/import");
  await page
    .getByLabel("Collection import", { exact: true })
    .fill([...owned, "Atraxa, Praetors' Voice", "Pantlaza, Sun-Favored", "Edgar Markov"].map((name) => `1 ${name}`).join("\n"));
  await page.getByRole("button", { name: "Import collection", exact: true }).click();
  await expect(page.getByRole("region", { name: "Saved collection" })).toBeVisible({ timeout: 30_000 });

  await page.goto("/build");
  const mine = page.getByRole("region", { name: "Popular in your collection" });
  await expect(mine).toBeVisible({ timeout: 30_000 });
  await expect(mine.getByRole("link")).toHaveCount(6);
  await expect(mine.getByRole("link", { name: /Edgar Markov/ })).toBeVisible();
  await expect(mine.getByRole("link", { name: /Kratos/ })).toHaveCount(0);
  // Turning the collection off leaves the tiles as the page load chose them; the next load follows the setting.
  await page.getByRole("switch", { name: "Use my collection" }).click();
  await expect(mine).toBeVisible();
  await page.reload();
  await expect(page.getByRole("region", { name: "Popular commanders" }).getByRole("link")).toHaveCount(BUILD_POPULAR_TILES);
  await expect(mine).toHaveCount(0);
});

test("a build the server can't answer at first says it is warming up and tries again", async ({ page }) => {
  test.skip(!process.env.E2E_LOCAL_DATA, "the mock recommendations never reach /api/recs (E2E_LOCAL_DATA)");
  // The server's answer to a cold database's timeout, for the first two tries; the third goes through.
  const unavailable = { ok: false, error: { code: "UPSTREAM_UNAVAILABLE", message: "Couldn't build the deck. Try again in a moment." } };
  const attempts: string[] = [];
  await page.route("**/api/recs/build", async (route) => {
    attempts.push(route.request().headers()["x-recs-attempt"] ?? "none");
    if (attempts.length < 3) await route.fulfill({ status: 503, json: unavailable });
    else await route.continue();
  });
  await page.goto("/build");
  await page.getByRole("combobox", { name: "Commander", exact: true }).fill("Chulane");
  await page
    .getByRole("option", { name: /Chulane/ })
    .first()
    .click({ timeout: 30_000 });
  await clearBuildBudget(page);
  await page.getByRole("button", { name: "Build deck" }).click();

  const warming = page.getByRole("status", { name: "Warming up" });
  await expect(warming).toBeVisible({ timeout: 30_000 });
  // On screen it runs the warming-up lines, starting with the first.
  await expect(warming.getByText("Stacking the deck…")).toBeVisible();
  await expect(page.getByRole("region", { name: "Your built deck" })).toBeVisible({ timeout: 90_000 });
  expect(attempts).toEqual(["1", "2", "3"]);
  await expect(page.getByText("Couldn't build the deck.")).toHaveCount(0);
});

test("an unknown commander slug leaves the picker empty", async ({ page }) => {
  await page.goto("/build?commander=not-a-commander");
  await expect(page.getByRole("combobox", { name: "Commander", exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("button", { name: "Build deck" })).toBeDisabled();
});

test("the old /deck addresses redirect to Build and Upgrade, keeping the rest of the query", async ({ request }) => {
  const redirectOf = async (path: string) => {
    const res = await request.get(path, { maxRedirects: 0 });
    const to = new URL(res.headers()["location"] ?? "", "http://localhost");
    return { status: res.status(), to: to.pathname + to.search };
  };
  expect(await redirectOf("/deck?start=build&commander=liesa-forgotten-archangel")).toEqual({
    status: 308,
    to: "/build?commander=liesa-forgotten-archangel",
  });
  expect(await redirectOf("/deck?start=build")).toEqual({ status: 308, to: "/build" });
  expect(await redirectOf("/deck?deck=abc12345")).toEqual({ status: 308, to: "/upgrade?deck=abc12345" });
  expect(await redirectOf("/deck")).toEqual({ status: 308, to: "/upgrade" });
});

test("the tool pages are canonical to the bare page; only a visitor's own state is noindex", async ({ page }) => {
  for (const path of ["/build", "/upgrade"]) {
    await page.goto(path);
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute("href", new RegExp(`${path}$`));
    await expect(page.locator("#tool-about")).toHaveText(/^How does the /);
    expect(await page.locator('meta[name="robots"]').count(), path).toBe(0);
  }
  // A commander page's build link: the canonical alone, so the link's words count for /build.
  await page.goto("/build?commander=not-a-commander");
  expect(await page.locator('meta[name="robots"]').count()).toBe(0);
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute("href", /\/build$/);
  // A step to resume is one visitor's.
  await page.goto("/upgrade?resume=round");
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", "noindex, follow");
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute("href", /\/upgrade$/);
});

test("fits a pasted list to the collection: owned cards stay, the rest comes from the collection", async ({ page }) => {
  test.skip(!process.env.E2E_LOCAL_DATA, "matching a collection needs the synced catalog (E2E_LOCAL_DATA)");
  await page.goto("/collection/import");
  await page.getByLabel("Collection import", { exact: true }).fill("1 Liesa, Forgotten Archangel\n1 Arcane Signet\n1 Swords to Plowshares");
  await page.getByRole("button", { name: "Import collection", exact: true }).click();
  await expect(page.getByRole("region", { name: "Saved collection" })).toBeVisible({ timeout: 30_000 });

  await page.goto("/upgrade");
  await page.getByRole("button", { name: "Use sample deck" }).click();
  await page.getByRole("button", { name: "Fit it to my collection" }).click();
  const built = page.getByRole("region", { name: "Your built deck" });
  await expect(built).toBeVisible({ timeout: 90_000 });
  await expect(built.getByText(/^Kept \d+ of the list's \d+ cards\./)).toBeVisible();
  // Sol Ring is in the sample list but not the collection, so it goes out.
  await expect(built.getByRole("list", { name: "Cards from the list you don't own" }).getByText("Sol Ring", { exact: true })).toBeVisible();
  await built.getByRole("button", { name: "Back to the list" }).click();
  await expect(page.getByLabel("Decklist")).toBeVisible();
});

test("a full deck has nothing to add or cut: the round opens on Review", async ({ page }) => {
  test.skip(!process.env.E2E_LOCAL_DATA, "The 100-card sample deck is the real catalog's (E2E_LOCAL_DATA)");
  await page.goto("/upgrade");
  await page.getByRole("button", { name: "Use sample deck" }).click();
  await page.getByRole("button", { name: "Analyze deck" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Not now" })
    .click({ timeout: 3_000 })
    .catch(() => undefined);
  const steps = page.getByRole("navigation", { name: "Deck upgrade steps" });
  await expect(steps.getByRole("button")).toHaveText(["Review", "Swap", "Finish"], { timeout: 60_000 });
});

// The plain Playwright test: the fixture's handler would answer the offer before this check could see it.
withoutOfferSkip("offers a collection import on every visit until there is one", async ({ page }) => {
  const offer = page.getByRole("dialog", { name: "Hold up — got cards already?" });
  await page.goto("/build");
  await expect(offer).toBeVisible({ timeout: 30_000 });
  await offer.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(offer).toBeHidden();
  await expect(page.getByRole("combobox", { name: "Commander", exact: true })).toBeVisible();

  // Going to the import and back without importing anything asks again.
  await page.reload();
  await expect(offer).toBeVisible({ timeout: 30_000 });
  await offer.getByRole("link", { name: "Add collection" }).click();
  await expect(page).toHaveURL(/\/collection\/import\?next=/);
  await page.goBack();
  await expect(offer).toBeVisible({ timeout: 30_000 });
});

test("the start form's budget validates", async ({ page }) => {
  await page.goto("/upgrade");
  await expect(page.getByRole("combobox", { name: "Bracket" })).toHaveText("3 Clash");
  const perCard = page.getByRole("textbox", { name: "Max per card" });
  // By text: Next's route announcer is a role="alert" too. The collection offer can open over the form as the first
  // value goes in and swallow it, so that one is retried until it lands.
  await expect(async () => {
    await perCard.fill("-1");
    await expect(page.getByText("A budget can't be negative.")).toBeVisible({ timeout: BUDGET_TRY_MS });
  }).toPass({ timeout: BUDGET_RETRY_MS });
  await perCard.fill("abc");
  await expect(page.getByText("Enter a price per card.")).toBeVisible();
  await perCard.fill("5");
  await expect(page.getByText("Enter a price per card.")).toBeHidden();
  // $0 to spend without a collection can only use cards the player owns: the form says so and offers the import.
  await page.getByRole("textbox", { name: "Max to spend" }).fill("0");
  await expect(page.getByText("With $0 we can only use cards you own.")).toBeVisible();
  await expect(page.getByRole("link", { name: "Import collection" })).toBeVisible();

  // $0 a card with money to spend lets nothing be bought: Max per card goes red and Analyze waits until it is fixed.
  const spend = page.getByRole("textbox", { name: "Max to spend" });
  const capError = page.getByText("Max per card is $0, so nothing can be bought. Raise it or leave it blank.");
  await page.getByRole("button", { name: "Use sample deck" }).click();
  await perCard.fill("0");
  await spend.fill("650");
  await expect(capError).toBeVisible();
  await expect(perCard).toHaveAttribute("aria-invalid", "true");
  await expect(page.getByRole("button", { name: "Analyze deck" })).toBeDisabled();
  await perCard.fill("");
  await expect(capError).toBeHidden();
  await expect(perCard).not.toHaveAttribute("aria-invalid", "true");
  await expect(page.getByRole("button", { name: "Analyze deck" })).toBeEnabled();
});

/** Pastes the sample (estimated Bracket 3), asks for Bracket 2 and analyzes. */
async function analyzeAtBracketTwo(page: Page) {
  await page.goto("/upgrade");
  await page.getByRole("button", { name: "Use sample deck" }).click();
  await page.getByRole("combobox", { name: "Bracket" }).click();
  await page.getByRole("option", { name: "2 Battlecruiser" }).click();
  await page.getByRole("button", { name: "Analyze deck" }).click();
  const warning = page.getByRole("dialog", { name: "Deck Bracket 3" });
  await expect(warning).toBeVisible({ timeout: 60_000 });
  await expect(
    warning.getByText("Your deck is above your selected bracket. We will reduce its power level to your selected Bracket (Bracket 2)."),
  ).toBeVisible();
  return warning;
}

test("a deck above the chosen bracket warns; Cancel returns to Bracket", async ({ page }) => {
  const warning = await analyzeAtBracketTwo(page);
  await warning.getByRole("button", { name: "Cancel" }).click();
  await expect(warning).toBeHidden();
  await expect(page.getByRole("combobox", { name: "Bracket" })).toBeFocused();
  await expect(page.getByRole("navigation", { name: "Deck upgrade steps" })).toBeHidden();
});

test("Proceed continues to the round", async ({ page }) => {
  const warning = await analyzeAtBracketTwo(page);
  await warning.getByRole("button", { name: "Proceed" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Not now" })
    .click({ timeout: 3_000 })
    .catch(() => undefined);
  await expect(page.getByRole("navigation", { name: "Deck upgrade steps" })).toBeVisible({ timeout: 60_000 });
});

test("a fresh link to Upgrade a Deck opens the paste screen, offering the unsaved deck back", async ({ page }) => {
  await page.goto("/upgrade");
  await page.getByRole("button", { name: "Use sample deck" }).click();
  await page.getByRole("button", { name: "Analyze deck" }).click();
  await expect(page.getByRole("region", { name: "Recommendations" })).toBeVisible({ timeout: 60_000 });

  // Away and back by the header menu's links: client navigations, so Next keeps the round alive in the background.
  await page.getByRole("button", { name: "Menu" }).click();
  await page.getByRole("link", { name: "My Collection" }).click();
  await expect(page).toHaveURL(/\/collection$/);
  await page.getByRole("button", { name: "Menu" }).click();
  await page.getByRole("link", { name: "Upgrade a Deck" }).click();
  await expect(page).toHaveURL(/\/upgrade$/);
  // A new deck starts at the paste screen; the round's deck, saved only here, is offered back.
  const resume = page.getByRole("dialog", { name: /^Continue with/ });
  await expect(resume).toBeVisible({ timeout: 30_000 });
  await page.keyboard.press("Escape");
  await expect(resume).toBeHidden();
  await expect(page.getByRole("textbox", { name: "Decklist" })).not.toHaveValue("");
  await expect(page.getByRole("region", { name: "Recommendations" })).toBeHidden();
});
