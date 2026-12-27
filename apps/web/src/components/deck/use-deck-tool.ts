"use client";

import { useEffect, useMemo, useRef, useState } from "react";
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
  NO_PLACEMENT,
  appListed as appListedPlacement,
  deckDiff,
  deckKey,
  deckPrintings,
  deckSize,
  heldDeck,
  isStale,
  listedPrintings,
  openDeckReducer,
  phasesFor,
  placementIn,
  refreshTakes,
  type DeckPlacement,
  type OpenDeck,
  type OpenDeckAction,
} from "@mtg/core/journey";
import { budgetForSetting, requestBudget, settingForBudget } from "@mtg/core/scoring";
import { mockDecklistText } from "@mtg/core/mocks";
import type { CollectionSource } from "@/components/collection/use-collection-source";
import { getApis } from "@/lib/api/client";
import { ANY_DEFAULT_BUDGET, readBudgetPref } from "@/lib/budget-prefs";
import { requestStore, useRequestStore } from "@/lib/shown-prices";
import { loadStorePrices } from "@/lib/store-prices";
import { ownershipKey as ownershipInputKey, sessionOwnership } from "@/lib/collection-ownership";
import { displayName } from "@/lib/cards";
import { DEFAULT_START_BRACKET } from "@/lib/constants";
import { discardRememberedDeck } from "@/lib/built-deck";
import { loadSavedDeck, saveDeck, updateSavedDeck, type SavedDeck } from "@/lib/saved-deck";
import { SAMPLE_DECKLIST } from "@/lib/sample-deck";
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

/** The deck's commanders as the remembered deck names them, or null before they are known. */
function commanderNameOf(analysis: DeckAnalysis | null): string | null {
  const commanders = analysis?.commanderKey.commanders ?? [];
  return commanders.length > 0 ? commanders.map(displayName).join(" and ") : null;
}

/**
 * How a submit goes. `keepOrigin` marks a result the tool produced (a journey commit), so a save still keeps the deck
 * the player brought as its original. `recs: false` asks for no cuts, for a list that goes on to a build rather than a
 * round. `persist: false` skips writing back to the open deck, for the read that opened it and for a round already
 * written (`saveRoundChanges`).
 */
