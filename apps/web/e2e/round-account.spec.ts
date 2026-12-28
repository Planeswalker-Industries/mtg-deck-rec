import {
  dismissLookup,
  FIX_MOVE,
  KEEP_CARD,
  SWAP_CARDS,
  expect,
  openCorrection,
  openSaveSheet,
  openSwap,
  reviewHeadline,
  test,
  toReview,
  DECK_PAGE_URL,
  type Page,
  type Request,
  pickSampleDeck,
} from "./fixtures";
import { DRAFTS_KEY } from "../src/lib/deck-storage-keys";
import { latestSignInCode, mailpit, signIn } from "./mailpit";

/** How long the deck lookup gets to open here, where the round behind it is still loading. */
const SLOW_LOOKUP_MS = 5_000;

/*
 * The round against an account (T158): what Save stores from Review and Swap, what Undo and Start over leave around a
 * save, what a failed or cancelled save leaves, and a round coming back after a reload, on a saved deck opened again,
 * after leaving the page, and from a value stored before this build.
 * The stored deck is read through its own export, and compared with the pasted list plus the moves the screen named.
 */

// Saving needs an account, so these run only where the local mail catcher is up.
test.skip(!mailpit, "set E2E_MAILPIT_URL to run the round's account checks");
test.skip(!process.env.E2E_LOCAL_DATA, "the sample deck's rule breaks and weaker fits are the real catalog's (E2E_LOCAL_DATA)");

/** Recommendations on a cold server take a while. */
const WAIT_MS = 60_000;
/** A page that takes its time, on a slow connection. */
const SLOW_PAGE_MS = 2_500;
/** A Commander deck's cards, commander included. */
const DECK_SIZE = 100;

/** Cards by front-face name, with their copies: the same for a decklist, an export and a button's label. */
type Cards = Record<string, number>;
const front = (name: string) => name.split(" // ")[0]!.trim();

function cardsOf(decklist: string): Cards {
  const cards: Cards = {};
  for (const line of decklist.split(/\r?\n/)) {
    const match = /^(\d+) (.+?)(?: \([A-Za-z0-9]+\) \S+)?$/.exec(line.trim());
    if (match) cards[front(match[2]!)] = (cards[front(match[2]!)] ?? 0) + Number(match[1]);
  }
  return cards;
}

const size = (cards: Cards) => Object.values(cards).reduce((sum, n) => sum + n, 0);

interface Move {
  out: string;
  in: string;
}

function after(cards: Cards, ...moves: readonly Move[]): Cards {
  const next = { ...cards };
  for (const move of moves) {
    expect(next[move.out], `${move.out} is in the deck`).toBeGreaterThan(0);
    expect(next[move.in], `${move.in} is not yet in the deck`).toBeUndefined();
    next[move.out]! -= 1;
    if (next[move.out] === 0) delete next[move.out];
    next[move.in] = 1;
  }
  return next;
}

const recsOf = (page: Page) => page.getByRole("region", { name: "Recommendations" });
const steps = (page: Page) => recsOf(page).getByRole("navigation", { name: "Deck upgrade steps" });
const currentStep = (page: Page) => steps(page).locator('button[aria-current="step"]');
const control = (page: Page, name: "Undo" | "Start over") =>
  recsOf(page).getByRole("group", { name: "This round" }).getByRole("button", { name });
const rater = (page: Page) => recsOf(page).getByRole("region", { name: "Swipe through cards to replace" });
const swapButton = (page: Page) => rater(page).getByRole("button", { name: SWAP_CARDS });
const keepButton = (page: Page) => rater(page).getByRole("button", { name: KEEP_CARD });
const progress = (page: Page, reviewed: number, swapped: number) =>
  recsOf(page)
    .getByRole("status")
    .filter({ hasText: `${reviewed} reviewed · ${swapped} swapped` });
const picked = (page: Page) => recsOf(page).getByRole("list", { name: "Swaps picked" }).getByRole("listitem");

/** A fresh account with the sample deck analyzed: at 100, so the round opens on Review. */
async function startRound(page: Page, request: Parameters<typeof signIn>[1], who: string) {
  await signIn(page, request, `round-${who}-${Date.now()}@test.invalid`, "/decks");
  await page.goto("/upgrade");
  await pickSampleDeck(page);
  const box = page.locator("#decklist");
  await expect(box).not.toHaveValue("");
  const original = cardsOf(await box.inputValue());
  expect(size(original)).toBe(DECK_SIZE);
  await page.getByRole("button", { name: "Analyze deck" }).click();
  await dismissLookup(page, SLOW_LOOKUP_MS);
  await expect(reviewHeadline(page)).toBeVisible({ timeout: WAIT_MS });
  return original;
}

