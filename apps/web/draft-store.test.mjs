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
const PER_TAB = /\/src\/lib\/(draft-store|saved-deck|built-deck)\.ts$/;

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
const { deckKey, newestUnsaved, startJourney } = await import("@mtg/core/journey");
const { storableDrafts } = await import("@mtg/core/stored-drafts");
const { storedBuildSchema } = await import("@mtg/core/stored-build");
const OLD_KEYS = [SAVED_DECK_KEY, BUILT_DECK_KEY, JOURNEY_KEY];

let tabs = 0;
async function openTab() {
  const tab = `?tab=${++tabs}`;
  const [store, pasted, built] = await Promise.all([
    import(`./src/lib/draft-store.ts${tab}`),
    import(`./src/lib/saved-deck.ts${tab}`),
    import(`./src/lib/built-deck.ts${tab}`),
  ]);
  return { ...store, ...pasted, ...built };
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
  tab.saveDeck(PASTED);
  tab.updateSavedDeck({ bracketOverride: 5, budget: undefined });
  const { pasted } = tab.currentDrafts();
  assert.equal(pasted.bracket, 5);
  assert.equal(pasted.budget, null);
  assert.deepEqual(tab.loadSavedDeck().statChoices, PASTED.statChoices);
  const next = (await openTab()).currentDrafts().pasted;
  assert.equal(next.deckId, pasted.deckId);
  assert.equal(next.bracket, 5);
});

test("with storage blocked the page goes on in memory", async () => {
  room = null;
  const tab = await openTab();
  tab.saveDeck(PASTED);
  tab.saveBuiltDeck(build);
  assert.equal(tab.loadSavedDeck().text, PASTED.text);
  assert.equal(deckKey(tab.currentDrafts().built.deck), deckKey(decks.taken.deck));
  tab.discardRememberedDeck();
  assert.equal(tab.loadSavedDeck(), null);
});

test("with storage full the round goes first, then the build, and the page keeps both", async () => {
  const tab = await openTab();
  tab.saveBuiltDeck(build);
  tab.saveDeck(PASTED);
  room = kept.get(DRAFTS_KEY).length + 100;
  const state = { ...startJourney(PASTED.deck), adds: Array(200_000).fill(1) };
  tab.saveJourney({ state, bracket: 3 });
  assert.equal(tab.loadJourney({ base: PASTED.deck }).adds.length, 200_000);
  let next = (await openTab()).currentDrafts();
  assert.equal(next.pasted.round, null);
  assert.notEqual(next.built.build, null);
  // Room for the two lists alone.
  room = storableDrafts(tab.currentDrafts(), 0).length + 10;
  tab.updateSavedDeck({ bracketOverride: 4 });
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
  assert.equal(tab.loadSavedDeck().text, decks.pasted.text);
  assert.deepEqual(kept, before);
  room = Infinity;
  assert.equal((await openTab()).loadSavedDeck().text, decks.pasted.text);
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
  tab.saveDeck(PASTED);
  keep(SAVED_DECK_KEY, decks.private);
  assert.equal((await openTab()).loadSavedDeck().text, PASTED.text);
  keep(SAVED_DECK_KEY, { ...decks.private, text: "newer" }, -1000);
  assert.equal((await openTab()).loadSavedDeck().text, "newer");
});

test("what is past its days leaves the browser too", async () => {
  const tab = await openTab();
  tab.saveDeck(PASTED);
  const value = JSON.parse(kept.get(DRAFTS_KEY));
  value.pasted.changedAt = 1;
  kept.set(DRAFTS_KEY, JSON.stringify(value));
  assert.equal((await openTab()).currentDrafts().pasted, null);
  assert.equal(kept.has(DRAFTS_KEY), false);
});

