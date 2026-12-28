"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  Bracket,
  CardId,
  CutResult,
  DeckAnalysis,
  DeckBudget,
  PricedStore,
  DeckInput,
  OwnershipInput,
  OwnershipMode,
  RecContext,
  ResolvedLine,
  Result,
  SavedDeckContents,
  StatChoice,
  StatChoices,
  SwapResult,
} from "@mtg/core/contract";
import { defaultIncludeGameChangers, isTournament, needsCommanderPick } from "@mtg/core/commander";
import { applyLineFixes, decklistOf, skippedLines, withCommanders, type LineFixes } from "@mtg/core/parse";
import {
  DRAFT_SLOTS,
  NO_PLACEMENT,
  NOTHING_WRITTEN,
  askedAbout,
  askedFor,
  deckDiff,
  deckKey,
  deckPrintings,
  deckSize,
  deckWritesReducer,
  heldDeck,
  isAsBuilt,
  isPutBack,
  isStale,
  lastInRound,
  listedPrintings,
  makeDeckId,
  offeredInRound,
  phasesFor,
  placementIn,
  saveChoiceOf,
  type Asked,
  type DeckDraft,
  type DeckPlacement,
  type DraftSettings,
  type DraftSlot,
  type OpenDeck,
  type ReadAs,
  type ReadDeck,
  type StoredRound,
} from "@mtg/core/journey";
import { budgetForSetting, requestBudget, settingForBudget } from "@mtg/core/scoring";
import { mockDecklistText } from "@mtg/core/mocks";
import type { CollectionSource } from "@/components/collection/use-collection-source";
import { getApis } from "@/lib/api/client";
import { ANY_DEFAULT_BUDGET, readBudgetPref } from "@/lib/budget-prefs";
import { requestStore, useRequestStore } from "@/lib/shown-prices";
import { loadStorePrices } from "@/lib/store-prices";
import { ownershipKey as ownershipInputKey, sessionOwnership } from "@/lib/collection-ownership";
import { DEFAULT_START_BRACKET } from "@/lib/constants";
import { currentDrafts, draftIdFor, openDraftPage, usePageDraft, usePageSlot } from "@/lib/draft-store";
import { SAMPLE_DECKLIST } from "@/lib/sample-deck";
import { useLiveReducer } from "@/lib/use-live-reducer";
import { useDeckReading } from "./use-deck-reading";

/** Mock mode's card pool only covers the mock sample, so real data gets a sample with play-rate data behind it. */
const sampleDecklist = process.env.NEXT_PUBLIC_USE_MOCKS === "1" ? mockDecklistText : SAMPLE_DECKLIST;

export type Async<T> = { status: "idle" } | { status: "loading" } | { status: "ready"; data: T } | { status: "error"; message: string };

export interface SwapState {
  targetCardId: CardId;
  result: Async<SwapResult>;
}

const toAsync = <T>(r: Result<T>): Async<T> => (r.ok ? { status: "ready", data: r.data } : { status: "error", message: r.error.message });

/**
 * Whether a deck's round has a Cut step (a deck over 100), the one step that reads the tool's cut list. Without one the
 * cuts aren't asked for and the cut state stays idle; the Swap step asks for its own.
 */
const hasCutStep = (deck: DeckInput) => phasesFor(deckSize(deck)).includes("cut");

/** A decklist that was read. */
export interface SubmitRead {
  status: "read";
  /** Null until every line matched a card. */
  analysis: DeckAnalysis | null;
  lines: ResolvedLine[];
  /** The bracket the round aims for, when the player or the start form set one; null while it is estimated. */
  bracket: Bracket | null;
}

/**
 * What a submit came to. "superseded": Clear, Cancel or a newer read came before it landed, so it changed nothing and
 * nothing may follow from it.
 */
export type SubmitOutcome = SubmitRead | { status: "failed" } | { status: "superseded" };

const FAILED: SubmitOutcome = { status: "failed" };
const SUPERSEDED: SubmitOutcome = { status: "superseded" };

/** A list on its way into the draft, and what follows once it is read. */
interface ListToRead {
  text: string;
  /** The draft it is to be: the pasted one, whatever the player edited it from, unless it is the build itself. */
  slot?: DraftSlot;
  /** What the list is to the draft, asked for once it is read: a setting changed meanwhile counts. */
  how: () => ReadAs;
  /** False asks for no cuts, for a list that goes on to a build rather than a round. */
  recs?: boolean;
  /** False skips writing it to the open account deck: it was just opened from there, or is written already. */
  persist?: boolean;
  /** The pasted lines skipped on the way to this text, which no longer has them; named once the deck is read. */
  skipped?: readonly string[];
  /** The site the list came from, when its text alone doesn't say. */
  importedFrom?: ReadDeck["importedFrom"];
  /** The tool wrote the list, so the box takes it even when it couldn't be read. */
  written?: boolean;
}

/** `original` when `deck` differs from it (commanders or main deck), so a save only keeps an original that means something. */
export function changedOriginal(original: DeckInput | null, deck: DeckInput): DeckInput | undefined {
  if (!original) return undefined;
  const sameCommanders = [...original.commanders].sort().join() === [...deck.commanders].sort().join();
  const diff = deckDiff(original, deck);
  return sameCommanders && diff.removed.length === 0 && diff.added.length === 0 ? undefined : original;
}

/** Steps of reloading recommendations after new play-rate data arrives. */
export type RefreshStage = "rating" | "cuts" | "adds";

/** A collection applied to suggestions: whose cards, and whether they are the only ones suggested or just come first. */
interface CollectionUse {
  ownership: OwnershipInput;
  mode: OwnershipMode;
}

const NO_LINES: ResolvedLine[] = [];
const NO_SKIPPED: readonly string[] = [];

/** No choices: a deck starts with every Deck stats line counted and none opened to buying. */
const NO_CHOICES: StatChoices = {};

/** The lines the player opened to unowned cards, in a stable order. */
const buyLinesOf = (choices: StatChoices): string[] =>
  Object.entries(choices)
    .filter(([, choice]) => choice === "buy")
    .map(([line]) => line)
    .sort();