/** The correction's pairs made this round, as the browser keeps them. */
const fixesMade = async (page: Page): Promise<{ in: { name: string }; out: { name: string } }[]> =>
  JSON.parse((await storedRound(page)) ?? "null")?.state.fixes ?? [];

/**
 * From Review's overview, the first rule break traded out; back on the overview. The traded cards are read from the
 * stored round, not from the pair's labels.
 */
async function correct(page: Page): Promise<Move> {
  await openCorrection(page, "Find a replacement");
  const move = recsOf(page).getByRole("region", FIX_MOVE);
  const made = (await fixesMade(page)).length;
  await move.getByRole("button", { name: /^Swap / }).click();
  await expect.poll(async () => (await fixesMade(page)).length, { timeout: WAIT_MS }).toBe(made + 1);
  // The line may have more cards to trade: back to the overview by hand if it didn't return by itself.
  if (await move.isVisible()) await recsOf(page).getByRole("button", { name: "Back to review" }).click();
  await expect(reviewHeadline(page)).toBeVisible({ timeout: WAIT_MS });
  const last = (await fixesMade(page)).at(-1)!;
  return { out: front(last.out.name), in: front(last.in.name) };
}

/**
 * Answers the dealt card with one of Swap's two buttons, and waits for it to leave. The view ignores an answer that
 * lands just after the last one (swipe-rater.tsx, SWIPE_COOLDOWN_MS), so the click is tried until the card moves.
 */
async function answer(page: Page, label: string) {
  const button = rater(page).getByRole("button", { name: label, exact: true });
  await expect(async () => {
    if (await button.isVisible()) await button.click({ timeout: 1_000 });
    await expect(button).toHaveCount(0, { timeout: 2_000 });
  }).toPass({ timeout: WAIT_MS });
}

/** Takes the pair Swap has dealt. */
async function swapDealt(page: Page): Promise<Move> {
  const button = swapButton(page);
  await expect(button).toBeVisible({ timeout: WAIT_MS });
  const label = (await button.getAttribute("aria-label"))!;
  const [, into, out] = /^Swap cards: (.+) in, (.+) out$/.exec(label)!;
  await answer(page, label);
  return { out: front(out!), in: front(into!) };
}

/** Keeps the card Swap has dealt. */
async function keepDealt(page: Page) {
  const button = keepButton(page);
  await expect(button).toBeVisible({ timeout: WAIT_MS });
  await answer(page, (await button.getAttribute("aria-label"))!);
}

/** Saves a deck that isn't saved yet: the round's Save, then the sheet. Lands on the deck page, whose address it returns. */
async function saveNew(page: Page, name: string): Promise<string> {
  const sheet = await openSaveSheet(page);
  await sheet.getByRole("textbox", { name: "Name" }).fill(name);
  await sheet.getByRole("button", { name: "Save", exact: true }).click();
  await page.waitForURL(DECK_PAGE_URL, { timeout: WAIT_MS });
  await expect(page.getByRole("heading", { level: 1, name: `Saved ${name}` })).toBeVisible({ timeout: WAIT_MS });
  return page.url().split("?")[0]!;
}

/** Save changes on an open saved deck, which lands on the deck page it came from. */
async function saveChanges(page: Page) {
  await recsOf(page).getByRole("button", { name: "Save", exact: true }).click();
  await page.getByRole("menuitem", { name: /^Save changes/ }).click();
  await page.waitForURL(DECK_PAGE_URL, { timeout: WAIT_MS });
  return page.url();
}

/** A request that writes a deck to the account: a server action whose body carries one. */
const isSave = (request: Request) =>
  request.method() === "POST" && request.headers()["next-action"] !== undefined && (request.postData() ?? "").includes('"isPublic"');

/** Counts the deck writes the page sends from here on. */
function countSaves(page: Page) {
  let sent = 0;
  page.on("request", (request) => {
    if (isSave(request)) sent += 1;
  });
  return () => sent;
}

