"use client";

import { useRef, useState } from "react";
import type { ApiError, Bracket, BuildResult, CardId, CardSummary, CommanderMatch, DeckInput } from "@mtg/core/contract";
import { defaultIncludeGameChangers } from "@mtg/core/commander";
import { dealFullTable, ownedCounts, seatCommanders, type SeatCandidate } from "@mtg/core/collection";
import { getFreeCopiesAction } from "@/app/game-night/actions";
import type { CollectionSource } from "@/components/collection/use-collection-source";
import { buildEntries } from "@/components/deck/build/use-deck-build";
import { deckNameFor } from "@/components/decks/save-deck-button";
import { callAction } from "@/lib/api/call-action";
import { getApis } from "@/lib/api/client";
import { commandersIdentity } from "@/lib/cards";
import { reportClientError } from "@/lib/client-error-report";
import type { Seat, TableDeck } from "@/lib/game-night";
import { countStep } from "@/lib/steps";

/** Key cards shown for a deck: one row on a phone. */
const KEY_CARDS = 5;
const DEAL_FAILED = "Couldn't deal the decks. Try again in a moment.";

/** A commander from Discover that could take a seat. */
export interface Candidate extends SeatCandidate {
  match: CommanderMatch;
}

export interface DealtDeck extends Seat {
  save: TableDeck;
  candidate: Candidate;
  result: BuildResult;
}

export type TableState =
  | { status: "idle" }
  | { status: "dealing" }
  /** `shortBy`: the cards a deck left off the table was short of, when fewer came out than were asked for. */
  | {
      status: "ready";
      decks: DealtDeck[];
      asked: number;
      shortBy: number | null;
      /** The commanders with a free copy, any of which could take a seat. */
      options: Candidate[];
      /** Why the deal after this one failed; its table stays. */
      message?: string;
    }
  | { status: "error"; message: string };

class BuildFailed extends Error {
  constructor(readonly error: ApiError) {
    super(error.message);
  }
}

const candidateOf = (match: CommanderMatch): Candidate => ({
  slug: match.slug,
  commanders: match.commanders.map((card) => card.id),
  identity: commandersIdentity(match.commanders) as Candidate["identity"],
  match,
});

/** The cards that say what the deck is about: those its commander's decks favor, then the build's best nonland cards. */
function keyCards({ match }: Candidate, result: BuildResult): CardSummary[] {
  const picks = result.groups.filter((group) => group.category !== "land").flatMap((group) => group.cards);
  const inDeck = new Map(picks.map(({ card }) => [card.id, card] as const));
  const favored = match.signature.flatMap(({ card }) => inDeck.get(card.id) ?? []);
  const best = [...picks].sort((a, b) => b.score.total - a.score.total).map(({ card }) => card);
  return [...new Map([...favored, ...best].map((card) => [card.id, card])).values()].slice(0, KEY_CARDS);
}

/** The copies the player can deal from: a browser collection's, or an account's less those in its built decks. */
async function loadFree(source: CollectionSource): Promise<Map<number, number>> {
  if (source.kind === "browser") return new Map(ownedCounts(source.collection.rows));
  const result = await callAction(() => getFreeCopiesAction());
  if (!result.ok) throw new BuildFailed(result.error);
  return new Map(result.data);
}

/**
 * Deals tables from the collection behind `source`. The commanders come from Discover's matches: `deal` seats the best
 * ones not dealt yet, so dealing again brings a different table until the list runs out, and `replace` gives one seat
 * another commander and deals its table again, since the others may now hold cards it frees.
 */
export function useGameNight(source: CollectionSource, matches: readonly CommanderMatch[]) {
  const [state, setState] = useState<TableState>({ status: "idle" });
  const latest = useRef(0);
  const free = useRef<{ source: CollectionSource; copies: Map<number, number> } | null>(null);
  /** Commanders already dealt, so another deal brings new ones. */
  const seen = useRef(new Set<string>());
  const candidates = matches.map(candidateOf);

  async function run(seats: number, bracket: Bracket, pick: (open: Candidate[]) => Candidate[]) {
    const id = ++latest.current;
    const before = state.status === "ready" && state.decks.length > 0 ? state : null;
    setState({ status: "dealing" });
    try {
      if (free.current?.source !== source) free.current = { source, copies: await loadFree(source) };
      const { copies } = free.current;
      if (id !== latest.current) return;
      const options = candidates.filter((c) => c.commanders.every((card) => (copies.get(card) ?? 0) > 0));
      const table = pick(options);
      const {
        seats: seated,
        dealt,
        shortBy,
      } = await dealFullTable(
        table,
        copies,
        async (seat, left) => {
          const result = await getApis().recs.build({
            context: {
              deck: { commanders: [...seat.commanders] as CardId[], cards: [] },
              bracket,
              bracketSource: "user",
              includeGameChangers: defaultIncludeGameChangers(bracket),
              ownership: {
                kind: "session",
                catalogEpoch: source.kind === "browser" ? source.collection.catalogEpoch : "",
                ownedCardIds: [...left.keys()] as CardId[],
                quantities: [...left.values()],
              },
              ownershipMode: "only",
            },
            fill: "none",
          });
          if (!result.ok) throw new BuildFailed(result.error);
          const cards = result.data.groups.flatMap((group) => group.cards);
          return { build: result.data, picks: cards.map(({ card, score }) => ({ cardId: card.id, score: score.total })) };
        },
        (build) => build.feasibility.open,
      );
      if (id !== latest.current) return;
      const decks = dealt.flatMap(({ build: result }, at): DealtDeck[] => {
        const candidate = seated[at];
        if (!candidate) return [];
        const { commanders } = candidate.match;
        const deck: DeckInput = { commanders: commanders.map((card) => card.id), cards: buildEntries(result) };
        const name = deckNameFor(commanders);
        return [
          {
            key: candidate.slug,
            name,
            commanders,
            bracket: `Estimated bracket ${result.estimatedBracket}`,
            keyCards: keyCards(candidate, result),
            save: { name, deck, bracket },
            candidate,
            result,
          },
        ];
      });
      for (const seat of table) seen.current.add(seat.slug);
      if (decks.length > 0) countStep("game_night_dealt");
      setState({ status: "ready", decks, asked: seats, shortBy, options });
    } catch (error) {
      // The server files a failed build itself; anything else is this page's own.
      if (!(error instanceof BuildFailed)) reportClientError("gameNight.deal", error, { context: { seats } });
      if (id !== latest.current) return;
      const message = error instanceof BuildFailed ? error.message : DEAL_FAILED;
      setState(before ? { ...before, message } : { status: "error", message });
    }
  }

  const deal = (seats: number, bracket: Bracket) =>
    run(seats, bracket, (open) => {
      const fresh = open.filter((c) => !seen.current.has(c.slug));
      if (fresh.length >= seats) return seatCommanders(fresh, seats);
      // The list has run out: start it again rather than deal a short table.
      seen.current.clear();
      return seatCommanders(open, seats);
    });

  const replace = (decks: readonly DealtDeck[], key: string, slug: string, bracket: Bracket) =>
    run(decks.length, bracket, (open) => {
      const next = open.find((c) => c.slug === slug);
      return decks.map((deck) => (deck.key === key && next ? next : deck.candidate));
    });

  return { state, deal, replace };
}
