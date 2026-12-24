"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { cn } from "cn";
import { ArrowRight, ChevronDown } from "lucide-react";
import type { AddResult, BuildResult, CardSummary, CorpusEvidence, CutResult, DeckAnalysis, RecContext, Result } from "@mtg/core/contract";
import { popularityText, tallyCache, type DeckStatsReport } from "@mtg/core/journey";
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
import { DealtCard } from "@/components/cards/dealt-card";
import { CardBack } from "@/components/deck/card-back";
import { DeckSources } from "@/components/cards/deck-sources";
import type { BuySaveState } from "@/components/decks/buy-buttons";
import { Button } from "@/components/ui/button";
import { ErrorText } from "@/components/ui/error-text";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Sheet } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { getApis } from "@/lib/api/client";
import { useCardTagsRequest } from "@/lib/card-tags";
import { commanderShortName, displayName } from "@/lib/cards";
import { ADDS_PER_TYPE, FOCUS_RING, SECTION_TITLE } from "@/lib/constants";
import { formatUsd } from "@/lib/format";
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
          <span className="flex flex-col gap-0.5">
            <h2 className={SECTION_TITLE}>Optional upgrades</h2>
            <span className="text-sm text-muted-foreground">
              Cards {commanderName ? `${commanderName} decks` : "these decks"} play that you don&apos;t own.
            </span>
          </span>
          <ChevronDown aria-hidden className="size-5 shrink-0 text-primary transition-transform group-open/upgrades:rotate-180" />
        </summary>
        {opened && (
          <div className="mt-3 flex flex-col gap-3">
            <div className="flex flex-col gap-1">
              <p className="text-sm font-semibold">Total upgrade budget</p>
              <SegmentedControl
                label="Total upgrade budget"
                options={UPGRADE_BUDGETS.map((value) => ({ value, label: value === "any" ? "Any" : `$${value}` }))}
                value={budget}
                onChange={setBudget}
              />
              {Boolean(cardCapUsd) && <p className="text-xs text-muted-foreground">{formatUsd(cardCapUsd!)} max per card.</p>}
            </div>
            <PlayedUpgrades
              key={`${budget}-${attempt}`}
              load={load}
              problemOf={problemOf}
              onRetry={() => setAttempt((n) => n + 1)}
              deck={analysis && stats ? { analysis, stats } : analysis === null ? null : undefined}
              totalCapUsd={capUsd}
              commanderName={commanderName}
              topdeck={topdeck}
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

/** A swap's row, all of it its checkbox's label. */
const ROW = "group/swap flex cursor-pointer items-start gap-3 py-3";
/** Its two cards: one over the other on a phone, so both names can be read whole; then close together, out to in. */
const SIDES = "grid min-w-0 flex-1 gap-3 sm:max-w-2xl sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] sm:gap-4";
const SWAP_ARROW = "mt-5 size-5 text-muted-foreground max-sm:hidden";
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
  deck,
  totalCapUsd,
  commanderName,
  topdeck,
  onBuy,
  saved,
}: {
  load: () => Promise<Answer>;
  problemOf: (set: readonly PlayedUpgrade[]) => Promise<UpgradeSetProblem | null | undefined>;
  /** Remounts the panel, which reads again whatever failed. */
  onRetry: () => void;
  deck: ReadDeck;
  totalCapUsd: number | undefined;
  /** The commander's short name, for whose decks are counted. */
  commanderName: string | null;
  topdeck: boolean;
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
    <section aria-label="Upgrades worth buying" className="flex flex-col gap-3">
      <ul aria-label="Upgrades" className="flex flex-col border-t border-seam">
        {upgrades.map((u) => (
          <li key={u.card.id} className="border-b border-seam">
            {/* The whole row ticks it. */}
            <label className={ROW}>
              <input
                type="checkbox"
                aria-label={`${displayName(u.target)} out, ${displayName(u.card)} in`}
                checked={ticked.has(u.card.id)}
                onChange={(e) => tick(u.card.id, e.target.checked)}
                className={`${FOCUS_RING} mt-0.5 size-5 shrink-0 accent-(--primary)`}
              />
              {/* Stacked on a phone, so both names have the width to be read whole. */}
              <span className={SIDES}>
                <Side label="Out" card={u.target} evidence={u.targetEvidence} commanderName={commanderName} />
                <ArrowRight aria-hidden className={SWAP_ARROW} />
                <Side
                  label="In"
                  card={u.card}
                  evidence={u.evidence}
                  commanderName={commanderName}
                  price={<PriceTag price={u.card.price} {...(capped ? {} : { cardId: u.card.id })} interactive={false} />}
                />
              </span>
            </label>
          </li>
        ))}
      </ul>
      {/* Once a card is ticked this keeps the room its total and Buy take, so each check in between moves nothing. */}
      <div className={cn("flex flex-col gap-3", cards.length > 0 && "min-h-29")}>
        {cards.length === 0 ? (
          <p className="text-sm">Tick the cards you want to buy.</p>
        ) : !pickedRead ? (
          <p role="status" className="text-sm text-muted-foreground">
            Checking the deck with these cards…
          </p>
        ) : pickedCheck.problem === undefined ? (
          <ErrorText>{DECK_UNREAD}</ErrorText>
        ) : pickedCheck.problem !== null ? (
          <p role="status" className="text-sm">
            {MIX_PROBLEM[pickedCheck.problem]} Tick a different mix.
          </p>
        ) : (
          <UpgradeCart cards={cards} placement="builtPageUpgrades" onBuy={onBuy} saved={saved} capped={capped} />
        )}
      </div>
      <p className="text-xs text-muted-foreground">
        {capped ? "TCGplayer estimates. " : "Estimated prices. "}Shipping and tax aren&apos;t included. Store totals can differ.
      </p>
      <p className="text-xs text-muted-foreground">
        <DeckSources topdeck={topdeck} />
      </p>
    </section>
  );
}