/** A saved deck opened again in the tool lands on its round, without the paste screen's question on top. */
async function expectRound(page: Page, step: "Review" | "Swap" | "Finish") {
  await dismissLookup(page, SLOW_LOOKUP_MS);
  await expect(steps(page)).toBeVisible({ timeout: WAIT_MS });
  await expect(currentStep(page)).toHaveText(step);
  await expect(page.getByRole("dialog", { name: /^Continue with / })).toHaveCount(0);
}

/** The saved deck as its export lists it. */
async function stored(page: Page, deckUrl: string): Promise<Cards> {
  const res = await page.request.get(`${deckUrl}/export?format=txt`);
  expect(res.status()).toBe(200);
  return cardsOf(await res.text());
}

/** The deck tool on a saved deck, as the deckbuilder's "Upgrade this deck" opens it. */
async function openSaved(page: Page, deckUrl: string) {
  await page.goto(`/upgrade?deck=${deckUrl.split("/").pop()}`);
  await dismissLookup(page, SLOW_LOOKUP_MS);
  await expect(reviewHeadline(page)).toBeVisible({ timeout: WAIT_MS });
}

async function expectDeckCount(page: Page, count: number) {
  await page.goto("/decks");
  await expect(page.getByRole("listitem")).toHaveCount(count, { timeout: WAIT_MS });
}

/** A fresh load of the paste screen, which offers the remembered deck back; Yes picks the round up. */
async function resume(page: Page) {
  await page
    .getByRole("dialog", { name: /^Continue with / })
    .getByRole("button", { name: "Yes" })
    .click({ timeout: WAIT_MS });
  await dismissLookup(page, SLOW_LOOKUP_MS);
  await expect(steps(page)).toBeVisible({ timeout: WAIT_MS });
}

/** What Review says: its headline, and each line under "To review". */
async function overview(page: Page) {
  await expect(reviewHeadline(page)).toBeVisible({ timeout: WAIT_MS });
  return {
    headline: await reviewHeadline(page).innerText(),
    lines: await toReview(page).getByRole("listitem").allInnerTexts(),
  };
}

/** What Swap shows: the decisions made and the pair dealt. */
async function swapState(page: Page) {
  await expect(keepButton(page)).toBeVisible({ timeout: WAIT_MS });
  await expect(swapButton(page)).toBeVisible({ timeout: WAIT_MS });
  return {
    picked: await picked(page).allInnerTexts(),
    keep: await keepButton(page).getAttribute("aria-label"),
    swap: await swapButton(page).getAttribute("aria-label"),
  };
}

/** The round's choices as this browser keeps them, with the pasted deck they are made on. */
const storedRound = (page: Page) =>
  page.evaluate((key) => {
    const round = JSON.parse(localStorage.getItem(key) ?? "null")?.pasted?.round;
    return round ? JSON.stringify(round) : null;
  }, DRAFTS_KEY);
/** Puts another round in its place, for the next load to find. */
const storeRound = (page: Page, round: unknown) =>
  page.evaluate(
    ([key, json]) => {
      const drafts = JSON.parse(localStorage.getItem(key!)!);
      drafts.pasted.round = JSON.parse(json!);
      localStorage.setItem(key!, JSON.stringify(drafts));
    },
    [DRAFTS_KEY, JSON.stringify(round)],
  );

test("Save from Review stores the deck on screen, with the correction made there", async ({ page, request }) => {
  test.setTimeout(240_000);
  const original = await startRound(page, request, "review");
  const move = await correct(page);
  await expect(currentStep(page)).toHaveText("Review");

  const url = await saveNew(page, `T158 round e2e review ${Date.now()}`);
  const saved = await stored(page, url);
  expect(saved).toEqual(after(original, move));
  expect(size(saved)).toBe(DECK_SIZE);
  await expectDeckCount(page, 1);
});

test("Save from Swap stores a swap made there, and a later swap goes into the same deck", async ({ page, request }) => {
  test.setTimeout(300_000);
  const original = await startRound(page, request, "swap");
  await openSwap(page);
  const first = await swapDealt(page);
  await expect(progress(page, 1, 1)).toBeVisible();
  await expect(currentStep(page)).toHaveText("Swap");

  const url = await saveNew(page, `T158 round e2e swap ${Date.now()}`);
  const once = await stored(page, url);
  expect(once).toEqual(after(original, first));
  expect(size(once)).toBe(DECK_SIZE);

  await openSaved(page, url);
  await openSwap(page);
  const second = await swapDealt(page);
  // A choice alone writes nothing: the account keeps what was last saved.
  expect(await stored(page, url)).toEqual(once);

  expect(await saveChanges(page)).toBe(`${url}?saved=1`);
  const twice = await stored(page, url);
  expect(twice).toEqual(after(once, second));
  expect(size(twice)).toBe(DECK_SIZE);
  await expectDeckCount(page, 1);
});

