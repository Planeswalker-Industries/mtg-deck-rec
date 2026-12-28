// The deck in progress as this browser keeps it (`src/lib/draft-store.ts`), and what Home's page script makes of the same
// storage. Runs with `node --test` (apps/web has no vitest): Node strips the types, and the hooks below stand in for React
// and Next's `@/` paths. Each `openTab` is a copy of the modules with a memory of its own, on the one storage.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { beforeEach, test } from "node:test";

const SRC = new URL("./src/", import.meta.url);
const FIXTURE = new URL("../../packages/core/src/journey/stored-by-browsers.fixture.json", import.meta.url);
/** What browsers held before there were drafts, as the code of that time wrote it (`draft-stored.test.ts`). */
const { decks, builds, rounds } = JSON.parse(readFileSync(FIXTURE, "utf8"));

const REACT = `export const useSyncExternalStore = (subscribe, read) => { globalThis.mounted.push(subscribe(() => { globalThis.told += 1; })); return read(); };`;
/** The modules that hold a tab's memory, or that reach it. */
const PER_TAB = /\/src\/lib\/draft-store\.ts$/;

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "react") return { url: `data:text/javascript,${encodeURIComponent(REACT)}`, shortCircuit: true };
    const path = specifier.startsWith("@/") ? new URL(specifier.slice(2), SRC).href : specifier;
    if (!/^(\.|file:)/.test(path)) return next(path, context);
    const tab = context.parentURL && new URL(context.parentURL).search;
    // The sources leave the extension off.
    for (const ending of ["", ".ts", "/index.ts"]) {
      try {
        const found = next(path + ending, context);
        return tab && PER_TAB.test(found.url) ? { ...found, url: found.url + tab } : found;
      } catch {
        // Try the next ending.
      }
    }
    return next(path, context);
  },
});

const { DRAFTS_KEY, SAVED_DECK_KEY, BUILT_DECK_KEY, JOURNEY_KEY } = await import("./src/lib/deck-storage-keys.ts");
const { markReturning, RETURNING_KEYS } = await import("./src/lib/home-returning.ts");
const {
  askedAbout,
  askedFor,
  deckKey,
  DRAFT_SLOTS,
  lastInRound,
  makeDeckId,
  newestUnsaved,
  resumedRound,
  saveChoiceOf,
  startJourney,
  stillFor,
} = await import("@mtg/core/journey");
const { storableDrafts } = await import("@mtg/core/stored-drafts");
const { storedBuildSchema } = await import("@mtg/core/stored-build");
const OLD_KEYS = [SAVED_DECK_KEY, BUILT_DECK_KEY, JOURNEY_KEY];

let tabs = 0;
async function openTab() {
  const store = await import(`./src/lib/draft-store.ts?tab=${++tabs}`);
  return { ...store, page: store.openDraftPage() };
}

const ask = (page, slot = "pasted") => askedFor(page.change({ type: "asked", slot, deckId: makeDeckId() }), slot);
/** The player pastes a list, or opens the saved deck with its `accountCode`, on the tab's page. */
function paste({ page }, { accountCode, bracketOverride, competitive = false, budget = null, statChoices = {}, ...deck }) {
  const { text, importedFrom, deck: cards = null, commanders = [] } = deck;
  const settings = { bracket: bracketOverride, competitive, budget };
  const how = accountCode
    ? { as: "opened", deckId: makeDeckId(), code: accountCode, name: "Mine", settings: { ...settings, statChoices } }
    : { as: "list", letGo: page.now().pasted?.account?.state !== "open", settings };
  page.change({ type: "read", asked: ask(page), list: { text, importedFrom, deck: cards, commanders }, how });
  set({ page }, { statChoices });
  return page.now().pasted;
}
const set = ({ page }, settings) => page.change({ type: "set", slot: "pasted", settings });
const keepRound = ({ page }, state, slot = "pasted") => page.change({ type: "round", slot, state, bracket: 3 });
/** Build is pressed on the tab's page, and answers. */
const makeBuild = ({ page }, made) => page.change({ type: "built", asked: ask(page, "built"), build: made }).built;
/** The build read for its round, as Tune deck and the first upgrade do. */
function tune({ page }) {
  const { text, importedFrom, deck, commanders } = page.now().built;
  page.change({
    type: "read",
    asked: ask(page, "built"),
    list: { text, importedFrom, deck, commanders },
    how: { as: "again", letGo: false },
  });
  page.change({ type: "went", to: "built" });
  return page.now().built;
}
const clear = ({ page }) => page.change({ type: "cleared", slots: DRAFT_SLOTS });
/** The last visit's deck back on the tab's page. */
function resume(tab) {
  const slot = lastInRound(tab.currentDrafts(), false);
  if (slot) tab.page.take(slot);
  return slot && tab.page.now()[slot];
}

