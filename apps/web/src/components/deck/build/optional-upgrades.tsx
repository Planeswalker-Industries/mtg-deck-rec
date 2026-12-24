"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import type { AddResult, BuildResult, CutResult, DeckAnalysis, RecContext, Result } from "@mtg/core/contract";
import { popularityText, type DeckStatsReport } from "@mtg/core/journey";
import { DEFAULT_UPGRADES_LIMIT, keptCards, playedUpgrades } from "@mtg/core/shop";
import { PriceTag } from "@/components/cards/buy-price";
import { CardPlate } from "@/components/cards/card-plate";
import { DeckSources } from "@/components/cards/deck-sources";
import type { BuySaveState } from "@/components/decks/buy-buttons";
import { Button } from "@/components/ui/button";
import { ErrorText } from "@/components/ui/error-text";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Sheet } from "@/components/ui/sheet";
import { getApis } from "@/lib/api/client";
import { useCardTagsRequest } from "@/lib/card-tags";
import { FOCUS_RING, SECTION_TITLE } from "@/lib/constants";
import { formatUsd } from "@/lib/format";
import { UpgradeCart } from "../journey/upgrades";
import { upgradeContext } from "./upgrade-context";

/** The totals a player can hold all the upgrades to; "any" holds them to none. */
const UPGRADE_BUDGETS = [5, 10, 25, "any"] as const;
type UpgradeBudget = (typeof UPGRADE_BUDGETS)[number];
/** A first guess at the total a player with a finished deck would spend, to be tested. */
const DEFAULT_UPGRADE_BUDGET_USD: UpgradeBudget = 10;
/** Adds asked for per card type: the server's most, since the cards the player owns are among them. */
const ADDS_PER_TYPE = 30;

type Answer = [Result<AddResult>, Result<CutResult>];

/**
 * The built page's offer of upgrades, under the summary of a deck the collection supplies in full: cards decks with this
 * commander run that the player doesn't own, each beside a card those decks run less (`playedUpgrades`). Closed until
 * the player asks, and nothing is read before then. Looking changes nothing in the deck.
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
  const capUsd = budget === "any" ? undefined : budget;
  const asked = upgradeContext(context, result, capUsd);
  const cardCapUsd = context.budget?.cardCapUsd;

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
              Your deck is ready to play. See what decks like it run that you don&apos;t own.
            </span>
          </span>
          <ChevronDown aria-hidden className="size-5 shrink-0 text-primary transition-transform group-open/upgrades:rotate-180" />
        </summary>
        {opened && (
          <div className="mt-3 flex flex-col gap-3">
            <div className="flex flex-col gap-1">
              <p className="text-sm font-semibold">Total for all upgrades, not per card</p>
              <SegmentedControl
                label="Total for all upgrades"
                options={UPGRADE_BUDGETS.map((value) => ({ value, label: value === "any" ? "Any" : `$${value}` }))}
                value={budget}
                onChange={setBudget}
              />
              {Boolean(cardCapUsd) && (
                <p className="text-xs text-muted-foreground">Each card also stays within your {formatUsd(cardCapUsd!)} max per card.</p>
              )}
            </div>
            <PlayedUpgrades
              key={`${budget}-${attempt}`}
              load={load}
              onRetry={() => setAttempt((n) => n + 1)}
              deck={analysis && stats ? { analysis, stats } : analysis === null ? null : undefined}
              totalCapUsd={capUsd}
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

/** Said when the deck couldn't be read, so nothing can be checked against its roles and combos. */
const DECK_UNREAD = "Couldn't check the deck for upgrades. Try again in a moment.";

/** Why nothing is recommended, in one plain line. */
function noneReason(tooFewDecks: boolean, qualified: number, totalCapUsd: number | undefined): string {
  if (tooFewDecks) return "Not enough decks with this commander to suggest upgrades yet.";
  if (qualified > 0 && totalCapUsd !== undefined) return `Nothing worth adding fits within ${formatUsd(totalCapUsd)} in total.`;
  return "Decks with this commander don't run anything you don't own much more often than a card it could replace.";
}

/** The upgrades for one total, read when it appears: give it a new `key` for another. */
function PlayedUpgrades({
  load,
  onRetry,
  deck,
  totalCapUsd,
  topdeck,
  onBuy,
  saved,
}: {
  load: () => Promise<Answer>;
  /** Remounts the panel, which reads again whatever failed. */
  onRetry: () => void;
  deck: ReadDeck;
  totalCapUsd: number | undefined;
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
    const keep = keptCards(deck.analysis.combos, read.cut.suggestions, tagsOf);
    if (!keep) return null;
    // Over the target as Deck stats shows it, a whole number of cards.
    const surplus = Object.fromEntries(
      deck.stats.stats
        .filter((line) => line.group === "roles" && line.value > Math.round(line.target))
        .map((line) => [line.key, line.value - Math.round(line.target)]),
    );
    return playedUpgrades({
      incoming: read.add.groups.flatMap((group) => group.suggestions).filter((s) => s.owned === null),
      cuts: read.cut.suggestions,
      deckRoles: deck.analysis.cardRoles,
      surplus,
      keep,
      totalUsd: totalCapUsd,
      limit: DEFAULT_UPGRADES_LIMIT,
    });
  }, [read, deck, totalCapUsd, tagsOf]);
  const upgrades = useMemo(() => chosen?.upgrades ?? [], [chosen]);
  const cards = useMemo(() => upgrades.map((u) => u.card), [upgrades]);

  // A deck that couldn't be read, its sweepers included, is never one with nothing to keep.
  const unread = read.status === "done" && (deck === null || tagsError !== null);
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
  if (read.status !== "done" || !chosen) {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        Looking for upgrades…
      </p>
    );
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
      <UpgradeCart cards={cards} placement="builtPageUpgrades" onBuy={onBuy} saved={saved} capped={capped} />
      {/* A pair a row, so each card's play rate can sit under it without the two sides falling out of step. */}
      <div aria-hidden className="grid grid-cols-2 gap-x-3 text-xs font-semibold">
        <span className="text-cut">Out</span>
        <span className="text-add">In</span>
      </div>
      <ul aria-label="Upgrades" className="-mt-1.5 flex flex-col gap-2">
        {upgrades.map((u) => (
          <li key={u.card.id} className="grid grid-cols-2 items-start gap-x-3">
            <div className="flex min-w-0 flex-col gap-0.5">
              <ul aria-label="Out">
                <CardPlate card={u.target} quantity={1} mark="cut" showCost={false} slim />
              </ul>
              <p className="text-xs text-muted-foreground">{popularityText(u.targetEvidence, null)}</p>
            </div>
            <div className="flex min-w-0 flex-col gap-0.5">
              <ul aria-label="In">
                <CardPlate
                  card={u.card}
                  quantity={1}
                  mark="add"
                  showCost={false}
                  slim
                  trailing={<PriceTag price={u.card.price} {...(capped ? {} : { cardId: u.card.id })} className="text-sm" />}
                />
              </ul>
              <p className="text-xs text-muted-foreground">{popularityText(u.evidence, null)}</p>
            </div>
          </li>
        ))}
      </ul>
      <p className="text-xs text-muted-foreground">
        <DeckSources topdeck={topdeck} />
      </p>
    </section>
  );
}
