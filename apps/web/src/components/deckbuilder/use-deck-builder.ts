"use client";

import { useRef, useState } from "react";
import type { CardId, CardSummary, DeckInput, RecContext } from "@mtg/core/contract";
import {
  addCard,
  companionOf,
  copiesOf,
  deckSize,
  makeCommander,
  removeCard,
  removeCompanion,
  setCompanion,
  setQuantity,
  swapCard,
} from "@mtg/core/journey";
import { groupDeck, type DeckEntry } from "@mtg/core/scoring";
import { getApis } from "@/lib/api/client";
import { displayName } from "@/lib/cards";
import type { SwapState } from "@/components/deck/use-deck-tool";

/** Edits Undo can step back through. Each keeps a copy of the whole deck: plenty for a long session, never unbounded. */
const HISTORY_LIMIT = 100;

type Revision = {
  deck: DeckInput;
  edit: string;
};

/**
 * The deck being built: its cards, the edits, and the replacement sheet. Persistence and analysis belong to whoever
 * hosts the builder (the saved deck's edit page writes to the account; the deck tool writes to its decklist), so every
 * edit is reported through `onChange` and nothing is saved here.
 */
export function useDeckBuilder({
  initialDeck,
  initialCards,
  onChange,
}: {
  initialDeck: DeckInput;
  initialCards: readonly CardSummary[];
  onChange: (deck: DeckInput, cards: ReadonlyMap<CardId, CardSummary>) => void;
}) {
  // Keep the summaries for all edits, including cards temporarily out of the deck. A search result
  // should never overwrite the art on a card that came from the original list.
  const [cards, setCards] = useState<ReadonlyMap<CardId, CardSummary>>(() => new Map(initialCards.map((c) => [c.id, c])));
  const [{ revisions, index, announcement }, setHistory] = useState<{ revisions: Revision[]; index: number; announcement: string }>({
    revisions: [{ deck: initialDeck, edit: "" }],
    index: 0,
    announcement: "",
  });
  const { deck } = revisions[index]!;
  const [swap, setSwap] = useState<SwapState | null>(null);
  const swapRequest = useRef(0);

  function apply(next: DeckInput, edit: string, seen?: CardSummary) {
    if (next === deck) return;
    const known = seen && !cards.has(seen.id) ? new Map(cards).set(seen.id, seen) : cards;
    if (known !== cards) setCards(known);
    const kept = revisions.slice(Math.max(0, index + 1 - HISTORY_LIMIT), index + 1);
    setHistory({ revisions: [...kept, { deck: next, edit }], index: kept.length, announcement: "" });
    onChange(next, known);
  }

  function restore(offset: -1 | 1) {
    const next = revisions[index + offset];
    if (!next || swap) return;
    const announcement = offset === -1 ? `Undid ${revisions[index]!.edit}` : `Redid ${next.edit}`;
    setHistory({ revisions, index: index + offset, announcement });
    onChange(next.deck, cards);
  }

  const main: DeckEntry[] = deck.cards.flatMap((c) => {
    const card = c.section === "main" ? cards.get(c.cardId) : undefined;
    return card ? [{ card, quantity: c.quantity }] : [];
  });
  const commanders = deck.commanders.flatMap((id) => {
    const card = cards.get(id);
    return card ? [card] : [];
  });
  /** The companion, beside the 100 (T126); null when the deck has none or its card isn't known yet. */
  const companionId = companionOf(deck);
  const companion = companionId === undefined ? null : (cards.get(companionId) ?? null);

  /** Replacements for a card, against the deck as it stands. `context` supplies the bracket and Game Changer choice. */
  async function openSwap(target: CardSummary, context: RecContext) {
    const id = ++swapRequest.current;
    setSwap({ targetCardId: target.id, result: { status: "loading" } });
    const r = await getApis().recs.swap({ context: { ...context, deck }, targetCardId: target.id });
    if (id !== swapRequest.current) return;
    setSwap({ targetCardId: target.id, result: r.ok ? { status: "ready", data: r.data } : { status: "error", message: r.error.message } });
  }

  function closeSwap() {
    swapRequest.current++;
    setSwap(null);
  }

  return {
    deck,
    cards,
    commanders,
    companion,
    main,
    groups: groupDeck(main, "type"),
    size: deckSize(deck),
    undo: index > 0 ? () => restore(-1) : undefined,
    redo: index + 1 < revisions.length ? () => restore(1) : undefined,
    undoLabel: index > 0 ? revisions[index]!.edit : undefined,
    redoLabel: revisions[index + 1]?.edit,
    announcement,
    add: (card: CardSummary) => apply(addCard(deck, card), `adding ${displayName(card)}`, card),
    setQuantity: (card: CardSummary, quantity: number) => {
      if (quantity !== copiesOf(deck, card.id))
        apply(setQuantity(deck, card, quantity), `changing the number of ${displayName(card)} cards`);
    },
    remove: (card: CardSummary) => apply(removeCard(deck, card.id), `removing ${displayName(card)}`),
    makeCommander: (card: CardSummary, mode: "replace" | "partner") =>
      apply(makeCommander(deck, card, mode), `making ${displayName(card)} a commander`, card),
    /** Makes a card the companion, replacing any other; a card in the 99 moves out of it. */
    setCompanion: (card: CardSummary) => apply(setCompanion(deck, card), `making ${displayName(card)} the companion`, card),
    removeCompanion: () => apply(removeCompanion(deck), "removing the companion"),
    swapIn: (target: CardSummary, replacement: CardSummary) => {
      apply(swapCard(deck, target, replacement), `replacing ${displayName(target)} with ${displayName(replacement)}`, replacement);
      closeSwap();
    },
    swap,
    openSwap,
    closeSwap,
  };
}

export type DeckBuilderState = ReturnType<typeof useDeckBuilder>;