test("Undo and Start over before a save are what gets saved; after one, the round starts from the saved deck", async ({
  page,
  request,
}) => {
  test.setTimeout(360_000);
  const original = await startRound(page, request, "undo");

  // A swap taken back with Undo is not saved.
  await openSwap(page);
  await swapDealt(page);
  await control(page, "Undo").click();
  await expect(progress(page, 0, 0)).toBeVisible();
  const url = await saveNew(page, `T158 round e2e undo ${Date.now()}`);
  expect(await stored(page, url)).toEqual(original);

  // Start over, then Undo: the choice is back, and it is what Save changes writes. Nothing changed in that save, so
  // the saved deck still holds the round's deck, and opening it picks the round up on Swap.
  await page.goto(`/upgrade?deck=${url.split("/").pop()}`);
  await dismissLookup(page, SLOW_LOOKUP_MS);
  await expect(currentStep(page)).toHaveText("Swap", { timeout: WAIT_MS });
  const move = await swapDealt(page);
  await control(page, "Start over").click();
  await page.getByRole("dialog", { name: "Start this round over?" }).getByRole("button", { name: "Start over" }).click();
  await expect(currentStep(page)).toHaveText("Review");
  await control(page, "Undo").click();
  await expect(currentStep(page)).toHaveText("Swap");
  await expect(progress(page, 1, 1)).toBeVisible({ timeout: WAIT_MS });
  await saveChanges(page);
  const saved = after(original, move);
  expect(await stored(page, url)).toEqual(saved);

  // Back in the tool after the save: a new round over the saved deck, with nothing to undo, and Save offered again.
  await page.goBack();
  await expect(recsOf(page)).toBeVisible({ timeout: WAIT_MS });
  await expect(control(page, "Undo")).toBeDisabled();
  await expect(recsOf(page).getByRole("button", { name: "Save", exact: true })).toBeEnabled();

  // Start over with no save leaves the account alone.
  await openSwap(page);
  await swapDealt(page);
  await control(page, "Start over").click();
  await page.getByRole("dialog", { name: "Start this round over?" }).getByRole("button", { name: "Start over" }).click();
  expect(await stored(page, url)).toEqual(saved);
  await expectDeckCount(page, 1);
});

test("Save changes from Swap lands on the deck's page, however long that page takes", async ({ page, request }) => {
  test.setTimeout(240_000);
  const original = await startRound(page, request, "slow");
  const url = await saveNew(page, `Slow page e2e ${Date.now()}`);
  await openSaved(page, url);
  await openSwap(page);
  const move = await swapDealt(page);
  // The saved round starts over on its first step meanwhile, which changes the address of the page being left.
  await page.route(/\/decks\/[^/]+\/[^/?]+\?.*_rsc=/, async (route) => {
    await new Promise((go) => setTimeout(go, SLOW_PAGE_MS));
    await route.continue();
  });
  await saveChanges(page);
  expect(await stored(page, url)).toEqual(after(original, move));
  // Back is the round over the saved deck, on its first step.
  await page.goBack();
  await expect(currentStep(page)).toHaveText("Review", { timeout: WAIT_MS });
  await expect(page).toHaveURL(/step=review$/);
});

