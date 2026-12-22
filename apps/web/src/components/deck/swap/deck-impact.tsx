"use client";

import { useId, type ReactNode } from "react";
import type { CardSummary, CorpusEvidence, SwapSuggestion } from "@mtg/core/contract";
import {
  BRACKET_LINE,
  bracketImpact,
  checksMoved,
  COVERAGE,
  coverageWords,
  CURVE_LINE,
  impactLine,
  manaValueChange,
  MEANING_WORDS,
  popularityText,
  priceDifference,
  statsUnchanged,
  type ChangeMeaning,
  type CoverageChange,
  type DeckStatsReport,
  type ImpactLine,
  type StatChange,
} from "@mtg/core/journey";
import { ArrowDown, ArrowRight, ArrowUp, Check, CircleAlert, TriangleAlert, type LucideIcon } from "lucide-react";
import { cn } from "cn";
import { PriceTag } from "@/components/cards/buy-price";
import { Button } from "@/components/ui/button";
import { displayName } from "@/lib/cards";
import { LABEL_TITLE, SECTION_TITLE } from "@/lib/constants";
import { asOfSuffix, formatUsd } from "@/lib/format";
import { useShownPrices } from "@/lib/shown-prices";

/** The tour's Deck impact step: the panel's heading, or the phone bar's line when the panel is shut. */
const IMPACT_TOUR = "swap.impact";
/** What the line says for a deck with no stats to read. */
const NO_STATS_LINE: ImpactLine = {
  meaning: "neutral",
  direction: "none",
  text: "No deck stats to compare",
  full: "No deck stats to compare for this swap.",
};

interface Look {
  icon: LucideIcon;
  tone: "text-success" | "text-warning" | "text-destructive";
}

const CLOSER_ICON: Record<ImpactLine["direction"], LucideIcon> = { up: ArrowUp, down: ArrowDown, none: ArrowRight };

/** A change's icon and colour; nothing for one with nothing to say. `direction` turns the closer arrow with the count. */
function lookOf(meaning: ChangeMeaning, direction: ImpactLine["direction"]): Look | null {
  switch (meaning) {
    case "neutral":
      return null;
    case "closer":
      return { icon: CLOSER_ICON[direction], tone: "text-success" };
    case "restored":
      return { icon: Check, tone: "text-success" };
    case "below":
      return { icon: ArrowDown, tone: "text-destructive" };
    case "above":
      return { icon: ArrowUp, tone: "text-warning" };
    case "further":
      return { icon: TriangleAlert, tone: "text-warning" };
    case "violation":
      return { icon: CircleAlert, tone: "text-destructive" };
  }
}

/** Where the deck would stand against the bracket asked. */
const BRACKET_LOOK: Record<DeckStatsReport["bracket"]["state"], Look> = {
  ok: { icon: Check, tone: "text-success" },
  under: { icon: TriangleAlert, tone: "text-warning" },
  over: { icon: CircleAlert, tone: "text-destructive" },
};

const directionOf = (from: number, to: number): ImpactLine["direction"] => (to > from ? "up" : to < from ? "down" : "none");

/** Words under a row's name, with their icon when they carry a colour. */
function Note({ look, children }: { look: Look | null; children: ReactNode }) {
  const Icon = look?.icon;
  return (
    <span className={cn("flex items-start gap-1 text-xs", look ? look.tone : "text-muted-foreground")}>
      {Icon && <Icon aria-hidden className="mt-0.5 size-3.5 shrink-0" strokeWidth={2.5} />}
      <span>{children}</span>
    </span>
  );
}

/** An arrow between two values, read out as words. */
function To({ spoken = "to" }: { spoken?: string }) {
  return (
    <>
      <ArrowRight aria-hidden className="mx-1 inline size-3.5 align-[-0.125em] text-muted-foreground" />
      <span className="sr-only"> {spoken} </span>
    </>
  );
}

function Row({ label, from, to, children }: { label: string; from: number; to: number; children?: ReactNode }) {
  return (
    <tr className="border-t border-seam align-top">
      <th scope="row" className="py-2 pr-2 text-left font-normal">
        <span className="flex flex-col gap-0.5">
          <span>{label}</span>
          {children}
        </span>
      </th>
      <td className="py-2 pr-3 text-right font-mono">{from}</td>
      <td className="py-2 text-right font-mono">{to}</td>
    </tr>
  );
}

function StatRow({ change }: { change: StatChange }) {
  const words = MEANING_WORDS[change.meaning];
  const { target } = change;
  return (
    <Row label={change.label} from={change.from} to={change.to}>
      {change.key === CURVE_LINE && <Note look={null}>Cards out of place</Note>}
      {target && (
        <Note look={null}>
          Needs <span className="font-mono">{Math.ceil(target.from)}</span>
          <To />
          <span className="font-mono">{Math.ceil(target.to)}</span>
        </Note>
      )}
      {words && <Note look={lookOf(change.meaning, directionOf(change.from, change.to))}>{words}</Note>}
    </Row>
  );
}

