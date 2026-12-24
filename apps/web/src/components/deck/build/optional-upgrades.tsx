"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { cn } from "cn";
import { ChevronDown } from "lucide-react";
import type { AddResult, BuildResult, CutResult, DeckAnalysis, RecContext, Result } from "@mtg/core/contract";
import { tallyCache, type DeckStatsReport } from "@mtg/core/journey";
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
import { SwapPair, SwapPairLoading } from "@/components/cards/swap-pair";
import { TopDeckLink } from "@/components/cards/deck-sources";
import type { BuySaveState } from "@/components/decks/buy-buttons";
import { Button } from "@/components/ui/button";
import { ErrorText } from "@/components/ui/error-text";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Sheet } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { Tip } from "@/components/ui/tip";
import { getApis } from "@/lib/api/client";
import { useCardTagsRequest } from "@/lib/card-tags";
import { commanderShortName, displayName } from "@/lib/cards";
import { ADDS_PER_TYPE, FOCUS_RING, PHONE_HIT_AREA, SECTION_TITLE, TIP_TEXT } from "@/lib/constants";
import { formatUsd } from "@/lib/format";
import { formatDeckCount } from "@/lib/labels";
import { deckStatsReport } from "../deck-stats/use-deck-stats";
import { UpgradeCart } from "../journey/upgrades";
import { upgradeContext } from "./upgrade-context";
import { buildCards, buildEntries } from "./use-deck-build";

/** The totals a player can hold all the upgrades to; "any" holds them to none. */
const UPGRADE_BUDGETS = [5, 10, 25, "any"] as const;
type UpgradeBudget = (typeof UPGRADE_BUDGETS)[number];
/** A first guess at the total a player with a finished deck would spend, to be tested. */
const DEFAULT_UPGRADE_BUDGET_USD: UpgradeBudget = 10;

type Answer = [Result<AddResult>, Result<CutResult>];

/**
 * The built page's offer of upgrades, under the summary of a deck the collection supplies in full: cards decks with this
 * commander run that the player doesn't own, each beside a card those decks run less (`playedUpgrades`), the set checked
 * against the deck with all of them in it (`upgradesThatHold`). Closed until the player asks, and nothing is read before
 * then; nothing is ticked to buy until the player ticks it. Looking changes nothing in the deck.
 */