test("another tab's deck is taken up, told to whoever is reading, with a version of its own", async () => {
  const [here, there] = [await openTab(), await openTab()];
  there.saveDeck(PASTED);
  here.useDrafts();
  const { version } = here.currentDrafts().pasted;
  globalThis.told = 0;
  there.saveDeck({ ...PASTED, text: "theirs" });
  storageEvent();
  assert.equal(globalThis.told, 1);
  assert.equal(here.currentDrafts().pasted.text, "theirs");
  assert.ok(here.currentDrafts().pasted.version > version);
  storageEvent();
  assert.equal(globalThis.told, 1, "nothing new");
  there.discardRememberedDeck();
  assert.equal(here.currentDrafts().pasted, null);
});

test("two tabs on two decks each keep theirs, and neither writes over the other's slot", async () => {
  const [here, there] = [await openTab(), await openTab()];
  here.saveDeck(PASTED);
  there.saveDeck(remembered(decks.taken, { text: "theirs" }));
  assert.equal(here.loadSavedDeck().text, PASTED.text);
  // This tab's build is written beside the other's pasted deck.
  here.saveBuiltDeck(build);
  const next = (await openTab()).currentDrafts();
  assert.equal(next.pasted.text, "theirs");
  assert.notEqual(next.built, null);
  assert.equal(here.loadSavedDeck().text, PASTED.text);
  // Changed here last: it is what a reload finds.
  here.updateSavedDeck({ bracketOverride: 1 });
  assert.equal((await openTab()).loadSavedDeck().text, PASTED.text);
});

test("one deck that two tabs went on from, each its own way, is two decks from then on", async () => {
  const here = await openTab();
  here.saveDeck(PASTED);
  const { deckId, version } = here.currentDrafts().pasted;
  await aMoment();
  const there = await openTab();
  there.saveDeck(fewer(PASTED));
  assert.equal(there.currentDrafts().pasted.deckId, deckId);
  const { pasted } = here.currentDrafts();
  assert.equal(pasted.text, PASTED.text);
  assert.equal(pasted.version, version);
  assert.notEqual(pasted.deckId, deckId);
  assert.equal(here.draftIdFor("pasted", PASTED.deck), pasted.deckId);
});

test("a deck only brought to the screen isn't replaced by another tab's either", async () => {
  await openTab().then((tab) => tab.saveBuiltDeck(build));
  const [here, there] = [await openTab(), await openTab()];
  assert.notEqual(here.loadBuiltDeck(), null);
  const { deckId } = here.currentDrafts().built;
  there.discardRememberedDeck();
  there.saveBuiltDeck(otherBuild);
  assert.equal(here.currentDrafts().built.deckId, deckId);
});

test("the deck this tab works on, saved from another one, is saved here too", async () => {
  const here = await openTab();
  here.saveDeck(PASTED);
  const { deckId } = here.currentDrafts().pasted;
  await aMoment();
  const there = await openTab();
  there.savingDraft(deckId)(answer(deckId));
  assert.equal(newestUnsaved(here.currentDrafts()), null);
  assert.equal(here.loadSavedDeck().accountCode, "Zz9yXx8w");
});

test("a save marks the draft it was sent for, not another for the same commanders", async () => {
  const tab = await openTab();
  tab.saveBuiltDeck(build);
  const own = remembered(decks.taken, { text: "my own list", deck: fewer(decks.taken).deck });
  tab.saveDeck(own);
  const { built, pasted } = tab.currentDrafts();
  assert.notEqual(built.deckId, pasted.deckId);
  assert.deepEqual(commandersOf(built), commandersOf(pasted));
  const id = tab.draftIdFor("built", built.deck);
  assert.equal(id, built.deckId);
  tab.savingDraft(id)(answer(id));
  assert.equal(newestUnsaved(tab.currentDrafts()).slot, "pasted");
  assert.equal(tab.loadBuiltDeck(), null);
  // One of My decks' own, or an import's, is none of the drafts.
  const before = tab.currentDrafts();
  tab.savingDraft("8c5f8a52-8a6b-4c1e-9d6a-0f4be5d0a001")(answer("8c5f8a52-8a6b-4c1e-9d6a-0f4be5d0a001"));
  assert.equal(tab.currentDrafts(), before);
});

