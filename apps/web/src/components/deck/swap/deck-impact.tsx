"use client";

import { useId, type ReactNode } from "react";
import type { CardSummary, CorpusEvidence } from "@mtg/core/contract";
import {
  BRACKET_LINE,
  bracketImpact,
  checksMoved,
  coverageWords,
  coverageWordsFor,
  CURVE_LINE,
  impactLine,
  limitMoves,
  manaValueChange,
  MEANING_WORDS,
  popularityText,
  priceDifference,
  statsNote,
  type ChangeMeaning,
  type CoverageChange,
  type DeckStatsReport,
  type ImpactLine,
  type LimitMove,
  type ProblemChange,
  type StatChange,
} from "@mtg/core/journey";
import { ArrowDown, ArrowRight, ArrowUp, Check, CircleAlert, CircleCheck, TriangleAlert, type LucideIcon } from "lucide-react";
import { cn } from "cn";
import { PriceTag } from "@/components/cards/buy-price";
import { Button } from "@/components/ui/button";
import { displayName } from "@/lib/cards";
import { FOCAL_TITLE, HEADING_RULE, LABEL_TITLE, UNDER_DECK_BAR } from "@/lib/constants";
import { asOfSuffix, formatUsd } from "@/lib/format";
import { useShownPrices } from "@/lib/shown-prices";

/** What Swap's tour lights for Deck impact: the side panel, or on phones the docked bar that opens it. */
export const IMPACT_TARGET = "swap.impact";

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
  ok: { icon: CircleCheck, tone: "text-success" },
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

/** A count is set as a number; where the deck stands against its bracket is a word. */
const valueClass = (value: number | string) => (typeof value === "number" ? "font-mono" : "whitespace-nowrap");
/** The "If you swap" column, tinted from its head to its last row. */
const AFTER_COLUMN = "bg-foreground/6";

function Row({
  label,
  from,
  to,
  strong = false,
  children,
}: {
  label: string;
  from: number | string;
  to: number | string;
  /** The problem a correction was opened for. */
  strong?: boolean;
  children?: ReactNode;
}) {
  return (
    <tr className={cn("border-t border-seam", strong && "bg-foreground/4")}>
      <th scope="row" className={cn("px-2 text-left font-normal", strong ? "py-3" : "py-2")}>
        <span className="flex flex-col gap-0.5">
          <span className={cn("font-semibold", strong && "text-lg leading-tight")}>{label}</span>
          {children}
        </span>
      </th>
      <td
        className={cn(
          "py-2 pr-1 text-right align-middle",
          strong ? "text-xl" : "text-base",
          valueClass(from),
          typeof from === "string" && (strong ? "text-base" : "text-sm"),
        )}
      >
        {/* The arrow reads Now into If you swap; the headings say the same, so it is for the eye alone. */}
        <span className="inline-flex items-center gap-2">
          {from}
          <ArrowRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        </span>
      </td>
      <td
        className={cn(
          "px-2 py-2 text-center align-middle",
          AFTER_COLUMN,
          strong ? "text-2xl" : "text-xl",
          valueClass(to),
          typeof to === "string" && cn("font-semibold", strong ? "text-lg" : "text-sm"),
        )}
      >
        {to}
      </td>
    </tr>
  );
}

function ProblemRow({ problem }: { problem: ProblemChange }) {
  const direction = directionOf(Number(problem.from), Number(problem.to));
  return (
    <Row label={problem.label} from={problem.from} to={problem.to} strong>
      {problem.line === CURVE_LINE && <Note look={null}>Cards out of place</Note>}
      {problem.target && <Needs target={problem.target} />}
      <Note look={lookOf(problem.meaning, direction)}>{problem.words}</Note>
    </Row>
  );
}

function LimitRow({ move }: { move: LimitMove }) {
  return (
    <Row label={move.label} from={move.from} to={move.to}>
      {move.words && <Note look={lookOf(move.meaning, directionOf(move.from, move.to))}>{move.words}</Note>}
    </Row>
  );
}

/** A colour row's requirement, where the move changes what it needs. */
function Needs({ target }: { target: NonNullable<StatChange["target"]> }) {
  return (
    <Note look={null}>
      Needs <span className="font-mono">{Math.ceil(target.from)}</span>
      <To />
      <span className="font-mono">{Math.ceil(target.to)}</span>
    </Note>
  );
}

function StatRow({ change }: { change: StatChange }) {
  const words = MEANING_WORDS[change.meaning];
  const { target } = change;
  return (
    <Row label={change.label} from={change.from} to={change.to}>
      {change.key === CURVE_LINE && <Note look={null}>Cards out of place</Note>}
      {target && <Needs target={target} />}
      {words && <Note look={lookOf(change.meaning, directionOf(change.from, change.to))}>{words}</Note>}
    </Row>
  );
}

