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
  StatChoices,
} from "@mtg/core/contract";
import {
  addBreaksBand,
  buildTally,
  COMBO_LINE,
  copiesInDeck,
  cutsNeeded,
  deckBeforeSwaps,
  deckKey,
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
  withSpent,
  targetsAtBracket,
  toTallyCard,
  workingDeck,
  type DeckTally,
  type JourneyAction,
  type JourneyPhase,
  type JourneyState,
} from "@mtg/core/journey";
import { byStaple, isFrontLand, ownedOnly, type DeckEntry } from "@mtg/core/scoring";
import { getApis } from "@/lib/api/client";
import { loadJourney, saveJourney } from "@/lib/saved-deck";
import { recordDecision, recordDecisions, recordShown, type RecBatch, type RecDecision } from "@/lib/rec-events";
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

/** The Combos step asks `recs.add` for its combos alone, which it computes apart from the groups: one card a group keeps the reply small. */
const COMBOS_ONLY_ADDS_PER_GROUP = 1;

/** A combo the round completed: every piece, and the result it gives (what cutting a piece breaks). */
export interface CompletedCombo {
  pieces: readonly CardId[];
  result: string;
}

/** Whether the deck as `s` leaves it holds a card: a commander, or at least one copy in the main deck. */
function holds(s: JourneyState, id: CardId): boolean {
  return s.base.commanders.includes(id) || copiesInDeck(s, id) > 0;
}

/**
 * Every card of every complete combo in the deck as `s` leaves it, with the result cutting it would break: the deck's
 * combos when the round started and the ones it completed since, while every piece is still there (the commander
 * counts as a piece). Cut warns on these and leaves them out of its trims; Swap never deals them.
 */
