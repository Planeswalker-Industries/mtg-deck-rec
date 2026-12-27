"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowLeft } from "lucide-react";
import { isTournament } from "@mtg/core/commander";
import type { CardSummary, DeckAnalysis } from "@mtg/core/contract";
import { correctionReason, ILLEGAL_ISSUE, toTallyCard, type DeckStatsReport, type FixMove } from "@mtg/core/journey";
import { cn } from "cn";
import { DealtCard } from "@/components/cards/dealt-card";
import { useBrowseSwipe } from "@/components/cards/use-browse-swipe";
import { PageTour } from "@/components/tour/page-tour";
import { Button } from "@/components/ui/button";
import { Sheet } from "@/components/ui/sheet";
import { useCardRules } from "@/lib/card-rules";
import { useCardTagsRequest } from "@/lib/card-tags";
import { displayName } from "@/lib/cards";
import { bringClear } from "@/lib/bring-clear";
import { HEADING_RULE } from "@/lib/constants";
import { formatTotal, formatUsd } from "@/lib/format";
import { BudgetButton, isBudgeted, overBudget, pricesNote, UpgradesApart, type RoundBudget } from "../deck-stats/budget-row";
import { Mark } from "../deck-stats/level";
import { useStatPreview, type PairOnScreen } from "../deck-stats/stat-preview";
import { CorrectionHeading } from "../review/correction-heading";
import type { Finder } from "../review/find-button";
import { LEGAL_LINE } from "../review/line-meta";
import { ReviewActionBar, ReviewMain, ReviewSide, ReviewVerdictHeader, sideHasStats } from "../review/review-overview";
import { ShuffleDeck } from "../shuffle-deck";
import { Comparison } from "../swap/comparison";
import { PairView } from "../swap/pair-view";
import { SwapSide } from "../swap/swap-side";
import type { SwapImpact } from "../swap/use-swap-impact";
import { SWIPE_COOLDOWN_MS } from "../swipe-rater";
import { TopDeckCredit } from "../topdeck-credit";
import { FixAutoSheet } from "./fix-auto-sheet";
import { SIDE_SHEETS } from "./sheet-layout";
import type { DeckJourney } from "./use-deck-journey";
import type { Fix } from "./use-fix";
import { useReviewOverview } from "./use-review-overview";

/**
 * Below lg the bar with Review's two actions covers the foot of the window: what a keyboard moves to in the sheets
 * scrolls clear of it (the bar's height and a little over).
 */
const CLEAR_OF_BAR = "max-lg:[&_:is(a,button,[role=button])]:scroll-mb-24";

/** The round's money under Review's actions, in the Budget dialog's words and prices, with its gear. */
function BudgetRow({ money }: { money: RoundBudget }) {
  const { totalUsd, asOf, budget } = money;
  return (
    <div className="flex items-center justify-between gap-3">
      <div className="flex min-w-0 flex-col gap-1">
        <p className="text-sm">
          <span className="font-semibold">Budget</span> <span className="font-mono">{formatTotal(totalUsd)}</span>
          {budget?.spendUsd !== undefined ? (
            <>
              {" "}
              of <span className="font-mono">{formatUsd(budget.spendUsd)}</span> to buy
            </>
          ) : (
            <> to buy · no limit</>
          )}
        </p>
        <UpgradesApart usd={money.upgradesUsd} />
        {asOf && <p className="text-xs text-muted-foreground">{pricesNote(money)}</p>}
        {isBudgeted(budget) && money.notStocked && <p className="text-xs text-muted-foreground">{money.notStocked}</p>}
        {overBudget(money) && (
          <p className="flex items-center gap-1.5 text-sm text-destructive">
            <Mark state="off" />
            Over budget
          </p>
        )}
      </div>
      <BudgetButton money={money} />
    </div>
  );
}

/** Whether the collection has the card coming in, and what a correction's Deck impact reads beyond the two cards. */
type CorrectionFacts = NonNullable<PairOnScreen["correction"]>;

/**
 * A card that can't be in the deck, where none can take its place without costing a check: it comes out on its own,
 * and its slot is Add's to fill.
 */
function TakeOut({ card, onTakeOut }: { card: CardSummary; onTakeOut: () => void }) {
  // Narrow enough that the button under the card stays above the docked bar on a phone.
  return (
    <section aria-label="Review: one card to take out" className="mx-auto flex w-full max-w-50 flex-col items-center gap-3">
      <DealtCard card={card} variant="normal" alt="" sizes="200px" className="w-full" />
      <p className="text-center font-semibold">{displayName(card)}</p>
      <Button type="button" size="lg" className="w-full" aria-label={`Take out ${displayName(card)}`} onClick={onTakeOut}>
        Take it out
      </Button>
    </section>
  );
}