function CoverageRow({ change }: { change: CoverageChange }) {
  const words = coverageWords(change);
  return (
    <Row label={COVERAGE.find((kind) => kind.key === change.key)?.label ?? change.key} from={change.from} to={change.to}>
      {words && <Note look={change.lostLast ? lookOf("further", "down") : null}>{words}</Note>}
    </Row>
  );
}

function ChecksLine({ before, after }: { before: DeckStatsReport; after: DeckStatsReport }) {
  return (
    <p className="text-sm">
      <span className="sr-only">Checks passed now: </span>
      <span className="font-mono">{before.okCount}</span> of <span className="font-mono">{before.total}</span> checks
      <To spoken="and if you swap:" />
      <span className="font-mono">{after.okCount}</span> of <span className="font-mono">{after.total}</span>
    </p>
  );
}

function BracketRow({ before, after }: { before: DeckStatsReport; after: DeckStatsReport }) {
  const impact = bracketImpact(before.bracket, after.bracket);
  const { icon: Icon, tone } = BRACKET_LOOK[impact.state];
  return (
    <div className="flex flex-col gap-1">
      <p className="flex items-center gap-1.5 text-sm font-semibold">
        <Icon aria-hidden className={cn("size-4 shrink-0", tone)} strokeWidth={2.5} />
        {impact.text}
      </p>
      {impact.limits.length > 0 && (
        <ul aria-label="Bracket limits this changes" className="flex flex-col gap-1">
          {impact.limits.map((limit) => (
            <li key={limit.key}>
              <Note look={lookOf(limit.meaning, "down")}>{limit.text}</Note>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * The two amounts, kept apart: how far the cards' prices are from each other, and what the new card costs to buy (nothing
 * when the collection has it). Both read the prices the cards show (the visitor's store's). A missing price is unknown,
 * never $0.
 */
function Money({ target, suggestion, hasCollection }: { target: CardSummary; suggestion: SwapSuggestion; hasCollection: boolean }) {
  const incoming = suggestion.card;
  const priceOf = useShownPrices([target, incoming]);
  const out = priceOf(target);
  const into = priceOf(incoming);
  const difference = priceDifference(out?.usd, into?.usd);
  // A difference is as old as the older of its two prices.
  const asOf = out && into ? (out.asOf < into.asOf ? out.asOf : into.asOf) : null;
  const owned = hasCollection && suggestion.owned !== null;
  const heldElsewhere = (suggestion.conflicts?.length ?? 0) > 0;
  const unknown = <span className="text-muted-foreground">Price unknown</span>;
  return (
    <dl className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-4 gap-y-2 border-t border-seam pt-4 text-sm">
      <dt>Price difference</dt>
      <dd className="text-right">
        {!difference ? (
          unknown
        ) : (
          <>
            {difference.direction === "same" ? (
              "Same price"
            ) : (
              <>
                <span className="font-mono">{formatUsd(difference.usd)}</span> {difference.direction}
              </>
            )}
            <span className="text-xs text-muted-foreground">{asOfSuffix(asOf)}</span>
          </>
        )}
      </dd>
      <dt>To buy {displayName(incoming)}</dt>
      <dd className="text-right">
        {owned ? (
          heldElsewhere ? (
            "You own it, in a built deck"
          ) : (
            "You own it"
          )
        ) : into ? (
          <PriceTag price={incoming.price} cardId={incoming.id} />
        ) : (
          unknown
        )}
      </dd>
    </dl>
  );
}

/** How widely each card is played, each naming the decks it was counted over. Never a good or bad thing by itself. */
function Popularity({ cards }: { cards: readonly { card: CardSummary; words: string }[] }) {
  const heading = useId();
  return (
    <section aria-labelledby={heading} className="flex flex-col gap-2 border-t border-seam pt-4">
      <h3 id={heading} className={LABEL_TITLE}>
        Popularity
      </h3>
      <dl className="flex flex-col gap-2 text-sm">
        {cards.map(({ card, words }) => (
          <div key={card.id} className="flex flex-col gap-0.5">
            <dt>{displayName(card)}</dt>
            <dd className="text-muted-foreground">{words}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

export interface DeckImpactData {
  /** The deck as it stands; null without stat targets. */
  before: DeckStatsReport | null;
  /** The deck with the candidate swapped in (`reportWithMoves`), a preview on a copy; null without stat targets. */
  after: DeckStatsReport | null;
  /** `statChanges(before, after)`. */
  changes: readonly StatChange[];
  /** `coverageChanges` for this swap; null while the cards' tags aren't loaded, which shows nothing. */
  coverage: readonly CoverageChange[] | null;
}

export interface DeckImpactProps extends DeckImpactData {
  /** The card in the deck. */
  target: CardSummary;
  /** The candidate on screen: its card, play data and whether the collection has it. */
  suggestion: SwapSuggestion;
  /** The deck card's play data. */
  targetCorpus: CorpusEvidence | null;
  /** The commander's short name, as it names its decks ("Gwen Stacy"); null when there is none. */
  commanderName: string | null;
  /** A collection is in use: without one, nothing says whether a card is owned. */
  hasCollection: boolean;
  /** Opens all of Deck stats; null for a deck with none to open. */
  onAllStats: (() => void) | null;
  /** In the phone's sheet, whose title already says "Deck impact" and which the tour doesn't point at. */
  inSheet?: boolean;
}

/**
 * Swap's side sheet: what swapping the candidate in would change, before the player commits. Stats now against stats if
 * they swap, the score, the bracket, the two money figures and both cards' popularity. It only shows: nothing here
 * changes the deck.
 */
export function DeckImpact({
  before,
  after,
  changes,
  coverage,
  target,
  suggestion,
  targetCorpus,
  commanderName,
  hasCollection,
  onAllStats,
  inSheet = false,
}: DeckImpactProps) {
  const heading = useId();
  const manaValue = manaValueChange(target, suggestion.card);
  const stats = before && after ? { before, after, changes, coverage } : null;
  // The bracket has a row of its own, which never shows the estimate as a number.
  const lines = stats ? changes.filter((change) => change.key !== BRACKET_LINE) : [];
  const covered = stats ? (coverage ?? []) : [];
  const hasRows = manaValue !== null || lines.length > 0 || covered.length > 0;

  return (
    <section
      aria-labelledby={inSheet ? undefined : heading}
      aria-label={inSheet ? "What the swap would change" : undefined}
      className="flex flex-col gap-4"
    >
      {!inSheet && (
        <h2 id={heading} data-tour={IMPACT_TOUR} className={SECTION_TITLE}>
          Deck impact
        </h2>
      )}
      {hasRows && (
        <table className="w-full border-collapse text-sm">
          <caption className="sr-only">
            If you swap {displayName(target)} for {displayName(suggestion.card)}
          </caption>
          <thead>
            <tr className="text-xs text-muted-foreground">
              <th scope="col" className="pb-1 text-left font-normal">
                <span className="sr-only">Stat</span>
              </th>
              <th scope="col" className="w-px pr-3 pb-1 text-right font-normal whitespace-nowrap">
                Now
              </th>
              <th scope="col" className="w-px pb-1 text-right font-normal whitespace-nowrap">
                If you swap
              </th>
            </tr>
          </thead>
          <tbody>
            {manaValue && <Row label="Mana value" from={manaValue.from} to={manaValue.to} />}
            {lines.map((change) => (
              <StatRow key={change.key} change={change} />
            ))}
            {covered.map((change) => (
              <CoverageRow key={change.key} change={change} />
            ))}
          </tbody>
        </table>
      )}
      {stats ? (
        <div className="flex flex-col gap-2">
          {statsUnchanged(stats) && <p className="text-sm">Your deck stats stay the same.</p>}
          {checksMoved(stats.before, stats.after) && <ChecksLine before={stats.before} after={stats.after} />}
          <BracketRow before={stats.before} after={stats.after} />
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">There are no deck stats to compare.</p>
      )}
      <Money target={target} suggestion={suggestion} hasCollection={hasCollection} />
      <Popularity
        cards={[
          { card: target, words: popularityText(targetCorpus, commanderName) },
          { card: suggestion.card, words: popularityText(suggestion.corpus, commanderName) },
        ]}
      />
      {onAllStats && (
        <Button type="button" variant="link" size="lg" className="self-start px-0" onClick={onAllStats}>
          View all deck stats
        </Button>
      )}
    </section>
  );
}

/**
 * Deck impact in one line, for the phone's docked bar: the most important thing the swap would do (`impactLine`), its
 * icon and, for a screen reader, the whole sentence. Spans only, so it can sit inside the button that opens the panel.
 */
export function DeckImpactLine({ before, after, changes, coverage }: DeckImpactData) {
  const line = before && after ? impactLine({ before, after, changes, coverage }) : NO_STATS_LINE;
  const look = lookOf(line.meaning, line.direction);
  const Icon = look?.icon;
  return (
    <span data-tour={IMPACT_TOUR} className="flex min-w-0 items-center gap-1.5 text-sm">
      {Icon && <Icon aria-hidden className={cn("size-3.5 shrink-0", look.tone)} strokeWidth={2.75} />}
      <span aria-hidden className="truncate">
        {line.text}
      </span>
      <span className="sr-only">{line.full}</span>
    </span>
  );
}
