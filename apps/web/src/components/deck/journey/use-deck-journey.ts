"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type {
  AddResult,
  AddSuggestion,
  CardId,
  CardSummary,
  ComboRef,
  ComboSuggestion,
  CutResult,
  CutSuggestion,
  DeckAnalysis,
  DeckInput,
  RecContext,
  ResolvedLine,
  Result,
  StatChoices,
  SwapPairsResult,
  SwapResult,
} from "@mtg/core/contract";
import {
  addBreaksBand,
  buildTally,
  copiesInDeck,
  countableCopies,
  cutsNeeded,
  deckBeforeSwaps,
  deckKey,
  deckEntriesFor,
  decklistFor,
  journeyReducer,
  listedPrintings,
  nextPhase,
  openSlots,
  phaseIndex,
  pushUndo,
  roundPhases,
  missingSpendUsd,
  roundSpendUsd,
  startJourney,
  swapStepCounts,
  swapStepList,
  upgradeSpendUsd,
  withSpent,
  targetsAtBracket,
  toTallyCard,
  workingDeck,
  type DeckTally,
  type JourneyAction,
  type JourneyPhase,
  type JourneyState,
  type StoredRound,
  type SwapStepList,
} from "@mtg/core/journey";
import type { DeckExportEntry } from "@mtg/core/parse";
import { byStaple, isFrontLand, ownedOnly, type DeckEntry } from "@mtg/core/scoring";
import { getApis } from "@/lib/api/client";
import { loadJourney } from "@/lib/saved-deck";
import { recordDecision, recordDecisions, recordShown, type RecBatch, type RecDecision } from "@/lib/rec-events";
import { usePricedCards } from "@/lib/shown-prices";
import type { Async } from "../use-deck-tool";
import type { Candidates } from "../use-swipe-rater";
import { basicsToFill } from "./fill-basics";

interface Round {
  id: number;
  analysis: DeckAnalysis;
  state: JourneyState;
  /** The states before each choice this round, newest last: what Undo steps back to. */
  past: JourneyState[];
}

/** What Add's role pills narrowed it to (T045). */
export type AddFilter = { kind: "role"; roleId: string; label: string };

/** Whether a card fits the filter: one of its tracked roles. */
export const matchesAddFilter = (filter: AddFilter, card: CardSummary) => (card.roles ?? []).includes(filter.roleId);

const sameFilter = (a: AddFilter | null, b: AddFilter | null) => a === b || (a !== null && b !== null && a.roleId === b.roleId);

/** The Add suggestions a filter leaves on show, in the order they were dealt. */
const filtered = (suggestions: AddSuggestion[], filter: AddFilter | null) =>
  filter ? suggestions.filter((s) => matchesAddFilter(filter, s.card)) : suggestions;

/** No cards: the over-bracket adds before any add, kept as one value so their readers see a stable reference. */
const NO_ADDS: ReadonlyMap<CardId, readonly ComboRef[]> = new Map();

const NO_PIECES: ReadonlyMap<CardId, string> = new Map();

/** A combo the round completed: every piece, and the result it gives (what cutting a piece breaks). */
export interface CompletedCombo {
  pieces: readonly CardId[];
  result: string;
}

/**
 * Every card of every complete combo in the deck as `s` leaves it, with the result cutting it would break: the deck's
 * combos when the round started and the ones it completed since, while every piece is still there (the commander
 * counts as a piece). Cut warns on these and leaves them out of its trims; Swap never deals them.
 */
function protectedPiecesOf(s: JourneyState, combos: readonly CompletedCombo[]): ReadonlyMap<CardId, string> {
  const commanders = new Set<CardId>(s.base.commanders);
  const held = (id: CardId) => commanders.has(id) || copiesInDeck(s, id) > 0;
  const pieces = new Map<CardId, string>();
  for (const combo of combos) {
    if (!combo.pieces.every(held)) continue;
    for (const id of combo.pieces) if (!commanders.has(id) && !pieces.has(id)) pieces.set(id, combo.result);
  }
  return pieces;
}

/**
 * A list asked for this round, with the key of the deck it was made for: shown again rather than asked for again while
 * that deck is unchanged. A null key means the settings changed since, so the list is asked for again on the way in.
 */
interface ListFor<T> {
  round: number;
  key: string | null;
  value: Async<T>;
}

/**
 * The Swap step's pairs, one request for them all, with the replacements the sitting has read from them: kept for as long
 * as the list is, since a sitting closes when the player leaves the phase. `key` is the deck before swaps (null once the
 * settings changed): a new one starts the list over. `askKey` is the deck and money the latest request was for, so a
 * swap asks again and an answer for an older deck is thrown away.
 */
interface ReplaceList extends ListFor<SwapStepList> {
  askKey: string | null;
  /** A request is out for a newer deck than the list shows. */
  pending: boolean;
  candidates: Map<CardId, Candidates>;
}

/** What the Swap step has to offer: its pairs still on the way, none, or some to look at. */
export type SwapOffer = "busy" | "none" | "open";

const askKeyOf = (s: JourneyState, context: RecContext) =>
  `${deckKey(deckBeforeSwaps(s))}|${deckKey(workingDeck(s))}|${context.budget?.spendLeftUsd ?? ""}`;

/** A deck's main cards as entries, with the cards the round has seen; cards it hasn't are left out. */
const entriesFor = (deck: DeckInput | null, cards: ReadonlyMap<CardId, CardSummary>): DeckEntry[] =>
  (deck?.cards ?? []).flatMap((c) => {
    const card = c.section === "main" ? cards.get(c.cardId) : undefined;
    return card ? [{ card, quantity: c.quantity }] : [];
  });

/** The deck's companion (T126) as an entry, one copy, when the round has seen its card; empty without one. */
const companionFor = (deck: DeckInput | null, cards: ReadonlyMap<CardId, CardSummary>): DeckEntry[] => {
  const entry = deck?.cards.find((c) => c.section === "companion");
  const card = entry ? cards.get(entry.cardId) : undefined;
  return card ? [{ card, quantity: 1 }] : [];
};

const toAsync = <T>(r: { ok: true; data: T } | { ok: false; error: { message: string } }): Async<T> =>
  r.ok ? { status: "ready", data: r.data } : { status: "error", message: r.error.message };

/** Every card a round's choices name, so a deck one choice ahead of the render can still be counted. */
const choiceCards = (s: JourneyState): CardSummary[] => [
  ...s.cuts,
  ...s.adds,
  ...s.swaps.flatMap((swap) => [swap.target, swap.replacement]),
  ...s.fixes.flatMap((move) => [move.in, move.out]),
];