/**
 * A correction: one paired move at a time, the deck's card beside the suggested one as Swap shows them (`PairView`), for
 * the Deck stats line it was opened for, which heads the screen. Swap cards makes the move and Skip passes on the pair
 * (either card may come back in another); the pair stays on its line until the line is in range or nothing is left to
 * trade. What the move does to the deck is Deck impact's, beside the pair or in the docked bar.
 *
 * Swiping browses and never decides (owner, 2026-11-24): a swipe on the deck's card shows the next or previous card to
 * take out for the line, one on the suggested card (or its ‹ ›, or the arrow keys) the next or previous card to put in.
 * Swap cards and Skip act on the pair on screen.
 */
function FixPair({ fix, hasCollection, correction }: { fix: Fix; hasCollection: boolean; correction: CorrectionFacts | null }) {
  const { move, browse } = fix;
  const lastAt = useRef(0);
  const outSwipe = useBrowseSwipe({
    onNext: browse.nextOut,
    onPrevious: browse.previousOut,
    canNext: browse.canNextOut,
    canPrevious: browse.canPreviousOut,
    tourTarget: "fix.out",
  });
  const inSwipe = useBrowseSwipe({
    onNext: browse.nextIn,
    onPrevious: browse.previousIn,
    canNext: browse.canNextIn,
    canPrevious: browse.canPreviousIn,
    tourTarget: "fix.in",
  });
  const ids = move ? [move.out.id, move.in.id] : [];
  const rulesFor = useCardRules(ids);
  const { tagsOf, error: tagsError } = useCardTagsRequest(ids);
  const inCard = fix.inCard;
  const owned = hasCollection && inCard !== null && inCard.owned !== null;
  useStatPreview(
    move?.in ?? null,
    move?.out ?? null,
    move && correction ? { owned, heldElsewhere: false, popularity: null, correction } : undefined,
  );

  // A double tap would otherwise answer the pair that just came up, which the player never saw.
  const act = (accept: boolean) => {
    if (!move || Date.now() - lastAt.current < SWIPE_COOLDOWN_MS) return;
    lastAt.current = Date.now();
    if (accept) fix.accept();
    else fix.skip();
  };

  // Arrow keys browse the cards to put in (as ‹ ›), unless the player is typing somewhere.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      const el = e.target as HTMLElement | null;
      if (el && (el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName))) return;
      // All deck stats opens over the pair: arrows pressed in it mustn't change the pair behind it.
      if (el?.closest('[role="dialog"]')) return;
      if ((e.key !== "ArrowRight" && e.key !== "ArrowLeft") || !move) return;
      e.preventDefault();
      if (e.key === "ArrowRight") browse.nextIn();
      else browse.previousIn();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  if (fix.takeOut) return <TakeOut card={fix.takeOut} onTakeOut={fix.removeCard} />;
  // No pair and still here: the cards to trade are on their way (a correction with none left has closed).
  if (!move) return <ShuffleDeck label="Finding a trade" />;

  const outBrowsable = browse.canNextOut || browse.canPreviousOut;
  const outName = displayName(move.out);
  const inName = displayName(move.in);

  return (
    <>
      {/* A correction's heading is taller than Swap's (the problem, why, the numbers): its cards allow for that. */}
      <section
        aria-label="Review: one card out, one card in"
        className="mx-auto flex w-full max-w-3xl flex-col gap-3 lg:max-w-none lg:[--pair-chrome:36.75rem]"
      >
        <PairView
          outgoing={{
            card: move.out,
            // One card to take out has nothing to browse to: no ‹ ›.
            ...(outBrowsable && {
              browse: {
                canPrevious: browse.canPreviousOut,
                canNext: browse.canNextOut,
                onPrevious: browse.previousOut,
                onNext: browse.nextOut,
              },
            }),
            swipe: outSwipe.bind,
            tourTarget: "fix.out",
          }}
          incoming={{
            card: move.in,
            browse: {
              canPrevious: browse.canPreviousIn,
              canNext: browse.canNextIn,
              onPrevious: browse.previousIn,
              onNext: browse.nextIn,
            },
            swipe: inSwipe.bind,
            tourTarget: "fix.in",
            owned,
            note: hasCollection && inCard !== null && inCard.owned === null ? <span>Not owned</span> : null,
          }}
          comparison={
            <Comparison
              outgoing={move.out}
              incoming={move.in}
              popularity={null}
              targetRules={rulesFor(move.out.id)}
              incomingRules={rulesFor(move.in.id)}
              tagsOf={tagsOf}
              tagsFailed={tagsError !== null}
              facts={null}
            />
          }
          pass={{ word: "Skip", label: `Skip swapping ${outName} for ${inName}`, onClick: () => act(false) }}
          onSwap={() => act(true)}
        />
      </section>
    </>
  );
}