function buildContext(
  analysis: DeckAnalysis,
  settings: DraftSettings,
  collection: CollectionUse | null,
  store: PricedStore | undefined,
): RecContext {
  const bracket = settings.bracket ?? analysis.estimatedBracket;
  const buyFor = buyLinesOf(settings.statChoices);
  // The whole spend: the journey takes off what the round has spent when it asks (`withSpent`).
  const budget = requestBudget(settings.budget ?? undefined);
  return {
    deck: analysis.deck,
    bracket,
    bracketSource: settings.bracket === null ? "inferred" : "user",
    // Sent only where it is read: tournament play at bracket 5.
    ...(isTournament(bracket, settings.competitive) ? { competitive: true } : {}),
    includeGameChangers: defaultIncludeGameChangers(bracket),
    ownership: collection?.ownership ?? null,
    ...(collection ? { ownershipMode: collection.mode } : {}),
    // Read only where suggestions keep to the collection; sent whenever the player opened a line.
    ...(buyFor.length > 0 ? { buyFor } : {}),
    ...(budget ? { budget } : {}),
    ...(store ? { store } : {}),
  };
}

/**
 * The collection setting a context carries, as one comparable value: when it changes under suggestions already on
 * screen (a collection that finished loading after the deck was analyzed), they were made without it.
 */
function collectionKey(collection: CollectionUse | null): string {
  if (!collection) return "off";
  return `${ownershipInputKey(collection.ownership)}:${collection.mode}`;
}

/** What a collection does to suggestions: nothing, owned cards first, or owned cards only (`CollectionSetting`). */
export type CollectionMode = "off" | OwnershipMode;

/**
 * Why the settings suggestions are made with changed. A bracket change says what the bracket was, so a journey part
 * way through can check the deck against the new one and offer to go back.
 */
export type ContextChange =
  | { kind: "bracket"; previous: Bracket | null }
  | { kind: "collection" }
  | { kind: "playRates" }
  | { kind: "budget" }
  /** The player picked another store while a budget is set: its prices decide what the budget lets in. */
  | { kind: "store" }
  | { kind: "tournament" };

/** Two budgets as one comparable value. */
const budgetKey = (budget: DeckBudget | undefined) => `${budget?.cardCapUsd ?? ""}|${budget?.spendUsd ?? ""}`;

/**
 * The player's last choice, remembered in this browser. The key predates "owned first", when "1" meant owned-only and
 * "0" meant off, so those values still read that way. With no choice yet, a collection puts owned cards first: it
 * changes the order without hiding anything, which is what someone who just imported one expects.
 */
const COLLECTION_MODE_KEY = "mtg-deck-rec:owned-only";
const STORED_MODE: Record<string, CollectionMode> = { "1": "only", "0": "off", first: "first", only: "only", off: "off" };

export function readCollectionMode(): CollectionMode {
  try {
    const stored = typeof window === "undefined" ? null : localStorage.getItem(COLLECTION_MODE_KEY);
    return (stored !== null && STORED_MODE[stored]) || "first";
  } catch {
    return "first";
  }
}

function writeCollectionMode(mode: CollectionMode) {
  try {
    localStorage.setItem(COLLECTION_MODE_KEY, mode);
  } catch {
    // Storage is blocked; the choice just won't be remembered.
  }
}

/** What a start form asks of a deck there isn't one for yet. With a deck on screen, its draft has these. */
interface FormSettings {
  bracket: Bracket;
  competitive: boolean;
  budget: DeckBudget | undefined;
}

const changeForm = (form: FormSettings, changes: Partial<FormSettings>): FormSettings => ({ ...form, ...changes });

/** A setting of the deck about to be built (the build start), which the pasted deck the browser keeps has no part in. */
interface ForBuild {
  keepSavedDeck?: boolean;
}

/** The account deck a draft is written to; null when none is open. */
function openAccountOf(draft: DeckDraft | null): { deckId: DeckDraft["deckId"]; code: string; name: string } | null {
  const account = draft?.account;
  if (!draft || account?.state !== "open" || account.name === null) return null;
  return { deckId: draft.deckId, code: account.code, name: account.name };
}

/**
 * State for the deck tool. The deck itself, its settings, its name and what the account has of it are the draft the player is
 * on, a build's once its round is taken and the pasted one otherwise (`DraftPage`): handlers read it as it stands, and every request says what it was made for, so an answer that comes too
 * late is told by `stillFor`. Requests fire from event handlers (not effects), except when the collection arrives after the
 * deck was analyzed.
 *
 * `onContextChange` hears about every change to the settings suggestions are made with while the deck stays the same
 * (bracket, collection, new play-rate data), so lists built on top of the tool (the journey's) can reload. It resolves
 * once they have.
 *
 * `useCollection` starts with the collection applied even where the player last turned it off (a Discover result's
 * Build link). It is this visit's setting only: nothing is remembered until they change it themselves.
 * `buildStart`: the page is Build, whose form asks for a deck of its own until there is one on screen.
 * `initialBracket` and `initialCompetitive` are what the address asks the start form to open at.
 */