function protectedPiecesOf(s: JourneyState, combos: readonly CompletedCombo[]): ReadonlyMap<CardId, string> {
  const commanders = new Set<CardId>(s.base.commanders);
  const held = (id: CardId) => holds(s, id);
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
 * The Swap list, with the replacements fetched for its cards, kept for as long as the list is: a sitting closes when
 * the player leaves the phase, and coming back must not ask the database again for cards it already has. A new list
 * (new deck, new settings, new round) starts empty, since its replacements were asked for under other settings.
 */
interface ReplaceList extends ListFor<CutResult> {
  candidates: Map<CardId, Candidates>;
}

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
 * The deck journey on top of the deck tool: Add or Cut (by the deck's size), Combos, Fix, Swap, Finish.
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
  /** The tool's analysis count: a new value is a new deck, and a new round. */
  round: number;
  context: RecContext | null;
  lines: readonly ResolvedLine[];
  /** The tool's cut suggestions for the round's starting deck: Cut deals the mandatory ones and trims with the scores. */
  cut: Async<CutResult>;
  /** This round replays the remembered deck: it starts from the choices stored for it, if any. */
  resume: boolean;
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
  /**
   * The Combos step's list as recorded for the accept rate, with the list it was recorded from: recorded once per list,
   * as the step first shows it.
   */
  const comboBatch = useRef<{ from: readonly ComboSuggestion[]; batch: RecBatch } | null>(null);
  /** An Add list asked for and not yet in: it is recorded on arrival, under the filter on screen then. */
  const addPending = useRef(false);
  const cutBatch = useRef<{ from: CutResult; batch: RecBatch } | null>(null);
  const replaceRequest = useRef(0);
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
  /** The Combos step's list (`recs.add`'s combos) for the deck it was asked for. */
  const [combosFor, setCombos] = useState<ListFor<readonly ComboSuggestion[]> | null>(null);
  const combosRequest = useRef(0);
  /** Basic lands on their way into the holes (their names are resolved first), or the failure. */
  const [basicsFill, setBasicsFill] = useState<{ round: number; value: Async<null> } | null>(null);
  /**
   * A step past Combos the player asked for from Add or Combos while the deck is under 100, waiting for them to confirm
   * (T076), with what confirming does when it is more than going there (Deck stats' "Fix" opens a line).
   */
  const [leaveAsk, setLeaveAsk] = useState<{ round: number; phase: JourneyPhase; go?: () => void } | null>(null);

  // A new analysis starts a new round; the same deck read again keeps it, with the new reading (commander data after a
  // lookup). Adjusted during render rather than in an effect, so no frame shows the old round.
  let current = round;
  if (analysis && round?.id !== roundId) {
    const stored = resume ? loadJourney(analysis.deck) : null;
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
  // Every choice is kept with the remembered deck, so a refresh can pick the round up again.
  useEffect(() => {
    if (state) saveJourney(state);
  }, [state]);
  const idle: Async<never> = { status: "idle" };
  const add = current && addFor?.round === current.id ? addFor.value : idle;
  const replace = current && replaceFor?.round === current.id ? replaceFor.value : idle;
  const combosList = current && combosFor?.round === current.id ? combosFor.value : idle;

  const overBracketAdds = current && overBracket?.round === current.id ? overBracket.adds : NO_ADDS;
  /** The round whose Finish has played its all-in-line celebration: once a round, not on every return to Finish. */
  const [celebratedRound, setCelebratedRound] = useState<number | null>(null);
  /** Combos this round completed by adding their missing card, from Add or the Combos step: their pieces and result. */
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
  const cards = useMemo(() => {
    const seen = new Map<CardId, CardSummary>();
    for (const { resolution } of lines) if (resolution.status === "resolved") seen.set(resolution.card.id, resolution.card);
    for (const c of analysis?.commanderKey.commanders ?? []) seen.set(c.id, c);
    if (state) for (const c of choiceCards(state)) seen.set(c.id, c);
    return seen;
  }, [lines, analysis, state]);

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
   * copies the deck as it stands lacks; without, the unowned cards the round brought in.
   */
  const spendOf = (
    s: JourneyState,
    entries: readonly DeckEntry[],
    copies: ReadonlyMap<CardId, number> | null,
    owned: (cardId: CardId) => boolean,
  ) => (copies ? missingSpendUsd([...entries, ...companion], copies) : roundSpendUsd(s, owned));
  const spentUsd = state ? spendOf(state, after, ownedCopies, owns) : 0;
  const workingContext = context && deck ? { ...withSpent(context, spentUsd), deck } : null;
  /** The spend once `next` is the deck: a choice ahead of the render, so its cards are read from the choices too. */
  const spendAfter = (next: JourneyState) => {
    const seen = new Map(cards);
    for (const c of choiceCards(next)) seen.set(c.id, c);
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
    }
  }

  /**
   * The Combos step's list for the deck as `next` leaves it: `recs.add`'s combos, computed at any deck size. An Add list
   * made for the same deck already carries them, so it is shown rather than asked for again (`reuseAdd`, false when the
   * settings just changed). Recorded as shown by the step, not here (`comboBatch`).
   */
  async function loadCombos(next: JourneyState, ctx: RecContext | null = context, reuseAdd = true): Promise<void> {
    if (!ctx || !current) return;
    const round = current.id;
    const id = ++combosRequest.current;
    const deck = workingDeck(next);
    const key = deckKey(deck);
    if (reuseAdd && addFor?.round === round && addFor.key === key && addFor.value.status === "ready") {
      setCombos({ round, key, value: { status: "ready", data: addFor.value.data.combos ?? [] } });
      return;
    }
    setCombos({ round, key, value: { status: "loading" } });
    const r = await getApis().recs.add({
      context: { ...withSpent(ctx, spendAfter(next)), deck },
      limitPerCategory: COMBOS_ONLY_ADDS_PER_GROUP,
      excludeCardIds: next.declinedAdds,
    });
    if (id !== combosRequest.current) return;
    setCombos({ round, key, value: r.ok ? { status: "ready", data: r.data.combos ?? [] } : toAsync(r) });
  }

  /**
   * Weaker fits in the deck as `next` leaves it before any swap (`deckBeforeSwaps`), so the list is the same however
   * many swaps are picked from it. Cards swapped earlier in the round that the list no longer names lead it, so every
   * swap stays on the list with its replacement marked. Kept cards stay too: the sitting steps over decided cards as
   * their turn comes, since it deals the list by position and a card vanishing from it would skip the one after it.
   */
  async function loadReplaceTargets(next: JourneyState, ctx: RecContext | null = context): Promise<boolean> {
    if (!ctx || !current) return false;
    const round = current.id;
    const id = ++replaceRequest.current;
    const deck = deckBeforeSwaps(next);
    const key = deckKey(deck);
    const candidates = new Map<CardId, Candidates>();
    setReplace({ round, key, candidates, value: { status: "loading" } });
    setReplaceVersion((v) => v + 1);
    const r = await getApis().recs.cut({ context: { ...ctx, deck } });
    if (id !== replaceRequest.current) return false;
    if (!r.ok) {
      setReplace({ round, key, candidates, value: toAsync(r) });
      return false;
    }
    // Additions and Fix's cards were chosen just now, so they aren't dealt as weaker fits; combo pieces are never dealt.
    const added = new Set<number>([...next.adds.map((c) => c.id), ...next.fixes.map((move) => move.in.id)]);
    const pieces = protectedPiecesOf(next, roundCombos);
    const listed = r.data.suggestions.filter((s) => !added.has(s.card.id) && !pieces.has(s.card.id));
    const named = new Set<number>(listed.map((s) => s.card.id));
    const swapped = next.swaps
      .filter((s) => !named.has(s.target.id))
      .map((s): CutSuggestion => ({ card: s.target, cutScore: 0, reasons: [], severity: "suggested", corpus: null, owned: null }));
    setReplace({ round, key, candidates, value: { status: "ready", data: { ...r.data, suggestions: [...swapped, ...listed] } } });
    return swapped.length === 0 && listed.length === 0;
  }

  /** Whether the Add list on hand was made for the deck as `s` leaves it (or is on its way). */
  const addFresh = (s: JourneyState) =>
    current !== null && addFor?.round === current.id && addFor.key === deckKey(workingDeck(s)) && addFor.value.status !== "error";
  /** Whether the Combos list on hand was made for the deck as `s` leaves it (or is on its way). */
  const combosFresh = (s: JourneyState) =>
    current !== null && combosFor?.round === current.id && combosFor.key === deckKey(workingDeck(s)) && combosFor.value.status !== "error";
  /** Whether the Swap list on hand was made for the deck as `s` leaves it before swaps (or is on its way). */
  const replaceFresh = (s: JourneyState) =>
    current !== null &&
    replaceFor?.round === current.id &&
    replaceFor.key === deckKey(deckBeforeSwaps(s)) &&
    replaceFor.value.status !== "error";

  /**
   * A round opens on its first step, or on the step a resumed round was on, so that step's list is asked for as the
   * round starts (once per round, once the settings are known). The other lists are asked for by the handlers that open
   * their steps; Fix asks for its own pool (`useFix`).
   */
  const startedRound = useRef<number | null>(null);
  useEffect(() => {
    if (!current || !context || startedRound.current === current.id) return;
    startedRound.current = current.id;
    const opening = current.state;
    // A round restored on Swap asks for its targets as the stepper would; Cut deals from the tool's list, Finish needs none.
    if (opening.phase === "replace") {
      queueMicrotask(() => void loadReplaceTargets(opening, context));
      return;
    }
    // A deck at 100 opens on Combos.
    if (opening.phase === "combos") {
      if (!combosFresh(opening)) queueMicrotask(() => void loadCombos(opening, context));
      return;
    }
    if (opening.phase !== "add" || openSlots(opening) === 0 || addFresh(opening)) return;
    // Queued rather than called here: the request sets state, which an effect body must not do synchronously.
    queueMicrotask(() => void loadAdds(opening, context));
  });

  /** The settings changed: every list on hand was made with the old ones, so each is asked for again on the way in. */
  function invalidateLists() {
    // A Combos reply still on its way was asked for with the old settings: it must not land and look current. Add's and
    // Swap's are asked for again (and so superseded) on the way in.
    combosRequest.current++;
    setAdd((prev) => prev && { ...prev, key: null });
    setReplace((prev) => prev && { ...prev, key: null });
    setCombos((prev) => prev && { ...prev, key: null });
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
    if (chosen.phase === "combos") return loadCombos(chosen, ctx, false);
    if (chosen.phase === "replace") await loadReplaceTargets(chosen, ctx);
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

  /** Asks for the list of the step `s` is on, unless the one on hand was made for the same deck. */
  function refreshStep(s: JourneyState) {
    if (s.phase === "add" && openSlots(s) > 0 && !addFresh(s)) void loadAdds(s);
    if (s.phase === "combos" && !combosFresh(s)) void loadCombos(s);
    if (s.phase === "replace" && !replaceFresh(s)) void loadReplaceTargets(s);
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
    if (leaving === "cut" && phase !== "cut") recordCuts(next);
    // The Add, Combos and Replace lists depend on everything chosen before them, so they are asked for on the way in,
    // unless the one on hand was made for the same deck: then the player picks up where they left off. A full deck has
    // no room to add, so Add asks for nothing.
    if (phase === "add" && openSlots(next) > 0 && !addFresh(next)) void loadAdds(next);
    if (phase === "combos" && !combosFresh(next)) void loadCombos(next);
    // Nothing to swap: the round goes straight on to Finish rather than stop on an empty step (T102). Only as the
    // list arrives on the way in, so a player who comes back to Swap later sees it empty instead of being sent away.
    if (phase === "replace" && !replaceFresh(next))
      void loadReplaceTargets(next).then((empty) => {
        if (empty && latest.current?.state.phase === "replace") apply({ type: "goto", phase: "review" });
      });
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
  /**
   * Combos the deck as `s` leaves it is still one card short of: their card not held nor passed on this round, and
   * every piece still held (a Combos pair may have taken out a piece of another listed combo).
   */
  const combosLeft = (list: readonly ComboSuggestion[], s: JourneyState | null = state): ComboSuggestion[] =>
    s
      ? list.filter(
          (c) => !s.declinedAdds.includes(c.card.id) && copiesInDeck(s, c.card.id) === 0 && c.pieceIds.every((id) => holds(s, id)),
        )
      : [];
  /** The combos Add's list on hand carries: what Add's Next goes by (Combos, or straight to Fix when there are none). */
  const addCombos = add.status === "ready" ? combosLeft(add.data.combos ?? []) : [];
  /** The Combos step's list, less the combos the round has completed since. */
  const stepCombos = combosList.status === "ready" ? combosLeft(combosList.data) : [];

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
    const combo = [...stepCombos, ...addCombos].find((c) => c.card.id === card.id);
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
    if (next) afterAdding(next);
  }

  /**
   * After Add put cards in: the list is asked for again while there is room; the card that fills the last slot moves
   * the round on, as Add's Next would (Combos, or Fix when the deck is known to have none), whatever step the round
   * reached before. A full Add the player reopens through the stepper stays put (`StepDone`).
   */
  function afterAdding(next: JourneyState) {
    if (openSlots(next) > 0) void loadAdds(next);
    else if (next.phase === "add") goTo(addNextPhaseFor(next));
  }

  /**
   * A card taken on the Combos step, recorded against the combo list: added like any other under 100; at 100 swapped in
   * for `out` as one Fix move on the combo's own line (`COMBO_LINE`), which one Undo takes back. The card taken out logs
   * nothing. Either way the combo's pieces are protected from the steps that follow. The list is not asked for again:
   * the combo leaves it as its card joins the deck, and the rest still stand.
   */
  function acceptCombo(card: CardSummary, out?: CardSummary) {
    const ctx = workingContext ?? context;
    if (ctx && comboBatch.current) {
      recordDecision(comboBatch.current.batch, card.id, true, ctx, stepCombos.find((c) => c.card.id === card.id)?.score);
    }
    noteCompleted(card);
    apply(out ? { type: "fix", move: { line: COMBO_LINE, in: card, out } } : { type: "add", card });
  }

  /**
   * The Combos step's list as shown, recorded once per list (T065) when the step first has it on screen, however the
   * step was reached (Next, the stepper, Deck stats, a round opening on it), so accepts on a full deck count too.
   */
  useEffect(() => {
    if (state?.phase !== "combos" || combosList.status !== "ready" || !workingContext) return;
    if (comboBatch.current?.from === combosList.data) return;
    comboBatch.current = {
      from: combosList.data,
      batch: recordShown(
        "add",
        stepCombos.map((c) => c.card.id),
        workingContext,
      ),
    };
  });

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
    if (next) afterAdding(next);
  }

  // ── Stepper ────────────────────────────────────────────────────────────────────────────────────────────────────
  /** The steps this round runs, by the deck it started from. */
  const phases = state ? roundPhases(state) : [];

  /**
   * Going from Add or Combos to Fix or later while the deck is under 100 asks first, since Fix and Swap trade one card
   * for one and leave it short; Add to Combos never asks, since Combos adds cards too. True when it asked instead of
   * going; `go` is what confirming does, when it is more than going to `phase`.
   */
  function askBeforeLeavingShort(phase: JourneyPhase, go?: () => void): boolean {
    if (!current || !state || openSlots(state) === 0) return false;
    if ((state.phase !== "add" && state.phase !== "combos") || phaseIndex(phase) <= phaseIndex("combos")) return false;
    setLeaveAsk({ round: current.id, phase, ...(go ? { go } : {}) });
    return true;
  }

  /** The current step's Next: what its own button does. */
  function nextStep() {
    if (!state) return;
    const next = nextPhase(state);
    if (!next) return;
    if (state.phase === "cut") finishCuts();
    else if (!askBeforeLeavingShort(next)) goTo(next);
  }

  /**
   * The combos known for the deck as it stands: the Combos step's list when it was made for this deck, else the combos
   * Add's list carries; null while neither is known (Combos then finds out on the way in).
   */
  const combosOnHandFor = (s: JourneyState | null): readonly ComboSuggestion[] | null =>
    s && combosFresh(s) && combosList.status === "ready"
      ? combosLeft(combosList.data, s)
      : add.status === "ready"
        ? combosLeft(add.data.combos ?? [], s)
        : null;
  const combosOnHand = combosOnHandFor(state);
  /** Where Add's Next goes from the deck as `s` leaves it: straight to Fix when it is known to have no combos, else Combos. */
  const addNextPhaseFor = (s: JourneyState): JourneyPhase => {
    const known = combosOnHandFor(s);
    return known !== null && known.length === 0 && roundPhases(s).includes("fix") ? "fix" : "combos";
  };
  const addNextPhase: JourneyPhase = state ? addNextPhaseFor(state) : "combos";

  /** Add's own Next, and where Add goes by itself once the deck reaches 100: Combos, or Fix when there are none. */
  function addNext() {
    if (!state || state.phase !== "add") return;
    if (!askBeforeLeavingShort(addNextPhase)) goTo(addNextPhase);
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
    if (to <= at) return true;
    if (state.phase === "cut" && cutsOwed > 0) return false;
    // Combos holds nothing the steps after it are asked for against: the step past it opens as the next one does.
    if (to === at + 1 || (phases[at + 1] === "combos" && to === at + 2)) return true;
    if (phaseIndex(phase) > phaseIndex(state.reached)) return false;
    return replaceFresh(state.phase === "cut" ? pendingCuts.reduce(journeyReducer, state) : state);
  }

  /** A step chosen in the stepper: the next step is the current one's Next; another goes there directly. */
  function select(phase: JourneyPhase) {
    if (!state || !canOpen(phase)) return;
    const at = phases.indexOf(state.phase);
    const to = phases.indexOf(phase);
    if (to === at + 1) nextStep();
    else if (!(to > at && askBeforeLeavingShort(phase))) goTo(phase, ...(state.phase === "cut" && to > at ? pendingCuts : []));
  }

  const asking =
    current !== null && (state?.phase === "add" || state?.phase === "combos") && openSlots(state) > 0 && leaveAsk?.round === current.id;
  const leaving = asking ? leaveAsk.phase : null;
  // An ask the deck outgrew (it reached 100, or the round moved on) is dropped, so it can't come back on its own.
  if (leaveAsk !== null && leaving === null) setLeaveAsk(null);

  /** The Combos step on screen with nothing on it: "Keep adding" there goes back to Add's cards. */
  const combosEmpty = state?.phase === "combos" && combosList.status === "ready" && stepCombos.length === 0;

  // ── Replace ────────────────────────────────────────────────────────────────────────────────────────────────────
  /** Weaker fits in the deck as it now stands, each dealt with a replacement (kept ones left out when they load). */
  const replaceTargets: CutSuggestion[] =
    replace.status === "ready" ? replace.data.suggestions.filter((s) => s.severity === "suggested") : [];

  // ── Result ─────────────────────────────────────────────────────────────────────────────────────────────────────
  /** The decklist the round ends with, for committing (save) and export. */
  function resultText(): string | null {
    // A printing a line named stays on it (v51), so committing the round keeps its art.
    return deck ? decklistFor(deck, (id) => cards.get(id)?.name ?? null, listedPrintings(lines)) : null;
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
      /** Asks before `go` when it leaves a deck under 100 for Fix or later (Deck stats' "Fix"); true when it asked. */
      askBefore: askBeforeLeavingShort,
      confirmLeave: () => {
        const go = asking ? leaveAsk.go : undefined;
        setLeaveAsk(null);
        if (go) go();
        else if (leaving) goTo(leaving);
      },
      cancelLeave: () => {
        setLeaveAsk(null);
        if (combosEmpty && phases.includes("add")) goTo("add");
      },
    },
    deck,
    workingContext,
    /** What the round counts as spent (T091): with a collection, the copies the deck lacks (T102). */
    spentUsd,
    cards,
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
      landsShort,
      accept: acceptAdd,
      pass: passAdd,
      /** Add's Next: Combos, or straight to Fix when the deck is known to have none. */
      next: addNext,
      /** The step Add's Next goes to. */
      nextPhase: addNextPhase,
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
    combos: {
      /** The step's list as asked for: loading, failed (with `retry`) or in. */
      state: combosList,
      /** Cards that finish a combo the deck is one card short of, less the ones the round completed or passed on. */
      list: stepCombos,
      /** Takes a combo's card: added under 100; at 100 swapped in for the card going out (the step's pair). */
      accept: acceptCombo,
      /** Asks for the list again after a failure. */
      retry: () => {
        const s = latest.current?.state;
        if (s) void loadCombos(s, context, false);
      },
      /** How many combos the last list for the deck had (Deck stats' "Find combos"); 0 while none is known. */
      count: combosOnHand?.length ?? stepCombos.length,
      /** Opens the step, as the stepper would (Deck stats' "Find combos"). */
      open: () => select("combos"),
      /** A collection is applied: the step splits Collection Ready Combos from Combo Upgrades. */
      hasCollection: context !== null && context.ownership !== null,
    },
    replace: {
      state: replace,
      targets: replaceTargets,
      /** Keeps a card the Replace phase dealt, so coming back to the phase doesn't deal it again. */
      keep: (cardId: CardId) => void apply({ type: "keepInReplace", cardId }),
      /** Changes each time the targets are asked for again. */
      version: replaceVersion,
      /** Replacements already fetched for this list, by card, for every sitting over it. */
      candidates: current && replaceFor?.round === current.id ? replaceFor.candidates : undefined,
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
  };
}

export type DeckJourney = ReturnType<typeof useDeckJourney>;