/**
 * Review (phase `fix`): the overview of the deck against its stats, always shown, passing decks included, and never
 * moved on by itself. Find on a line opens a correction in the main sheet, with the overview kept short beside it.
 * Below lg the overview's two actions are a bar at the foot of the window.
 */
export function FixPhase({
  journey,
  fix,
  analysis,
  report,
  hasCollection,
  controls,
  combosAction,
  money,
  onFind,
  impact,
  onAllStats,
}: {
  journey: DeckJourney;
  fix: Fix;
  analysis: DeckAnalysis;
  /** Deck stats for the deck as it stands; null for a deck with no targets. */
  report: DeckStatsReport | null;
  hasCollection: boolean;
  /** The round's Undo and Start over, first in the main sheet: from lg on the verdict's row, on the overview. */
  controls: ReactNode;
  /** "Find combos", when there are any to find. */
  combosAction: { label: string; onSelect: () => void } | null;
  /** The round's money, for the Budget button that Deck stats' rail holds on other steps. */
  money: RoundBudget | null;
  /** Opens a correction at a line. */
  onFind: (key: string) => void;
  /** Deck impact for the pair of a correction on screen. */
  impact: SwapImpact | null;
  /** Opens all of Deck stats; null for a deck with none to open. */
  onAllStats: (() => void) | null;
}) {
  const overview = useReviewOverview({ journey, analysis, report, poolIllegalIds: fix.illegalIds });
  const correcting = fix.correction !== null;
  const tournament = journey.workingContext ? isTournament(journey.workingContext.bracket, journey.workingContext.competitive) : false;
  /** The plan the preview sheet shows, made when it is asked for; null while the sheet is shut. */
  const [plan, setPlan] = useState<readonly FixMove[] | null>(null);

  // The button that opened or closed a correction is gone with its view: focus goes to the new view's way back.
  const headingRef = useRef<HTMLHeadingElement>(null);
  const backRef = useRef<HTMLButtonElement>(null);
  const wasCorrecting = useRef(false);
  useEffect(() => {
    // The page is scrolled by whoever opened the correction, so focus doesn't jump it first.
    if (correcting) backRef.current?.focus({ preventScroll: true });
    else if (wasCorrecting.current) headingRef.current?.focus();
    wasCorrecting.current = correcting;
  }, [correcting]);
  // A line with nothing to trade closes its correction before it shows, so there is no view change to follow.
  useEffect(() => {
    if (fix.ended) headingRef.current?.focus();
  }, [fix.ended]);

  const find: Finder | null =
    report === null || fix.error !== null
      ? null
      : {
          open: onFind,
          pending: fix.pending,
          blocked: (key) => (key === LEGAL_LINE && !overview.illegal.swappable ? "Change it in your decklist." : fix.blocked(key)),
          addCards: journey.stepper.canOpen("add") ? () => journey.stepper.select("add") : undefined,
        };
  const actions = {
    onExploreSwaps: () => journey.stepper.select("replace"),
    onFinish: journey.finishFromReview,
    swaps: journey.replace.offer,
  };
  /** The correction on screen: the cards that may not be in the deck, now and with its pair, and what else is listed. */
  const correctionFacts = ((): CorrectionFacts | null => {
    const line = fix.correction;
    if (line === null) return null;
    const { count, cards } = overview.illegal;
    const leaving = fix.takeOut ?? fix.move?.out ?? null;
    const mends = leaving !== null && cards.some((e) => e.card.id === leaving.id);
    const issueKey = line === LEGAL_LINE ? ILLEGAL_ISSUE : line;
    return {
      line,
      illegal: { from: count, to: mends ? count - 1 : count },
      otherAreas: overview.issues.filter((issue) => issue.key !== issueKey).length,
    };
  })();
  /** A card as the heading's reason reads it: counted as Deck stats counts it, under the name on screen. */
  const reasonCard = (card: CardSummary) => ({
    ...toTallyCard(card, card.roles ?? analysis.cardRoles[card.id] ?? []),
    name: displayName(card),
  });
  // The pair on screen, or the one card to take out, read as both its sides: the legal line reads the card going alone.
  const pairOnScreen = fix.takeOut ? { out: fix.takeOut, in: fix.takeOut } : fix.move;
  const reason =
    fix.correction !== null && pairOnScreen && report && analysis.statTargets
      ? correctionReason({
          line: fix.correction,
          report,
          outgoing: reasonCard(pairOnScreen.out),
          incoming: reasonCard(pairOnScreen.in),
          limits: analysis.statTargets.bracketLimits,
          signals: analysis.bracketSignals,
          issues: analysis.issues,
          nameOf: (id) => {
            const card = journey.cards.get(id);
            return card && displayName(card);
          },
        })
      : null;
  /** Below lg the side sheet loses its actions, and with nothing else to show it goes too. */
  const sideEmptyBelowLg = money === null && !sideHasStats(report, journey.cards);

  return (
    // `long-correction` (globals.css) reads this, to close up a correction on a phone.
    <div data-correction={correcting ? "" : undefined} className={SIDE_SHEETS}>
      <Sheet
        as="div"
        padding="compact"
        inset
        // A correction's heading sits closer to its pair where height is short, which keeps the pair's text on screen.
        className={cn("flex min-w-0 flex-col gap-3", correcting ? "short-phone:gap-2 long-correction:gap-2 lg:gap-2" : CLEAR_OF_BAR)}
        onFocus={correcting ? undefined : bringClear}
      >
        {/*
          From lg the heading (the verdict, or a correction's problem) takes the left of this row and the round's controls
          its right, to keep the height. The controls stay first in the DOM at every width, and in the same place in the
          tree as the views change, so a button the keyboard is on keeps its focus.
        */}
        <div
          className={cn(
            HEADING_RULE,
            "flex flex-col gap-3 lg:grid lg:grid-cols-[minmax(0,1fr)_auto] lg:items-start lg:gap-x-4",
            correcting && "short-phone:gap-1.5 short-phone:pb-1.5 long-correction:pb-1.5 lg:gap-y-0.5 lg:pb-1.5",
          )}
        >
          {/* A correction's way back shares the round's controls row, so the pair keeps the height: the margin lets its
              44 px target overlap the row's padding. */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-seam pb-2 lg:col-start-2 lg:row-start-1 lg:border-b-0 lg:pb-0">
            {controls}
            {correcting && (
              <Button ref={backRef} type="button" size="lg" variant="ghost" onClick={fix.close} className="-my-1.5 ml-auto">
                <ArrowLeft aria-hidden />
                Back to review
              </Button>
            )}
          </div>
          {/* Always in the page, so what a correction ended with is announced when it arrives. */}
          <p role="status" className={fix.endedText ? "text-sm lg:col-span-2 lg:row-start-2" : "sr-only"}>
            {fix.endedText}
          </p>
          {/* A correction's heading places its own two parts on the grid (`lg:contents`). */}
          <div className={cn("min-w-0 lg:col-start-1 lg:row-start-1", correcting && "lg:contents")}>
            {fix.correction !== null ? (
              <CorrectionHeading
                line={fix.correction}
                report={report}
                issues={overview.issues}
                fallback={fix.lineLabel(fix.correction).label}
                reason={reason}
              />
            ) : (
              <ReviewVerdictHeader verdict={overview.verdict} report={report} headingRef={headingRef} />
            )}
          </div>
        </div>
        {fix.correction !== null ? (
          <>
            <FixPair fix={fix} hasCollection={hasCollection} correction={correctionFacts} />
            {tournament && <TopDeckCredit />}
          </>
        ) : (
          <>
            <ReviewMain
              report={report}
              issues={overview.issues}
              cards={journey.cards}
              cardsFor={overview.cardsFor}
              coverage={overview.coverage}
              illegalCards={overview.illegal.cards}
              combosAction={combosAction}
              find={find}
              preview={find && { busy: fix.preview.busy, disabled: fix.preview.disabled, open: () => setPlan(fix.preview.moves()) }}
              error={fix.error}
            />
            {/* Once FIND works, which is what the tour points at. */}
            {!fix.pending && <PageTour id="review" />}
          </>
        )}
      </Sheet>
      {/* Beside a correction, Deck impact as on Swap; on narrower screens the docked bar stands in. */}
      {correcting ? (
        <SwapSide impact={impact} listView={false} onAllStats={onAllStats} />
      ) : (
        <Sheet as="div" padding="compact" inset className={cn("min-w-0", CLEAR_OF_BAR, sideEmptyBelowLg && "max-lg:hidden")}>
          <ReviewSide
            report={report}
            cards={journey.cards}
            cardsFor={overview.cardsFor}
            find={find}
            {...actions}
            actionSlot={money && <BudgetRow money={money} />}
          />
        </Sheet>
      )}
      {!correcting && <ReviewActionBar {...actions} />}
      {plan !== null && (
        <FixAutoSheet
          tournament={tournament}
          moves={plan}
          lineLabel={(line) => fix.lineLabel(line).label}
          scoreWith={fix.scoreWith}
          canApply={fix.canApplyPlan}
          onCancel={() => setPlan(null)}
          onApply={(chosen) => {
            setPlan(null);
            fix.applyPlan(chosen);
          }}
        />
      )}
    </div>
  );
}
