import {
  dismissLookup,
  expect,
  fillDecklist,
  openSaveSheet,
  reviewHeadline,
  test,
  DECK_PAGE_URL,
  type BrowserContext,
  type Page,
  type Request,
} from "./fixtures";
import { decksOf, expectStored } from "./account-database";
import { clearInbox, latestSignInCode, NEEDS_REAL_SAVES, realSaves, signIn } from "./mailpit";

/*
 * A deck and the account it is saved to, on the real app and database: what is stored, who can reach it, and what is left
 * when a save is cut short. The round's own choices and their saves are round-account.spec.ts's.
 */

test.skip(!realSaves, NEEDS_REAL_SAVES);

const WAIT_MS = 30_000;

/** At 100, so the round opens on Review, which needs no answer before Save. */
const DECK = {
  "Liesa, Forgotten Archangel": 1,
  "Sol Ring": 1,
  "Arcane Signet": 1,
  "Swords to Plowshares": 1,
  "Phyrexian Arena": 1,
  Plains: 48,
  Swamp: 47,
};
const [COMMANDER, ...REST] = Object.keys(DECK) as (keyof typeof DECK)[];
const LIST = ["Commander", `1 ${COMMANDER}`, "", "Deck", ...REST.map((name) => `${DECK[name]} ${name}`)].join("\n");
/** As the database gives them back: by board and name. */
const STORED = Object.fromEntries(
  Object.entries(DECK)
    .map(([name, quantity]) => [`${name === COMMANDER ? "commander" : "main"} ${name}`, quantity] as const)
    .sort(([a], [b]) => (a < b ? -1 : 1)),
);
/** The deck without these cards. */
const without = (...names: string[]) =>
  Object.fromEntries(Object.entries(STORED).filter(([key]) => !names.some((name) => key === `main ${name}`)));

const DECK_NAME = "Account journey";

const newEmail = (who: string) => `journey-${who}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@test.invalid`;

/** The list read, with its round open on Review. */
async function openRound(page: Page) {
  await page.goto("/upgrade");
  await fillDecklist(page, LIST);
  await page.getByRole("button", { name: "Analyze deck" }).click();
  await dismissLookup(page);
  await expect(reviewHeadline(page)).toBeVisible({ timeout: WAIT_MS });
}

const saveButton = (sheet: Awaited<ReturnType<typeof openSaveSheet>>) => sheet.getByRole("button", { name: "Save", exact: true });

/** Signs in, saves the list from its round and returns the deck page's address. */
async function saveNewDeck(page: Page, email: string, { isPrivate = false } = {}) {
  await signIn(page, page.request, email, "/decks");
  await openRound(page);
  const sheet = await openSaveSheet(page);
  await sheet.getByRole("textbox", { name: "Name" }).fill(DECK_NAME);
  if (isPrivate) await sheet.getByRole("button", { name: "Private", exact: true }).click();
  await saveButton(sheet).click();
  await page.waitForURL(DECK_PAGE_URL, { timeout: WAIT_MS });
  return new URL(page.url()).pathname;
}

async function openEditor(page: Page, deckPath: string) {
  await page.goto(`${deckPath}/edit`);
  const list = page.getByRole("region", { name: "Deck list" });
  await expect(list.getByRole("button", { name: "Remove Arcane Signet" })).toBeVisible({ timeout: WAIT_MS });
  return list;
}

/** The server action that writes a deck. */
const isSave = (request: Request) =>
  request.method() === "POST" && Boolean(request.headers()["next-action"]) && (request.postData() ?? "").includes('"isPublic":');

const otherDevice = async (from: BrowserContext) => (await from.browser()!.newContext()).newPage();

test("a deck saved on one device is on another, card for card, and an edit there comes back", async ({ page, context }) => {
  const email = newEmail("devices");
  const path = await saveNewDeck(page, email, { isPrivate: true });
  const [saved, ...others] = await decksOf(email);
  expect(others).toEqual([]);
  // Every card was the player's own choice, so none is marked as the app's: those marks decide what counts as played.
  expect(saved).toEqual({ code: path.split("/").at(-1), name: DECK_NAME, isPublic: false, cards: STORED, placedByApp: [] });

  const second = await otherDevice(context);
  await signIn(second, second.request, email, "/decks");
  await expect(second.getByRole("listitem")).toHaveCount(1);
  const list = await openEditor(second, path);
  await list.getByRole("button", { name: "Remove Arcane Signet" }).click();
  await expect(second.getByText("All changes saved")).toBeVisible({ timeout: WAIT_MS });
  await second.context().close();

  expect((await decksOf(email))[0]).toMatchObject({ isPublic: false, cards: without("Arcane Signet") });
  await page.goto(path);
  await expect(page.getByRole("link", { name: "Sol Ring" }).first()).toBeVisible({ timeout: WAIT_MS });
  await expect(page.getByRole("link", { name: "Arcane Signet" })).toHaveCount(0);
});