const kept = new Map();
/** How much the browser takes; null when it refuses every touch. */
let room = Infinity;
const touch = () => {
  if (room === null) throw new Error("blocked");
};
globalThis.localStorage = {
  getItem: (key) => (touch(), kept.get(key) ?? null),
  setItem(key, value) {
    touch();
    const others = [...kept].reduce((sum, [k, v]) => sum + (k === key ? 0 : v.length), 0);
    if (others + value.length > room) throw new Error("full");
    kept.set(key, value);
  },
  removeItem: (key) => (touch(), void kept.delete(key)),
};
const events = new Set();
globalThis.window = {
  addEventListener: (_type, listener) => events.add(listener),
  removeEventListener: (_type, listener) => events.delete(listener),
};
const storageEvent = () => events.forEach((listener) => listener({ key: DRAFTS_KEY }));

/** Fixtures carry the day they were written; here they are from an hour ago, or as asked. */
const HOUR_MS = 60 * 60 * 1000;
const keep = (key, value, ageMs = HOUR_MS) => kept.set(key, JSON.stringify({ ...value, savedAt: Date.now() - ageMs }));
const build = storedBuildSchema.parse(builds.plain);
/** The same build with its last group left out: other cards for the same commander. */
const otherBuild = { ...build, result: { ...build.result, groups: build.result.groups.slice(0, -1) } };
/** A deck as the tool remembers it. */
const remembered = (deck, change = {}) => {
  const { savedAt, ...rest } = deck;
  assert.ok(savedAt);
  return { ...rest, ...change };
};
const PASTED = remembered(decks.pasted);
const fewer = (deck) => ({ ...deck, text: `${deck.text}\n`, deck: { ...deck.deck, cards: deck.deck.cards.slice(1) } });
const answer = (deckId) => ({ deckId, code: "Zz9yXx8w", name: "Kept" });
/** So that what follows is dated later. */
const aMoment = () => new Promise((resolve) => setTimeout(resolve, 5));
const commandersOf = (draft) => draft.commanders.map((card) => card.id);

/** What Home's page script says of this browser, for a signed-in player without saved decks. */
function homeSays() {
  const el = { dataset: { hydrated: "1" } };
  globalThis.document = { cookie: "sb-local-auth-token=x" };
  kept.set(RETURNING_KEYS.count, "0");
  markReturning(el, RETURNING_KEYS);
  kept.delete(RETURNING_KEYS.count);
  return el.dataset.view === "back";
}

beforeEach(() => {
  for (const unmount of globalThis.mounted ?? []) unmount();
  globalThis.mounted = [];
  globalThis.told = 0;
  kept.clear();
  room = Infinity;
});

test("a change is there for the next line, and for the next visit", async () => {
  const tab = await openTab();
  paste(tab, PASTED);
  set(tab, { bracket: 5, budget: null });
  const { pasted } = tab.currentDrafts();
  assert.equal(pasted.bracket, 5);
  assert.equal(pasted.budget, null);
  assert.deepEqual(resume(tab).statChoices, PASTED.statChoices);
  const next = (await openTab()).currentDrafts().pasted;
  assert.equal(next.deckId, pasted.deckId);
  assert.equal(next.bracket, 5);
});

test("with storage blocked the page goes on in memory", async () => {
  room = null;
  const tab = await openTab();
  paste(tab, PASTED);
  makeBuild(tab, build);
  assert.equal(resume(tab).text, PASTED.text);
  assert.equal(deckKey(tab.currentDrafts().built.deck), deckKey(decks.taken.deck));
  clear(tab);
  assert.equal(resume(tab), null);
});