export function OptionalUpgrades({
  context,
  result,
  topdeck,
  analysis,
  stats,
  onBuy,
  saved,
}: {
  /** The built deck's analysis, for its cards' roles and its combos: undefined while it runs, null when it failed. */
  analysis: DeckAnalysis | null | undefined;
  /** The built deck's Deck stats, for the roles it is over target on. */
  stats: DeckStatsReport | null;
  /** The build's own request. */
  context: RecContext;
  result: BuildResult;
  /** TopDeck.gg's decks count in the play rates, so it is credited. */
  topdeck: boolean;
  onBuy: () => void;
  saved: BuySaveState;
}) {
  const [opened, setOpened] = useState(false);
  const [budget, setBudget] = useState<UpgradeBudget>(DEFAULT_UPGRADE_BUDGET_USD);
  const [attempt, setAttempt] = useState(0);
  /** How many of the commander's decks the swaps' counts are out of, at most: 0 until there are swaps. */
  const [deckCount, setDeckCount] = useState(0);
  /** Answers by budget, so switching back reads nothing twice. A failure isn't kept. */
  const answers = useRef(new Map<UpgradeBudget, Promise<Answer>>());
  /** The deck with a set's swaps made, by the swaps, so a set is analyzed once. A failure isn't kept. */
  const swapped = useRef(new Map<string, Promise<Result<DeckAnalysis>>>());
  const capUsd = budget === "any" ? undefined : budget;
  const asked = upgradeContext(context, result, capUsd);
  const cardCapUsd = context.budget?.cardCapUsd;
  const commanderName = commanderShortName(result.commanderKey.commanders) || null;

  /** What is wrong with the deck once all of `set` is swapped in; undefined when it couldn't be read. */
  async function problemOf(set: readonly PlayedUpgrade[]): Promise<UpgradeSetProblem | null | undefined> {
    if (!analysis || !stats) return undefined;
    const out = new Set(set.map((u) => u.target.id));
    const cards = [
      ...buildEntries(result).filter((e) => !out.has(e.cardId)),
      ...set.map((u) => ({ cardId: u.card.id, quantity: 1, section: "main" as const })),
    ];
    const key = set.map((u) => `${u.target.id}>${u.card.id}`).join();
    const kept = swapped.current.get(key);
    const asked = kept ?? getApis().actions.analyzeDeck({ deck: { commanders: context.deck.commanders, cards } });
    swapped.current.set(key, asked);
    const answer = await asked;
    if (!answer.ok) {
      swapped.current.delete(key);
      return undefined;
    }
    const known = new Map([...buildCards(result), ...set.map((u) => [u.card.id, u.card] as const)]);
    const report = deckStatsReport(tallyCache(), {
      analysis: answer.data,
      entries: cards.flatMap((e) => {
        const card = known.get(e.cardId);
        return card ? [{ card, quantity: e.quantity }] : [];
      }),
      bracket: context.bracket,
      competitive: context.competitive,
    });
    if (!report) return undefined;
    return upgradeSetProblem(context.bracket, deckRead(analysis, stats), deckRead(answer.data, report));
  }

  function load(): Promise<Answer> {
    const kept = answers.current.get(budget);
    if (kept) return kept;
    const { recs } = getApis();
    const answer: Promise<Answer> = Promise.all([
      recs.add({ context: asked, limitPerCategory: ADDS_PER_TYPE }),
      recs.cut({ context: asked }),
    ]);
    answers.current.set(budget, answer);
    void answer.then(([add, cut]) => {
      if (!add.ok || !cut.ok) answers.current.delete(budget);
    });
    return answer;
  }

  return (
    <Sheet as="div">
      <details className="group/upgrades" onToggle={(e) => e.currentTarget.open && setOpened(true)}>
        <summary
          className={`${FOCUS_RING} flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 marker:content-none [&::-webkit-details-marker]:hidden`}
        >
          <h2 className={SECTION_TITLE}>Upgrades</h2>
          <ChevronDown aria-hidden className="size-5 shrink-0 text-primary transition-transform group-open/upgrades:rotate-180" />
        </summary>
        {opened && (
          <div className={cn("mt-4", TABLE)}>
            <div className={BUDGET}>
              {/* Whose decks the counts are of, once, on a row that is there anyway. */}
              <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                <p className="text-sm font-semibold">
                  <Tip content={budgetNote(capUsd !== undefined, cardCapUsd)} className={cn(TIP_TEXT, PHONE_HIT_AREA, "rounded-sm")}>
                    Total budget
                  </Tip>
                </p>
                <p className="flex items-baseline gap-x-3 text-sm text-muted-foreground">
                  {deckCount > 0 &&
                    (commanderName ? `${deckCount.toLocaleString("en-US")} ${commanderName} decks` : formatDeckCount(deckCount))}
                  {topdeck && <TopDeckLink />}
                </p>
              </div>
              <SegmentedControl
                label="Total budget"
                options={UPGRADE_BUDGETS.map((value) => ({ value, label: value === "any" ? "Any" : `$${value}` }))}
                value={budget}
                onChange={setBudget}
                // As wide as the swaps under it on a phone, and as the purchase under it from `lg`.
                className="w-full [&>button]:flex-1 sm:max-lg:w-fit"
              />
            </div>
            <PlayedUpgrades
              key={`${budget}-${attempt}`}
              load={load}
              problemOf={problemOf}
              onRetry={() => setAttempt((n) => n + 1)}
              onDeckCount={setDeckCount}
              deck={analysis && stats ? { analysis, stats } : analysis === null ? null : undefined}
              totalCapUsd={capUsd}
              onBuy={onBuy}
              saved={saved}
            />
          </div>
        )}
      </details>
    </Sheet>
  );
}

type Read = { status: "loading" } | { status: "error"; message: string } | { status: "done"; add: AddResult; cut: CutResult };

/** The built deck as the choice reads it: undefined while it is being read, null when that failed. */
type ReadDeck = { analysis: DeckAnalysis; stats: DeckStatsReport } | null | undefined;

/** A swap's tile: one of a list to pick from, so a bordered box with no fill. All of it is its checkbox's label. */
const TILE = "flex w-full flex-col gap-3 rounded-lg border border-primary/45 p-3 sm:p-4";
/** Picked, it wears the espresso edge every selected thing does. */
const TILE_PICK = cn(
  "group/swap cursor-pointer transition-[border-color,box-shadow] duration-180 ease-table hover:border-primary",
  "has-checked:border-primary has-checked:ring-2 has-checked:ring-primary has-checked:ring-inset",
  // The box's own focus mark, drawn round all it picks.
  "has-[input:focus-visible]:outline-2 has-[input:focus-visible]:outline-offset-2 has-[input:focus-visible]:outline-primary",
);
/** Below `lg` a control reached by keyboard scrolls clear of the bar at the foot (`PICKED_BAR`). */
const TILES = "grid gap-3 sm:grid-cols-2 sm:gap-4 lg:contents max-lg:[&_:is(input,button)]:scroll-mb-48";
/** The foot of a tile: the pick on the left, what the card costs on the right. */
const TILE_FOOT = "mt-auto flex min-h-10 items-center justify-between gap-3 border-t border-seam pt-3";
/**
 * From `lg` the swaps lie three across, and the third place of the first row holds the budget and, under it, the
 * purchase (`RECEIPT` leaves the budget its room): with five swaps the table is full. A single swap has them beside it.
 */