test("a build and the copy its round is played on are saved as one", async () => {
  const tab = await openTab();
  tab.saveBuiltDeck(build);
  tab.saveDeck(remembered(decks.taken));
  const { built, pasted } = tab.currentDrafts();
  assert.equal(pasted.deckId, built.deckId);
  tab.savingDraft(built.deckId)(answer(built.deckId));
  assert.equal(newestUnsaved(tab.currentDrafts()), null);
});

test("a deck whose cards changed while it was being saved is still unsaved, and its next save is another deck", async () => {
  const tab = await openTab();
  tab.saveDeck(PASTED);
  const { deckId, deck } = tab.currentDrafts().pasted;
  const landed = tab.savingDraft(tab.draftIdFor("pasted", deck));
  tab.saveDeck(fewer(PASTED));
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
  tab.saveDeck(PASTED);
  const { deckId } = tab.currentDrafts().pasted;
  const withRound = { ...PASTED.deck, cards: PASTED.deck.cards.slice(2) };
  tab.changeDrafts({ type: "sentToSignIn", deckId, deck: withRound });
  tab.saveDeck(PASTED);
  assert.equal(tab.currentDrafts().pasted.deckId, deckId);
  assert.equal(tab.draftIdFor("pasted", withRound), deckId);
  assert.notEqual(tab.draftIdFor("pasted", PASTED.deck), deckId);
});

test("an account deck that was open and let go of doesn't make the next list look saved", async () => {
  const tab = await openTab();
  tab.saveDeck({ ...PASTED, accountCode: "Ab3dEf9h" });
  assert.equal(newestUnsaved(tab.currentDrafts()), null);
  assert.equal(tab.draftIdFor("pasted", PASTED.deck), null);
  tab.saveDeck(fewer(PASTED));
  assert.equal(newestUnsaved(tab.currentDrafts()).slot, "pasted");
});

test("the round comes back for the deck it was made on, and for its account deck", async () => {
  const tab = await openTab();
  tab.saveDeck(PASTED);
  const state = startJourney(PASTED.deck);
  tab.saveJourney({ state, bracket: 3 });
  // Saved from the round, the deck is open from then on.
  tab.updateSavedDeck({ accountCode: "Ab3dEf9h" });
  tab.saveJourney({ state, accountCode: "Ab3dEf9h", bracket: 3 });
  const next = await openTab();
  assert.notEqual(next.loadJourney({ base: PASTED.deck, accountCode: "Ab3dEf9h" }), null);
  assert.equal(next.loadJourney({ base: PASTED.deck, accountCode: "other" }), null);
  assert.equal(next.loadJourney({ base: fewer(PASTED).deck }), null);
});

test("Private said in a round stands for the built deck, taken over from before drafts too", async () => {
  keep(BUILT_DECK_KEY, builds.plain);
  keep(SAVED_DECK_KEY, { ...decks.taken, deckName: "Quiet", isPublic: false });
  keep(JOURNEY_KEY, rounds.built);
  const tab = await openTab();
  const ids = commandersOf(tab.currentDrafts().built);
  assert.deepEqual(tab.rememberedSaveChoice(ids), { name: "Quiet", isPrivate: true });
  assert.equal(tab.rememberedSaveChoice([-1]), null);
  // The round's page asks for the deck where it always did.
  assert.equal(tab.loadSavedDeck().text, decks.taken.text);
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
  const tab = await openTab();
  tab.discardRememberedDeck();
  assert.equal(homeSays(), false);
  tab.saveBuiltDeck(build);
  assert.equal(homeSays(), true);
  const { deckId } = tab.currentDrafts().built;
  tab.savingDraft(deckId)(answer(deckId));
  assert.equal(homeSays(), false);
  tab.saveBuiltDeck(otherBuild);
  assert.equal(homeSays(), true, "behind the deck it was saved as");
});