function CoverageRow({ change }: { change: CoverageChange }) {
  const words = coverageWords(change);
  return (
    <Row label={coverageWordsFor(change.key).label} from={change.from} to={change.to}>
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

/** `listLimits` is off where the limits that move have rows of their own (a correction). */
function BracketRow({ before, after, listLimits }: { before: DeckStatsReport; after: DeckStatsReport; listLimits: boolean }) {
  const impact = bracketImpact(before.bracket, after.bracket);
  const { icon: Icon, tone } = BRACKET_LOOK[impact.state];
  return (
    <div className="flex flex-col gap-1">
      <p className="flex items-center gap-2 text-base font-semibold">
        <Icon aria-hidden className={cn("size-8 shrink-0", tone)} />
        {impact.text}
      </p>
      {listLimits && impact.limits.length > 0 && (
        <ul aria-label="Bracket limits this changes" className="flex flex-col gap-1 pl-10">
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
function Money({
  target,
  incoming,
  owned,
  heldElsewhere,
}: {
  target: CardSummary;
  incoming: CardSummary;
  /** The collection has the suggested card. */
  owned: boolean;
  heldElsewhere: boolean;
}) {
  const priceOf = useShownPrices([target, incoming]);
  const out = priceOf(target);
  const into = priceOf(incoming);
  const difference = priceDifference(out?.usd, into?.usd);
  // A difference is as old as the older of its two prices.
  const asOf = out && into ? (out.asOf < into.asOf ? out.asOf : into.asOf) : null;
  const unknown = <span className="text-muted-foreground">Price unknown</span>;
  return (
    <dl className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-4 gap-y-2 border-t border-seam pt-4 text-sm [&>dd]:text-base">
      <dt className="font-semibold">Price difference</dt>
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
            {/* Its own line, so the two amounts end on the same edge. */}
            <span className="block text-xs text-muted-foreground">{asOfSuffix(asOf)}</span>
          </>
        )}
      </dd>
      <dt className="font-semibold">To buy {displayName(incoming)}</dt>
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

/** A sentence's numbers ("4", "1,204", "3%"), split out to be set as numbers. */
const NUMBERS = /(\d[\d,.]*%?)/;

/** A sentence with its numbers in the number face and ink, so two cards' counts compare at a glance. */
function Counted({ words }: { words: string }) {
  return words.split(NUMBERS).map((part, i) =>
    // Splitting on a capture puts the numbers at the odd places.
    i % 2 === 1 ? (
      <span key={i} className="font-mono text-foreground">
        {part}
      </span>
    ) : (
      part
    ),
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
      <dl className="flex flex-col gap-2">
        {cards.map(({ card, words }) => (
          <div key={card.id} className="flex flex-col">
            <dt className="text-sm font-semibold">{displayName(card)}</dt>
            <dd className="text-sm text-muted-foreground">
              <Counted words={words} />
            </dd>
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
  /** A correction's problem, now against with the move; null or absent on Swap. */
  problem?: ProblemChange | null;
}

export interface DeckImpactProps extends DeckImpactData {
  /** The card in the deck. */
  target: CardSummary;
  /** The suggested card on screen. */
  incoming: CardSummary;
  /** The collection has the suggested card… */
  owned: boolean;
  /** …and a deck marked built holds the copy. */
  heldElsewhere: boolean;
  /** Each card's play data; null where the step has none (a correction). */
  popularity: { outgoing: CorpusEvidence | null; incoming: CorpusEvidence | null } | null;
  /** How many other things Review still lists, beside a correction; 0 on Swap. */
  otherAreas: number;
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
 * The side sheet of a step that compares a pair (Swap, a correction): what swapping the suggested card in would change,
 * before the player commits. Stats now against stats if they swap, the score, the bracket, the two money figures and
 * both cards' popularity where it is known. A correction's problem comes first, with the bracket limits that move. It only
 * shows: nothing here changes the deck.
 */
export function DeckImpact({
  before,
  after,
  changes,
  coverage,
  problem = null,
  target,
  incoming,
  owned,
  heldElsewhere,
  popularity,
  otherAreas,
  commanderName,
  hasCollection,
  onAllStats,
  inSheet = false,
}: DeckImpactProps) {
  const heading = useId();
  const manaValue = manaValueChange(target, incoming);
  const stats = before && after ? { before, after } : null;
  // The bracket has a row of its own, which never shows the estimate as a number; a correction's problem has its row.
  const lines = stats ? changes.filter((change) => change.key !== BRACKET_LINE && change.key !== problem?.line) : [];
  const limits = stats && problem ? limitMoves(stats.before.bracket, stats.after.bracket) : [];
  // Coverage comes from the cards' tags, not the targets, so a deck without targets has it too.
  const covered = coverage ?? [];
  const note = statsNote({ before, after, changes, coverage });
  const hasRows = problem !== null || manaValue !== null || lines.length > 0 || covered.length > 0;

  return (
    <section
      aria-labelledby={inSheet ? undefined : heading}
      aria-label={inSheet ? "What the swap would change" : undefined}
      data-tour={inSheet ? undefined : IMPACT_TARGET}
      className={cn("flex flex-col gap-4", UNDER_DECK_BAR)}
    >
      {!inSheet && (
        <h2 id={heading} className={cn(FOCAL_TITLE, HEADING_RULE)}>
          Deck impact
        </h2>
      )}
      {hasRows && (
        <div className="overflow-hidden rounded-lg border border-seam">
          <table className="w-full border-collapse text-sm">
            <caption className="sr-only">
              If you swap {displayName(target)} for {displayName(incoming)}
            </caption>
            <thead>
              <tr className="font-semibold">
                <th scope="col" className="bg-foreground/10 px-2 py-1.5 text-left font-semibold">
                  <span className="sr-only">Stat</span>
                </th>
                <th scope="col" className="w-px bg-foreground/10 py-1.5 pr-7 pl-1 text-right font-semibold whitespace-nowrap">
                  Now
                </th>
                <th scope="col" className="w-px bg-foreground/15 px-2 py-1.5 text-center font-semibold whitespace-nowrap">
                  If you swap
                </th>
              </tr>
            </thead>
            <tbody>
              {problem && <ProblemRow problem={problem} />}
              {limits.map((move) => (
                <LimitRow key={move.key} move={move} />
              ))}
              {manaValue && <Row label="Mana value" from={manaValue.from} to={manaValue.to} />}
              {lines.map((change) => (
                <StatRow key={change.key} change={change} />
              ))}
              {covered.map((change) => (
                <CoverageRow key={change.key} change={change} />
              ))}
            </tbody>
          </table>
        </div>
      )}
      {stats ? (
        <div className="flex flex-col gap-2">
          {note && <p className="text-sm">{note}</p>}
          {checksMoved(stats.before, stats.after) && <ChecksLine before={stats.before} after={stats.after} />}
          {/* A bracket correction's first row has already said it. */}
          {problem?.line !== BRACKET_LINE && <BracketRow before={stats.before} after={stats.after} listLimits={!problem} />}
        </div>
      ) : (
        note && <p className="text-sm text-muted-foreground">{note}</p>
      )}
      {/* With the stats they open, ahead of the money. */}
      {(onAllStats || otherAreas > 0) && (
        <div className="-mt-2 flex flex-col items-start">
          {onAllStats && (
            <Button type="button" variant="link" size="lg" className="px-0" onClick={onAllStats}>
              View all deck stats
            </Button>
          )}
          {otherAreas > 0 && (
            <p className="text-sm text-muted-foreground">
              <span className="font-mono">{otherAreas}</span> other {otherAreas === 1 ? "area" : "areas"} to review
            </p>
          )}
        </div>
      )}
      <Money target={target} incoming={incoming} owned={hasCollection && owned} heldElsewhere={heldElsewhere} />
      {popularity && (
        <Popularity
          cards={[
            { card: target, words: popularityText(popularity.outgoing, commanderName) },
            { card: incoming, words: popularityText(popularity.incoming, commanderName) },
          ]}
        />
      )}
    </section>
  );
}

/**
 * Deck impact in one line, for the phone's docked bar: the most important thing the swap would do (`impactLine`; a
 * correction's problem first), its icon and, for a screen reader, the whole sentence. It wraps rather than cut a warning
 * off, the icon staying with its first line. Spans only, so it can sit inside the button that opens the panel.
 */
export function DeckImpactLine({ before, after, changes, coverage, problem = null, className }: DeckImpactData & { className?: string }) {
  const line = impactLine({ before, after, changes, coverage, problem });
  const look = lookOf(line.meaning, line.direction);
  const Icon = look?.icon;
  return (
    <span className={cn("flex min-w-0 items-start gap-1.5 text-left text-sm", className)}>
      {Icon && (
        // As tall as one line of the text, so the icon sits centred on the first.
        <span className="flex h-[1lh] shrink-0 items-center">
          <Icon aria-hidden className={cn("size-3.5", look.tone)} strokeWidth={2.75} />
        </span>
      )}
      <span aria-hidden className="min-w-0 wrap-break-word">
        {line.text}
      </span>
      <span className="sr-only">{line.full}</span>
    </span>
  );
}