test("with storage full the round goes first, then the build, and the page keeps both", async () => {
  const tab = await openTab();
  makeBuild(tab, build);
  paste(tab, PASTED);
  room = kept.get(DRAFTS_KEY).length + 100;
  const state = { ...startJourney(PASTED.deck), adds: Array(200_000).fill(1) };
  keepRound(tab, state);
  assert.equal(tab.currentDrafts().pasted.round.state.adds.length, 200_000);
  let next = (await openTab()).currentDrafts();
  assert.equal(next.pasted.round, null);
  assert.notEqual(next.built.build, null);
  // Room for the two lists alone.
  room = storableDrafts(tab.currentDrafts(), "build").length + 10;
  set(tab, { bracket: 4 });
  next = (await openTab()).currentDrafts();
  assert.equal(next.pasted.bracket, 4);
  assert.equal(next.built.build, null);
  assert.notEqual(tab.currentDrafts().built.build, null);
});

test("the old values are taken over once, and then removed", async () => {
  keep(SAVED_DECK_KEY, decks.pasted);
  keep(BUILT_DECK_KEY, builds.plain, 2 * HOUR_MS);
  keep(JOURNEY_KEY, rounds.pasted);
  const drafts = (await openTab()).currentDrafts();
  assert.equal(drafts.pasted.text, decks.pasted.text);
  assert.deepEqual(drafts.pasted.round.state.adds, rounds.pasted.state.adds);
  assert.notEqual(drafts.built.build, null);
  assert.deepEqual([...kept.keys()], [DRAFTS_KEY]);
  const next = (await openTab()).currentDrafts();
  assert.equal(next.pasted.deckId, drafts.pasted.deckId, "the id made as they were taken over is the deck's from then on");
  assert.equal(next.pasted.changedAt, drafts.pasted.changedAt);
});

test("old values that couldn't be taken over stay for the next visit", async () => {
  keep(SAVED_DECK_KEY, decks.pasted);
  keep(BUILT_DECK_KEY, builds.plain);
  const before = new Map(kept);
  room = 0;
  const tab = await openTab();
  assert.equal(resume(tab).text, decks.pasted.text);
  assert.deepEqual(kept, before);
  room = Infinity;
  assert.equal(resume(await openTab()).text, decks.pasted.text);
  assert.equal(kept.has(SAVED_DECK_KEY), false);
});

test("taking them over in a nearly full browser ends with all of them", async () => {
  keep(BUILT_DECK_KEY, builds.plain);
  keep(JOURNEY_KEY, rounds.built);
  // Room for the old values or the new one, not both.
  room = [...kept.values()].join("").length * 1.5;
  await openTab().then((tab) => tab.currentDrafts());
  const { built } = (await openTab()).currentDrafts();
  assert.notEqual(built.build, null);
  assert.notEqual(built.round, null);
});

test("a tab on the code from before drafts: only what it wrote since is news", async () => {
  const tab = await openTab();
  paste(tab, PASTED);
  keep(SAVED_DECK_KEY, decks.private);
  assert.equal(resume(await openTab()).text, PASTED.text);
  keep(SAVED_DECK_KEY, { ...decks.private, text: "newer" }, -1000);
  assert.equal(resume(await openTab()).text, "newer");
});

test("a round a tab on the code from before drafts went on with joins the deck taken over from it", async () => {
  keep(SAVED_DECK_KEY, decks.pasted);
  keep(JOURNEY_KEY, rounds.pasted);
  await (await openTab()).currentDrafts();
  assert.deepEqual([...kept.keys()], [DRAFTS_KEY]);
  keep(JOURNEY_KEY, { ...rounds.pasted, state: { ...rounds.pasted.state, declinedAdds: [6, 7] } }, 0);
  const { pasted } = (await openTab()).currentDrafts();
  assert.deepEqual(pasted.round.state.declinedAdds, [6, 7]);
  assert.deepEqual([...kept.keys()], [DRAFTS_KEY]);
});

test("what is past its days leaves the browser too", async () => {
  const tab = await openTab();
  paste(tab, PASTED);
  const value = JSON.parse(kept.get(DRAFTS_KEY));
  value.pasted.changedAt = 1;
  kept.set(DRAFTS_KEY, JSON.stringify(value));
  assert.equal((await openTab()).currentDrafts().pasted, null);
  assert.equal(kept.has(DRAFTS_KEY), false);
});

test("another tab's deck is taken up, told to whoever is reading, with a version of its own", async () => {
  const [here, there] = [await openTab(), await openTab()];
  paste(there, PASTED);
  here.usePageDraft(here.page, "pasted");
  const { version } = here.currentDrafts().pasted;
  globalThis.told = 0;
  paste(there, { ...PASTED, text: "theirs" });
  storageEvent();
  assert.equal(globalThis.told, 1);
  assert.equal(here.currentDrafts().pasted.text, "theirs");
  assert.ok(here.currentDrafts().pasted.version > version);
  storageEvent();
  assert.equal(globalThis.told, 1, "nothing new");
  clear(there);
  assert.equal(here.currentDrafts().pasted, null);
});

