"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, ArrowLeftRight } from "lucide-react";
import { isTournament } from "@mtg/core/commander";
import type { DeckAnalysis } from "@mtg/core/contract";
import { compareCards, type DeckStatsReport, type FixMove } from "@mtg/core/journey";
import { cn } from "cn";
import { PriceTag } from "@/components/cards/buy-price";
import { DecisionButtons } from "@/components/cards/card-panel";
import { MOVE_PAIR_GRID, MoveCard, SwapMark } from "@/components/cards/move-card";
import { useBrowseSwipe } from "@/components/cards/use-browse-swipe";
import { PageTour } from "@/components/tour/page-tour";
import { Button } from "@/components/ui/button";
import { Sheet } from "@/components/ui/sheet";
import { displayName } from "@/lib/cards";
import { asOfSuffix, formatUsd } from "@/lib/format";
import { BudgetButton, overBudget, type RoundBudget } from "../deck-stats/budget-row";
import { Mark } from "../deck-stats/level";
import { StatChips, compareCardOf } from "../deck-stats/stat-chips";
import { useStatPreview } from "../deck-stats/stat-preview";
import { CorrectionHeading } from "../review/correction-heading";
import type { Finder } from "../review/find-button";
import { LEGAL_LINE } from "../review/line-meta";
import { CompactOverview, ReviewActionBar, ReviewMain, ReviewSide, ReviewVerdictHeader, sideHasStats } from "../review/review-overview";
import { ShuffleDeck } from "../shuffle-deck";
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
const CLEAR_OF_BAR = "max-lg:[&_:is(a,button)]:scroll-mb-24";