test("signed out, Save on Swap goes through the emailed code to the saved deck's page", async ({ page, request }) => {
  test.setTimeout(240_000);
  await page.goto("/upgrade");
  await pickSampleDeck(page);
  const original = cardsOf(await page.locator("#decklist").inputValue());
  await page.getByRole("button", { name: "Analyze deck" }).click();
  await dismissLookup(page, SLOW_LOOKUP_MS);
  await expect(reviewHeadline(page)).toBeVisible({ timeout: WAIT_MS });
  await openSwap(page);
  const move = await swapDealt(page);
  const sheet = await openSaveSheet(page);
  await sheet.getByRole("textbox", { name: "Name" }).fill(`By code e2e ${Date.now()}`);
  await sheet.getByRole("button", { name: "Save", exact: true }).click();

  await page.waitForURL(/\/sign-in/);
  const email = `round-code-${Date.now()}@test.invalid`;
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Email me a code" }).click();
  await expect(page.getByText(/We sent a 6-digit code/)).toBeVisible({ timeout: WAIT_MS });
  await page.getByRole("textbox", { name: "Code" }).fill(await latestSignInCode(request, email));
  await page.locator("form").getByRole("button", { name: "Sign in", exact: true }).click();
  await page.waitForURL(DECK_PAGE_URL, { timeout: WAIT_MS });
  expect(await stored(page, page.url().split("?")[0]!)).toEqual(after(original, move));
  await expectDeckCount(page, 1);
});

test("Save as copy keeps the open deck as it was, and the copy holds the round's deck", async ({ page, request }) => {
  test.setTimeout(300_000);
  const original = await startRound(page, request, "copy");
  const name = `T158 round e2e copy ${Date.now()}`;
  const url = await saveNew(page, name);

  await openSaved(page, url);
  await openSwap(page);
  const move = await swapDealt(page);
  await recsOf(page).getByRole("button", { name: "Save", exact: true }).click();
  await page.getByRole("menuitem", { name: /^Save as copy/ }).click();
  const link = recsOf(page).getByRole("link", { name: "Open the copy" });
  await expect(link).toBeVisible({ timeout: WAIT_MS });
  const copyUrl = new URL((await link.getAttribute("href"))!.replace(/\/edit$/, ""), page.url()).href;

  expect(await stored(page, url)).toEqual(original);
  expect(await stored(page, copyUrl)).toEqual(after(original, move));
  await expectDeckCount(page, 2);
});

test("a saved deck keeps its round through a reload and a reopening, which write nothing", async ({ page, request }) => {
  test.setTimeout(360_000);
  const original = await startRound(page, request, "saved");
  const url = await saveNew(page, `T158 round e2e saved ${Date.now()}`);
  await openSaved(page, url);
  const saves = countSaves(page);

  // On Review, after a correction.
  const correction = await correct(page);
  const reviewed = await overview(page);
  await page.reload();
  await expectRound(page, "Review");
  expect(await overview(page)).toEqual(reviewed);

  // In the middle of Swap.
  await openSwap(page);
  const swapped = await swapDealt(page);
  await expect(progress(page, 1, 1)).toBeVisible();
  const swapping = await swapState(page);
  await page.reload();
  await expectRound(page, "Swap");
  await expect(progress(page, 1, 1)).toBeVisible({ timeout: WAIT_MS });
  expect(await swapState(page)).toEqual(swapping);

  // Opened again from My decks.
  await page.goto("/decks");
  await page.getByRole("listitem").first().hover();
  await page.getByRole("link", { name: /^Upgrade .* in the deck tool$/ }).click();
  await expectRound(page, "Swap");
  await expect(progress(page, 1, 1)).toBeVisible({ timeout: WAIT_MS });
  expect(await swapState(page)).toEqual(swapping);

  expect(saves()).toBe(0);
  expect(await stored(page, url)).toEqual(original);

  // Save changes writes the round that came back, and the next opening starts a fresh one.
  await saveChanges(page);
  expect(await stored(page, url)).toEqual(after(original, correction, swapped));
  await openSaved(page, url);
  await expect(control(page, "Undo")).toBeDisabled();
  await openSwap(page);
  await expect(progress(page, 0, 0)).toBeVisible({ timeout: WAIT_MS });
  await expect(picked(page)).toHaveCount(0);
});