const TABLE = "flex flex-col gap-4 [--till:3] has-[li:only-child]:[--till:2] lg:grid lg:grid-cols-3";
const BUDGET = "flex flex-col gap-1 lg:col-start-(--till) lg:row-start-1 lg:self-start lg:pl-4";
const RECEIPT = "max-lg:contents lg:col-start-(--till) lg:row-start-1 lg:mt-24 lg:flex lg:flex-col lg:gap-3 lg:pl-4";
/**
 * Below `lg` what is picked, its total and Buy stay at the foot of the window while the swaps scroll by, so a pick is
 * seen to count. Its height holds through each check.
 */
const PICKED_BAR = cn(
  "flex min-h-32 flex-col gap-3 max-lg:sticky max-lg:bottom-(--deck-stats-dock,0px) max-lg:z-20 max-lg:-mx-4 max-lg:border-t max-lg:border-seam max-lg:px-4 max-lg:pt-3",
  "max-lg:paper-ground max-lg:pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:max-lg:-mx-6 sm:max-lg:px-6",
);

/** What the budget counts, behind its heading. */
const budgetNote = (capped: boolean, cardCapUsd: number | undefined) =>
  `For all the swaps together, ${capped ? "by TCGplayer's estimates " : ""}before shipping and tax.${cardCapUsd ? ` Up to ${formatUsd(cardCapUsd)} a card.` : ""}`;

/** Said when the deck couldn't be read, so nothing can be checked against its roles and combos. */
const DECK_UNREAD = "Couldn't check the deck for upgrades. Try again in a moment.";

/** A deck as the set check reads it. */
const deckRead = (analysis: DeckAnalysis, stats: DeckStatsReport): UpgradeDeck => ({
  estimatedBracket: analysis.estimatedBracket,
  combos: analysis.combos,
  roles: stats.stats.filter((line) => line.group === "roles"),
});