test("another signed-in player reaches no part of a private deck, and can't edit a public one", async ({ page, context }) => {
  const owner = newEmail("owner");
  const path = await saveNewDeck(page, owner, { isPrivate: true });

  const other = await otherDevice(context);
  await signIn(other, other.request, newEmail("other"), "/decks");
  // To them it is a deck that doesn't exist: the same status and page as a code nobody has, and none of what it holds.
  const nobodys = path.replace(/[^/]+$/, "zzzzzzzzzzzz");
  for (const page of ["", "/edit", "/assemble", "/export?format=txt", "/opengraph-image"]) {
    const [hidden, missing] = [await other.request.get(path + page), await other.request.get(nobodys + page)];
    expect(hidden.status(), page).toBe(missing.status());
    const text = await hidden.text();
    for (const secret of ["Phyrexian Arena", owner]) expect(text, page).not.toContain(secret);
  }
  // A picture says nothing in text, so it must not be there at all.
  expect((await other.request.get(`${path}/opengraph-image`)).status()).toBe(404);
  await other.goto(path);
  await expect(other.getByRole("heading", { name: "Page not found" })).toBeVisible({ timeout: WAIT_MS });

  // Public, it is there to read and still not to edit.
  const shown = page.getByRole("switch", { name: "Public" });
  await shown.click();
  await expect(shown).toBeChecked({ timeout: WAIT_MS });
  await expect.poll(async () => (await decksOf(owner))[0]!.isPublic).toBe(true);
  const shared = await other.request.get(path);
  expect(shared.status()).toBe(200);
  expect(await shared.text()).toContain("Phyrexian Arena");
  await other.goto(`${path}/edit`);
  await expect(other.getByRole("heading", { name: "Page not found" })).toBeVisible({ timeout: WAIT_MS });
  await expect(other.getByRole("button", { name: /^Remove / })).toHaveCount(0);
  await other.context().close();
  expect((await decksOf(owner))[0]!.cards).toEqual(STORED);
});

test("a session that ended before Save goes through sign-in, and the save is finished after it", async ({ page, context }) => {
  const email = newEmail("session");
  await signIn(page, page.request, email, "/decks");
  await openRound(page);
  const sheet = await openSaveSheet(page);
  await clearInbox(page.request, email);
  // As when it is signed out everywhere, or left open past its time: the page still thinks the player is signed in.
  await context.clearCookies();
  await saveButton(sheet).click();
  await page.waitForURL(/\/sign-in/, { timeout: WAIT_MS });
  expect(await decksOf(email)).toEqual([]);

  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Email me a code" }).click();
  await expect(page.getByText(/We sent a 6-digit code/)).toBeVisible({ timeout: WAIT_MS });
  await page.getByRole("textbox", { name: "Code" }).fill(await latestSignInCode(page.request, email));
  await page.locator("form").getByRole("button", { name: "Sign in", exact: true }).click();
  await page.waitForURL(DECK_PAGE_URL, { timeout: WAIT_MS });
  expect((await decksOf(email)).map((deck) => deck.cards)).toEqual([STORED]);
});

test("a save that landed but whose answer was lost is one deck when Save is pressed again", async ({ page }) => {
  const email = newEmail("lost");
  await signIn(page, page.request, email, "/decks");
  await openRound(page);
  const sheet = await openSaveSheet(page);
  let lost = 0;
  await page.route("**/*", async (route) => {
    if (lost > 0 || !isSave(route.request())) return route.fallback();
    lost += 1;
    await route.fetch();
    await route.abort();
  });
  await saveButton(sheet).click();
  await expect.poll(async () => (await decksOf(email)).length, { timeout: WAIT_MS }).toBe(1);
  const [landed] = await decksOf(email);
  await expect(saveButton(sheet)).toBeEnabled({ timeout: WAIT_MS });
  expect(lost).toBe(1);

  await saveButton(sheet).click();
  await page.waitForURL(DECK_PAGE_URL, { timeout: WAIT_MS });
  expect(await decksOf(email)).toEqual([landed]);
});

test("the deckbuilder keeps edits made while the connection is down, and Retry save stores them all", async ({ page, context }) => {
  const email = newEmail("offline");
  const path = await saveNewDeck(page, email);
  const list = await openEditor(page, path);
  await context.setOffline(true);
  await list.getByRole("button", { name: "Remove Arcane Signet" }).click();
  const retry = page.getByRole("button", { name: "Retry save" });
  await expect(retry).toBeVisible({ timeout: WAIT_MS });
  await list.getByRole("button", { name: "Remove Sol Ring" }).click();
  await expect(retry).toBeVisible({ timeout: WAIT_MS });
  expect((await decksOf(email))[0]!.cards).toEqual(STORED);

  await context.setOffline(false);
  await retry.click();
  await expect(page.getByText("All changes saved")).toBeVisible({ timeout: WAIT_MS });
  expect((await decksOf(email))[0]!.cards).toEqual(without("Arcane Signet", "Sol Ring"));
});

test("an edit still waiting to be written when the player leaves the deckbuilder is saved", async ({ page }) => {
  const email = newEmail("leaving");
  const path = await saveNewDeck(page, email);
  const list = await openEditor(page, path);
  const saves: number[] = [];
  page.on("request", (request) => {
    if (isSave(request)) saves.push(Date.now());
  });
  // Both presses in one go, well inside the pause before an edit is written, so that it is leaving that writes this one.
  await list.getByRole("button", { name: "Remove Arcane Signet" }).evaluate((remove: HTMLElement) => {
    const home = [...document.querySelectorAll<HTMLElement>('a[href="/"]')].find(
      (link) => link.textContent?.includes("SpellChasm") || link.querySelector("img"),
    );
    remove.click();
    home?.click();
  });
  await page.waitForURL((url) => url.pathname === "/");
  await expectStored(email, "Arcane Signet", false);
  expect(saves).toHaveLength(1);
});