test("two tabs on two decks each keep theirs, and neither writes over the other's slot", async () => {
  const [here, there] = [await openTab(), await openTab()];
  paste(here, PASTED);
  paste(there, remembered(decks.taken, { text: "theirs" }));
  assert.equal(resume(here).text, PASTED.text);
  // This tab's build is written beside the other's pasted deck.
  makeBuild(here, build);
  const next = (await openTab()).currentDrafts();
  assert.equal(next.pasted.text, "theirs");
  assert.notEqual(next.built, null);
  assert.equal(resume(here).text, PASTED.text);
  // Changed here last: it is what a reload finds.
  set(here, { bracket: 1 });
  assert.equal(resume(await openTab()).text, PASTED.text);
});

test("one deck that two tabs went on from, each its own way, is two decks from then on", async () => {
  const here = await openTab();
  paste(here, PASTED);
  const { deckId, version } = here.currentDrafts().pasted;
  await aMoment();
  const there = await openTab();
  paste(there, fewer(PASTED));
  assert.equal(there.currentDrafts().pasted.deckId, deckId);
  const { pasted } = here.currentDrafts();
  assert.equal(pasted.text, PASTED.text);
  assert.equal(pasted.version, version);
  assert.notEqual(pasted.deckId, deckId);
  assert.equal(here.draftIdFor("pasted", PASTED.deck), pasted.deckId);
});

test("a deck only brought to the screen isn't replaced by another tab's either", async () => {
  await openTab().then((tab) => makeBuild(tab, build));
  const [here, there] = [await openTab(), await openTab()];
  assert.notEqual(here.page.take("built").built, null);
  const { deckId } = here.currentDrafts().built;
  clear(there);
  makeBuild(there, otherBuild);
  assert.equal(here.currentDrafts().built.deckId, deckId);
});

test("the deck this tab works on, saved from another one, is saved here too", async () => {
  const here = await openTab();
  paste(here, PASTED);
  const { deckId } = here.currentDrafts().pasted;
  await aMoment();
  const there = await openTab();
  there.savingDraft(deckId)(answer(deckId));
  assert.equal(newestUnsaved(here.currentDrafts()), null);
  assert.equal(resume(here).account.code, "Zz9yXx8w");
});

test("a save marks the draft it was sent for, not another for the same commanders", async () => {
  const tab = await openTab();
  makeBuild(tab, build);
  const own = remembered(decks.taken, { text: "my own list", deck: fewer(decks.taken).deck });
  paste(tab, own);
  const { built, pasted } = tab.currentDrafts();
  assert.notEqual(built.deckId, pasted.deckId);
  assert.deepEqual(commandersOf(built), commandersOf(pasted));
  const id = tab.draftIdFor("built", built.deck);
  assert.equal(id, built.deckId);
  tab.savingDraft(id)(answer(id));
  assert.equal(newestUnsaved(tab.currentDrafts()).slot, "pasted");
  // One of My decks' own, or an import's, is none of the drafts.
  const before = tab.currentDrafts();
  tab.savingDraft("8c5f8a52-8a6b-4c1e-9d6a-0f4be5d0a001")(answer("8c5f8a52-8a6b-4c1e-9d6a-0f4be5d0a001"));
  assert.equal(tab.currentDrafts(), before);
});

test("a build and its edited list are saved as one", async () => {
  const tab = await openTab();
  makeBuild(tab, build);
  const { text, deck, commanders } = fewer({ ...decks.taken, ...tune(tab) });
  const how = { as: "list", from: "built", letGo: true, settings: { bracket: 3, competitive: false, budget: null } };
  tab.page.change({ type: "read", asked: ask(tab.page), list: { text, importedFrom: null, deck, commanders }, how });
  const { built, pasted } = tab.currentDrafts();
  assert.equal(pasted.deckId, built.deckId);
  tab.savingDraft(built.deckId)(answer(built.deckId));
  assert.equal(newestUnsaved(tab.currentDrafts()), null);
});