/** What a ticked mix would do to the deck, when it can't be bought as it is. */
const MIX_PROBLEM: Record<UpgradeSetProblem, string> = {
  bracket: "These swaps on their own would take the deck above its bracket.",
  combo: "These swaps on their own would complete a combo above the deck's bracket.",
  role: "These swaps on their own would leave the deck short on a role.",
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

/** The upgrades for one total, read when it appears: give it a new `key` for another. */
function PlayedUpgrades({
  load,
  problemOf,
  onRetry,
  onDeckCount,
  deck,
  totalCapUsd,
  onBuy,
  saved,
}: {
  load: () => Promise<Answer>;
  problemOf: (set: readonly PlayedUpgrade[]) => Promise<UpgradeSetProblem | null | undefined>;
  /** Remounts the panel, which reads again whatever failed. */
  onRetry: () => void;
  /** Told how many of the commander's decks were counted, once there are swaps to show. */
  onDeckCount: (decks: number) => void;
  deck: ReadDeck;
  totalCapUsd: number | undefined;
  onBuy: () => void;
  saved: BuySaveState;
}) {
  const [read, setRead] = useState<Read>({ status: "loading" });
  const capped = totalCapUsd !== undefined;
  useEffect(() => {
    let live = true;
    void load().then(([add, cut]) => {
      if (!live) return;
      if (!add.ok) setRead({ status: "error", message: add.error.message });
      else if (!cut.ok) setRead({ status: "error", message: cut.error.message });
      else setRead({ status: "done", add: add.data, cut: cut.data });
    });
    return () => {
      live = false;
    };
    // Once per mount: the deck it was read for is the one on screen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Which cut cards are mass removal: read only once the section is open, and only for the cuts.
  const cutIds = useMemo(() => (read.status === "done" ? read.cut.suggestions.map((s) => s.card.id) : []), [read]);
  const { tagsOf, error: tagsError } = useCardTagsRequest(cutIds);
  const chosen = useMemo(() => {
    if (read.status !== "done" || !deck) return null;
    const keep = keptCards(deck.analysis.combos, read.cut.suggestions, tagsOf, deck.analysis.cardRoles);
    if (!keep) return null;
    return playedUpgrades({
      incoming: read.add.groups.flatMap((group) => group.suggestions).filter((s) => s.owned === null),
      cuts: read.cut.suggestions,
      deckRoles: deck.analysis.cardRoles,
      surplus: roleSurplus(deck.stats.stats),
      keep,
      totalUsd: totalCapUsd,
      limit: DEFAULT_UPGRADES_LIMIT,
    });
  }, [read, deck, totalCapUsd, tagsOf]);
  // The set chosen is only shown once the deck holds up with all of it swapped in.
  const chosenKey = chosen ? chosen.upgrades.map((u) => `${u.target.id}>${u.card.id}`).join() : null;
  const [checked, setChecked] = useState<{ key: string; upgrades: PlayedUpgrade[] | null } | null>(null);
  useEffect(() => {
    if (chosenKey === null || !chosen) return;
    let live = true;
    void upgradesThatHold(chosen.upgrades, problemOf).then((upgrades) => {
      if (live) setChecked({ key: chosenKey, upgrades });
    });
    return () => {
      live = false;
    };
    // By the pairs chosen: a new tag lookup that chooses the same ones checks nothing again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chosenKey]);
  const held = checked && checked.key === chosenKey ? checked.upgrades : undefined;
  const upgrades = useMemo(() => held ?? [], [held]);
  useEffect(() => {
    if (upgrades.length > 0)
      onDeckCount(Math.max(...upgrades.flatMap((u) => [u.evidence.commanderDeckCount, u.targetEvidence.commanderDeckCount])));
  }, [upgrades, onDeckCount]);
  /** The incoming cards the player has ticked to buy: none until they do. */
  const [ticked, setTicked] = useState<ReadonlySet<number>>(new Set());
  const picked = useMemo(() => upgrades.filter((u) => ticked.has(u.card.id)), [upgrades, ticked]);
  const cards = useMemo(() => picked.map((u) => u.card), [picked]);
  // The whole set holding doesn't say that a part of it does, so what is ticked is checked too before it can be bought.
  // The deck for a mix already checked (the whole set among them) is kept, so ticking back and forth reads nothing twice.
  const pickedKey = picked.map((u) => `${u.target.id}>${u.card.id}`).join();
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
    // By the pairs ticked.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pickedKey]);
  const pickedRead = pickedCheck !== null && pickedCheck.key === pickedKey;
  const tick = (cardId: number, on: boolean) =>
    setTicked((before) => {
      const next = new Set(before);
      if (on) next.add(cardId);
      else next.delete(cardId);
      return next;
    });

  // A deck that couldn't be read, its sweepers included, is never one with nothing to keep.
  const unread = read.status === "done" && (deck === null || tagsError !== null || held === null);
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
  if (read.status !== "done" || !chosen || held === undefined) {
    return <UpgradesLoading />;
  }
  if (upgrades.length === 0) {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        <span className="block font-semibold text-foreground">No purchases recommended.</span>
        {noneReason(read.add.confidence === "none", chosen.qualified, totalCapUsd)}
      </p>
    );
  }
  return (
    <section aria-label="Swaps" className="contents">
      <ul aria-label="Upgrades" className={TILES}>
        {upgrades.map((u) => {
          const picked = ticked.has(u.card.id);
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
                      checked={picked}
                      onChange={(e) => tick(u.card.id, e.target.checked)}
                      className="size-5 shrink-0 accent-(--primary) outline-none"
                    />
                    {picked ? "Picked" : "Pick this swap"}
                  </span>
                  <PriceTag price={u.card.price} {...(capped ? {} : { cardId: u.card.id })} interactive={false} className="text-lg" />
                </span>
              </label>
            </li>
          );
        })}
      </ul>
      <div className={RECEIPT}>
        {cards.length > 0 && (
          <div className={PICKED_BAR}>
            {!pickedRead ? (
              <p role="status" className="text-sm text-muted-foreground">
                Checking the deck with these cards…
              </p>
            ) : pickedCheck.problem === undefined ? (
              <ErrorText>{DECK_UNREAD}</ErrorText>
            ) : pickedCheck.problem !== null ? (
              <p role="status" className="text-sm">
                {MIX_PROBLEM[pickedCheck.problem]} Pick a different mix.
              </p>
            ) : (
              <UpgradeCart cards={cards} placement="builtPageUpgrades" onBuy={onBuy} saved={saved} budgetUsd={totalCapUsd} />
            )}
          </div>
        )}
      </div>
    </section>
  );
}

/** The upgrades while they are looked for: their tiles, the cards face down until they are known. */
function UpgradesLoading() {
  return (
    <div role="status" aria-label="Looking for upgrades" className="contents">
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
