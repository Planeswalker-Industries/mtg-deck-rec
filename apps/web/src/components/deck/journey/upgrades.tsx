"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { cn } from "cn";
import { ChevronDown } from "lucide-react";
import type {
  AddResult,
  CardId,
  CardSummary,
  CorpusEvidence,
  CutResult,
  DeckAnalysis,
  DeckInput,
  RecContext,
  Result,
} from "@mtg/core/contract";
import {
  deckBeforeUpgrades,
  deckKey,
  roundAddedIds,
  tallyCache,
  upgradeSwaps,
  type DeckStatsReport,
  type JourneyState,
  type JourneySwap,
} from "@mtg/core/journey";
import {
  DEFAULT_UPGRADES_LIMIT,
  keptCards,
  playedUpgrades,
  roleSurplus,
  upgradeSetProblem,
  upgradesThatHold,
  type PlayedUpgrade,
  type UpgradeDeck,
  type UpgradeSetProblem,
} from "@mtg/core/shop";
import { PriceTag } from "@/components/cards/buy-price";
import { SourceLinks } from "@/components/cards/deck-sources";
import { SwapPair, SwapPairLoading } from "@/components/cards/swap-pair";
import type { ShoppingCart } from "@/components/decks/use-shopping-cart";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { ErrorText } from "@/components/ui/error-text";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Sheet } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { Tip } from "@/components/ui/tip";
import { getApis } from "@/lib/api/client";
import { useCardTagsRequest } from "@/lib/card-tags";
import { displayName } from "@/lib/cards";
import { ADDS_PER_TYPE, FOCUS_RING, PHONE_HIT_AREA, SECTION_TITLE, TIP_TEXT } from "@/lib/constants";
import { formatUsd } from "@/lib/format";
import { deckStatsReport } from "../deck-stats/use-deck-stats";
import { upgradeContext } from "./upgrade-context";
import type { DeckJourney } from "./use-deck-journey";

/** The totals a player can hold all the upgrades to; "any" holds them to none. */
const UPGRADE_BUDGETS = [5, 10, 25, "any"] as const;
type UpgradeBudget = (typeof UPGRADE_BUDGETS)[number];
/** A first guess at the total a player with a finished deck would spend, to be tested. */
const DEFAULT_UPGRADE_BUDGET_USD: UpgradeBudget = 10;

type Answer = [Result<AddResult>, Result<CutResult>];
/** A deck read for the checks; null when that failed. */
type ReadDeck = { analysis: DeckAnalysis; stats: DeckStatsReport } | null;

/** One swap on offer. The play rates are missing only for a pick whose cards the lists no longer name. */
interface Offer {
  card: CardSummary;
  target: CardSummary;
  evidence: CorpusEvidence | null;
  targetEvidence: CorpusEvidence | null;
}

type Pair = Pick<Offer, "card" | "target">;
const pairKey = (pair: Pair) => `${pair.target.id}>${pair.card.id}`;
const pairOf = (swap: JourneySwap): Pair => ({ card: swap.replacement, target: swap.target });

/** Cards the player took out or passed on this round: never offered back. */
const turnedDown = (state: JourneyState): CardId[] => [
  ...new Set([
    ...state.declinedAdds,
    ...state.declinedSwaps.map((d) => d.replacementId),
    ...state.cuts.map((c) => c.id),
    ...state.fixes.map((f) => f.out.id),
    ...state.swaps.filter((s) => !s.upgrade).map((s) => s.target.id),
  ]),
];

/**
 * Finish's offer of upgrades, the round's last decision, under "Deck Complete!" and before the cart: cards decks with
 * this commander run that the player doesn't own, each beside a card those decks run less (`playedUpgrades`), the set
 * checked against the deck with all of them in it (`upgradesThatHold`). They are found for the deck as every other step
 * left it, so picking one changes neither the rest nor their order.
 *
 * A pick is a swap of the round: the card goes in for the one beside it, onto the cart and its total, and Undo, Changes,
 * the decklist and a save all follow. Unticking takes it back. Closed until the player asks, and nothing is read before
 * then.
 */