test("a build's round is the build's: a pasted deck survives it, and so does the build a pasted deck", async () => {
  const tab = await openTab();
  const { deckId } = paste(tab, PASTED);
  const made = makeBuild(tab, build);
  const taken = tune(tab);
  assert.deepEqual([taken.deckId, taken.version], [made.deckId, made.version]);
  await aMoment();
  keepRound(tab, startJourney(taken.deck), "built");
  assert.equal(tab.page.now().pasted.deckId, deckId);
  // A reload goes on with the round played last, and has both.
  const next = await openTab();
  const back = resume(next);
  assert.equal(back.deckId, made.deckId);
  assert.notEqual(back.round, null);
  assert.equal(next.currentDrafts().pasted.deckId, deckId);
  await aMoment();
  paste(next, fewer(PASTED));
  const last = await openTab();
  assert.equal(resume(last).text, fewer(PASTED).text);
  assert.notEqual(last.currentDrafts().built.round, null);
});

test("building again for the same commanders goes on with the deck Buy saved, not with one the Save sheet kept", async () => {
  const tab = await openTab();
  const { deckId, deck } = makeBuild(tab, build);
  tab.savingDraft(deckId)(answer(deckId));
  assert.equal(makeBuild(tab, otherBuild).deckId, deckId);
  assert.equal(makeBuild(tab, build).deckId, deckId);
  tab.savingDraft(deckId)(answer(deckId));
  tab.changeDrafts({ type: "kept", deckId, deck });
  assert.notEqual(makeBuild(tab, otherBuild).deckId, deckId);
});

test("a newer build drops the older one's answer, and a read of the build it replaces", async () => {
  const tab = await openTab();
  const older = ask(tab.page, "built");
  const newer = ask(tab.page, "built");
  tab.page.change({ type: "built", asked: older, build });
  assert.equal(tab.page.now().built, null);
  tab.page.change({ type: "built", asked: newer, build: otherBuild });
  const { text, importedFrom, deck, commanders } = tab.page.now().built;
  const reading = ask(tab.page, "built");
  makeBuild(tab, build);
  const list = { text, importedFrom, deck, commanders };
  tab.page.change({ type: "read", asked: reading, list, how: { as: "again", letGo: false } });
  assert.equal(deckKey(tab.page.now().built.deck), deckKey(decks.taken.deck));
});

test("a deck whose cards changed while it was being saved is still unsaved, and its next save is another deck", async () => {
  const tab = await openTab();
  paste(tab, PASTED);
  const { deckId, deck } = tab.currentDrafts().pasted;
  const landed = tab.savingDraft(tab.draftIdFor("pasted", deck));
  paste(tab, fewer(PASTED));
  landed(answer(deckId));
  assert.equal(newestUnsaved(tab.currentDrafts()).slot, "pasted");
  const next = tab.draftIdFor("pasted", tab.currentDrafts().pasted.deck);
  assert.notEqual(next, deckId);
  assert.equal(tab.draftIdFor("pasted", tab.currentDrafts().pasted.deck), next, "pressed again, it is still one deck");
  tab.savingDraft(next)(answer(next));
  assert.equal(newestUnsaved(tab.currentDrafts()), null);
});

test("a deck sent through sign-in keeps its id for these cards alone, back on its list included", async () => {
  const tab = await openTab();
  paste(tab, PASTED);
  const { deckId } = tab.currentDrafts().pasted;
  const withRound = { ...PASTED.deck, cards: PASTED.deck.cards.slice(2) };
  tab.changeDrafts({ type: "kept", deckId, deck: withRound });
  paste(tab, PASTED);
  assert.equal(tab.currentDrafts().pasted.deckId, deckId);
  assert.equal(tab.draftIdFor("pasted", withRound), deckId);
  assert.notEqual(tab.draftIdFor("pasted", PASTED.deck), deckId);
});

test("an account deck that was open and let go of doesn't make the next list look saved, nor take it", async () => {
  const tab = await openTab();
  const open = paste(tab, { ...PASTED, accountCode: "Ab3dEf9h" });
  assert.equal(newestUnsaved(tab.currentDrafts()), null);
  assert.equal(tab.draftIdFor("pasted", PASTED.deck), null);
  // Another visit: the page hasn't opened that deck, so a list pasted there isn't written to it.
  const next = await openTab();
  assert.equal(next.page.now().pasted, null);
  assert.notEqual(paste(next, fewer(PASTED)).deckId, open.deckId);
  assert.equal(newestUnsaved(next.currentDrafts()).slot, "pasted");
  // Closed on the page that has it.
  tab.page.change({ type: "closed", slot: "pasted" });
  assert.notEqual(paste(tab, fewer(PASTED)).deckId, open.deckId);
  assert.equal(newestUnsaved(tab.currentDrafts()).slot, "pasted");
});