test("a round from before a bracket change lands on Review, and another deck of the same list starts its own", async ({
  page,
  request,
}) => {
  test.setTimeout(360_000);
  await startRound(page, request, "other");
  const name = `T158 round e2e other ${Date.now()}`;
  const url = await saveNew(page, name);
  await openSaved(page, url);
  await openSwap(page);
  await swapDealt(page);

  // The deck opens at its own bracket; a round made at another keeps its choices and shows Review first.
  const kept = JSON.parse((await storedRound(page))!);
  await storeRound(page, { ...kept, bracket: kept.bracket === 5 ? 4 : 5 });
  await page.reload();
  await expectRound(page, "Review");
  expect(JSON.parse((await storedRound(page))!).state.swaps).toEqual(kept.state.swaps);
  expect(JSON.parse((await storedRound(page))!).bracket).toBe(kept.bracket);

  await page.goto("/decks");
  await page.getByRole("link", { name, exact: true }).hover();
  await page
    .getByRole("button", { name: /^Copy / })
    .first()
    .click();
  await expect(page.getByRole("listitem")).toHaveCount(2, { timeout: WAIT_MS });
  await page.getByRole("link", { name: `${name} (copy)`, exact: true }).click();
  await page.waitForURL(DECK_PAGE_URL, { timeout: WAIT_MS });
  await openSaved(page, page.url());
  await expect(control(page, "Undo")).toBeDisabled();
  await openSwap(page);
  await expect(progress(page, 0, 0)).toBeVisible({ timeout: WAIT_MS });
});