export interface SubmitOptions {
  keepOrigin?: boolean;
  recs?: boolean;
  persist?: boolean;
  /** Who placed the deck's cards (T135): a build's picks taken into the tool, or a round's result. */
  placement?: DeckPlacement;
  /** Every card of the deck is the app's (T135): a featured deck, which the player picked whole, as a copied deck. */
  appListed?: boolean;
  /** The round picks up the choices kept in this browser for this deck, as replaying the remembered deck does. */
  resume?: boolean;
  /** The pasted lines skipped on the way to this text, which no longer has them; named once the deck is read. */
  skipped?: readonly string[];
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
  bracketOverride: Bracket | null,
  collection: CollectionUse | null,
  choices: StatChoices,
  deckBudget: DeckBudget | undefined,
  competitive: boolean,
  store: PricedStore | undefined,
): RecContext {
  const bracket = bracketOverride ?? analysis.estimatedBracket;
  const buyFor = buyLinesOf(choices);
  // The whole spend: the journey takes off what the round has spent when it asks (`withSpent`).
  const budget = requestBudget(deckBudget);
  return {
    deck: analysis.deck,
    bracket,
    bracketSource: bracketOverride === null ? "inferred" : "user",
    // Sent only where it is read: tournament play at bracket 5.
    ...(isTournament(bracket, competitive) ? { competitive: true } : {}),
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

/**
 * State for the deck tool. Requests fire from event handlers (not effects), except when the collection arrives after
 * the deck was analyzed; request counters drop responses that arrive after a newer request started.
 *
 * `onContextChange` hears about every change to the settings suggestions are made with while the deck stays the same
 * (bracket, collection, new play-rate data), so lists built on top of the tool (the journey's) can reload. It resolves
 * once they have.
 *
 * `useCollection` starts with the collection applied even where the player last turned it off (a Discover result's
 * Build link). It is this visit's setting only: nothing is remembered until they change it themselves.
 * `initialBracket` and `initialCompetitive` are what the address asks the start form to open at.
 */
export function useDeckTool(
  source: CollectionSource,
  {
    onContextChange,
    useCollection = false,
    initialBracket = null,
    initialCompetitive = false,
  }: {
    onContextChange?: (context: RecContext, change: ContextChange) => Promise<void>;
    useCollection?: boolean;
    initialBracket?: Bracket | null;
    initialCompetitive?: boolean;
  } = {},
) {
  const [text, setText] = useState("");
  /**
   * The deck the box was read as, or is being read as. The remembered deck put back in the box on this visit is one of
   * its states: Analyze replays that deck's choices only while the box still holds its exact text, as an edited deck is
   * a new deck.
   */
  const reading = useDeckReading<SavedDeck>();
  const held = heldDeck(reading.state);
  const analysis = held?.analysis ?? null;
  const lines = held?.lines ?? NO_LINES;
  const skipped = held?.skipped ?? NO_SKIPPED;
  const restored = reading.state.status === "restored" ? reading.state.remembered : null;
  /** The printings the analysed lines name (v51), whose art the tool shows. */
  const listed = useMemo(() => listedPrintings(lines), [lines]);
  /** The same as of the latest read, which a save in this very handler sends. */
  const printingsOf = (deck: DeckInput) => deckPrintings(deck, listedPrintings(heldDeck(reading.now())?.lines ?? NO_LINES));
  const [bracketOverride, setBracketOverride] = useState<Bracket | null>(null);
  const [cut, setCut] = useState<Async<CutResult>>({ status: "idle" });
  const [openDeck, setOpenDeck] = useState<OpenDeck | null>(null);
  /**
   * A name the player gave a deck that isn't saved to an account yet, kept with the remembered deck and offered when
   * it is saved; null keeps the commanders' names. An open account deck goes by its own name instead.
   */
  const [deckName, setDeckName] = useState<string | null>(null);
  /** The player chose Private for this unsaved deck (`SavedDeck.isPublic`). A ref: only handlers read it. */
  const privateRef = useRef(false);
  /**
   * The player's choices for Deck stats lines the deck can't bring in line (ignore it, or allow buying for it): kept
   * with the remembered deck in this browser, and written to an open account deck. A ref beside the state, like the
   * open deck: submit() and the writes read it in the handler that may have just set it.
   */
  const [statChoices, setStatChoices] = useState<StatChoices>(NO_CHOICES);
  const statChoicesRef = useRef<StatChoices>(NO_CHOICES);
  function trackStatChoices(next: StatChoices) {
    statChoicesRef.current = next;
    setStatChoices(next);
  }
  /**
   * The start form's Bracket (T091): the bracket a pasted deck aims for, 3 until the player picks another, in place of
   * the estimated one.
   */
  const [startBracket, setStartBracket] = useState<Bracket>(initialBracket ?? DEFAULT_START_BRACKET);
  /**
   * The player's budget (T091), from the start form or the Deck stats sheet: kept with the remembered deck and, for its
   * owner, with an account deck. A ref beside the state, like the choices.
   */
  const [budget, setBudget] = useState<DeckBudget | undefined>(undefined);
  const budgetRef = useRef<DeckBudget | undefined>(undefined);
  /** The budget the open account deck has stored, so an auto-save sends one only when it changed. */
  const storedBudget = useRef<string | null>(null);
  function trackBudget(next: DeckBudget | undefined) {
    budgetRef.current = next;
    setBudget(next);
  }
  /**
   * The Tournament (cEDH) switch (v49): at bracket 5, suggestions follow tournament decks. Off by default; kept like the
   * start form's Bracket, with the remembered deck and with an account deck. A ref beside the state, like the budget.
   */
  const [competitive, setCompetitive] = useState(initialCompetitive);
  const competitiveRef = useRef(initialCompetitive);
  /** The switch the open account deck has stored, so an auto-save sends it only when it changed. */
  const storedCompetitive = useRef(false);
  function trackCompetitive(next: boolean) {
    competitiveRef.current = next;
    setCompetitive(next);
  }
  /**
   * The same deck as analyzed, for saving beside the result. A ref, like the open deck: submit() persists in the same
   * handler that may have just set it.
   */
  const originDeckRef = useRef<DeckInput | null>(null);
  /*
   * The open deck is read inside submit(), which the caller may run before a setState from the same handler has been
   * applied, so the ref is what the writes go by and the state is what the screen shows.
   */
  const openDeckRef = useRef<OpenDeck | null>(null);
  /**
   * The round's deck, once Buy in Deck stats wrote it to the open deck before the round was committed: later auto-saves
   * in the same analysis write it too, rather than the deck the round started from. A new analysis clears it.
   */
  const roundDeckRef = useRef<DeckInput | null>(null);
  /**
   * What the tool knows of who placed the deck's cards (T135), which every save sends: a build's picks or a round's
   * result as given, the remembered deck's on a replay, and nothing for any other new
   * deck (a paste, an opened account deck, whose stored marks the server keeps). A ref: submit() persists with it.
   */
  const placementRef = useRef<DeckPlacement>(NO_PLACEMENT);
  /** The placement of `roundDeckRef`'s deck, as the round worked it out. Cleared with it. */
  const roundPlacementRef = useRef<DeckPlacement | null>(null);
  /** Numbers the writes to the open deck, so an older one's answer is told from the newest's (`OpenDeck`). */
  const saveRequest = useRef(0);
  /** Counts the times the lists were asked for: by a new deck, a changed setting or new play rates. */
  const recsRequest = useRef(0);
  /** The collection setting the analysis's suggestions were made with; null before there is an analysis. */
  const suggestedWith = useRef<string | null>(null);
  /** The store they were priced at (`contextFor` notes it): prices decide what a budget let in. */
  const suggestedStore = useRef<PricedStore | undefined>(undefined);
  const store = useRequestStore();
  const contextChange = useRef(onContextChange);
  useEffect(() => {
    contextChange.current = onContextChange;
  });

  const [collectionMode, setCollectionMode] = useState<CollectionMode>(() => {
    const stored = readCollectionMode();
    return useCollection && stored === "off" ? "first" : stored;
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
  const ownershipFor = (mode: CollectionMode): CollectionUse | null => {
    if (mode === "off") return null;
    if (browserOwnership) return { ownership: browserOwnership, mode };
    if (source.kind !== "account") return null;
    return { ownership: { kind: "account", ...(openDeck ? { deckId: openDeck.deckId } : {}) }, mode };
  };
  const ownership = ownershipFor(collectionMode);
  const ownershipKey = collectionKey(ownership);

  /** The settings suggestions are made with, with the choices as of this handler (see `statChoicesRef`). */
  const contextFor = (deck: DeckAnalysis, bracket: Bracket | null, collection: CollectionUse | null): RecContext => {
    const next = buildContext(deck, bracket, collection, statChoicesRef.current, budgetRef.current, competitiveRef.current, requestStore());
    suggestedStore.current = next.store;
    return next;
  };
  // A deck still waiting for its commander to be picked has nothing to suggest for yet (T138).
  const context =
    analysis && !needsCommanderPick(analysis.issues)
      ? buildContext(analysis, bracketOverride, ownership, statChoices, budget, competitive, store)
      : null;

  /** Loads the cut list for a deck with a Cut step; for any other, records the settings and leaves the cut state idle. */
  async function loadCuts(ctx: RecContext, collection: CollectionUse | null) {
    const id = ++recsRequest.current;
    suggestedWith.current = collectionKey(collection);
    if (!hasCutStep(ctx.deck)) {
      setCut({ status: "idle" });
      return;
    }
    setCut({ status: "loading" });
    const r = await getApis().recs.cut({ context: ctx });
    if (id === recsRequest.current) setCut(toAsync(r));
  }

  /**
   * The same deck under new settings: reloads the cuts (unless they're idle: none were asked for, or the deck has no
   * Cut step) and tells whatever builds on the tool.
   */
  function reloadFor(ctx: RecContext, collection: CollectionUse | null, change: ContextChange) {
    if (cut.status === "idle") {
      // Counted here too: a deck lookup waiting on its analysis must not bring back lists made without this change.
      recsRequest.current++;
      suggestedWith.current = collectionKey(collection);
    } else void loadCuts(ctx, collection);
    void contextChange.current?.(ctx, change);
  }

  /*
   * The collection is read after the page mounts, so a deck analyzed first had its suggestions made without it. When
   * the collection (or its setting) differs from the one they were made with, they are made again. The handlers that
   * change the setting reload on their own and record it first, so this only acts on changes from outside. It also
   * runs on each new analysis, since a collection that arrived while the decklist was being read was not in the
   * request that read it.
   */
  useEffect(() => {
    if (!analysis || needsCommanderPick(analysis.issues) || suggestedWith.current === null || suggestedWith.current === ownershipKey)
      return;
    reloadFor(contextFor(analysis, bracketOverride, ownership), ownership, { kind: "collection" });
    // Keyed on the collection and the analysis: the bracket has a handler of its own that reloads.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ownershipKey, analysis]);

  /*
   * A store picked while suggestions are on screen. Under a budget they are asked for again, as for a new Max to spend;
   * without one the store changes only what prices read, which the screen does by itself.
   */
  useEffect(() => {
    if (!analysis || needsCommanderPick(analysis.issues) || suggestedWith.current === null || suggestedStore.current === store) return;
    if (!budgetRef.current) {
      suggestedStore.current = store;
      return;
    }
    let live = true;
    const ids = [...analysis.deck.commanders, ...analysis.deck.cards.map((c) => c.cardId)];
    // The round's spend is read from the new store's prices, so they are in first; the timeout lets the screen take
    // them up before anything is asked.
    void (store ? loadStorePrices(ids) : Promise.resolve()).then(() =>
      window.setTimeout(() => {
        if (live) reloadFor(contextFor(analysis, bracketOverride, ownership), ownership, { kind: "store" });
      }, 0),
    );
    return () => {
      live = false;
    };
    // Keyed on the store alone: every other setting has a handler of its own that reloads.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store]);

  function trackOpenDeck(next: OpenDeck | null) {
    openDeckRef.current = next;
    setOpenDeck(next);
  }
  const updateOpenDeck = (action: OpenDeckAction) => trackOpenDeck(openDeckReducer(openDeckRef.current, action));

  /**
   * Writes the deck back to the account deck it was opened from.
   *
   * Only the cards and the bracket go: visibility is the deck page's to set, and save_deck deliberately leaves it
   * alone, so auto-saving can never republish a deck its owner has hidden. A stale write's answer is dropped by its
   * number, so the status is the last edit's rather than whichever request happens to land last. `bought`: Buy asked for
   * it. Resolves to why the write failed, or null.
   */
  async function persist(analysis: DeckAnalysis, bracket: Bracket | null, bought = false): Promise<string | null> {
    const deck = openDeckRef.current;
    if (!deck) return null;
    const write = ++saveRequest.current;
    updateOpenDeck({ type: "writing", write, bought });
    const cards = roundDeckRef.current ?? analysis.deck;
    const original = changedOriginal(originDeckRef.current, cards);
    // The budget goes only when it changed: an empty one clears the stored one.
    const changedBudget = storedBudget.current !== budgetKey(budgetRef.current) ? (budgetRef.current ?? {}) : undefined;
    // Counted as stored once sent, so a later save compares against it; a failed write puts the old value back.
    const storedBefore = storedBudget.current;
    if (changedBudget) storedBudget.current = budgetKey(changedBudget);
    // The switch the same way: sent only when it changed, so a save to a schema without it still lands.
    const changedCompetitive = storedCompetitive.current !== competitiveRef.current ? competitiveRef.current : undefined;
    if (changedCompetitive !== undefined) storedCompetitive.current = changedCompetitive;
    const r = await getApis().actions.saveDeck({
      deckId: deck.deckId,
      name: deck.name,
      deck: cards,
      isPublic: true,
      ...(bracket === null ? {} : { bracket }),
      ...(original ? { original } : {}),
      statChoices: statChoicesRef.current,
      ...(changedBudget ? { budget: changedBudget } : {}),
      ...(changedCompetitive === undefined ? {} : { competitive: changedCompetitive }),
      printings: printingsOf(cards),
      ...placementIn(roundPlacementRef.current ?? placementRef.current, cards),
    });
    if (!r.ok && changedBudget && storedBudget.current === budgetKey(changedBudget)) storedBudget.current = storedBefore;
    if (!r.ok && changedCompetitive !== undefined && storedCompetitive.current === changedCompetitive)
      storedCompetitive.current = !changedCompetitive;
    updateOpenDeck(r.ok ? { type: "written", write, saved: deckKey(cards) } : { type: "refused", write, message: r.error.message });
    return r.ok ? null : r.error.message;
  }

  /**
   * Opens one of the signed-in player's saved decks and analyzes it, so editing carries on where they left off, the
   * round kept in this browser included.
   * Every later change is written back to the same deck; the read that opens it is not, since nothing has changed.
   */
  async function openSavedDeck(code: string): Promise<Result<SubmitOutcome>> {
    const stillAsked = reading.stillAsked();
    const r = await getApis().actions.openSavedDeck({ code });
    // The player brought another list, or cleared the box, while the deck was on its way.
    if (!stillAsked()) return { ok: true, data: SUPERSEDED };
    if (!r.ok) return r;
    const { deckId, name, bracket, competitive: savedCompetitive = false, text: deckText, statChoices: choices, budget: saved } = r.data;
    trackOpenDeck({ deckId, code: r.data.code, name, status: "saved" });
    // The owner's budget comes back with the deck; a deck saved without one opens with none.
    storedBudget.current = budgetKey(saved);
    trackBudget(saved);
    followBudget(saved);
    // A deck saved before the switch existed reads as off.
    storedCompetitive.current = savedCompetitive;
    trackCompetitive(savedCompetitive);
    if (bracket) setStartBracket(bracket);
    setText(deckText);
    const outcome = await submit(
      { text: deckText, bracketOverride: bracket ?? null, importedFrom: null, statChoices: choices },
      { persist: false, resume: true },
    );
    if (outcome.status === "read" && outcome.analysis) updateOpenDeck({ type: "read", saved: deckKey(outcome.analysis.deck) });
    return { ok: true, data: outcome };
  }

  /**
   * Who placed the cards of a deck analyzed from the box (T135). An edit of the deck the tool holds, or of the
   * remembered one, keeps its marks while the commanders stay the same: an edited build is still the build. A deck with
   * other commanders is a new deck. A different paste for the same commanders keeps the marks of the cards the two
   * share, which errs toward a card not counting. `analysis` and `restored`: what the box held before the read.
   */
  function boxPlacement(commanderName: string | null): DeckPlacement {
    if (commanderName === null) return NO_PLACEMENT;
    if (analysis) return commanderNameOf(analysis) === commanderName ? placementRef.current : NO_PLACEMENT;
    if (restored) return restored.commanderName === commanderName ? (restored.placement ?? NO_PLACEMENT) : NO_PLACEMENT;
    return NO_PLACEMENT;
  }

  /** Whether a deck analyzed from the box stays private, by the rule its placement follows (`boxPlacement`). */
  function boxPrivate(commanderName: string | null): boolean {
    // No commander read yet (unmatched lines): keep what was said until the deck is known.
    if (commanderName === null) return privateRef.current || restored?.isPublic === false;
    if (analysis) return commanderNameOf(analysis) === commanderName && privateRef.current;
    return restored?.commanderName === commanderName && restored.isPublic === false;
  }

  /**
   * Parses (or imports) the decklist and loads recommendations, then remembers the deck in this browser. `restore`
   * replays a given deck with its bracket and Game Changer choices; without it, the remembered deck put back in the
   * box is replayed the same way while its text is unchanged. See SubmitOptions for the rest. A read that is no longer
   * wanted when it answers (Clear, Cancel, a newer read) changes nothing and saves nothing.
   */
  async function submit(
    restore?: SavedDeck,
    {
      keepOrigin = false,
      recs = true,
      persist: writeBack = true,
      placement,
      appListed = false,
      resume = false,
      skipped: skippedNow = [],
    }: SubmitOptions = {},
  ): Promise<SubmitOutcome> {
    // Analyzing the remembered deck untouched keeps the choices it was saved with.
    const replay = restore ?? (restored !== null && restored.text === text ? restored : undefined);
    const resuming = restore === undefined && replay !== undefined;
    const switchBefore = competitiveRef.current;
    const awaited = await reading.read(replay?.text ?? text);
    if (!awaited) return SUPERSEDED;
    const { request, result: r } = awaited;
    // Picking the remembered deck back up: the collection setting follows its budget, as opening a saved deck does.
    if (resuming) followBudget(budgetRef.current);
    // Unless the player turned the switch while the list was read: theirs is the newer choice.
    if (replay?.competitive !== undefined && competitiveRef.current === switchBefore) trackCompetitive(replay.competitive);
    if (!r.ok) {
      reading.send({ type: "failed", request, message: r.error.message });
      return FAILED;
    }
    const source = r.data.importedFrom ?? replay?.importedFrom ?? null;
    const finalText = r.data.text;
    // A deck from the box aims for the start form's Bracket; a deck the tool replays keeps the one it had.
    const bracket = replay !== undefined ? replay.bracketOverride : startBracket;

    recsRequest.current++;
    reading.send({
      type: "landed",
      request,
      deck: {
        text: finalText,
        lines: r.data.lines,
        analysis: r.data.analysis,
        importedFrom: source,
        skipped: [...skippedNow, ...r.data.leftOut],
        resumed: resuming || resume,
      },
    });
    setText(finalText);
    if (!keepOrigin) {
      originDeckRef.current = r.data.analysis?.deck ?? null;
    }
    roundDeckRef.current = null;
    roundPlacementRef.current = null;
    const commanderName = commanderNameOf(r.data.analysis);
    const parsedDeck = r.data.analysis?.deck ?? null;
    const carried = appListed
      ? appListedPlacement(parsedDeck)
      : (placement ??
        (keepOrigin ? placementRef.current : replay !== undefined ? (replay.placement ?? NO_PLACEMENT) : boxPlacement(commanderName)));
    // Cut to the deck as read, so a card that left takes its mark with it and comes back as a new card.
    placementRef.current = parsedDeck ? placementIn(carried, parsedDeck) : carried;
    setBracketOverride(bracket);
    // The same deck carries its name and its stat choices through a journey's result and a replay of the remembered
    // deck; a new paste is a new deck.
    const name = keepOrigin ? deckName : (replay?.deckName ?? null);
    setDeckName(name);
    privateRef.current = keepOrigin ? privateRef.current : replay !== undefined ? replay.isPublic === false : boxPrivate(commanderName);
    // A list analyzed over an open account deck is still that deck: its choices stay with it.
    const sameDeck = keepOrigin || (replay === undefined && openDeckRef.current !== null);
    const choices = sameDeck ? statChoicesRef.current : (replay?.statChoices ?? NO_CHOICES);
    trackStatChoices(choices);
    const kept = budgetRef.current;
    saveDeck({
      text: finalText,
      bracketOverride: bracket,
      importedFrom: source,
      commanderName,
      deckName: name,
      ...(privateRef.current ? { isPublic: false } : {}),
      statChoices: choices,
      ...(kept ? { budget: kept } : {}),
      competitive: competitiveRef.current,
      placement: placementRef.current,
      // A list analyzed over an open account deck is written to it, so the remembered deck is that one.
      ...(openDeckRef.current ? { accountCode: openDeckRef.current.code } : {}),
      // What Home shows an unsaved deck with; a list with no commander read yet has nothing to show.
      ...(r.data.analysis && r.data.analysis.commanderKey.commanders.length > 0
        ? { deck: r.data.analysis.deck, commanders: r.data.analysis.commanderKey.commanders }
        : {}),
    });
    if (r.data.analysis) {
      // As of this handler: opening a saved deck may have just moved the setting to its budget (`followBudget`).
      const collection = ownershipFor(collectionModeRef.current);
      if (recs && !needsCommanderPick(r.data.analysis.issues)) void loadCuts(contextFor(r.data.analysis, bracket, collection), collection);
      else {
        suggestedWith.current = collectionKey(collection);
        setCut({ status: "idle" });
      }
      // Every path that changes the deck goes through here, so this is the one place auto-save has to hang off.
      if (writeBack && openDeckRef.current) void persist(r.data.analysis, bracket);
    } else {
      suggestedWith.current = null;
      setCut({ status: "idle" });
    }
    return { status: "read", analysis: r.data.analysis, lines: r.data.lines, bracket };
  }

  /**
   * Puts the deck from the last visit back in the decklist box without analyzing it: opening the tool must not run an
   * old deck on its own. `unsavedOnly` (a fresh visit to the paste screen) passes over a deck saved to the account,
   * which waits in My decks. Returns null when there was none to restore, or the player has brought a deck since.
   */
  function restoreLastDeck({ unsavedOnly = false }: { unsavedOnly?: boolean } = {}): SavedDeck | null {
    const saved = loadSavedDeck();
    if (!saved || (unsavedOnly && saved.accountCode !== undefined)) return null;
    if (reading.send({ type: "restored", remembered: saved }).status !== "restored") return null;
    setText(saved.text);
    if (saved.bracketOverride !== null) setStartBracket(saved.bracketOverride);
    if (saved.competitive !== undefined) trackCompetitive(saved.competitive);
    // The setting follows the budget once the player picks the deck back up (`submit`), not while it only sits in the box.
    trackBudget(saved.budget);
    return saved;
  }

  /**
   * Analyzes the current deck again and reloads cuts, then whatever builds on the tool, reporting each stage. Used
   * when a commander deck lookup has rebuilt the play-rate data. The deck is unchanged, so this is not a new round:
   * the journey keeps the player's choices. Each stage waits for both its work and the promise `onStage` returns, so
   * the caller can keep a stage on screen long enough to read. Resolves to the new analysis, or null when there's no
   * deck or it failed. What the analysis may still replace once it is in is `refreshTakes`'s.
   */
  async function refreshRecommendations(onStage: (stage: RefreshStage) => Promise<void>): Promise<DeckAnalysis | null> {
    if (!analysis) return null;
    const asked = () => ({ round: reading.now().round, lists: recsRequest.current });
    const before = asked();
    const { actions, recs } = getApis();
    const [analyzed] = await Promise.all([actions.analyzeDeck({ deck: analysis.deck }), onStage("rating")]);
    if (!analyzed.ok) return null;
    const takes = refreshTakes(before, asked());
    // A newer deck owns the panels now; the analysis still tells the caller what the lookup found.
    if (takes === "nothing") return analyzed.data;
    roundDeckRef.current = null;
    roundPlacementRef.current = null;
    reading.send({ type: "refreshed", round: before.round, analysis: analyzed.data });
    // The player changed a setting meanwhile, which asked for its own lists.
    if (takes === "analysis") return analyzed.data;
    const id = ++recsRequest.current;
    const ctx = contextFor(analyzed.data, bracketOverride, ownership);
    suggestedWith.current = ownershipKey;
    // A deck with no Cut step still shows the "cuts" stage; it only asks for no cut list.
    const cutsAsked = hasCutStep(ctx.deck);
    setCut(cutsAsked ? { status: "loading" } : { status: "idle" });
    const [cutResult] = await Promise.all([cutsAsked ? recs.cut({ context: ctx }) : null, onStage("cuts")]);
    if (id !== recsRequest.current) return analyzed.data;
    if (cutResult) setCut(toAsync(cutResult));
    await Promise.all([contextChange.current?.(ctx, { kind: "playRates" }), onStage("adds")]);
    return analyzed.data;
  }

  /**
   * Submits a list the tool wrote. The box takes it once it is read or couldn't be, and keeps what it holds when the read
   * is superseded.
   */
  async function submitWritten(written: SavedDeck, options: SubmitOptions): Promise<SubmitOutcome> {
    const outcome = await submit(written, options);
    if (outcome.status === "failed") setText(written.text);
    return outcome;
  }

  /**
   * Puts a decklist the tool produced (a round's result) in the box and analyzes it, keeping the player's settings.
   * `placement`: who placed the result's cards.
   */
  function commitText(
    nextText: string,
    { placement, persist }: { placement?: DeckPlacement; persist?: boolean } = {},
  ): Promise<SubmitOutcome> {
    return submitWritten(
      { text: nextText, bracketOverride, importedFrom: null },
      { keepOrigin: true, ...(placement ? { placement } : {}), ...(persist === undefined ? {} : { persist }) },
    );
  }

  /**
   * The commander picker's answer (T138): the analysed lines with `picked` leading the deck, written back to the box and
   * analysed as the player's deck.
   */
  function pickCommanders(picked: readonly CardId[]): Promise<SubmitOutcome> {
    const nextText = decklistOf(withCommanders(lines, picked));
    return submitWritten({ text: nextText, bracketOverride, importedFrom: held?.importedFrom ?? null }, { skipped });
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
    return submit(
      {
        text: applyLineFixes(lines, fixes),
        bracketOverride,
        importedFrom: held?.importedFrom ?? null,
        deckName,
        ...(privateRef.current ? { isPublic: false } : {}),
        statChoices: statChoicesRef.current,
        placement: placementRef.current,
      },
      { skipped: [...skipped, ...skippedLines(lines, fixes)] },
    );
  }

  /**
   * Forgets the deck here and in this browser's storage, and one still being read. `keepRemembered` empties the tool
   * alone, for leaving a built deck for the commander picker: what the browser remembers stays until another deck
   * replaces it.
   */
  function clearDeck({ keepRemembered = false }: { keepRemembered?: boolean } = {}) {
    if (!keepRemembered) discardRememberedDeck();
    reading.send({ type: "cleared" });
    setDeckName(null);
    privateRef.current = false;
    trackStatChoices(NO_CHOICES);
    originDeckRef.current = null;
    // Let go of the account deck rather than emptying it: Clear means "not working on this now", not "delete it".
    trackOpenDeck(null);
    recsRequest.current++;
    suggestedWith.current = null;
    setText("");
    roundDeckRef.current = null;
    roundPlacementRef.current = null;
    placementRef.current = NO_PLACEMENT;
    setBracketOverride(null);
    setCut({ status: "idle" });
  }

  function changeBracket(bracket: Bracket) {
    setBracketOverride(bracket);
    setStartBracket(bracket);
    updateSavedDeck({ bracketOverride: bracket });
    if (!analysis) return;
    reloadFor(contextFor(analysis, bracket, ownership), ownership, { kind: "bracket", previous: bracketOverride });
    // The bracket is stored on the deck, so it is a change to write back; the cards are unchanged.
    if (openDeckRef.current) void persist(analysis, bracket);
  }

  /**
   * The Tournament (cEDH) switch changed: kept with the remembered deck and the open account deck, and at bracket 5 the
   * lists on screen are asked for again with it. The build start passes `keepSavedDeck`, as for `changeBudget`.
   */
  function changeCompetitive(next: boolean, { keepSavedDeck = false }: { keepSavedDeck?: boolean } = {}) {
    if (next === competitiveRef.current) return;
    trackCompetitive(next);
    if (keepSavedDeck) return;
    updateSavedDeck({ competitive: next });
    if (!analysis) return;
    // Read only at bracket 5: below it the lists don't change, though the deck keeps the switch for a return to 5.
    if (isTournament(bracketOverride ?? analysis.estimatedBracket, true))
      reloadFor(contextFor(analysis, bracketOverride, ownership), ownership, { kind: "tournament" });
    if (openDeckRef.current) void persist(analysis, bracketOverride);
  }

  /**
   * The player's budget changed (the start form, the Deck stats sheet): kept with the remembered deck and the open
   * account deck, and the lists on screen are asked for again within it. The build start passes `keepSavedDeck`: its
   * budget belongs to the deck about to be built, not to the pasted deck the browser remembers.
   */
  function changeBudget(next: DeckBudget | undefined, { keepSavedDeck = false }: { keepSavedDeck?: boolean } = {}) {
    if (budgetKey(next) === budgetKey(budgetRef.current)) return;
    trackBudget(next);
    if (!keepSavedDeck) updateSavedDeck({ budget: next });
    // The build start keeps a budget per list it builds from (`budget-prefs.ts`) and leaves the setting alone.
    const setting = keepSavedDeck ? collectionModeRef.current : followBudget(next);
    if (!analysis) return;
    const collection = ownershipFor(setting);
    reloadFor(contextFor(analysis, bracketOverride, collection), collection, { kind: "budget" });
    if (openDeckRef.current) void persist(analysis, bracketOverride);
  }

  /**
   * Changes what the collection does to suggestions and reloads them with it. The budget moves with it
   * (`budgetForSetting`): owned only is $0 each, and leaving owned only behind lifts a $0 budget. `keepSavedDeck`, as
   * for `changeBudget`: the build start's budget belongs to the deck about to be built. Returns the budget it leaves.
   */
  function changeCollectionMode(mode: CollectionMode, { keepSavedDeck = false }: { keepSavedDeck?: boolean } = {}): DeckBudget | undefined {
    trackCollectionMode(mode);
    const before = budgetRef.current;
    const next = budgetForSetting(mode, before, readBudgetPref("any"), ANY_DEFAULT_BUDGET);
    const budgetMoved = budgetKey(next) !== budgetKey(before);
    if (budgetMoved) {
      trackBudget(next);
      if (!keepSavedDeck) updateSavedDeck({ budget: next });
    }
    const collection = ownershipFor(mode);
    if (!analysis) return next;
    reloadFor(contextFor(analysis, bracketOverride, collection), collection, { kind: "collection" });
    if (budgetMoved && openDeckRef.current) void persist(analysis, bracketOverride);
    return next;
  }

  /**
   * The player's choice for a Deck stats line the deck can't bring in line: ignore it (it leaves the score), allow
   * buying for it (suggestions for it may be cards they don't own), or null to take the choice back. Kept with the
   * remembered deck and written to an open account deck. Opening or closing a line to buying changes what is suggested,
   * so the lists reload.
   */
  function setStatChoice(line: string, choice: StatChoice | null) {
    const before = statChoicesRef.current;
    if ((before[line] ?? null) === choice) return;
    const next: Record<string, StatChoice> = { ...before };
    if (choice === null) delete next[line];
    else next[line] = choice;
    trackStatChoices(next);
    updateSavedDeck({ statChoices: next });
    if (!analysis) return;
    if (buyLinesOf(before).join() !== buyLinesOf(next).join()) {
      reloadFor(contextFor(analysis, bracketOverride, ownership), ownership, { kind: "collection" });
    }
    if (openDeckRef.current) void persist(analysis, bracketOverride);
  }

  /** Stops editing the account deck but keeps the decklist on screen: Clear is what empties the tool. */
  function closeSavedDeck() {
    trackOpenDeck(null);
  }

  /**
   * Names the deck: an open account deck is renamed there, and later auto-saves carry the new name; a deck not saved
   * yet keeps the name in this browser until it is. Resolves to an error message, or null when it worked.
   */
  async function renameDeck(name: string): Promise<string | null> {
    const open = openDeckRef.current;
    if (!open) {
      setDeckName(name);
      updateSavedDeck({ deckName: name });
      return null;
    }
    const r = await getApis().actions.renameDeck({ deckId: open.deckId, name });
    if (!r.ok) return r.error.message;
    if (openDeckRef.current?.deckId === open.deckId) updateOpenDeck({ type: "renamed", name });
    return null;
  }

  /**
   * Writes the round's deck to the open account deck while the round goes on (Buy in Deck stats, owner 2026-11-18).
   * The open deck's status shows the write, as for any auto-save.
   */
  function saveRoundDeck(deck: DeckInput, placement: DeckPlacement) {
    if (!analysis || !openDeckRef.current) return;
    roundDeckRef.current = deck;
    roundPlacementRef.current = placement;
    void persist(analysis, bracketOverride, true);
  }

  /**
   * The round's Save changes: writes its deck to the open account deck before the tool takes it as its own, so a failed
   * write leaves the round as it was. Resolves to why it failed, or null once it is stored.
   */
  async function saveRoundChanges(deck: DeckInput, placement: DeckPlacement): Promise<string | null> {
    if (!analysis || !openDeckRef.current) return null;
    const before = { deck: roundDeckRef.current, placement: roundPlacementRef.current };
    // As for Buy: an auto-save in this analysis, one that starts while this is on its way included, writes the saved
    // deck and not the one the round started from.
    roundDeckRef.current = deck;
    roundPlacementRef.current = placement;
    const failure = await persist(analysis, bracketOverride);
    if (failure !== null && roundDeckRef.current === deck) {
      roundDeckRef.current = before.deck;
      roundPlacementRef.current = before.placement;
    }
    return failure;
  }

  /** Remembers the deck a fresh save created, so later edits update it instead of making another one. */
  function trackSavedDeck(saved: Pick<SavedDeckContents, "deckId" | "code" | "name">, deck: DeckInput, placement: DeckPlacement) {
    // The save that made it carried the budget and the switch, so the account deck has them.
    storedBudget.current = budgetKey(budgetRef.current);
    storedCompetitive.current = competitiveRef.current;
    // The analysis is still of the deck the round started from: later auto-saves write the deck just saved instead.
    roundDeckRef.current = deck;
    roundPlacementRef.current = placement;
    trackOpenDeck({ ...saved, status: "saved", saved: deckKey(deck) });
    updateSavedDeck({ accountCode: saved.code });
  }

  return {
    text,
    setText,
    loadSample: () => setText(sampleDecklist),
    submit,
    openSavedDeck,
    openDeck,
    closeSavedDeck,
    trackSavedDeck,
    saveRoundDeck,
    saveRoundChanges,
    /** The deck the player brought, when `deck` differs from it: what a save of `deck` keeps as its original. */
    originalOf: (deck: DeckInput) => changedOriginal(originDeckRef.current, deck),
    /** What the tool knows of who placed the deck's cards before this round (T135), for a save in an event handler. */
    carriedPlacement: () => placementRef.current,
    /** The name the player gave a deck not saved yet; null while it goes by its commanders. */
    deckName,
    renameDeck,
    /** Whether the player chose Private for this unsaved deck; read in the handler that saves or opens the sheet. */
    keptPrivate: () => privateRef.current,
    /** Keeps the Save sheet's name and visibility with the remembered deck, as the player is sent to sign in. */
    keepSaveChoice(name: string, isPublic: boolean) {
      setDeckName(name);
      privateRef.current = !isPublic;
      updateSavedDeck({ deckName: name, isPublic });
    },
    restoreLastDeck,
    /** The remembered deck put back in the box on this visit, until it is analyzed or cleared. */
    restoredDeck: restored,
    /** True when the current round replays the remembered deck from the last visit: its journey picks up where it was. */
    resumed: held?.resumed === true,
    /** True while the box holds the remembered deck, untouched, and it has not been analyzed yet. */
    showsRestoredDeck: restored !== null && restored.text === text,
    refreshRecommendations,
    commitText,
    pickCommanders,
    fixLines,
    clearDeck,
    /** Back to the deck on screen: a list still being read is let go, and so is what waited on one (`stillAsked`). */
    cancelRead: () => reading.send({ type: "cancelled" }),
    /** Says why the deck just read can't be used as the player asked, where a list that couldn't be read says so. */
    blockRead: (message: string) => reading.send({ type: "blocked", message }),
    stillAsked: reading.stillAsked,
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
    /** Changes with each analysis (and Clear), not with settings. */
    round: reading.state.round,
    /** True when the decklist box no longer holds the text the analysis on screen was read from. */
    stale: analysis !== null && isStale(reading.state, text),
    context,
    /** The player's own bracket choice; null while the bracket is estimated. */
    bracketOverride,
    changeBracket,
    /** The player's choices for Deck stats lines (ignore, or allow buying), by line key. */
    statChoices,
    setStatChoice,
    /** The start form's Bracket: what a pasted deck aims for (T091). */
    startBracket,
    setStartBracket,
    /** The player's budget; undefined without one (T091). */
    budget,
    changeBudget,
    /** The Tournament (cEDH) switch (v49), read only at bracket 5. */
    competitive,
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