/** A deck's counts for Deck stats' lines: the main deck as entries, the commanders apart. */
function tallyOf(analysis: DeckAnalysis, entries: readonly DeckEntry[]): DeckTally {
  const rolesOf = (card: CardSummary) => card.roles ?? analysis.cardRoles[card.id] ?? [];
  const commanderIds = new Set<CardId>(analysis.deck.commanders);
  return buildTally(
    entries.filter((e) => !commanderIds.has(e.card.id)).map((e) => ({ card: toTallyCard(e.card, rolesOf(e.card)), quantity: e.quantity })),
    analysis.commanderKey.commanders.map((c) => toTallyCard(c, rolesOf(c))),
    countableCopies(analysis.issues),
  );
}

/**
 * The order Add deals its cards in: best score first, the wider staple first between equal scores (T083), except that a
 * deck a cut left short of lands gets lands first, since ranking by score alone would fill the slot with spells.
 */
function addOrder(suggestions: readonly AddSuggestion[], landsShort: boolean): AddSuggestion[] {
  return [...suggestions].sort(
    (a, b) =>
      Number(landsShort && isFrontLand(b.card.typeLine)) - Number(landsShort && isFrontLand(a.card.typeLine)) ||
      b.score.total - a.score.total ||
      byStaple(a.score, b.score),
  );
}

/**
 * The deck journey on top of the deck tool: Add or Cut (by the deck's size), Fix, Swap, Finish.
 *
 * The tool's analysis is the round's starting deck. Every choice lives in the journey's state and the recommendations
 * are asked for against the deck as it stands (`workingDeck`), so nothing is re-parsed until the player commits the
 * result. A new analysis — a fresh paste, a re-analyze, a start over — starts a new round; the tool says which by
 * `round`. The same deck read again (new play-rate data after a deck lookup) keeps the round and the player's choices.
 *
 * Requests fire from event handlers, like the tool's, and a counter per request drops responses a newer one overtook.
 * When the settings the lists were made with change (bracket, collection, play rates), the tool calls `reload`.
 */
/** Without a collection nothing is owned. */
const NOBODY_OWNS = () => false;