/** One side of a swap to come: `className` is the height it will take, the side coming in taller by its price. */
function SideLoading({ className }: { className: string }) {
  return (
    <span className={cn("flex min-w-0 items-start gap-2", className)}>
      <CardBack sizes="40px" eager className="w-10 shrink-0" />
      <Skeleton className="mt-6 h-4 w-1/2" />
    </span>
  );
}

/** The upgrades while they are looked for: their rows, the cards face down until they are known. */
function UpgradesLoading() {
  return (
    <div role="status" aria-label="Looking for upgrades">
      <ul aria-hidden className="flex flex-col border-t border-seam">
        {Array.from({ length: DEFAULT_UPGRADES_LIMIT }, (_, i) => (
          <li key={i} className="border-b border-seam">
            <div className={ROW}>
              <Skeleton className="mt-0.5 size-5 shrink-0" />
              <span className={SIDES}>
                <SideLoading className="h-16" />
                <ArrowRight aria-hidden className={SWAP_ARROW} />
                <SideLoading className="h-22" />
              </span>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * One side of a swap: the card, its name whole, how often the commander's decks run it and, coming in, its price. Only a
 * ticked row plays the swap out: the card going out fades and is struck through, and the one coming in lifts.
 */
function Side({
  label,
  card,
  evidence,
  commanderName,
  price,
}: {
  label: "Out" | "In";
  card: CardSummary;
  evidence: CorpusEvidence;
  commanderName: string | null;
  price?: ReactNode;
}) {
  const out = label === "Out";
  return (
    <span className="flex min-w-0 items-start gap-2">
      <span
        className={cn(
          "block w-10 shrink-0 transition-[opacity,translate] duration-180 ease-table",
          out ? "group-has-checked/swap:opacity-50" : "motion-safe:group-has-checked/swap:-translate-y-1",
        )}
      >
        <DealtCard card={card} variant="small" alt="" sizes="40px" className={cn(!out && "group-has-checked/swap:shadow-lift")} />
      </span>
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className={`text-xs font-semibold ${out ? "text-cut" : "text-add"}`}>{label}</span>
        <span
          className={cn(
            "text-sm font-semibold break-words",
            out && "group-has-checked/swap:line-through group-has-checked/swap:decoration-cut group-has-checked/swap:decoration-2",
          )}
        >
          {displayName(card)}
        </span>
        <span className="text-xs text-muted-foreground">{popularityText(evidence, commanderName)}</span>
        {price && <span className="text-sm">{price}</span>}
      </span>
    </span>
  );
}