/** Two pages of one tab, as Next keeps a left one for Back: the first on its deck, the second on another. */
async function twoPages() {
  const tab = await openTab();
  const [first, second] = [tab, { ...tab, page: tab.openDraftPage() }];
  paste(first, PASTED);
  const lists = askedAbout(first.page.now(), "pasted", "lists");
  assert.equal(second.page.now().pasted, null, "a new page starts without a deck");
  paste(second, { ...remembered(decks.taken), text: "second" });
  return { tab, first, second, lists };
}

test("a page that was left keeps its deck, and what it asked for still lands there", async () => {
  const { tab, first, second, lists } = await twoPages();
  assert.equal(tab.currentDrafts().pasted.text, "second");
  assert.equal(first.page.now().pasted.text, PASTED.text);
  assert.equal(stillFor(first.page.now(), lists), true);
  assert.equal(stillFor(second.page.now(), lists), false);
  // Shown again, its round is kept as it was: nothing changed, so the browser keeps the newer deck.
  assert.equal((await openTab()).currentDrafts().pasted.text, "second");
});

test("a page that was left takes the browser's place back once its deck changes, and the other keeps its own", async () => {
  const { tab, first, second } = await twoPages();
  set(first, { bracket: 1 });
  assert.equal(tab.currentDrafts().pasted.text, PASTED.text);
  assert.equal((await openTab()).currentDrafts().pasted.bracket, 1);
  assert.equal(second.page.now().pasted.text, "second");
  // A save looks for the deck of the page it is pressed on.
  second.page.claim("pasted");
  const { deckId, deck } = second.page.now().pasted;
  assert.equal(tab.draftIdFor("pasted", deck), deckId);
  assert.equal(first.page.now().pasted.bracket, 1);
});

test("a list a left page was reading lands on that page, and Clear there leaves the other page alone", async () => {
  const { first, second } = await twoPages();
  const asked = ask(first.page);
  const other = ask(second.page);
  assert.equal(stillFor(first.page.now(), asked), true);
  const { text, importedFrom, deck, commanders } = fewer(PASTED);
  first.page.change({ type: "read", asked, list: { text, importedFrom, deck, commanders }, how: { as: "again", letGo: false } });
  assert.equal(first.page.now().pasted.text, text);
  assert.equal(stillFor(second.page.now(), other), true);
  clear(first);
  assert.equal(first.page.now().pasted, null);
  assert.equal(second.page.now().pasted.text, "second");
});

test("a page that lets go of its deck leaves it in the browser", async () => {
  const tab = await openTab();
  paste(tab, PASTED);
  const asked = ask(tab.page);
  tab.page.letGo("pasted");
  assert.equal(tab.page.now().pasted, null);
  assert.equal(stillFor(tab.page.now(), asked), false);
  assert.equal(resume(tab).text, PASTED.text);
});

test("a deck let go of gives its place to the one another tab made since", async () => {
  const [here, there] = [await openTab(), await openTab()];
  here.currentDrafts();
  there.currentDrafts();
  makeBuild(here, build);
  here.page.letGo("built");
  await aMoment();
  const theirs = makeBuild(there, otherBuild);
  assert.equal(here.currentDrafts().built.text, theirs.text);
  // One made while this tab still worked on its own, the same way.
  here.page.take("built");
  await aMoment();
  const newer = makeBuild(there, build);
  assert.equal(here.currentDrafts().built.text, theirs.text);
  here.page.letGo("built");
  assert.equal(here.currentDrafts().built.text, newer.text);
});

test("a page that builds leaves another page its build, and the deck each is on is its own", async () => {
  const tab = await openTab();
  const other = { ...tab, page: tab.openDraftPage() };
  const made = makeBuild(tab, build);
  tune(tab);
  paste(other, PASTED);
  makeBuild(other, otherBuild);
  assert.deepEqual([tab.page.on(), other.page.on()], ["built", null]);
  assert.equal(tab.page.now().built.version, made.version);
  assert.equal(tab.page.now().pasted, null);
  assert.equal(deckKey(tab.currentDrafts().built.deck), deckKey(other.page.now().built.deck));
  tab.page.claim("built");
  assert.equal(tab.currentDrafts().built.version, made.version);
  // Clear there leaves this page alone.
  clear(other);
  assert.equal(other.page.now().built, null);
  assert.equal(tab.page.now().built.version, made.version);
});