export function Upgrades({
  journey,
  state,
  analysis,
  context,
  topdeck,
  cart,
  open,
  onOpenChange,
}: {
  journey: DeckJourney;
  state: JourneyState;
  /** The analysis of the deck the round started from: read again only once the round changed the deck. */
  analysis: DeckAnalysis;
  /** The round's settings; its deck is replaced by the one the upgrades are for. */
  context: RecContext;
  /** TopDeck.gg's decks count in the play rates, so it is credited. */
  topdeck: boolean;
  /** The round's cart, which a pick joins: its store prices the tiles. */
  cart: ShoppingCart;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [budget, setBudget] = useState<UpgradeBudget>(DEFAULT_UPGRADE_BUDGET_USD);
  const [attempt, setAttempt] = useState(0);
  const base = useMemo(() => deckBeforeUpgrades(state), [state]);
  const baseKey = deckKey(base);
  /** Answers by deck and budget, so switching back reads nothing twice. A failure isn't kept. */
  const answers = useRef(new Map<string, Promise<Answer>>());
  /** Decks read for the checks, so a set is analyzed once. A failure isn't kept. */
  const decks = useRef(new Map<string, Promise<ReadDeck>>());
  const capUsd = budget === "any" ? undefined : budget;

  function readDeck(deck: DeckInput, incoming: readonly CardSummary[]): Promise<ReadDeck> {
    const key = deckKey(deck);
    const kept = decks.current.get(key);
    if (kept) return kept;
    const known = new Map([...journey.cards, ...incoming.map((card) => [card.id, card] as const)]);
    const asked: Promise<Result<DeckAnalysis>> =
      key === deckKey(analysis.deck) ? Promise.resolve({ ok: true, data: analysis }) : getApis().actions.analyzeDeck({ deck });
    const read = asked.then((answer): ReadDeck => {
      const stats = answer.ok
        ? deckStatsReport(tallyCache(), {
            analysis: answer.data,
            entries: deck.cards.flatMap((e) => {
              const card = e.section === "main" ? known.get(e.cardId) : undefined;
              return card ? [{ card, quantity: e.quantity }] : [];
            }),
            bracket: context.bracket,
            competitive: context.competitive,
          })
        : null;
      if (answer.ok && stats) return { analysis: answer.data, stats };
      decks.current.delete(key);
      return null;
    });
    decks.current.set(key, read);
    return read;
  }

  /** What is wrong with the deck once all of `set` is swapped in; undefined when it couldn't be read. */
  async function problemOf(set: readonly Pair[]): Promise<UpgradeSetProblem | null | undefined> {
    const out = new Set(set.map((u) => u.target.id));
    const swapped: DeckInput = {
      commanders: base.commanders,
      cards: [
        ...base.cards.filter((e) => e.section !== "main" || !out.has(e.cardId)),
        ...set.map((u) => ({ cardId: u.card.id, quantity: 1, section: "main" as const })),
      ],
    };
    const cards = set.map((u) => u.card);
    const [before, after] = await Promise.all([readDeck(base, []), readDeck(swapped, cards)]);
    return before && after ? upgradeSetProblem(context.bracket, deckRead(before), deckRead(after)) : undefined;
  }

  function load(): Promise<Answer> {
    const key = `${baseKey}|${budget}`;
    const kept = answers.current.get(key);
    if (kept) return kept;
    const { recs } = getApis();
    const asked = upgradeContext(context, base, capUsd);
    const answer: Promise<Answer> = Promise.all([
      recs.add({ context: asked, limitPerCategory: ADDS_PER_TYPE, excludeCardIds: turnedDown(state) }),
      recs.cut({ context: asked }),
    ]);
    answers.current.set(key, answer);
    void answer.then(([add, cut]) => {
      if (!add.ok || !cut.ok) answers.current.delete(key);
    });
    return answer;
  }

  return (
    <Sheet as="div" padding="compact" inset className="xl:col-start-1">
      <details open={open} onToggle={(e) => onOpenChange(e.currentTarget.open)} className="group/upgrades">
        <summary
          className={`${FOCUS_RING} flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 marker:content-none [&::-webkit-details-marker]:hidden`}
        >
          <h3 className={SECTION_TITLE}>Upgrades</h3>
          <ChevronDown aria-hidden className="size-5 shrink-0 text-primary transition-transform group-open/upgrades:rotate-180" />
        </summary>
        {open && (
          <div className="@container mt-4 flex flex-col gap-4">
            <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
              <div className="flex w-full flex-col gap-1 sm:w-fit">
                <p className="text-sm font-semibold">
                  <Tip
                    content={budgetNote(capUsd !== undefined, context.budget?.cardCapUsd)}
                    className={cn(TIP_TEXT, PHONE_HIT_AREA, "rounded-sm")}
                  >
                    Total budget
                  </Tip>
                </p>
                <SegmentedControl
                  label="Total budget"
                  options={UPGRADE_BUDGETS.map((value) => ({ value, label: value === "any" ? "Any" : `$${value}` }))}
                  value={budget}
                  onChange={setBudget}
                  className="w-full [&>button]:flex-1 sm:w-fit"
                />
              </div>
              <p className="text-sm text-muted-foreground">
                Decks: <SourceLinks topdeck={topdeck} />
              </p>
            </div>
            <UpgradeOffers
              key={`${baseKey}|${budget}|${attempt}`}
              state={state}
              load={load}
              readBase={() => readDeck(base, [])}
              problemOf={problemOf}
              onRetry={() => setAttempt((n) => n + 1)}
              totalCapUsd={capUsd}
              store={cart.store}
              onPick={({ target, card }, on) => {
                if (!on) return journey.dispatch({ type: "unswap", targetId: target.id });
                journey.dispatch({ type: "swap", target, replacement: card, upgrade: true });
                // Picked again after its line was taken off the cart: it is to be bought after all.
                cart.restore(card.id);
              }}
            />
          </div>
        )}
      </details>
    </Sheet>
  );
}

type Read =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "done"; add: AddResult; cut: CutResult; deck: NonNullable<ReadDeck> };