/** The round's money under Review's actions, in the Budget dialog's words and TCGplayer's estimates, with its gear. */
function BudgetRow({ money }: { money: RoundBudget }) {
  const { totalUsd, asOf, budget } = money;
  return (
    <div className="flex items-center justify-between gap-3">
      <div className="flex min-w-0 flex-col gap-1">
        <p className="text-sm">
          <span className="font-semibold">Budget</span> <span className="font-mono">{formatUsd(totalUsd)}</span>
          {budget?.spendUsd !== undefined ? (
            <>
              {" "}
              of <span className="font-mono">{formatUsd(budget.spendUsd)}</span> to buy
            </>
          ) : (
            <> to buy · no limit</>
          )}
        </p>
        {asOf && <p className="text-xs text-muted-foreground">Prices{asOfSuffix(asOf)}</p>}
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

/**
 * A correction: one paired move at a time, a card out on the left and a card in on the right, at the Deck stats line it
 * was opened for, named over the pair. Swap makes the move and Skip passes on the pair (either card may come back in
 * another); the pair stays on its line until the line is in range or nothing is left to trade. The chips under the cards
 * name every line the move changes.
 *
 * Swiping browses and never decides (owner, 2026-11-24): a swipe on the card going out shows the next or previous card
 * to take out for the line, one on the card going in (or its ‹ ›, or the arrow keys) the next or previous card to put
 * in. Swap and Skip act on the pair on screen.
 */
function FixPair({ fix, hasCollection, heading }: { fix: Fix; hasCollection: boolean; heading: ReactNode }) {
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
  useStatPreview(move?.in ?? null, move?.out ?? null);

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
      if ((e.key !== "ArrowRight" && e.key !== "ArrowLeft") || !move) return;
      e.preventDefault();
      if (e.key === "ArrowRight") browse.nextIn();
      else browse.previousIn();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // No pair and still here: the cards to trade are on their way (a correction with none left has closed).
  if (!move) {
    return (
      <div className="flex flex-col gap-2">
        {heading}
        <ShuffleDeck label="Finding a trade" />
      </div>
    );
  }

  const inCard = fix.inCard;
  const notOwned = inCard !== null && hasCollection && inCard.owned === null;
  const price = move.in.price;
  const outBrowsable = browse.canNextOut || browse.canPreviousOut;
  const outName = displayName(move.out);
  const inName = displayName(move.in);

  return (
    <div className="flex flex-col gap-2">
      {heading}
      <section aria-label="Review: one card out, one card in" className="mx-auto flex w-full max-w-2xl flex-col gap-3">
        {/* The trade the tour reads out: the pair, what it changes and its two buttons. */}
        <div data-tour="fix.trade" className="flex flex-col gap-3">
          <div aria-live="polite" data-tour="fix.pair" className={MOVE_PAIR_GRID}>
            <MoveCard
              card={move.out}
              side="out"
              // One card to take out has nothing to browse to: no ‹ ›, and the tour reads it out instead of asking for a swipe.
              {...(outBrowsable && {
                browse: {
                  canPrevious: browse.canPreviousOut,
                  canNext: browse.canNextOut,
                  onPrevious: browse.previousOut,
                  onNext: browse.nextOut,
                },
              })}
              swipe={outSwipe.bind}
              tourTarget={outBrowsable ? "fix.out" : "fix.out-only"}
            />
            <SwapMark />
            <MoveCard
              card={move.in}
              side="in"
              browse={{
                canPrevious: browse.canPreviousIn,
                canNext: browse.canNextIn,
                onPrevious: browse.previousIn,
                onNext: browse.nextIn,
              }}
              swipe={inSwipe.bind}
              tourTarget="fix.in"
              owned={hasCollection && inCard !== null && inCard.owned !== null}
              note={
                notOwned ? (
                  <span className="font-mono">
                    Not owned · <PriceTag price={price} cardId={move.in.id} lower />
                  </span>
                ) : null
              }
            />
          </div>
          <StatChips
            add={move.in}
            remove={move.out}
            marks={compareCards(compareCardOf(move.out), compareCardOf(move.in))}
            all
            ruled
            className="justify-center"
          />
          <DecisionButtons
            tone="primary"
            tour="fix"
            pass={{ word: "Skip", label: `Skip swapping ${outName} for ${inName}`, onClick: () => act(false) }}
            accept={{ word: "Swap", label: `Swap ${outName} for ${inName}`, icon: ArrowLeftRight, onClick: () => act(true) }}
          />
        </div>
      </section>
      <PageTour id="fix" />
    </div>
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
}) {
  const overview = useReviewOverview({ journey, analysis, report, poolIllegalIds: fix.illegalIds });
  const correcting = fix.correction !== null;
  const tournament = journey.workingContext ? isTournament(journey.workingContext.bracket, journey.workingContext.competitive) : false;
  /** The plan the preview sheet shows, made when it is asked for; null while the sheet is shut. */
  const [plan, setPlan] = useState<FixMove[] | null>(null);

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
  const actions = { onExploreSwaps: () => journey.stepper.select("replace"), onFinish: journey.finishFromReview };
  /** Below lg the side sheet loses its actions, and with nothing else to show it goes too. */
  const sideEmptyBelowLg = money === null && !sideHasStats(report, journey.cards);

  return (
    <div className={SIDE_SHEETS}>
      <Sheet as="div" padding="compact" inset className={cn("flex min-w-0 flex-col gap-3", !correcting && CLEAR_OF_BAR)}>
        {/*
          On the overview from lg the verdict takes the left of this row and the round's controls its right, to keep the
          height. The controls stay first in the DOM at every width, and in the same place in the tree as the views
          change, so a button the keyboard is on keeps its focus.
        */}
        <div className={cn("flex flex-col gap-3", !correcting && "lg:grid lg:grid-cols-[minmax(0,1fr)_auto] lg:items-start lg:gap-x-4")}>
          {/* A correction's way back shares the round's controls row, so the pair keeps the height: the margin lets its
              44 px target overlap the row's padding. */}
          <div
            className={cn(
              "flex items-center justify-between gap-3 border-b border-seam pb-2",
              !correcting && "lg:col-start-2 lg:row-start-1 lg:border-b-0 lg:pb-0",
            )}
          >
            {controls}
            {correcting && (
              <Button ref={backRef} type="button" size="lg" variant="ghost" onClick={fix.close} className="-my-1.5 ml-auto">
                <ArrowLeft aria-hidden />
                Back to review
              </Button>
            )}
          </div>
          {/* Always in the page, so what a correction ended with is announced when it arrives. */}
          <p role="status" className={fix.endedText ? cn("text-sm", !correcting && "lg:col-span-2 lg:row-start-2") : "sr-only"}>
            {fix.endedText}
          </p>
          {!correcting && (
            <div className="min-w-0 lg:col-start-1 lg:row-start-1">
              <ReviewVerdictHeader verdict={overview.verdict} report={report} headingRef={headingRef} />
            </div>
          )}
        </div>
        {fix.correction !== null ? (
          <>
            <FixPair
              fix={fix}
              hasCollection={hasCollection}
              heading={
                <CorrectionHeading
                  line={fix.correction}
                  report={report}
                  issues={overview.issues}
                  fallback={fix.lineLabel(fix.correction).label}
                />
              }
            />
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
              preview={find && { open: () => setPlan(fix.plan()), disabled: fix.pending || !fix.lines.some((l) => l.blocked === null) }}
              error={fix.error}
            />
            {/* Once FIND works, which is what the tour points at. */}
            {!fix.pending && <PageTour id="review" />}
          </>
        )}
      </Sheet>
      {/* Beside a correction the overview is kept short; on narrower screens the docked Deck stats bar stands in. */}
      <Sheet
        as="div"
        padding="compact"
        inset
        className={cn("min-w-0", correcting ? "max-lg:hidden" : [CLEAR_OF_BAR, sideEmptyBelowLg && "max-lg:hidden"])}
      >
        {correcting ? (
          <CompactOverview limits={report?.bracket.limits ?? []} verdict={overview.verdict} issues={overview.issues} />
        ) : (
          <ReviewSide
            report={report}
            cards={journey.cards}
            cardsFor={overview.cardsFor}
            find={find}
            {...actions}
            actionSlot={money && <BudgetRow money={money} />}
          />
        )}
      </Sheet>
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