export function useDeckJourney({
  analysis,
  round: roundId,
  context,
  lines,
  cut,
  resume,
  accountCode,
  onRound,
  choices,
  owns = NOBODY_OWNS,
  ownedCopies = null,
  built = null,
}: {
  /**
   * A built deck's key and the cards its build bought (T099): the round that starts on that deck counts them as spent
   * from the start. Any other deck starts with nothing bought.
   */
  built?: { key: string; cards: readonly CardSummary[] } | null;
  /** The player's choices for Deck stats lines: an ignored line never holds a card back from Add. */
  choices: StatChoices;
  /**
   * Whether the player owns a card (T091): the round's spend counts only the cards they don't. Without a collection
   * nothing is owned, so every card brought in counts.
   */
  owns?: (cardId: CardId) => boolean;
  /**
   * The collection's copies (T102), once read; null without a collection or until then. With them the spend is the
   * deck's: every copy the collection lacks, the shopping list's money, so the budget caps what Buy would cost. Without
   * them a pasted deck counts as the player's own cards and the spend is what the round brings in.
   */
  ownedCopies?: ReadonlyMap<CardId, number> | null;
  analysis: DeckAnalysis | null;
  /** The tool's deck: a new value is a new deck, and a new round. Null without one. */
  round: number | null;
  context: RecContext | null;
  lines: readonly ResolvedLine[];
  /** The tool's cut suggestions for the round's starting deck: Cut deals the mandatory ones and trims with the scores. */
  cut: Async<CutResult>;
  /** This round replays the remembered deck or opens a saved one: it starts from the choices stored for it, if any. */
  resume: boolean;
  /** The open saved deck, kept with the stored round so no other deck picks it up. */
  accountCode?: string | undefined;
  /** Keeps every choice in this browser, so a refresh can pick the round up again. */
  onRound: (round: Pick<StoredRound, "state" | "bracket">) => void;
}) {
  const [round, setRound] = useState<Round | null>(null);
  // Each list remembers the round it was asked for, so a round's lists never show in the next one.
  const [addFor, setAdd] = useState<ListFor<AddResult> | null>(null);
  const [replaceFor, setReplace] = useState<ReplaceList | null>(null);
  /** Bumped when the Replace targets are asked for again, so the swipe view starts over on the new list. */
  const [replaceVersion, setReplaceVersion] = useState(0);
  /** Bumped by every Undo, so a swipe sitting that deals by position starts over on the restored choices. */
  const [undoCount, setUndoCount] = useState(0);
  const addRequest = useRef(0);
  /**
   * The Add list as recorded for the accept rate (T065), with the filter it was shown under, and the Cut list with the
   * cut result it came from. A filter shows a shorter list, so it is recorded as its own batch: a decision's position is
   * its place in the list the player was looking at.
   */
  const addBatch = useRef<{ batch: RecBatch; filter: AddFilter | null } | null>(null);
  /** "Complete a combo" as recorded, apart from the main list: its cards are dealt from their own group. */
  const comboBatch = useRef<RecBatch | null>(null);
  /** An Add list asked for and not yet in: it is recorded on arrival, under the filter on screen then. */
  const addPending = useRef(false);
  const cutBatch = useRef<{ from: CutResult; batch: RecBatch } | null>(null);
  /** The Swap step's requests by what they asked for (`askKeyOf`); a failure isn't kept. */
  const pairsAsked = useRef(new Map<string, Promise<Result<SwapPairsResult>>>());
  /** Bumped when the settings change, so an answer asked for under the old ones is thrown away. */
  const pairsSettings = useRef(0);
  /**
   * Cards added this round whose suggestion would complete a combo above the bracket (T045), with those combos: Deck
   * stats counts them against the bracket while they are in the deck and a combo is still over the bracket chosen. Kept
   * with the round it belongs to, so a new round starts empty.
   */
  const [overBracket, setOverBracket] = useState<{ round: number; adds: ReadonlyMap<CardId, readonly ComboRef[]> } | null>(null);
  /**
   * The round in which the player chose to keep to owned cards when Add ran out under 100 (T076), so Add offers basic
   * lands for the holes. Taking cards they don't own instead changes the tool's collection setting to Owned first.
   */
  const [ownedOnlyRound, setOwnedOnlyRound] = useState<number | null>(null);
  /** The round whose Add is on its second part, Combos; the stepper still says Add. */
  const [combosRound, setCombosRound] = useState<number | null>(null);
  /** Basic lands on their way into the holes (their names are resolved first), or the failure. */
  const [basicsFill, setBasicsFill] = useState<{ round: number; value: Async<null> } | null>(null);
  /** A step past Add the player asked for while the deck is under 100, waiting for them to confirm (T076). */
  const [leaveAsk, setLeaveAsk] = useState<{ round: number; phase: JourneyPhase } | null>(null);

  // A new analysis starts a new round; the same deck read again keeps it, with the new reading (commander data after a
  // lookup). Adjusted during render rather than in an effect, so no frame shows the old round.
  let current = round;
  if (analysis && roundId !== null && round?.id !== roundId) {
    const stored = resume ? loadJourney({ base: analysis.deck, accountCode, bracket: context?.bracket }) : null;
    const bought = built !== null && built.key === deckKey(analysis.deck) ? [...built.cards] : [];
    current = { id: roundId, analysis, state: stored ?? startJourney(analysis.deck, bought), past: [] };
    setRound(current);
  } else if (analysis && round && round.analysis !== analysis) {
    current = { ...round, analysis };
    setRound(current);
  } else if (!analysis && round) {
    current = null;
    setRound(null);
  }
  /** The round as of the latest render, for code that resumes after a request. */
  const latest = useRef(current);
  useEffect(() => {
    latest.current = current;
  });
  const state = current?.state ?? null;
  const bracket = context?.bracket;
  useEffect(() => {
    if (state) onRound({ state, bracket });
    // Once more when it becomes an account deck's: the round is kept as that deck's from then on.
  }, [state, accountCode, bracket, onRound]);
  const idle: Async<never> = { status: "idle" };
  const add = current && addFor?.round === current.id ? addFor.value : idle;
  const replaceHere = current && replaceFor?.round === current.id ? replaceFor : null;
  const replace = replaceHere?.value ?? idle;

  const overBracketAdds = current && overBracket?.round === current.id ? overBracket.adds : NO_ADDS;
  /** The round whose Finish has played its all-in-line celebration: once a round, not on every return to Finish. */
  const [celebratedRound, setCelebratedRound] = useState<number | null>(null);
  /** Combos this round completed by adding their missing card, from either part of Add: their pieces and result. */
  const [completed, setCompleted] = useState<{ round: number; combos: readonly CompletedCombo[] } | null>(null);
  /** The round's starting combos and the ones completed since, for `protectedPiecesOf`. */
  const roundCombos: readonly CompletedCombo[] = [
    ...(analysis?.combos ?? []).map((c) => ({ pieces: c.pieceIds, result: c.results[0] ?? "a combo" })),
    ...(current && completed?.round === current.id ? completed.combos : []),
  ];

  /** What a "Find …" action in Deck stats narrowed Add to. It lasts while Add is on screen: leaving the step, or a new round, clears it. */
  const [addFilterSet, setAddFilterSet] = useState<AddFilter | null>(null);
  if (addFilterSet !== null && state?.phase !== "add") setAddFilterSet(null);
  const addFilter = state?.phase === "add" ? addFilterSet : null;
  /** The filter as of the latest render, for an Add list that arrives after it. */
  const addFilterRef = useRef(addFilter);
  useEffect(() => {
    addFilterRef.current = addFilter;
  });

  // Every card the round has seen, for names and images of cards that are not in the pasted list. Kept between renders
  // while its inputs stand, so what is built on it (the deck as entries, which Deck stats re-tallies) keeps too.
  const seenCards = useMemo(() => {
    const seen = new Map<CardId, CardSummary>();
    for (const { resolution } of lines) if (resolution.status === "resolved") seen.set(resolution.card.id, resolution.card);
    for (const c of analysis?.commanderKey.commanders ?? []) seen.set(c.id, c);
    if (state) for (const c of choiceCards(state)) seen.set(c.id, c);
    return seen;
  }, [lines, analysis, state]);
  // At the player's store: a card read from the deck, or chosen before they switched, carries another price.
  const seenList = useMemo(() => [...seenCards.values()], [seenCards]);
  const { priceOf, ready: pricesReady, loading: pricesLoading } = usePricedCards(seenList);
  const cards = useMemo(() => new Map([...seenCards].map(([id, card]) => [id, priceOf(card)])), [seenCards, priceOf]);
  /** The round's money is read from those prices, so no list is asked for under a budget until they are in. */
  const awaitingPrices = pricesLoading && context?.budget?.spendLeftUsd !== undefined;

  const deck = useMemo(() => (state ? workingDeck(state) : null), [state]);
  const ownsRef = useRef(owns);
  const copiesRef = useRef(ownedCopies);
  useEffect(() => {
    ownsRef.current = owns;
    copiesRef.current = ownedCopies;
  });

  const entriesOf = (d: typeof deck): DeckEntry[] => entriesFor(d, cards);
  /** Copies of lands in a deck. */
  const lands = (d: typeof deck) =>
    entriesOf(d)
      .filter((e) => isFrontLand(e.card.typeLine))
      .reduce((n, e) => n + e.quantity, 0);
  const commanders = useMemo(
    () =>
      (analysis?.deck.commanders ?? []).flatMap((id) => {
        const card = cards.get(id);
        return card ? [{ card, quantity: 1 }] : [];
      }),
    [analysis, cards],
  );
  /** The deck as it stands, as entries, commanders first: one value per change, since Deck stats re-tallies on a new one. */
  const after = useMemo(() => [...commanders, ...entriesFor(deck, cards)], [commanders, deck, cards]);
  /** The companion beside the 100 (T126): priced and bought with the deck, never counted in it. */
  const companion = useMemo(() => companionFor(deck, cards), [deck, cards]);
  /**
   * What the round counts as spent (T091, T102): requests carry the budget less this. With the collection's copies, the
   * copies the deck as it stands lacks; without, the unowned cards the round brought in. Never the picked upgrades: they
   * have their own total.
   */
  const spendOf = (
    s: JourneyState,
    entries: readonly DeckEntry[],
    copies: ReadonlyMap<CardId, number> | null,
    owned: (cardId: CardId) => boolean,
  ) => {
    if (!copies) return roundSpendUsd(s, owned, priceOf);
    const upgrades = upgradeSpendUsd(s, (id) => (copies.get(id) ?? 0) === 0, priceOf);
    return Math.max(0, Math.round((missingSpendUsd([...entries, ...companion], copies) - upgrades) * 100) / 100);
  };
  const spentUsd = state ? spendOf(state, after, ownedCopies, owns) : 0;
  const workingContext = context && deck ? { ...withSpent(context, spentUsd), deck } : null;
  /** The spend once `next` is the deck: a choice ahead of the render, so its cards are read from the choices too. */
  const spendAfter = (next: JourneyState) => {
    const seen = new Map(cards);
    for (const c of choiceCards(next)) seen.set(c.id, priceOf(c));
    return spendOf(next, [...commanders, ...entriesFor(workingDeck(next), seen)], copiesRef.current, ownsRef.current);
  };
  /** The round's starting deck the same way: Deck stats draws its round-start ticks from it. */
  const before = useMemo(() => [...commanders, ...entriesFor(analysis?.deck ?? null, cards)], [commanders, analysis, cards]);
  /** The deck as it stands, counted for Deck stats' lines: what Fix pairs its moves on and Add checks its cards against. */
  const tally = useMemo(() => (analysis ? tallyOf(analysis, after) : null), [analysis, after]);

  /**
   * Whether one more copy of a card would leave a Deck stats line above its band in the deck `counts` holds: Add deals
   * no such card (T087). Without targets nothing is held back.
   */
  const breaksBand = (counts: DeckTally | null, card: CardSummary): boolean => {
    // The asked bracket's group (T143), as Deck stats measures the deck.
    const targets = context ? targetsAtBracket(analysis?.statTargets ?? null, context.bracket, context.competitive) : null;
    if (!analysis || !targets || !counts) return false;
    return addBreaksBand(counts, targets, toTallyCard(card, card.roles ?? analysis.cardRoles[card.id] ?? []), choices);
  };

  /** Cards to add for the deck as `next` leaves it, leaving out the ones the player passed on this round. */
  async function loadAdds(next: JourneyState, ctx: RecContext | null = context): Promise<void> {
    if (!ctx || !current) return;
    const round = current.id;
    const id = ++addRequest.current;
    const deck = workingDeck(next);
    const key = deckKey(deck);
    setAdd({ round, key, value: { status: "loading" } });
    addPending.current = true;
    // The budget less what the round will have spent once `next` is the deck.
    const r = await getApis().recs.add({ context: { ...withSpent(ctx, spendAfter(next)), deck }, excludeCardIds: next.declinedAdds });
    if (id !== addRequest.current) return;
    addPending.current = false;
    setAdd({ round, key, value: toAsync(r) });
    if (r.ok) {
      // Recorded in the order the player sees it, filter applied, so an accept's position is the place it was dealt from.
      const shortOfLands = analysis ? lands(deck) < lands(analysis.deck) : false;
      const filter = addFilterRef.current;
      // The deck may be a choice ahead of this render: its cards are read from the choices, too.
      const seen = new Map(cards);
      for (const c of choiceCards(next)) seen.set(c.id, c);
      const counts = analysis ? tallyOf(analysis, entriesFor(deck, seen)) : null;
      const dealt = r.data.groups.flatMap((g) => g.suggestions).filter((s) => !breaksBand(counts, s.card));
      const shown = filtered(addOrder(dealt, shortOfLands), filter).map((s) => s.card.id);
      addBatch.current = { batch: recordShown("add", shown, { ...ctx, deck }), filter };
      comboBatch.current = recordShown(
        "add",
        (r.data.combos ?? []).map((c) => c.card.id),
        { ...ctx, deck },
      );
    }
  }

  /** The settings and deck the pairs are asked for, for the round as `next` leaves it. */
  const pairsContext = (next: JourneyState, ctx: RecContext): RecContext =>
    next === state && ctx === context && workingContext ? workingContext : { ...withSpent(ctx, spendAfter(next)), deck: workingDeck(next) };

  /**
   * Asks for the Swap step's pairs for the deck as `next` leaves it: the weaker cards of the deck before swaps, each with
   * what would replace it now. One request per deck and money left, shared by everyone who asks. Resolves to whether there
   * is nothing to look at, or null when the answer was overtaken or failed.
   */
  async function loadPairs(next: JourneyState, ctx: RecContext | null = context): Promise<boolean | null> {
    if (!ctx || !current) return null;
    const round = current.id;
    const listKey = deckKey(deckBeforeSwaps(next));
    const asked = pairsContext(next, ctx);
    const askKey = askKeyOf(next, asked);
    const settings = pairsSettings.current;
    let request = pairsAsked.current.get(askKey);
    if (!request) {
      request = getApis().recs.swaps({
        context: asked,
        purpose: "swap",
        swapped: next.swaps.map((s) => ({ targetId: s.target.id, replacementId: s.replacement.id })),
      });
      pairsAsked.current.set(askKey, request);
    }
    const sameList = (prev: ReplaceList | null): prev is ReplaceList => prev?.round === round && prev.key === listKey;
    if (!sameList(replaceFor)) setReplaceVersion((v) => v + 1);
    setReplace((prev) =>
      sameList(prev) && prev.value.status !== "error"
        ? { ...prev, askKey, pending: true }
        : { round, key: listKey, askKey, pending: true, candidates: new Map(), value: { status: "loading" } },
    );
    const r = await request;
    if (!r.ok && pairsAsked.current.get(askKey) === request) pairsAsked.current.delete(askKey);
    if (settings !== pairsSettings.current) return null;
    const pieces = protectedPiecesOf(next, roundCombos);
    // Additions and Fix's cards were chosen just now, so they aren't dealt as weaker fits; combo pieces are never dealt.
    const never = new Set<CardId>([...next.adds.map((c) => c.id), ...next.fixes.map((move) => move.in.id), ...pieces.keys()]);
    setReplace((prev) => {
      if (!sameList(prev) || prev.askKey !== askKey) return prev;
      // A newer deck's request that failed leaves the list on screen: each card's own look-up says what failed.
      const value: Async<SwapStepList> = r.ok
        ? {
            status: "ready",
            data: swapStepList(prev.value.status === "ready" ? prev.value.data : null, r.data.pairs, next, never),
          }
        : prev.value.status === "ready"
          ? prev.value
          : { status: "error", message: r.error.message };
      return { ...prev, pending: false, value };
    });
    if (!r.ok) return null;
    const { decided, open } = swapStepCounts(swapStepList(null, r.data.pairs, next, never), next);
    return decided + open === 0;
  }

  /** Whether the Add list on hand was made for the deck as `s` leaves it (or is on its way). */
  const addFresh = (s: JourneyState) =>
    current !== null && addFor?.round === current.id && addFor.key === deckKey(workingDeck(s)) && addFor.value.status !== "error";
  /** Whether the Swap list on hand was made for the deck as `s` leaves it before swaps (or is on its way). */
  const replaceFresh = (s: JourneyState) =>
    replaceHere !== null && replaceHere.key === deckKey(deckBeforeSwaps(s)) && replaceHere.value.status !== "error";

  /*
   * Review says whether there is anything to swap before the player goes there, so the pairs are asked for as soon as it
   * is up, and again when the deck or the money left changes on it or on Swap. Finish only asks when it has no answer at
   * all (a reload), for the stepper.
   */
  const pairsWanted =
    state !== null &&
    workingContext !== null &&
    !awaitingPrices &&
    roundPhases(state).includes("replace") &&
    (state.phase === "fix" || state.phase === "replace" || (state.phase === "review" && replaceHere === null))
      ? askKeyOf(state, workingContext)
      : null;
  useEffect(() => {
    if (pairsWanted === null || replaceHere?.askKey === pairsWanted) return;
    // Queued rather than called here: the request sets state, which an effect body must not do synchronously.
    queueMicrotask(() => {
      const now = latest.current?.state;
      if (now) void loadPairs(now);
    });
  });

  /**
   * A round opens on its first step, or on the step a resumed round was on, so that step's list is asked for as the
   * round starts (once per round, once the settings are known). The other lists are asked for by the handlers that open
   * their steps; Fix asks for its own pool (`useFix`).
   */
  const startedRound = useRef<number | null>(null);
  useEffect(() => {
    if (!current || !context || awaitingPrices || startedRound.current === current.id) return;
    startedRound.current = current.id;
    const opening = current.state;
    // A round restored on Swap asks for its pairs as the stepper would; Cut deals from the tool's list.
    if (opening.phase === "replace") {
      queueMicrotask(() => void loadPairs(opening, context));
      return;
    }
    if (opening.phase !== "add" || openSlots(opening) === 0 || addFresh(opening)) return;
    // Queued rather than called here: the request sets state, which an effect body must not do synchronously.
    queueMicrotask(() => void loadAdds(opening, context));
  });

  /** The settings changed: every list on hand was made with the old ones, so each is asked for again on the way in. */
  function invalidateLists() {
    setAdd((prev) => prev && { ...prev, key: null });
    setReplace((prev) => prev && { ...prev, key: null, askKey: null });
    pairsAsked.current.clear();
    pairsSettings.current++;
    setReplaceVersion((v) => v + 1);
  }

  /**
   * The settings suggestions are made with changed (bracket, collection, play rates): asks again for the list on
   * screen, with the context given rather than this render's, which may predate the change. Resolves once it is in.
   * A bracket the deck no longer fits sends the round to Fix, which reads the new settings itself (`useFix`).
   */
  async function reload(ctx: RecContext): Promise<void> {
    const now = latest.current;
    if (!now) return;
    invalidateLists();
    const { state: chosen } = now;
    if (chosen.phase === "add" && openSlots(chosen) > 0) return loadAdds(chosen, ctx);
    if (chosen.phase === "replace") await loadPairs(chosen, ctx);
  }

  /**
   * Applies choices and returns the state they lead to, so a request can go out for it in the same handler. Builds on
   * the latest round rather than this render's: one handler can apply twice (the sitting's last swap, then going on to
   * Review), and the second must not undo the first.
   */
  function apply(...actions: JourneyAction[]): JourneyState | null {
    const from = latest.current ?? current;
    if (!from) return null;
    const next = actions.reduce(journeyReducer, from.state);
    const round = { ...from, state: next, past: pushUndo(from.past, from.state, next, actions) };
    latest.current = round;
    setRound(round);
    return next;
  }

  /** Opens the Swap step's pairs on the way into it; with none, the round goes on to Finish rather than stop on it. */
  function enterSwap(next: JourneyState, ctx: RecContext | null = context) {
    void loadPairs(next, ctx).then((empty) => {
      if (empty && latest.current?.state.phase === "replace") apply({ type: "goto", phase: "review" });
    });
  }

  /** Asks for the list of the step `s` is on, unless the one on hand was made for the same deck. */
  function refreshStep(s: JourneyState) {
    if (s.phase === "add" && openSlots(s) > 0 && !addFresh(s)) void loadAdds(s);
    if (s.phase === "replace" && !replaceFresh(s)) void loadPairs(s);
  }

  /** Undo: back to the state before the last choice, on the step it was made on, wherever the player is now. */
  function undo() {
    const from = latest.current ?? current;
    const previous = from?.past.at(-1);
    if (!from || !previous) return;
    const round = { ...from, state: previous, past: from.past.slice(0, -1) };
    latest.current = round;
    setRound(round);
    setUndoCount((n) => n + 1);
    refreshStep(previous);
  }

  /** Start over: the round's starting deck with no choices, back on its first step. Undo can bring the choices back. */
  function restart() {
    const from = latest.current ?? current;
    if (!from) return;
    const next = apply({ type: "reset", base: from.analysis.deck });
    if (next) refreshStep(next);
  }

  function goTo(phase: JourneyPhase, ...before: JourneyAction[]) {
    // Choosing the step already on screen changes nothing, and must not throw away the list the player is part way through.
    if (before.length === 0 && state?.phase === phase) return;
    const leaving = state?.phase;
    const next = apply(...before, { type: "goto", phase });
    if (!next) return;
    // Add opens on its cards; Combos is entered on purpose (Next, its link, Deck stats).
    setCombosRound(null);
    if (leaving === "cut" && phase !== "cut") recordCuts(next);
    // The Add and Replace lists depend on everything chosen before them, so they are asked for on the way in, unless
    // the one on hand was made for the same deck: then the player picks up where they left off. A full deck has no
    // room to add, so Add asks for nothing.
    if (phase === "add" && openSlots(next) > 0 && !addFresh(next)) void loadAdds(next);
    // Nothing to swap: the round goes straight on to Finish rather than stop on an empty step (T102).
    if (phase === "replace") enterSwap(next);
  }

  // ── Cut ────────────────────────────────────────────────────────────────────────────────────────────────────────
  const recommendedCuts: CutSuggestion[] = cut.status === "ready" ? cut.data.suggestions.filter((s) => s.severity === "mandatory") : [];
  const isCut = (id: CardId) => state?.cuts.some((c) => c.id === id) ?? false;
  const isKept = (id: CardId) => state?.kept.includes(id) ?? false;
  /**
   * Recommended cuts not yet decided either way, as many as the deck is over 100: dealt in the swipe view, pre-marked
   * in the list. Cut only takes the deck back to 100; a card that breaks a rule past that is Fix's first line.
   */
  const undecidedCuts = recommendedCuts.filter((s) => !isCut(s.card.id) && !isKept(s.card.id)).slice(0, state ? cutsNeeded(state) : 0);
  const recommendedIds = new Set(recommendedCuts.map((s) => s.card.id as number));
  const undecidedIds = new Set(undecidedCuts.map((s) => s.card.id as number));

  /**
   * The accept rate (T065): leaving Cut records the recommended cuts as shown, once per cut list, and each one cut or
   * kept as the player left it. A decision changed on a later visit replaces the earlier one.
   */
  function recordCuts(next: JourneyState) {
    if (cut.status !== "ready" || !context || recommendedCuts.length === 0) return;
    if (cutBatch.current?.from !== cut.data) {
      cutBatch.current = {
        from: cut.data,
        batch: recordShown(
          "cut",
          recommendedCuts.map((s) => s.card.id),
          context,
        ),
      };
    }
    const decisions: RecDecision[] = [];
    for (const s of recommendedCuts) {
      const isCutNow = next.cuts.some((c) => c.id === s.card.id);
      if (isCutNow || next.kept.includes(s.card.id)) decisions.push({ cardId: s.card.id, accepted: isCutNow });
    }
    recordDecisions(cutBatch.current.batch, decisions, context);
  }

  /**
   * List view: a card is marked when every copy is cut, or it is a recommended cut still waiting. A card with several
   * copies (basic lands) stays unmarked while copies are left, so each tap cuts one more.
   */
  const isMarkedForCut = (card: CardSummary) =>
    (isCut(card.id) && state !== null && copiesInDeck(state, card.id) === 0) || undecidedIds.has(card.id);
  /** Copies of a card cut this round. */
  const cutCopies = (id: CardId) => state?.cuts.filter((c) => c.id === id).length ?? 0;

  /** Cuts one copy of a card, while the deck is over 100: Cut never takes it below. */
  function takeCut(card: CardSummary) {
    const from = latest.current?.state ?? state;
    if (from && cutsNeeded(from) > 0) apply({ type: "cut", card });
  }

  /** A tap in the list: cuts one more copy while any are left; on a marked card, puts every copy back. */
  function toggleCut(card: CardSummary) {
    if (!state) return;
    if (!isMarkedForCut(card)) {
      takeCut(card);
      return;
    }
    const copies = state.cuts.filter((c) => c.id === card.id).length;
    const uncuts: JourneyAction[] = Array.from({ length: copies }, () => ({ type: "uncut", cardId: card.id }));
    // Unmarking a recommended card is a decision to keep it; unmarking one the player picked just takes it back.
    apply(...uncuts, ...(recommendedIds.has(card.id) ? [{ type: "keep", cardId: card.id } as const] : []));
  }

  const pendingCuts = undecidedCuts.map((s): JourneyAction => ({ type: "cut", card: s.card }));

  /**
   * Cuts still owed once the undecided recommended cuts go: Fix and Swap trade one card for one, so the deck has to be
   * at 100 before the round goes past Cut.
   */
  const afterPendingCuts = state ? pendingCuts.reduce(journeyReducer, state) : null;
  const cutsOwed = afterPendingCuts ? cutsNeeded(afterPendingCuts) : 0;

  /**
   * Leaves Cut for the next step once the deck is at 100. Recommended cuts nobody decided on go as marked, which is
   * what "accept the cuts as is" means. Nothing happens while the deck is still over 100.
   */
  function finishCuts() {
    const next = state ? nextPhase(state, "cut") : null;
    if (cutsOwed > 0 || !next) return;
    goTo(next, ...pendingCuts);
  }

  /** Puts back one copy of a card cut this round. */
  function restoreCut(card: CardSummary) {
    apply({ type: "uncut", cardId: card.id });
  }

  // ── Add ────────────────────────────────────────────────────────────────────────────────────────────────────────
  const landsShort = analysis && deck ? lands(deck) < lands(analysis.deck) : false;
  const addQueue: AddSuggestion[] =
    add.status === "ready" && state
      ? addOrder(
          add.data.groups
            .flatMap((g) => g.suggestions)
            .filter(
              (s) => !state.declinedAdds.includes(s.card.id) && !state.adds.some((a) => a.id === s.card.id) && !breaksBand(tally, s.card),
            ),
          landsShort,
        )
      : [];
  /** "Complete a combo" on hand: the combos whose card this round hasn't added or passed on. */
  const addCombos: ComboSuggestion[] =
    add.status === "ready" && state
      ? (add.data.combos ?? []).filter((c) => !state.declinedAdds.includes(c.card.id) && !state.adds.some((a) => a.id === c.card.id))
      : [];

  /**
   * Records the Add list on hand as shown under `filter`, unless it already was. Called when a filter is applied or
   * cleared, and before a decision, in case the filter changed some other way (leaving Add clears it).
   */
  function recordAddList(filter: AddFilter | null) {
    const ctx = workingContext ?? context;
    if (!ctx || add.status !== "ready" || addPending.current) return;
    if (addBatch.current && sameFilter(addBatch.current.filter, filter)) return;
    addBatch.current = {
      batch: recordShown(
        "add",
        filtered(addQueue, filter).map((s) => s.card.id),
        ctx,
      ),
      filter,
    };
  }

  /**
   * Narrows Add to a role or to lands, or (null) shows it all again. Called after the step opens: a list on its way is
   * recorded under the filter when it arrives, and the list on hand is recorded again now, as the player sees it.
   */
  function setAddFilter(filter: AddFilter | null) {
    addFilterRef.current = filter;
    setAddFilterSet(filter);
    if (latest.current?.state.phase === "add") recordAddList(filter);
  }

  /** A card from the Add list taken or passed on, for the accept rate (T065). */
  function recordAddDecision(card: CardSummary, accepted: boolean) {
    const ctx = workingContext ?? context;
    if (!ctx) return;
    recordAddList(addFilter);
    if (!addBatch.current) return;
    recordDecision(addBatch.current.batch, card.id, accepted, ctx, addQueue.find((s) => s.card.id === card.id)?.score);
  }

  /** Notes the combo a card completes, so its pieces are protected from Cut and Swap while it stays whole. */
  function noteCompleted(card: CardSummary) {
    const combo = addCombos.find((c) => c.card.id === card.id);
    const roundId = current?.id;
    if (!combo || roundId === undefined) return;
    const entry: CompletedCombo = { pieces: [...combo.pieceIds, card.id], result: combo.results[0] ?? "a combo" };
    setCompleted((prev) => ({ round: roundId, combos: [...(prev?.round === roundId ? prev.combos : []), entry] }));
  }

  /** Adding recomputes the list: the new card may fill the gap the next ones were suggested for. */
  function acceptAdd(card: CardSummary) {
    recordAddDecision(card, true);
    noteCompleted(card);
    // An add that completes a combo above the bracket counts against it while it stays (Deck stats checks the deck).
    const roundId = current?.id;
    const overCombos = addQueue.find((s) => s.card.id === card.id)?.completesOverBracket;
    if (roundId !== undefined && overCombos?.length) {
      setOverBracket((prev) => ({ round: roundId, adds: new Map([...(prev?.round === roundId ? prev.adds : []), [card.id, overCombos]]) }));
    }
    const next = apply({ type: "add", card });
    if (next && openSlots(next) > 0) void loadAdds(next);
  }

  /** A card taken from "Complete a combo": added like any other, recorded against the combo list. */
  function acceptCombo(card: CardSummary) {
    const ctx = workingContext ?? context;
    if (ctx && comboBatch.current) {
      recordDecision(comboBatch.current, card.id, true, ctx, addCombos.find((c) => c.card.id === card.id)?.score);
    }
    noteCompleted(card);
    const next = apply({ type: "add", card });
    if (next && openSlots(next) > 0) void loadAdds(next);
  }

  /**
   * Passing only moves on: nothing about the deck changed. Once every suggestion on hand has been passed on, the list
   * is asked for again without them, so the next best cards come up instead of an empty queue.
   */
  function passAdd(card: CardSummary) {
    recordAddDecision(card, false);
    const next = apply({ type: "declineAdd", cardId: card.id });
    if (next && openSlots(next) > 0 && addQueue.every((s) => s.card.id === card.id)) void loadAdds(next);
  }

  function undoAdd(card: CardSummary) {
    const next = apply({ type: "unadd", cardId: card.id });
    if (next) void loadAdds(next);
  }

  /** Whether Add keeps to the collection's cards: what the run-out prompt offers a way past. */
  const collectionOnly = context !== null && ownedOnly(context);

  /**
   * Fills every open slot with basic lands, split by the deck's mana symbols, as one choice Undo takes back. Their names
   * are resolved like a pasted list's, since the round may not have seen the basics it needs.
   */
  async function fillBasics() {
    const from = latest.current ?? current;
    if (!from) return;
    const count = openSlots(from.state);
    if (count === 0) return;
    const roundAt = from.id;
    setBasicsFill({ round: roundAt, value: { status: "loading" } });
    const text = basicsToFill(
      count,
      commanders.map((c) => c.card),
      entriesOf(workingDeck(from.state)).map((e) => e.card),
    );
    const r = await getApis().actions.parseDeck({ text });
    if (latest.current?.id !== roundAt) return;
    const lands = r.ok
      ? r.data.lines.flatMap(({ line, resolution }) =>
          resolution.status === "resolved" ? Array.from({ length: line.quantity }, () => resolution.card) : [],
        )
      : [];
    if (lands.length === 0) {
      setBasicsFill({
        round: roundAt,
        value: { status: "error", message: r.ok ? "Couldn't find the basic lands. Try again." : r.error.message },
      });
      return;
    }
    setBasicsFill(null);
    const next = apply(...lands.map((card): JourneyAction => ({ type: "add", card })));
    if (next && openSlots(next) > 0) void loadAdds(next);
  }

  // ── Stepper ────────────────────────────────────────────────────────────────────────────────────────────────────
  /** The steps this round runs, by the deck it started from. */
  const phases = state ? roundPhases(state) : [];

  /*
   * What Swap has to offer. Its pairs are on the way while a request is out, or about to be on Review; a list that failed
   * can still be opened, to say so and ask again.
   */
  const swapList = replaceHere?.value.status === "ready" ? replaceHere.value.data : null;
  const swapCounts = swapList && state ? swapStepCounts(swapList, state) : null;
  const pairsStale =
    pairsWanted !== null && state !== null && (state.phase === "fix" || state.phase === "replace") && replaceHere?.askKey !== pairsWanted;
  const pairsOut = pairsStale || (replaceHere?.pending ?? false);
  /** Review's way on: Explore swaps only with a card still to decide. */
  const swapOffer: SwapOffer = pairsOut ? "busy" : swapCounts && swapCounts.open === 0 ? "none" : "open";
  /** The stepper's: a swap already picked keeps the step there to change it. */
  const swapTab = !pairsOut && (swapCounts === null || swapCounts.open > 0 || (state?.swaps.some((s) => !s.upgrade) ?? false));

  /**
   * Leaving Add for a later step while the deck is under 100 asks first, since Fix and Swap trade one card for one and
   * leave it short. True when it asked instead of going.
   */
  function askBeforeLeavingShort(phase: JourneyPhase): boolean {
    if (!current || !state || state.phase !== "add" || openSlots(state) === 0) return false;
    setLeaveAsk({ round: current.id, phase });
    return true;
  }

  /** Add's part on screen: its cards, or the combos after them. */
  const addPart: "cards" | "combos" = current !== null && state?.phase === "add" && combosRound === current.id ? "combos" : "cards";

  /** Opens Add's Combos part, from Add or from a later step (Deck stats' link), in a round that runs Add. */
  function openCombos() {
    if (!state || !current || !phases.includes("add")) return;
    if (state.phase !== "add") goTo("add");
    setCombosRound(current.id);
  }

  /** The current step's Next: what its own button does. */
  function nextStep() {
    if (!state) return;
    const next = nextPhase(state);
    if (!next) return;
    if (state.phase === "cut") finishCuts();
    else if (!(state.phase === "add" && askBeforeLeavingShort(next))) goTo(next);
  }

  /**
   * Review's "Finish deck": straight to Finish, past Swap. The stepper keeps a step two on shut until the round has been
   * there; Review offers this one on purpose, as swapping is a choice. Only from Review, where the deck is down to 100.
   */
  function finishFromReview() {
    if (state?.phase === "fix" && cutsNeeded(state) === 0) goTo("review");
  }

  /** Add's own Next (not the stepper's, which jumps): through Combos when there are any, then on to the next step. */
  function addNext() {
    if (addPart === "cards" && addCombos.length > 0) openCombos();
    else nextStep();
  }

  /**
   * Whether the stepper may open a step. Earlier steps always; the next one, as its Next; one further on only when
   * the round has been there and the deck is unchanged since its Swap list was made, so going back to look changes
   * nothing. Cut keeps the way on shut while the deck is over 100.
   */
  function canOpen(phase: JourneyPhase): boolean {
    if (!state || !phases.includes(phase)) return false;
    const at = phases.indexOf(state.phase);
    const to = phases.indexOf(phase);
    // No Swap step without something on it: a pair to decide or a swap to change.
    if (phase === "replace" && state.phase !== "replace" && !swapTab) return false;
    if (to <= at) return true;
    if (state.phase === "cut" && cutsOwed > 0) return false;
    if (to === at + 1) return true;
    if (phaseIndex(phase) > phaseIndex(state.reached)) return false;
    return replaceFresh(state.phase === "cut" ? pendingCuts.reduce(journeyReducer, state) : state);
  }

  /** A step chosen in the stepper: the next step is the current one's Next; another goes there directly. */
  function select(phase: JourneyPhase) {
    if (!state || !canOpen(phase)) return;
    // Add in the stepper from Add's Combos goes back to its cards.
    if (phase === "add" && state.phase === "add") setCombosRound(null);
    const at = phases.indexOf(state.phase);
    const to = phases.indexOf(phase);
    if (to === at + 1) nextStep();
    else if (!(to > at && askBeforeLeavingShort(phase))) goTo(phase, ...(state.phase === "cut" && to > at ? pendingCuts : []));
  }

  const leaving = current && state?.phase === "add" && openSlots(state) > 0 && leaveAsk?.round === current.id ? leaveAsk.phase : null;
  // An ask the deck outgrew (it reached 100, or the round moved on) is dropped, so it can't come back on its own.
  if (leaveAsk !== null && leaving === null) setLeaveAsk(null);

  // ── Replace ────────────────────────────────────────────────────────────────────────────────────────────────────
  /** Weaker fits in the deck as it stands before swaps, in the order they are dealt. */
  const replaceTargets: CutSuggestion[] = swapList?.targets ?? [];

  /**
   * One card's replacements from the pairs for the deck as it stands; null for a card with no pair there. The sitting reads
   * them one card at a time, so this waits for the request every card shares.
   */
  async function replacementsFor(cardId: CardId): Promise<Result<Pick<SwapResult, "suggestions">> | null> {
    const now = latest.current?.state;
    if (!now || !context) return null;
    const askKey = askKeyOf(now, pairsContext(now, context));
    if (!pairsAsked.current.has(askKey)) void loadPairs(now);
    const answer = await pairsAsked.current.get(askKey);
    if (!answer) return null;
    if (!answer.ok) return answer;
    const pair = answer.data.pairs.find((p) => p.cut.card.id === cardId);
    return pair ? { ok: true, data: { suggestions: pair.replacements } } : null;
  }

  // ── Result ─────────────────────────────────────────────────────────────────────────────────────────────────────
  /** The decklist the round ends with, for committing (save) and export. */
  function resultText(): string | null {
    // A printing a line named stays on it (v51), so committing the round keeps its art.
    return deck ? decklistFor(deck, (id) => cards.get(id)?.name ?? null, listedPrintings(lines)) : null;
  }

  /** The same cards for the Export menu, with the printings their lines named. */
  function resultEntries(): DeckExportEntry[] {
    return deck ? deckEntriesFor(deck, (id) => cards.get(id)?.name ?? null, listedPrintings(lines)) : [];
  }

  return {
    state,
    /** One choice, or several as one: Undo takes the lot back together (an auto-fix batch). */
    dispatch: (...actions: JourneyAction[]) => void apply(...actions),
    goTo,
    /** The steps this round runs, in order. */
    phases,
    /** The current step's own way on. */
    nextStep,
    /** Review's way straight to Finish. */
    finishFromReview,
    /** Whether Finish has already celebrated every line in line this round. */
    celebrated: current !== null && celebratedRound === current.id,
    /** Finish's celebration has played: it shows the closed ring alone from now on, this round. */
    markCelebrated: () => {
      if (current) setCelebratedRound(current.id);
    },
    /** The deck as it stands, counted for Deck stats' lines; null before an analysis. */
    tally,
    stepper: {
      canOpen,
      select,
      /** The step past Add waiting for the player to confirm leaving a deck under 100; null when nothing is asked. */
      leaving,
      confirmLeave: () => {
        setLeaveAsk(null);
        if (leaving) goTo(leaving);
      },
      cancelLeave: () => setLeaveAsk(null),
    },
    deck,
    workingContext,
    /** What the round counts as spent (T091): with a collection, the copies the deck lacks (T102). */
    spentUsd,
    cards,
    /** False while the store's prices for those cards aren't in: no value is said for the deck then. */
    pricesReady,
    /** The round's starting deck and the deck as it stands, as entries, commanders first. */
    before,
    after,
    /** The companion beside the 100, as an entry (empty without one): in price totals and carts, never in the deck's size. */
    companion,
    /** Cards of complete combos in the deck, with the result cutting one breaks: Cut warns, Swap never deals them. */
    protectedPieces: state ? protectedPiecesOf(state, roundCombos) : NO_PIECES,
    /** Cards added this round that complete a combo above the bracket; Deck stats counts the ones still in the deck. */
    overBracketAdds,
    /** How far the deck is below 100 (the cards Add may still put in), and how many Cut must take out. */
    openSlots: state ? openSlots(state) : 0,
    cutsNeeded: state ? cutsNeeded(state) : 0,
    cut: {
      recommended: recommendedCuts,
      undecided: undecidedCuts,
      isMarked: isMarkedForCut,
      cutCopies,
      /** Cuts the deck still owes before the round may go past Cut. */
      owed: cutsOwed,
      /** Cuts one copy of a card, while the deck is over 100. */
      take: takeCut,
      restore: restoreCut,
      toggle: toggleCut,
      finish: finishCuts,
    },
    add: {
      state: add,
      queue: addQueue,
      /** The queue as dealt: narrowed to the filter when one is set. */
      shown: filtered(addQueue, addFilter),
      filter: addFilter,
      setFilter: setAddFilter,
      accept: acceptAdd,
      pass: passAdd,
      /** "Complete a combo": cards that finish a combo one card short, Add's second part. */
      combos: addCombos,
      acceptCombo,
      /** Which part of Add is on screen. */
      part: addPart,
      openCombos,
      /** Back from Combos to Add's cards. */
      showCards: () => setCombosRound(null),
      /** Add's Next: Combos first when there are any, then the next step. */
      next: addNext,
      /** Straight on to the next step, as Combos' own Next does. */
      toNext: nextStep,
      undo: undoAdd,
      /** A collection is applied, so owned cards show as owned and the rest show what they'd cost. */
      hasCollection: context !== null && context.ownership !== null,
      /** Add keeps to the collection's cards, so running out offers cards the player doesn't own. */
      collectionOnly,
      /** The player chose to keep to owned cards once the collection ran out, this round. */
      keptToOwned: current !== null && ownedOnlyRound === current.id,
      keepToOwned: () => {
        if (current) setOwnedOnlyRound(current.id);
      },
      /** Basic lands for every open slot. */
      fillBasics,
      basicsFill: current && basicsFill?.round === current.id ? basicsFill.value : idle,
    },
    replace: {
      state: replace,
      targets: replaceTargets,
      /** Whether Review offers swaps: still looking, none, or some. */
      offer: swapOffer,
      /** Cards decided and cards still to decide; a card with nothing better is neither. */
      counts: swapCounts ?? { decided: 0, open: 0 },
      /** Whether a card has a replacement worth dealing for the deck as it stands. */
      hasPair: (cardId: CardId) => swapList?.replacements.has(cardId) ?? false,
      replacementsFor,
      /** Keeps a card the Replace phase dealt, so coming back to the phase doesn't deal it again. */
      keep: (cardId: CardId) => void apply({ type: "keepInReplace", cardId }),
      /** Changes each time the targets are asked for again. */
      version: replaceVersion,
      /** Replacements already fetched for this list, by card, for every sitting over it. */
      candidates: replaceHere?.candidates,
      /** Whether a card is still in the deck: a target swapped out, or one an undone addition took out, is decided. */
      inDeck: (cardId: CardId) => (state ? copiesInDeck(state, cardId) > 0 : false),
      /** Whether the player kept a card the Replace phase dealt. */
      isKept: (cardId: CardId) => state?.keptInReplace.includes(cardId) ?? false,
      /** The swap picked for a card, if any. */
      swapFor: (cardId: CardId) => state?.swaps.find((s) => s.target.id === cardId) ?? null,
      /** Replacements passed over for a swap this round, which aren't offered for that card again. */
      declined: state?.declinedSwaps ?? [],
    },
    undo,
    canUndo: (current?.past.length ?? 0) > 0,
    /** Changes with every Undo. */
    undoCount,
    restart,
    reload,
    resultText,
    resultEntries,
  };
}

export type DeckJourney = ReturnType<typeof useDeckJourney>;