/**
 * As many across as the sheet has room for, each pair's cards large enough to know by their art. A control reached by
 * keyboard scrolls clear of the docked Deck stats bar.
 */
const TILES = "grid grid-cols-[repeat(auto-fill,minmax(min(100%,17rem),1fr))] gap-3 sm:gap-4 max-lg:[&_:is(input,button)]:scroll-mb-24";
/** A swap's tile: a bordered box with no fill, all of it its checkbox's label. */
const TILE = "flex w-full flex-col gap-3 rounded-lg border border-primary/45 p-3 sm:p-4";
const TILE_PICK = cn(
  "group/swap cursor-pointer transition-[border-color,box-shadow] duration-180 ease-table hover:border-primary",
  // Picked: the espresso edge every selected thing wears.
  "has-checked:border-primary has-checked:ring-2 has-checked:ring-primary has-checked:ring-inset",
  // The box's own focus mark, drawn round all it picks.
  "has-[input:focus-visible]:outline-2 has-[input:focus-visible]:outline-offset-2 has-[input:focus-visible]:outline-primary",
);
/** The foot of a tile: the pick on the left, what the card costs on the right. */
const TILE_FOOT = "mt-auto flex min-h-10 items-center justify-between gap-3 border-t border-seam pt-3";

/** What the budget counts, behind its heading. */
const budgetNote = (capped: boolean, cardCapUsd: number | undefined) =>
  `For all the swaps together, ${capped ? "by TCGplayer's estimates " : ""}before shipping and tax.${cardCapUsd ? ` Up to ${formatUsd(cardCapUsd)} a card.` : ""}`;

/** Said when the deck couldn't be read, so nothing can be checked against its roles and combos. */
const DECK_UNREAD = "Couldn't check the deck for upgrades. Try again in a moment.";

/** A deck as the set check reads it. */
const deckRead = ({ analysis, stats }: NonNullable<ReadDeck>): UpgradeDeck => ({
  estimatedBracket: analysis.estimatedBracket,
  combos: analysis.combos,
  roles: stats.stats.filter((line) => line.group === "roles"),
});

/** What the picked mix does to the deck, where the whole set would have held. */
const MIX_PROBLEM: Record<UpgradeSetProblem, string> = {
  bracket: "These swaps on their own take the deck above its bracket.",
  combo: "These swaps on their own complete a combo above the deck's bracket.",
  role: "These swaps on their own leave the deck short on a role.",
};

/** Why nothing is recommended, in one plain line. */
function noneReason(tooFewDecks: boolean, qualified: number, totalCapUsd: number | undefined): string {
  if (tooFewDecks) return "Not enough decks with this commander to suggest upgrades yet.";
  if (qualified > 0) {
    return totalCapUsd === undefined
      ? "The cards that qualified would not keep the deck in its bracket or its roles."
      : `Nothing worth adding fits within ${formatUsd(totalCapUsd)} in total and keeps the deck as sound.`;
  }
  return "Decks with this commander don't run anything you don't own much more often than a card it could replace.";
}