export function useDeckTool(
  source: CollectionSource,
  {
    onContextChange,
    useCollection = false,
    buildStart = false,
    initialBracket = null,
    initialCompetitive = false,
  }: {
    onContextChange?: (context: RecContext, change: ContextChange) => Promise<void>;
    useCollection?: boolean;
    buildStart?: boolean;
    initialBracket?: Bracket | null;
    initialCompetitive?: boolean;
  } = {},
) {
  const [text, setText] = useState("");
  const [page] = useState(openDraftPage);
  const slot = usePageSlot(page) ?? "pasted";
  const draft = usePageDraft(page, slot);
  /** The slot the player is on, and the draft in it, as of this handler. */
  const slotNow = (): DraftSlot => page.on() ?? "pasted";
  const draftNow = () => page.now()[slotNow()];
  /** The deck the box was read as, or is being read as. */
  const reading = useDeckReading(page);
  const held = heldDeck(reading.state);
  const analysis = held?.analysis ?? null;
  const lines = held?.lines ?? NO_LINES;
  const skipped = held?.skipped ?? NO_SKIPPED;
  const isRestored = reading.state.status === "restored";
  /** The printings the analysed lines name (v51), whose art the tool shows. */
  const listed = useMemo(() => listedPrintings(lines), [lines]);
  /** The same as of the latest read, which a save in this very handler sends. */
  const printingsOf = (deck: DeckInput) => deckPrintings(deck, listedPrintings(heldDeck(reading.now())?.lines ?? NO_LINES));

  const [cut, setCut] = useState<Async<CutResult>>({ status: "idle" });
  /** The start forms' Bracket (3 until the player picks another), Tournament switch (v49) and budget. */
  const form = useLiveReducer(changeForm, {
    bracket: initialBracket ?? DEFAULT_START_BRACKET,
    competitive: initialCompetitive,
    budget: undefined,
  });
  /** What the forms show: the deck's settings, once there is a deck. A bracket still estimated shows the form's own. */
  const shownWith = (deck: DeckDraft | null, asked: FormSettings): FormSettings =>
    deck ? { bracket: deck.bracket ?? asked.bracket, competitive: deck.competitive, budget: deck.budget ?? undefined } : asked;
  const shown = shownWith(buildStart && !analysis ? null : draft, form.state);

  /** How the writes to the open account deck go. */
  const writes = useLiveReducer(deckWritesReducer, NOTHING_WRITTEN);
  /** Numbers them, so an older one's answer is told from the newest's. */
  const lastWrite = useRef(0);
  /** The budget and the switch the open account deck has stored: an auto-save sends one only when it changed. */
  const stored = useRef<{ budget: string; competitive: boolean }>({ budget: budgetKey(undefined), competitive: false });
  /**
   * The round's deck, once Buy, Save changes or the Save sheet stored it before the round was committed: later auto-saves
   * write it too, rather than the deck the round started from. Another deck clears it; the same one analyzed again doesn't.
   */
  const roundSaved = useRef<{ deck: DeckInput; placement: DeckPlacement } | null>(null);
  const openAccount = isPutBack(reading.state) ? null : openAccountOf(draft);
  const openDeck: OpenDeck | null = openAccount && { ...openAccount, ...writes.state };
  /** The same as of this handler. A deck only put back in the box isn't open. */
  const openNow = () => (isPutBack(reading.now()) ? null : openAccountOf(draftNow()));

  /** The collection setting and the store the lists were last made with; null before there is a deck. */
  const madeWith = useRef<{ collection: string; store: PricedStore | undefined } | null>(null);
  const store = useRequestStore();
  const contextChange = useRef(onContextChange);
  useEffect(() => {
    contextChange.current = onContextChange;
  });

  const [collectionMode, setCollectionMode] = useState<CollectionMode>(() => {
    const kept = readCollectionMode();
    return useCollection && kept === "off" ? "first" : kept;
  });
  /** The setting as of this handler: a budget and the setting can both change in one. */
  const collectionModeRef = useRef<CollectionMode>(collectionMode);
  function trackCollectionMode(mode: CollectionMode) {
    collectionModeRef.current = mode;
    setCollectionMode(mode);
    writeCollectionMode(mode);
  }
  /**
   * Moves the collection setting to the one a budget asks for (`settingForBudget`, owner 2026-12-09): a $0 field is
   * owned only, and any other budget lifts owned only to owned first. Returns the setting it leaves.
   */
  function followBudget(budget: DeckBudget | undefined): CollectionMode {
    const setting = settingForBudget(budget, collectionModeRef.current);
    if (setting !== collectionModeRef.current) trackCollectionMode(setting);
    return setting;
  }
  const browserCollection = source.kind === "browser" ? source.collection : null;
  const browserOwnership = useMemo(() => (browserCollection ? sessionOwnership(browserCollection) : null), [browserCollection]);
  const hasCollection = source.kind === "browser" || source.kind === "account";
  /**
   * A collection mode needs a collection; without one the choice is kept but not applied. A browser collection sends
   * its card ids and aligned quantities; an account collection is read on the server, with the open deck named so the copies it holds count
   * as its own rather than as a conflict.
   */
  const ownershipFor = (mode: CollectionMode, open = openAccount): CollectionUse | null => {
    if (mode === "off") return null;
    if (browserOwnership) return { ownership: browserOwnership, mode };
    if (source.kind !== "account") return null;
    return { ownership: { kind: "account", ...(open ? { deckId: open.deckId } : {}) }, mode };
  };
  const ownership = ownershipFor(collectionMode);
  const ownershipKey = collectionKey(ownership);

  /** What suggestions are asked for with, as of this handler. */
  const contextFor = (deck: DeckAnalysis, settings: DraftSettings, collection: CollectionUse | null): RecContext =>
    buildContext(deck, settings, collection, requestStore());
  // A deck still waiting for its commander to be picked has nothing to suggest for yet (T138).
  const context = analysis && draft && !needsCommanderPick(analysis.issues) ? buildContext(analysis, draft, ownership, store) : null;

  /** Loads the cut list for a deck with a Cut step; for any other, records the settings and leaves the cut state idle. */
  async function loadCuts(ctx: RecContext, collection: CollectionUse | null) {
    const asked = askedAbout(page.now(), slotNow(), "lists");
    madeWith.current = { collection: collectionKey(collection), store: ctx.store };
    if (!asked || !hasCutStep(ctx.deck)) {
      setCut({ status: "idle" });
      return;
    }
    setCut({ status: "loading" });
    const r = await getApis().recs.cut({ context: ctx });
    if (reading.stillFor(asked)) setCut(toAsync(r));
  }

  /**
   * The same deck under settings that changed: reloads the cuts (unless they're idle: none were asked for, or the deck has
   * no Cut step) and tells whatever builds on the tool.
   */
  function reload(deck: DeckAnalysis, collection: CollectionUse | null, change: ContextChange) {
    const settings = draftNow();
    if (!settings) return;
    const ctx = contextFor(deck, settings, collection);
    if (cut.status === "idle") madeWith.current = { collection: collectionKey(collection), store: ctx.store };
    else void loadCuts(ctx, collection);
    void contextChange.current?.(ctx, change);
  }

  /** The same once something the draft doesn't hold changed, so lists still on their way are dropped here. */
  function relist(deck: DeckAnalysis, collection: CollectionUse | null, change: ContextChange) {
    page.change({ type: "relisted", slot: slotNow() });
    reload(deck, collection, change);
  }

  /*
   * The collection is read after the page mounts, so a deck analyzed first had its suggestions made without it. When
   * the collection (or its setting) differs from the one they were made with, they are made again. The handlers that
   * change the setting reload on their own and record it first, so this only acts on changes from outside. It also
   * runs on each new analysis, since a collection that arrived while the decklist was being read was not in the
   * request that read it.
   */
  useEffect(() => {
    if (!analysis || needsCommanderPick(analysis.issues) || !madeWith.current || madeWith.current.collection === ownershipKey) return;
    relist(analysis, ownership, { kind: "collection" });
    // Keyed on the collection and the analysis: the bracket has a handler of its own that reloads.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ownershipKey, analysis]);

  /*
   * A store picked while suggestions are on screen. Under a budget they are asked for again, as for a new Max to spend;
   * without one the store changes only what prices read, which the screen does by itself.
   */
  useEffect(() => {
    if (!analysis || needsCommanderPick(analysis.issues) || !madeWith.current || madeWith.current.store === store) return;
    const asked = askedAbout(page.now(), slotNow(), "deck");
    if (!asked) return;
    if (!draftNow()?.budget) {
      madeWith.current = { ...madeWith.current, store };
      return;
    }
    let live = true;
    const ids = [...analysis.deck.commanders, ...analysis.deck.cards.map((c) => c.cardId)];
    // The round's spend is read from the new store's prices, so they are in first; the timeout lets the screen take
    // them up before anything is asked.
    void (store ? loadStorePrices(ids) : Promise.resolve()).then(() =>
      window.setTimeout(() => {
        if (live && reading.stillFor(asked)) relist(analysis, ownership, { kind: "store" });
      }, 0),
    );
    return () => {
      live = false;
    };
    // Keyed on the store alone: every other setting has a handler of its own that reloads.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store]);

  /**
   * Writes the deck back to the account deck it was opened from.
   *
   * Only the cards and the bracket go: visibility is the deck page's to set, and save_deck deliberately leaves it
   * alone, so auto-saving can never republish a deck its owner has hidden. A stale write's answer is dropped by its
   * number, so the status is the last edit's rather than whichever request happens to land last. `bought`: Buy asked for
   * it. Resolves to why the write failed, or null.
   */
  async function persist(deck: DeckAnalysis, bought = false): Promise<string | null> {
    const open = openNow();
    const now = draftNow();
    if (!open || !now) return null;
    const write = ++lastWrite.current;
    writes.send({ type: "writing", write, bought });
    const cards = roundSaved.current?.deck ?? deck.deck;
    const original = changedOriginal(heldDeck(reading.now())?.origin ?? null, cards);
    const { bracket, statChoices, competitive } = now;
    const budget = now.budget ?? undefined;
    // The budget goes only when it changed: an empty one clears the stored one. The switch the same way, so a save to a
    // schema without it still lands. Both count as stored once sent, so a later save compares against them; a failed
    // write puts the old value back.
    const before = stored.current;
    const sent = { budget: budgetKey(budget), competitive };
    stored.current = sent;
    const r = await getApis().actions.saveDeck({
      deckId: open.deckId,
      name: open.name,
      deck: cards,
      isPublic: true,
      ...(bracket === null ? {} : { bracket }),
      ...(original ? { original } : {}),
      statChoices,
      ...(before.budget === sent.budget ? {} : { budget: budget ?? {} }),
      ...(before.competitive === competitive ? {} : { competitive }),
      printings: printingsOf(cards),
      ...placementIn(roundSaved.current?.placement ?? now.placement, cards),
    });
    if (!r.ok && openNow()?.deckId === open.deckId) {
      const { budget: budgetNow, competitive: switchNow } = stored.current;
      stored.current = {
        budget: budgetNow === sent.budget ? before.budget : budgetNow,
        competitive: switchNow === sent.competitive ? before.competitive : switchNow,
      };
    }
    writes.send(r.ok ? { type: "written", write, saved: deckKey(cards) } : { type: "refused", write, message: r.error.message });
    return r.ok ? null : r.error.message;
  }

  /**
   * Opens one of the signed-in player's saved decks and analyzes it, so editing carries on where they left off, the
   * round kept in this browser included.
   * Every later change is written back to the same deck; the read that opens it is not, since nothing has changed.
   */
  async function openSavedDeck(code: string): Promise<Result<SubmitOutcome>> {
    const asked = reading.ask();
    const r = await getApis().actions.openSavedDeck({ code });
    // The player brought another list, or cleared the box, while the deck was on its way.
    if (!reading.stillFor(asked)) return { ok: true, data: SUPERSEDED };
    if (!r.ok) return r;
    // A deck saved without a budget opens with none, and one from before the switch existed reads as off.
    const { deckId, name, bracket, competitive = false, text: deckText, statChoices, budget } = r.data;
    const settings: DraftSettings = { bracket: bracket ?? null, competitive, budget: budget ?? null, statChoices: statChoices ?? {} };
    page.change({
      type: "read",
      asked,
      list: { text: deckText, importedFrom: null, deck: null, commanders: [] },
      how: { as: "opened", deckId, code: r.data.code, name, settings },
    });
    page.change({ type: "went", to: "pasted" });
    stored.current = { budget: budgetKey(budget), competitive };
    writes.send({ type: "opened" });
    followBudget(budget);
    setText(deckText);
    const outcome = await readList({ text: deckText, how: () => ({ as: "again", letGo: false }), persist: false, written: true });
    if (outcome.status === "read" && outcome.analysis) writes.send({ type: "read", saved: deckKey(outcome.analysis.deck) });
    return { ok: true, data: outcome };
  }

  /**
   * Parses (or imports) a decklist, makes it the draft and loads recommendations. A read that is no longer wanted when it
   * answers (Clear, Cancel, a newer read) changes nothing and saves nothing.
   */
  async function readList({
    text: list,
    slot: into = "pasted",
    how,
    recs = true,
    persist: writeBack = true,
    skipped: skippedNow = [],
    importedFrom = null,
    written = false,
  }: ListToRead): Promise<SubmitOutcome> {
    const awaited = await reading.read(list, into);
    if (!awaited) return SUPERSEDED;
    const { asked, result: r } = awaited;
    if (!r.ok) {
      reading.send({ type: "failed", message: r.error.message });
      if (written) setText(list);
      return FAILED;
    }
    const { text: finalText, lines: readLines, analysis: analyzed, leftOut } = r.data;
    const commanders = analyzed?.commanderKey.commanders ?? [];
    const as = how();
    const landed = page.change({
      type: "read",
      asked,
      list: {
        text: finalText,
        importedFrom: r.data.importedFrom ?? importedFrom,
        // What Home shows an unsaved deck with; a list with no commander read yet has nothing to show.
        deck: analyzed && commanders.length > 0 ? analyzed.deck : null,
        commanders,
      },
      how: as,
    })[into];
    // The draft it was a reading of is gone.
    if (!landed) {
      reading.cancel();
      return SUPERSEDED;
    }
    page.change({ type: "went", to: into });
    reading.send({
      type: "landed",
      deck: {
        version: asked.version,
        text: finalText,
        lines: readLines,
        analysis: analyzed,
        importedFrom: landed.importedFrom,
        skipped: [...skippedNow, ...leftOut],
        // A round's result still has the deck the player brought as its original.
        origin: as.as === "result" ? (heldDeck(reading.now())?.origin ?? null) : (analyzed?.deck ?? null),
      },
    });
    setText(finalText);
    roundSaved.current = null;
    if (!analyzed) {
      madeWith.current = null;
      setCut({ status: "idle" });
    } else {
      // As of this handler: opening a saved deck may have just moved the setting to its budget (`followBudget`).
      const collection = ownershipFor(collectionModeRef.current, openNow());
      if (recs && !needsCommanderPick(analyzed.issues)) void loadCuts(contextFor(analyzed, landed, collection), collection);
      else {
        madeWith.current = { collection: collectionKey(collection), store: requestStore() };
        setCut({ status: "idle" });
      }
      // Every path that changes the deck goes through here, so this is the one place auto-save has to hang off.
      if (writeBack) void persist(analyzed);
    }
    return { status: "read", analysis: analyzed, lines: readLines, bracket: landed.bracket };
  }

  /**
   * Reads the decklist box. The deck from the last visit, and one that couldn't be read the time before, is that same deck
   * while the box still holds its exact text: its choices and its round go on. An edited list is the player's new one, and
   * so is a build's that is read to be fitted (`recs: false`, see `ListToRead`): the build that comes of it takes its place.
   */
  function submit({ recs = true }: { recs?: boolean } = {}): Promise<SubmitOutcome> {
    const now = draftNow();
    const at = slotNow();
    const isAgain = now !== null && heldDeck(reading.now()) === null && now.text === text && (recs || at === "pasted");
    const letGo = openNow() === null;
    if (!isAgain) return readList({ text, recs, how: () => ({ as: "list", ...editedFrom(), letGo, settings: formSettings() }) });
    return readList({
      text,
      recs,
      slot: at,
      how: () => {
        // The collection setting follows the deck's budget, as opening a saved deck does.
        followBudget(draftNow()?.budget ?? undefined);
        return { as: "again", letGo };
      },
    });
  }

  /** What a list the player changed was edited from: the build, while its round is on. */
  function editedFrom(): { from?: DraftSlot } {
    return slotNow() === "built" ? { from: "built" } : {};
  }

  /** What the form asks of the list in the box, as of this handler. */
  function formSettings() {
    const { bracket, competitive, budget } = shownWith(draftNow(), form.now());
    return { bracket, competitive, budget: budget ?? null };
  }

  /** Reads a featured deck, which the player picked whole: every card is the app's, and its bracket is estimated. */
  const submitFeatured = (list: string): Promise<SubmitOutcome> =>
    readList({
      text: list,
      written: true,
      how: () => ({ as: "list", letGo: true, appListed: true, settings: { ...formSettings(), bracket: null } }),
    });

  /** The build being read into its round. */
  const takingBuild = useRef<{ asked: Asked | null; read: Promise<DeckAnalysis | null> } | null>(null);

  /**
   * Goes over to the built deck's round, behind its page: the round Upgrades picks into, and Tune deck opens. A build whose
   * round is on already is not read again, and a second taker waits for the reading under way. It is a deck of its own, so an
   * open account deck is let go first rather than overwritten. `asBuilt`: at the bracket it was built at, which its page
   * shows. Resolves to the deck as analyzed, or null when it couldn't be read or the player left it meanwhile.
   */
  function takeBuild({ asBuilt = false }: { asBuilt?: boolean } = {}): Promise<DeckAnalysis | null> {
    const { built } = page.now();
    if (!built?.build) return Promise.resolve(null);
    const { build } = built;
    const { bracket } = build.request;
    const moves = asBuilt && built.bracket !== bracket;
    const taking = takingBuild.current;
    if (taking?.asked && reading.stillFor(taking.asked)) return taking.read;
    const onIt = slotNow() === "built" && isAsBuilt(built) ? (heldDeck(reading.now())?.analysis ?? null) : null;
    if (onIt) {
      if (moves) changeBracket(bracket);
      return Promise.resolve(onIt);
    }
    if (openNow()) closeSavedDeck();
    // Its round was saved and gone on from: that deck keeps its cards, and the build is another one.
    if (page.now().built?.account?.state === "open") page.change({ type: "closed", slot: "built" });
    if (!isAsBuilt(built)) {
      const asked = askedFor(page.change({ type: "asked", slot: "built", deckId: makeDeckId() }), "built");
      if (asked) page.change({ type: "built", asked, build });
    }
    if (moves) page.change({ type: "set", slot: "built", settings: { bracket } });
    const { text: list } = page.now().built ?? built;
    const read = readList({ text: list, slot: "built", written: true, persist: false, how: () => ({ as: "again", letGo: false }) }).then(
      (outcome) => {
        if (takingBuild.current?.read === read) takingBuild.current = null;
        return outcome.status === "read" ? outcome.analysis : null;
      },
    );
    takingBuild.current = { asked: askedFor(page.now(), "built"), read };
    return read;
  }

  /**
   * Off the built deck's round, which the browser keeps with the build: other cards are about to take its place, or the
   * player goes back to the list it was fitted to, which is in the box again, unread.
   */
  function leaveBuild() {
    if (takingBuild.current) reading.cancel();
    takingBuild.current = null;
    if (slotNow() !== "built") return;
    const { pasted } = page.change({ type: "went", to: "pasted" });
    empty();
    if (!pasted) return;
    reading.send({ type: "restored" });
    setText(pasted.text);
  }

  /**
   * Puts the deck from the last visit back in the decklist box without analyzing it: opening the tool must not run an
   * old deck on its own. `unsavedOnly` (a fresh visit to the paste screen) passes over a deck saved to the account,
   * which waits in My decks; `offered` is for Home's Continue, which showed the player one. Nothing happens when there is
   * none, or the player has brought a deck since.
   */
  function restoreLastDeck({ unsavedOnly = false, offered = false }: { unsavedOnly?: boolean; offered?: boolean } = {}): void {
    const drafts = currentDrafts();
    const at = offered ? offeredInRound(drafts) : lastInRound(drafts, unsavedOnly);
    const last = at && drafts[at];
    if (!last) return;
    if (reading.send({ type: "restored" }).status !== "restored") return;
    page.take(at);
    page.change({ type: "went", to: at });
    setText(last.text);
  }

  /**
   * Analyzes the current deck again and reloads cuts, then whatever builds on the tool, reporting each stage. Used
   * when a commander deck lookup has rebuilt the play-rate data. The deck is unchanged, so this is not a new round:
   * the journey keeps the player's choices. Each stage waits for both its work and the promise `onStage` returns, so
   * the caller can keep a stage on screen long enough to read. Resolves to the new analysis, or null when there's no
   * deck or it failed.
   */
  async function refreshRecommendations(onStage: (stage: RefreshStage) => Promise<void>): Promise<DeckAnalysis | null> {
    const aboutDeck = askedAbout(page.now(), slotNow(), "deck");
    const aboutLists = askedAbout(page.now(), slotNow(), "lists");
    if (!analysis || !aboutDeck || !aboutLists) return null;
    const { actions, recs } = getApis();
    const [analyzed] = await Promise.all([actions.analyzeDeck({ deck: analysis.deck }), onStage("rating")]);
    if (!analyzed.ok) return null;
    // A newer deck owns the panels now; the analysis still tells the caller what the lookup found.
    if (!reading.stillFor(aboutDeck)) return analyzed.data;
    reading.send({ type: "refreshed", analysis: analyzed.data });
    // The player changed a setting meanwhile, which asked for its own lists.
    const settings = draftNow();
    if (!settings || !reading.stillFor(aboutLists)) return analyzed.data;
    page.change({ type: "relisted", slot: slotNow() });
    const asked = askedAbout(page.now(), slotNow(), "lists");
    const ctx = contextFor(analyzed.data, settings, ownership);
    madeWith.current = { collection: ownershipKey, store: ctx.store };
    // A deck with no Cut step still shows the "cuts" stage; it only asks for no cut list.
    const cutsAsked = hasCutStep(ctx.deck);
    setCut(cutsAsked ? { status: "loading" } : { status: "idle" });
    const [cutResult] = await Promise.all([cutsAsked ? recs.cut({ context: ctx }) : null, onStage("cuts")]);
    if (!asked || !reading.stillFor(asked)) return analyzed.data;
    if (cutResult) setCut(toAsync(cutResult));
    await Promise.all([contextChange.current?.(ctx, { kind: "playRates" }), onStage("adds")]);
    return analyzed.data;
  }

  /**
   * Puts a decklist the tool produced (a round's result, already stored in the account) in the box and analyzes it, keeping
   * the player's settings. `placement`: who placed the result's cards.
   */
  const commitText = (nextText: string, placement: DeckPlacement): Promise<SubmitOutcome> =>
    readList({ text: nextText, slot: slotNow(), how: () => ({ as: "result", placement }), persist: false, written: true });

  /**
   * The commander picker's answer (T138): the analysed lines with `picked` leading the deck, written back to the box and
   * analysed as the player's deck.
   */
  function pickCommanders(picked: readonly CardId[]): Promise<SubmitOutcome> {
    const letGo = openNow() === null;
    return readList({
      text: decklistOf(withCommanders(lines, picked)),
      how: () => ({ as: "list", ...editedFrom(), letGo, settings: { ...formSettings(), bracket: draftNow()?.bracket ?? null } }),
      skipped,
      importedFrom: held?.importedFrom ?? null,
      written: true,
    });
  }

  /**
   * The unmatched lines, each fixed or skipped by the player: the list is read again as the same deck, keeping its
   * name, choices and marks. The box and the lines stay as they are when it can't be read.
   */
  async function fixLines(fixes: LineFixes): Promise<SubmitOutcome> {
    if (lines.every(({ line }) => fixes.get(line.lineNo) === null)) {
      reading.send({ type: "emptied", message: "No cards left in this list. Paste another one." });
      return FAILED;
    }
    return readList({
      text: applyLineFixes(lines, fixes),
      how: () => ({ as: "mended", ...editedFrom() }),
      skipped: [...skipped, ...skippedLines(lines, fixes)],
      importedFrom: held?.importedFrom ?? null,
    });
  }

  /**
   * Forgets the deck here and in this browser's storage, and one still being read. `keepRemembered` empties the tool
   * alone, for leaving a built deck for the commander picker: what the browser remembers stays until another deck
   * replaces it, and the form is as the build was asked for.
   */
  function clearDeck({ keepRemembered = false }: { keepRemembered?: boolean } = {}) {
    if (keepRemembered) page.letGo();
    else {
      // The form goes on with what it shows.
      form.send(shownWith(draftNow(), form.now()));
      // Nothing of theirs stays in the browser, the built deck included (/privacy names Clear). An open account deck is let
      // go of rather than emptied: Clear means "not working on this now", not "delete it".
      page.change({ type: "cleared", slots: DRAFT_SLOTS });
    }
    takingBuild.current = null;
    empty();
  }

  /** Nothing is read, and the box is empty: the drafts are left alone. */
  function empty() {
    reading.send({ type: "cleared" });
    writes.send({ type: "opened" });
    madeWith.current = null;
    roundSaved.current = null;
    setText("");
    setCut({ status: "idle" });
  }

  /** The form's Cancel: back to the deck on screen, letting go of a list being read and of what waited on one. */
  function cancelRead() {
    reading.cancel();
    // A list read only to be fitted to the collection had no cuts asked for, and its round is on screen now.
    const deck = heldDeck(reading.now())?.analysis;
    const settings = draftNow();
    if (!deck || !settings || cut.status !== "idle" || !hasCutStep(deck.deck) || needsCommanderPick(deck.issues)) return;
    void loadCuts(contextFor(deck, settings, ownership), ownership);
  }

  /** The bracket the player picked, on the form or in the round. */
  function changeBracket(bracket: Bracket) {
    const now = draftNow();
    if (!now) {
      form.send({ bracket });
      return;
    }
    page.change({ type: "set", slot: slotNow(), settings: { bracket } });
    if (!analysis) return;
    reload(analysis, ownership, { kind: "bracket", previous: now.bracket });
    // The bracket is stored on the deck, so it is a change to write back; the cards are unchanged.
    void persist(analysis);
  }

  /**
   * The Tournament (cEDH) switch changed: kept with the deck, the open account deck included, and at bracket 5 the lists on
   * screen are asked for again with it. The build start passes `keepSavedDeck`, as for `changeBudget`.
   */
  function changeCompetitive(competitive: boolean, { keepSavedDeck = false }: ForBuild = {}) {
    const now = draftNow();
    if (keepSavedDeck || !now) {
      form.send({ competitive });
      return;
    }
    if (competitive === now.competitive) return;
    // Read only at bracket 5: below it the lists don't change, though the deck keeps the switch for a return to 5.
    const bracket = now.bracket ?? analysis?.estimatedBracket;
    const relists = bracket !== undefined && isTournament(bracket, true);
    page.change({ type: "set", slot: slotNow(), settings: { competitive }, listsStand: !relists });
    if (!analysis) return;
    if (relists) reload(analysis, ownership, { kind: "tournament" });
    void persist(analysis);
  }

  /**
   * The player's budget changed (the start form, the Deck stats sheet): kept with the deck, the open account deck included,
   * and the lists on screen are asked for again within it. The build start passes `keepSavedDeck`: its budget belongs to
   * the deck about to be built, not to the pasted deck the browser remembers.
   */
  function changeBudget(next: DeckBudget | undefined, { keepSavedDeck = false }: ForBuild = {}) {
    const now = keepSavedDeck ? null : draftNow();
    if (budgetKey(next) === budgetKey(shownWith(now, form.now()).budget)) return;
    if (now) page.change({ type: "set", slot: slotNow(), settings: { budget: next ?? null } });
    else form.send({ budget: next });
    // The build start keeps a budget per list it builds from (`budget-prefs.ts`) and leaves the setting alone.
    const setting = keepSavedDeck ? collectionModeRef.current : followBudget(next);
    if (!now || !analysis) return;
    reload(analysis, ownershipFor(setting), { kind: "budget" });
    void persist(analysis);
  }

  /**
   * Changes what the collection does to suggestions and reloads them with it. The budget moves with it
   * (`budgetForSetting`): owned only is $0 each, and leaving owned only behind lifts a $0 budget. `keepSavedDeck`, as
   * for `changeBudget`: the build start's budget belongs to the deck about to be built. Returns the budget it leaves.
   */
  function changeCollectionMode(mode: CollectionMode, { keepSavedDeck = false }: ForBuild = {}): DeckBudget | undefined {
    trackCollectionMode(mode);
    const now = keepSavedDeck ? null : draftNow();
    const before = shownWith(now, form.now()).budget;
    const next = budgetForSetting(mode, before, readBudgetPref("any"), ANY_DEFAULT_BUDGET);
    const budgetMoved = budgetKey(next) !== budgetKey(before);
    if (budgetMoved) {
      if (now) page.change({ type: "set", slot: slotNow(), settings: { budget: next ?? null } });
      else form.send({ budget: next });
    }
    if (!now || !analysis) return next;
    relist(analysis, ownershipFor(mode), { kind: "collection" });
    if (budgetMoved) void persist(analysis);
    return next;
  }

  /**
   * The player's choice for a Deck stats line the deck can't bring in line: ignore it (it leaves the score), allow
   * buying for it (suggestions for it may be cards they don't own), or null to take the choice back. Kept with the deck
   * and written to an open account deck. Opening or closing a line to buying changes what is suggested, so the lists
   * reload.
   */
  function setStatChoice(line: string, choice: StatChoice | null) {
    const now = draftNow();
    if (!now || (now.statChoices[line] ?? null) === choice) return;
    const next: Record<string, StatChoice> = { ...now.statChoices };
    if (choice === null) delete next[line];
    else next[line] = choice;
    const relists = buyLinesOf(now.statChoices).join() !== buyLinesOf(next).join();
    page.change({ type: "set", slot: slotNow(), settings: { statChoices: next }, listsStand: !relists });
    if (!analysis) return;
    if (relists) reload(analysis, ownership, { kind: "collection" });
    void persist(analysis);
  }

  /** Stops editing the account deck but keeps the decklist on screen: Clear is what empties the tool. */
  function closeSavedDeck() {
    page.change({ type: "closed", slot: slotNow() });
    writes.send({ type: "opened" });
  }

  /**
   * Names the deck: an open account deck is renamed there, and later auto-saves carry the new name; a deck not saved
   * yet keeps the name in this browser until it is. Resolves to an error message, or null when it worked.
   */
  async function renameDeck(name: string): Promise<string | null> {
    const open = openNow();
    if (!open) {
      const { isPrivate } = saveChoice();
      page.change({ type: "named", slot: slotNow(), name, isPrivate });
      return null;
    }
    const { deckId, code } = open;
    const r = await getApis().actions.renameDeck({ deckId, name });
    if (!r.ok) return r.error.message;
    if (openNow()?.deckId === deckId) page.change({ type: "opened", slot: slotNow(), deckId, code, name });
    return null;
  }

  /**
   * The name the player gave a deck not saved yet, null while it goes by its commanders, and whether they chose Private
   * (`saveChoiceOf`). `at`: the built deck's own page asks for the build's.
   */
  function saveChoice(at = slotNow()) {
    return saveChoiceOf({ ...currentDrafts(), [at]: page.now()[at] }, at);
  }

  /**
   * Writes the round's deck to the open account deck while the round goes on (Buy in Deck stats, owner 2026-11-18).
   * The open deck's status shows the write, as for any auto-save.
   */
  function saveRoundDeck(deck: DeckInput, placement: DeckPlacement) {
    if (!analysis || !openNow()) return;
    roundSaved.current = { deck, placement };
    void persist(analysis, true);
  }

  /**
   * The round's Save changes: writes its deck to the open account deck before the tool takes it as its own, so a failed
   * write leaves the round as it was. Resolves to why it failed, or null once it is stored.
   */
  async function saveRoundChanges(deck: DeckInput, placement: DeckPlacement): Promise<string | null> {
    if (!analysis || !openNow()) return null;
    const before = roundSaved.current;
    // As for Buy: an auto-save on this deck, one that starts while this is on its way included, writes the saved deck and
    // not the one the round started from.
    const saving = { deck, placement };
    roundSaved.current = saving;
    const failure = await persist(analysis);
    if (failure !== null && roundSaved.current === saving) roundSaved.current = before;
    return failure;
  }

  /** The deck a fresh save created is open from here on, so later edits update it instead of making another one. */
  function trackSavedDeck(
    { deckId, code, name }: Pick<SavedDeckContents, "deckId" | "code" | "name">,
    deck: DeckInput,
    placement: DeckPlacement,
  ) {
    page.change({ type: "opened", slot: slotNow(), deckId, code, name });
    // The save that made it carried the budget and the switch, so the account deck has them.
    const { competitive, budget } = shownWith(draftNow(), form.now());
    stored.current = { budget: budgetKey(budget), competitive };
    // The analysis is still of the deck the round started from: later auto-saves write the deck just saved instead.
    roundSaved.current = { deck, placement };
    writes.send({ type: "opened", saved: deckKey(deck) });
  }

  /** Keeps the round's choices with the deck, so a reload or a saved deck opened again can pick the round up. */
  const keepRound = useCallback(
    ({ state, bracket }: Pick<StoredRound, "state" | "bracket">) =>
      void page.change({ type: "round", slot: page.on() ?? "pasted", state, bracket }),
    [page],
  );

  return {
    text,
    setText,
    loadSample: () => setText(sampleDecklist),
    submit,
    submitFeatured,
    /** The page's drafts, for the build that is made on it (`useDeckBuild`). */
    drafts: page,
    takeBuild,
    leaveBuild,
    /** The build whose round this is; null for a pasted deck. */
    build: slot === "built" ? (draft?.build ?? null) : null,
    openSavedDeck,
    openDeck,
    closeSavedDeck,
    trackSavedDeck,
    saveRoundDeck,
    saveRoundChanges,
    /** The deck the player brought, when `deck` differs from it: what a save of `deck` keeps as its original. */
    originalOf: (deck: DeckInput) => changedOriginal(heldDeck(reading.now())?.origin ?? null, deck),
    /** What the tool knows of who placed the deck's cards before this round (T135), for a save in an event handler. */
    carriedPlacement: () => draftNow()?.placement ?? NO_PLACEMENT,
    /** The name the player gave a deck not saved yet; null while it goes by its commanders. */
    deckName: draft?.name ?? null,
    renameDeck,
    /** That name and Private, read in the handler that saves or opens the sheet. */
    saveChoice,
    /** Keeps the Save sheet's name and visibility with the deck, as the player is sent to sign in. */
    keepSaveChoice: (at: DraftSlot, name: string, isPublic: boolean) =>
      void page.change({ type: "named", slot: at, name, isPrivate: !isPublic }),
    /** The slot of the round's deck, as of this handler. */
    slotNow,
    /** The id a new deck with these cards is saved under (`draftIdFor`): the deck on this page is the one being saved. */
    draftIdFor(at: DraftSlot, deck: DeckInput) {
      page.claim(at);
      return draftIdFor(at, deck);
    },
    keepRound,
    restoreLastDeck,
    /** The last visit's deck put back in the box, until it is analyzed or cleared. */
    restoredDeck: isRestored ? draft : null,
    /** The round kept with the deck, which a new reading of it goes on with. */
    keptRound: draft?.round ?? null,
    /** True while the box holds the last visit's deck, untouched, and it has not been analyzed yet. */
    showsRestoredDeck: isRestored && draft?.text === text,
    refreshRecommendations,
    commitText,
    pickCommanders,
    fixLines,
    clearDeck,
    cancelRead,
    /** Says why the deck just read can't be used as the player asked, where a list that couldn't be read says so. */
    blockRead: (message: string) => reading.send({ type: "failed", message }),
    /** The list last asked for, for what follows its reading and has to wait: ask `stillFor` after. Null once it was given up. */
    asked: () => reading.asked(),
    /** The cards on screen, the same way. */
    askedAboutDeck: () => askedAbout(page.now(), slotNow(), "deck"),
    stillFor: (asked: Asked | null) => asked !== null && reading.stillFor(asked),
    /** Whether a list is being read, as of this handler. */
    isReading: () => reading.now().status === "reading",
    /** Where reading the box stands; what it holds is spelled out below. */
    reading: reading.state,
    importedFrom: held?.importedFrom ?? null,
    lines,
    /** The printings the analysed lines name (v51), by card. */
    listed,
    /** The listed printings of a deck's cards as of the latest parse, for a save (v51). */
    printingsFor: printingsOf,
    unresolvedLines: lines.filter((l) => l.resolution.status !== "resolved"),
    /** True when the box was edited after `unresolvedLines` were read from it. */
    linesOutdated: isStale(reading.state, text),
    /** The pasted lines this deck is read without, as they were typed. */
    skippedLines: skipped,
    analysis,
    /** Changes with each deck that is read, not with settings; null without one. */
    round: held?.version ?? null,
    /** True when the decklist box no longer holds the text the analysis on screen was read from. */
    stale: analysis !== null && isStale(reading.state, text),
    context,
    /** The player's own bracket choice; null while the bracket is estimated. */
    bracketOverride: draft?.bracket ?? null,
    changeBracket,
    /** The player's choices for Deck stats lines (ignore, or allow buying), by line key. */
    statChoices: draft?.statChoices ?? NO_CHOICES,
    setStatChoice,
    /** The start form's Bracket: what a pasted deck aims for (T091). */
    startBracket: shown.bracket,
    /** The build start's Bracket. */
    setStartBracket: (bracket: Bracket) => void form.send({ bracket }),
    /** The player's budget; undefined without one (T091). */
    budget: shown.budget,
    changeBudget,
    /** The Tournament (cEDH) switch (v49), read only at bracket 5. */
    competitive: shown.competitive,
    changeCompetitive,
    /** null when there's no collection to apply. */
    collectionMode: hasCollection ? collectionMode : null,
    /** The collection as an owned-only search takes it; null without one. */
    ownedOnly: ownershipFor("only")?.ownership ?? null,
    /** The collection as a build takes it: null without one, or with "Use my collection" off. */
    buildOwnership: collectionMode === "off" ? null : (ownershipFor("only")?.ownership ?? null),
    changeCollectionMode,
    cut,
  };
}

export type DeckTool = ReturnType<typeof useDeckTool>;