test("a build sent through sign-in is the newer deck, private, and touches nothing that was pasted", async () => {
  const tab = await openTab();
  paste(tab, PASTED);
  const { deckId, deck } = makeBuild(tab, build);
  await aMoment();
  set(tab, { bracket: 1 });
  await aMoment();
  tab.page.change({ type: "named", slot: "built", name: "Quiet", isPrivate: true });
  tab.changeDrafts({ type: "kept", deckId, deck });
  const drafts = (await openTab()).currentDrafts();
  assert.equal(newestUnsaved(drafts).slot, "built");
  assert.deepEqual(saveChoiceOf(drafts, "built"), { name: "Quiet", isPrivate: true });
  assert.equal(drafts.pasted.text, PASTED.text);
});

test("the round comes back for the deck it was made on, and for its account deck", async () => {
  const tab = await openTab();
  paste(tab, PASTED);
  const state = startJourney(PASTED.deck);
  keepRound(tab, state);
  // Saved from the round, the deck is open from then on.
  tab.page.change({ type: "opened", slot: "pasted", ...answer(tab.page.now().pasted.deckId), code: "Ab3dEf9h" });
  keepRound(tab, state);
  const next = await openTab();
  const { round } = next.currentDrafts().pasted;
  assert.notEqual(resumedRound(round, { base: PASTED.deck, accountCode: "Ab3dEf9h" }), null);
  assert.equal(resumedRound(round, { base: PASTED.deck, accountCode: "other" }), null);
  assert.equal(resumedRound(round, { base: fewer(PASTED).deck }), null);
});

test("Private said in a round stands for the built deck, taken over from before drafts too", async () => {
  keep(BUILT_DECK_KEY, builds.plain);
  keep(SAVED_DECK_KEY, { ...decks.taken, deckName: "Quiet", isPublic: false });
  keep(JOURNEY_KEY, rounds.built);
  const tab = await openTab();
  assert.deepEqual(saveChoiceOf(tab.currentDrafts(), "built"), { name: "Quiet", isPrivate: true });
  // The round's page goes on with it.
  assert.equal(resume(tab).deckId, tab.currentDrafts().built.deckId);
});

test("Home's page script says what the store does, before and after it takes the old values over", async () => {
  const cases = [
    { name: "nothing", unsaved: false },
    { name: "a pasted deck", unsaved: true, [SAVED_DECK_KEY]: decks.pasted },
    { name: "a deck in the account", unsaved: false, [SAVED_DECK_KEY]: decks.saved },
    { name: "a list with a line unmatched", unsaved: false, [SAVED_DECK_KEY]: decks.unmatched },
    { name: "a build", unsaved: true, [BUILT_DECK_KEY]: builds.plain },
    { name: "a build beside a saved deck", unsaved: true, [BUILT_DECK_KEY]: builds.plain, [SAVED_DECK_KEY]: decks.saved },
  ];
  for (const { name, unsaved, ...old } of cases) {
    kept.clear();
    for (const [key, value] of Object.entries(old)) keep(key, value);
    assert.equal(homeSays(), unsaved, `${name}, old`);
    const drafts = (await openTab()).currentDrafts();
    assert.equal(newestUnsaved(drafts) !== null, unsaved, `${name}, store`);
    assert.equal(
      OLD_KEYS.some((key) => kept.has(key)),
      false,
    );
    assert.equal(homeSays(), unsaved, `${name}, new`);
  }
  // An unsaved draft that a tab on the older code has since replaced with a deck in the account.
  kept.clear();
  paste(await openTab(), PASTED);
  keep(SAVED_DECK_KEY, decks.saved, -HOUR_MS);
  assert.equal(homeSays(), false);
  assert.equal(newestUnsaved((await openTab()).currentDrafts()), null);

  const tab = await openTab();
  clear(tab);
  assert.equal(homeSays(), false);
  makeBuild(tab, build);
  assert.equal(homeSays(), true);
  const { deckId } = tab.currentDrafts().built;
  tab.savingDraft(deckId)(answer(deckId));
  assert.equal(homeSays(), false);
  makeBuild(tab, otherBuild);
  assert.equal(homeSays(), true, "behind the deck it was saved as");
});