/** The upgrades for one deck and one total, read when it appears: give it a new `key` for another. */
function UpgradeOffers({
  state,
  load,
  readBase,
  problemOf,
  onRetry,
  totalCapUsd,
  store,
  onPick,
}: {
  state: JourneyState;
  load: () => Promise<Answer>;
  /** The deck without its picked upgrades. */
  readBase: () => Promise<ReadDeck>;
  problemOf: (set: readonly Pair[]) => Promise<UpgradeSetProblem | null | undefined>;
  /** Remounts the panel, which reads again whatever failed. */
  onRetry: () => void;
  totalCapUsd: number | undefined;
  /** The store the cart's Buy opens on. */
  store: ShoppingCart["store"];
  onPick: (pair: Pair, on: boolean) => void;
}) {
  const [read, setRead] = useState<Read>({ status: "loading" });
  /**
   * The upgrades already in the deck as the panel opened (another budget, back on Finish, a reload): they lead the
   * offer and count toward the total. Held from then, so a tick never moves a tile.
   */
  const [held] = useState<readonly Pair[]>(() => upgradeSwaps(state).map(pairOf));
  /** Cards the round put in were the player's choice just now, so none is offered to go out. */
  const [chosenThisRound] = useState(() => roundAddedIds({ ...state, swaps: state.swaps.filter((s) => !s.upgrade) }));
  useEffect(() => {
    let live = true;
    void Promise.all([load(), readBase()]).then(([[add, cut], deck]) => {
      if (!live) return;
      if (!add.ok) setRead({ status: "error", message: add.error.message });
      else if (!cut.ok) setRead({ status: "error", message: cut.error.message });
      else if (!deck) setRead({ status: "error", message: DECK_UNREAD });
      else setRead({ status: "done", add: add.data, cut: cut.data, deck });
    });
    return () => {
      live = false;
    };
    // Once per mount: the key names the deck and the budget it was read for.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Which cut cards are mass removal: read only once the section is open, and only for the cuts.
  const cutIds = useMemo(() => (read.status === "done" ? read.cut.suggestions.map((s) => s.card.id) : []), [read]);
  const { tagsOf, error: tagsError } = useCardTagsRequest(cutIds);
  const chosen = useMemo(() => {
    if (read.status !== "done") return null;
    const { analysis, stats } = read.deck;
    const kept = keptCards(analysis.combos, read.cut.suggestions, tagsOf, analysis.cardRoles);
    if (!kept) return null;
    const heldIn = new Set(held.map((u) => u.card.id));
    const spent = held.reduce((usd, u) => usd + (u.card.price?.usd ?? 0), 0);
    return playedUpgrades({
      incoming: read.add.groups.flatMap((group) => group.suggestions).filter((s) => s.owned === null && !heldIn.has(s.card.id)),
      cuts: read.cut.suggestions,
      deckRoles: analysis.cardRoles,
      surplus: roleSurplus(stats.stats),
      keep: new Set([...kept, ...chosenThisRound, ...held.map((u) => u.target.id)]),
      totalUsd: totalCapUsd === undefined ? undefined : Math.max(0, totalCapUsd - spent),
      limit: Math.max(0, DEFAULT_UPGRADES_LIMIT - held.length),
    });
  }, [read, totalCapUsd, tagsOf, held, chosenThisRound]);
  // The set chosen is only shown once the deck holds up with all of it swapped in, beside what is already picked.
  const chosenKey = chosen ? chosen.upgrades.map(pairKey).join() : null;
  const [checked, setChecked] = useState<{ key: string; upgrades: PlayedUpgrade[] | null } | null>(null);
  useEffect(() => {
    if (chosenKey === null || !chosen) return;
    let live = true;
    void upgradesThatHold(chosen.upgrades, (set) => problemOf([...held, ...set])).then((upgrades) => {
      if (live) setChecked({ key: chosenKey, upgrades });
    });
    return () => {
      live = false;
    };
    // By the pairs chosen: a new tag lookup that chooses the same ones checks nothing again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chosenKey]);
  const holding = checked && checked.key === chosenKey ? checked.upgrades : undefined;
  const offers = useMemo((): Offer[] => {
    if (read.status !== "done" || !holding) return [];
    const added = read.add.groups.flatMap((group) => group.suggestions);
    return [
      ...held.map((u) => ({
        ...u,
        evidence: added.find((s) => s.card.id === u.card.id)?.corpus ?? null,
        targetEvidence: read.cut.suggestions.find((s) => s.card.id === u.target.id)?.corpus ?? null,
      })),
      ...holding,
    ];
  }, [read, holding, held]);
  // What is picked is the round's own state, so Undo unticks a tile.
  const picked = useMemo(() => upgradeSwaps(state).map(pairOf), [state]);
  const pickedKeys = new Set(picked.map(pairKey));
  // The whole set holding doesn't say that a part of it does, so the mix in the deck is checked too. The deck for a mix
  // already checked (the whole set among them) is kept, so ticking back and forth reads nothing twice.
  const pickedKey = picked.map(pairKey).join();
  const [pickedCheck, setPickedCheck] = useState<{ key: string; problem: UpgradeSetProblem | null | undefined } | null>(null);
  useEffect(() => {
    if (picked.length === 0) return;
    let live = true;
    void problemOf(picked).then((problem) => {
      if (live) setPickedCheck({ key: pickedKey, problem });
    });
    return () => {
      live = false;
    };
    // By the pairs picked.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pickedKey]);
  const mix = picked.length > 0 && pickedCheck?.key === pickedKey ? pickedCheck : null;

  // A deck that couldn't be read, its sweepers included, is never one with nothing to keep.
  const unread = read.status === "done" && (tagsError !== null || holding === null);
  if (read.status === "error" || unread) {
    return (
      <div className="flex flex-col items-start gap-2">
        <ErrorText>{read.status === "error" ? read.message : DECK_UNREAD}</ErrorText>
        <Button type="button" variant="outline" onClick={onRetry}>
          Try again
        </Button>
      </div>
    );
  }
  if (read.status !== "done" || !chosen || holding === undefined) return <UpgradesLoading />;
  if (offers.length === 0) {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        <span className="block font-semibold text-foreground">No purchases recommended.</span>
        {noneReason(read.add.confidence === "none", chosen.qualified, totalCapUsd)}
      </p>
    );
  }
  return (
    <section aria-label="Swaps" className="flex flex-col gap-3">
      <ul aria-label="Upgrades" className={TILES}>
        {offers.map((u) => {
          const isPicked = pickedKeys.has(pairKey(u));
          const boxId = `upgrade-${u.card.id}`;
          return (
            <li key={u.card.id} className="flex">
              {/* Named by id: a label's first control is otherwise its own, and that is the first card's magnifier. */}
              <label htmlFor={boxId} className={cn(TILE, TILE_PICK)}>
                <SwapPair outgoing={{ card: u.target, evidence: u.targetEvidence }} incoming={{ card: u.card, evidence: u.evidence }} />
                <span className={TILE_FOOT}>
                  <span className="flex items-center gap-2 font-semibold text-primary">
                    <input
                      id={boxId}
                      type="checkbox"
                      aria-label={`${displayName(u.target)} out, ${displayName(u.card)} in`}
                      checked={isPicked}
                      onChange={(e) => onPick(u, e.target.checked)}
                      className="size-5 shrink-0 accent-(--primary) outline-none"
                    />
                    {isPicked ? "Picked" : "Pick this swap"}
                  </span>
                  {/* Priced where the cart's Buy opens, as its line in the cart is. */}
                  <PriceTag price={u.card.price} cardId={u.card.id} store={store} interactive={false} className="text-lg" />
                </span>
              </label>
            </li>
          );
        })}
      </ul>
      {/* Under the tiles, so a check coming in never moves one. */}
      {mix?.problem && (
        <Alert variant="warning">
          <AlertDescription>{MIX_PROBLEM[mix.problem]} Pick a different mix.</AlertDescription>
        </Alert>
      )}
      {mix && mix.problem === undefined && <ErrorText>Couldn&apos;t check the deck with these swaps.</ErrorText>}
    </section>
  );
}

/** The upgrades while they are looked for: their tiles, the cards face down until they are known. */
function UpgradesLoading() {
  return (
    <div role="status" aria-label="Looking for upgrades">
      <ul aria-hidden className={TILES}>
        {Array.from({ length: DEFAULT_UPGRADES_LIMIT }, (_, i) => (
          <li key={i} className="flex">
            <div className={TILE}>
              <SwapPairLoading />
              <span className={TILE_FOOT}>
                <Skeleton className="h-5 w-2/5" />
              </span>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