test("a Save changes that fails stays in the round, says why, and can be tried again", async ({ page, request }) => {
  test.setTimeout(300_000);
  const original = await startRound(page, request, "failed");
  const url = await saveNew(page, `T158 round e2e failed ${Date.now()}`);
  await openSaved(page, url);
  await openSwap(page);
  const swapped = await swapDealt(page);
  await expect(progress(page, 1, 1)).toBeVisible();
  const tool = page.url();

  await page.route("**/upgrade**", (route) => (isSave(route.request()) ? route.abort() : route.fallback()));
  await recsOf(page).getByRole("button", { name: "Save", exact: true }).click();
  await page.getByRole("menuitem", { name: /^Save changes/ }).click();
  await expect(recsOf(page).getByText(/^Couldn't save your changes: /)).toBeVisible({ timeout: WAIT_MS });
  expect(page.url()).toBe(tool);
  await expect(currentStep(page)).toHaveText("Swap");
  await expect(progress(page, 1, 1)).toBeVisible();
  await expect(picked(page)).toHaveCount(1);
  expect(await stored(page, url)).toEqual(original);
  // Undo still steps back through the round's choices.
  await control(page, "Undo").click();
  await expect(progress(page, 0, 0)).toBeVisible();
  const again = await swapDealt(page);
  expect(again).toEqual(swapped);

  await page.unroute("**/upgrade**");
  expect(await saveChanges(page)).toBe(`${url}?saved=1`);
  expect(await stored(page, url)).toEqual(after(original, swapped));
});

test("closing the Save sheet leaves the round as it was, Undo included", async ({ page, request, context }) => {
  test.setTimeout(300_000);
  await startRound(page, request, "cancel");
  await correct(page);
  await openSwap(page);
  await swapDealt(page);
  await expect(progress(page, 1, 1)).toBeVisible();
  const swapping = await swapState(page);

  const sheet = await openSaveSheet(page);
  await sheet.getByRole("button", { name: "Close", exact: true }).click();
  await expect(sheet).toBeHidden();
  await expect(currentStep(page)).toHaveText("Swap");
  await expect(progress(page, 1, 1)).toBeVisible();
  expect(await swapState(page)).toEqual(swapping);

  // Nothing reached the account.
  const other = await context.newPage();
  await other.goto("/decks");
  await expect(other.getByRole("heading", { name: "No decks saved yet." })).toBeVisible({ timeout: WAIT_MS });
  await other.close();

  // Undo takes back the swap, then the correction made before Save was pressed.
  await control(page, "Undo").click();
  await expect(progress(page, 0, 0)).toBeVisible();
  await control(page, "Undo").click();
  await expect(currentStep(page)).toHaveText("Review");
  await expect(control(page, "Undo")).toBeDisabled();
  expect(await fixesMade(page)).toHaveLength(0);
});

test("an open saved deck says its changes are unsaved, and asks before a link leaves", async ({ page, request }) => {
  test.setTimeout(300_000);
  await startRound(page, request, "unsaved");
  const url = await saveNew(page, `T158 round e2e unsaved ${Date.now()}`);
  // A save lands with one sheet of actions, under the buy sheet, and they stay where they first appear.
  const edit = page.getByRole("link", { name: "Edit", exact: true });
  await expect(edit).toBeVisible({ timeout: WAIT_MS });
  await expect(page.locator(".sheet").filter({ has: edit }).getByRole("button", { name: "Copy" })).toBeVisible();
  const landedAt = await edit.boundingBox();
  await page.waitForLoadState("networkidle");
  expect(await edit.boundingBox()).toEqual(landedAt);
  await openSaved(page, url);
  const mark = page.getByRole("button", { name: /^Saved deck: / });
  await expect(mark).toHaveAccessibleName("Saved deck: Saved");

  await openSwap(page);
  await swapDealt(page);
  await expect(mark).toHaveAccessibleName("Saved deck: Unsaved changes");

  await mark.click();
  await page.getByRole("menuitem", { name: "Deck page" }).click();
  const ask = page.getByRole("dialog", { name: "Unsaved changes" });
  // Staying is the safe answer: it has the focus, so Enter keeps the changes, and both targets are 44 px.
  const stay = ask.getByRole("button", { name: "Stay" });
  await expect(stay).toBeFocused();
  expect((await stay.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await page.keyboard.press("Enter");
  await expect(ask).toBeHidden();
  await expect(page).toHaveURL(/\/upgrade\/deck\?deck=/);
  // The focus goes back to what opened the menu the link was in.
  await expect(mark).toBeFocused();

  // Escape means Stay too.
  await mark.click();
  await page.getByRole("menuitem", { name: "Deck page" }).click();
  await expect(stay).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(ask).toBeHidden();
  await expect(page).toHaveURL(/\/upgrade\/deck\?deck=/);
  await expect(mark).toBeFocused();

  // Undone to what is saved, it says so again and leaving asks nothing.
  await control(page, "Undo").click();
  await expect(mark).toHaveAccessibleName("Saved deck: Saved");
  await mark.click();
  await page.getByRole("menuitem", { name: "Deck page" }).click();
  await page.waitForURL(DECK_PAGE_URL, { timeout: WAIT_MS });
});

test("a reload or a visit elsewhere brings the round back on its step, with its decisions", async ({ page, request }) => {
  test.setTimeout(360_000);
  const original = await startRound(page, request, "reload");

  // On Review, after a correction.
  const correction = await correct(page);
  const reviewed = await overview(page);
  await page.reload();
  await expectRound(page, "Review");
  expect(await overview(page)).toEqual(reviewed);

  // During a correction: the pair isn't stored, so the round comes back on the overview it was opened from.
  const choices = await storedRound(page);
  await openCorrection(page, "Find a replacement");
  await page.reload();
  await expectRound(page, "Review");
  await expect(recsOf(page).getByRole("region", FIX_MOVE)).toHaveCount(0);
  expect(await overview(page)).toEqual(reviewed);
  expect(JSON.parse((await storedRound(page))!).state).toEqual(JSON.parse(choices!).state);

  // In the middle of Swap, one swapped and the next pair dealt (this data may deal only two).
  await openSwap(page);
  const swapped = await swapDealt(page);
  await expect(progress(page, 1, 1)).toBeVisible();
  const swapping = await swapState(page);
  await page.reload();
  await expectRound(page, "Swap");
  await expect(progress(page, 1, 1)).toBeVisible({ timeout: WAIT_MS });
  expect(await swapState(page)).toEqual(swapping);

  // To another page by the menu and back by it: a new visit to the tool offers the deck back.
  await page.getByRole("button", { name: /^Menu/ }).click();
  await page
    .getByRole("dialog")
    .getByRole("link", { name: /^My Decks/ })
    .click();
  await expect(page.getByRole("heading", { name: "No decks saved yet." })).toBeVisible({ timeout: WAIT_MS });
  await page.getByRole("button", { name: /^Menu/ }).click();
  await page
    .getByRole("dialog")
    .getByRole("link", { name: /^Upgrade a Deck/ })
    .click();
  await resume(page);
  await expect(currentStep(page)).toHaveText("Swap");
  await expect(progress(page, 1, 1)).toBeVisible({ timeout: WAIT_MS });
  expect(await swapState(page)).toEqual(swapping);

  // The collection import's way back.
  await page.goto("/upgrade?resume=round");
  await resume(page);
  await expect(progress(page, 1, 1)).toBeVisible({ timeout: WAIT_MS });
  expect(await swapState(page)).toEqual(swapping);

  // And the resumed round saves what it shows.
  const url = await saveNew(page, `T158 round e2e reload ${Date.now()}`);
  const saved = await stored(page, url);
  expect(saved).toEqual(after(original, correction, swapped));
  expect(size(saved)).toBe(DECK_SIZE);
});

test("a card kept on Swap stays decided after a reload", async ({ page, request }) => {
  test.setTimeout(240_000);
  await startRound(page, request, "keep");
  await openSwap(page);
  await keepDealt(page);
  await expect(progress(page, 1, 0)).toBeVisible();
  await expect(keepButton(page)).toBeVisible({ timeout: WAIT_MS });
  const dealt = await keepButton(page).getAttribute("aria-label");
  await page.reload();
  await expectRound(page, "Swap");
  await expect(progress(page, 1, 0)).toBeVisible({ timeout: WAIT_MS });
  await expect(keepButton(page)).toHaveAttribute("aria-label", dealt!);
  // The choices come back; the history Undo steps through isn't stored.
  await expect(control(page, "Undo")).toBeDisabled();
});

test("a saved deck only put back in the box isn't written over by another list, after a try that failed", async ({ page, request }) => {
  test.setTimeout(240_000);
  await startRound(page, request, "putback");
  const url = await saveNew(page, `Put back e2e ${Date.now()}`);
  const saved = await stored(page, url);
  // Open in the tool, then back from the collection import: the deck is offered, not open.
  await openSaved(page, url);
  await page.goto("/upgrade?resume=round");
  await expect(page.getByRole("dialog", { name: /^Continue with / })).toBeVisible({ timeout: WAIT_MS });
  await page.keyboard.press("Escape");

  const box = page.locator("#decklist");
  const list = await box.inputValue();
  const reads = (r: Request) =>
    r.method() === "POST" && r.headers()["next-action"] !== undefined && (r.postData() ?? "").includes('"text"');
  let refused = 0;
  await page.route("**/*", (route) => {
    if (!reads(route.request())) return route.fallback();
    refused += 1;
    return route.abort();
  });
  const analyzeDeck = page.getByRole("button", { name: "Analyze deck" });
  await analyzeDeck.click();
  await expect.poll(() => refused).toBeGreaterThan(0);
  await expect(analyzeDeck).toBeEnabled({ timeout: WAIT_MS });
  await page.unroute("**/*");

  const saves = countSaves(page);
  await box.fill(list.replace(/^1 Sol Ring.*$/m, "1 Mind Stone"));
  await analyzeDeck.click();
  await dismissLookup(page, SLOW_LOOKUP_MS);
  await expect(reviewHeadline(page)).toBeVisible({ timeout: WAIT_MS });
  expect(saves()).toBe(0);
  expect(await stored(page, url)).toEqual(saved);
});

test("a round stored before this build loads on each of its phases", async ({ page, request }) => {
  test.setTimeout(300_000);
  await startRound(page, request, "stored");
  await correct(page);
  await openSwap(page);
  await swapDealt(page);
  await expect(progress(page, 1, 1)).toBeVisible();
  const value = (await storedRound(page))!;
  expect(JSON.parse(value).state.phase).toBe("replace");

  // The phase ids are the old ones: `fix` was the old Fix step, `replace` Swap and `review` Finish. Rounds older still
  // have no `bought`.
  for (const [phase, step] of [
    ["fix", "Review"],
    ["replace", "Swap"],
    ["review", "Finish"],
  ] as const) {
    const old = JSON.parse(value);
    old.state.phase = phase;
    // A round that got to Finish had been that far.
    if (phase === "review") old.state.reached = phase;
    delete old.state.bought;
    delete old.bracket;
    await storeRound(page, old);
    // Without the step the last one left in the address, which would lead.
    await page.goto("/upgrade/deck");
    await expectRound(page, step);
    if (phase === "fix") await expect(reviewHeadline(page)).toBeVisible({ timeout: WAIT_MS });
    if (phase === "replace") {
      await expect(progress(page, 1, 1)).toBeVisible({ timeout: WAIT_MS });
      await expect(picked(page)).toHaveCount(1);
    }
    if (phase === "review") {
      await expect(recsOf(page).getByRole("heading", { name: /^(Deck Complete!|Almost ready)$/ })).toBeVisible({ timeout: WAIT_MS });
    }
    expect(JSON.parse((await storedRound(page))!).state.swaps).toEqual(old.state.swaps);
    expect(JSON.parse((await storedRound(page))!).state.fixes).toEqual(old.state.fixes);
  }
});
