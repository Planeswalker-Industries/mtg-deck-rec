"use client";

import { useEffect, useRef, useState } from "react";
import type { CardId, CardSummary, CutReason, DeckAnalysis } from "@mtg/core/contract";
import { DealtCard } from "@/components/cards/dealt-card";
import { PocketGrid } from "@/components/cards/pocket-grid";
import { PageTour } from "@/components/tour/page-tour";
import type { DeckStatsReport, JourneySwap } from "@mtg/core/journey";
import { getApis } from "@/lib/api/client";
import { commanderShortName, displayName } from "@/lib/cards";
import { cutReasonShortLabel } from "@/lib/labels";
import { ProgressBar } from "@/components/ui/progress-bar";
import { PanelError } from "../panel-state";
import { ShuffleDeck } from "../shuffle-deck";
import type { SwapFacts } from "../swap/comparison";
import { SwipeRater } from "../swipe-rater";
import { NextBar, PhaseIntro, StepStatus } from "./journey-stepper";
import { StepDone } from "./step-done";
import type { DeckJourney } from "./use-deck-journey";
import { SECTION_TITLE } from "@/lib/constants";

/** Reasons under a card in the list. */
const MAX_REASONS = 2;
function shownReasons(reasons: readonly CutReason[]): CutReason[] {
  const notOwned = reasons.includes("NOT_OWNED");
  const others = reasons.filter((reason) => reason !== "NOT_OWNED").slice(0, notOwned ? MAX_REASONS - 1 : MAX_REASONS);
  return notOwned ? [...others, "NOT_OWNED"] : others;
}

/**
 * How far through Swap's cards the player is, as the rule under the pair's heading: it fills as cards are kept or swapped,
 * and what is left of the track is what is left to look at. Undo and taking a swap back lower it.
 */
export function SwapProgress({ journey }: { journey: DeckJourney }) {
  const { decided, open } = journey.replace.counts;
  const total = decided + open;
  return (
    <ProgressBar
      value={total === 0 ? 0 : Math.round((decided / total) * 100)}
      label="Swap progress"
      valueText={`${decided} of ${total} cards reviewed`}
      className="h-1.5"
    />
  );
}

/**
 * Replace: the deck is looked at again as it now stands, and its weaker fits are dealt with a replacement each, like
 * the swipe view always has. Only a card with something better is dealt, listed or counted (`journey.replace`), all of
 * them asked for at once. The list shows the same cards; tapping one deals just that card.
 *
 * The list stays for the round while the deck before swaps is unchanged, so leaving and coming back picks up at the
 * first card not yet decided, and a swap picked earlier stays on the list with its replacement. Tapping a picked swap
 * takes it back and deals that card again, its replacement first. The controls row counts what the player has decided.
 */
export function ReplacePhase({
  journey,
  view,
  analysis,
  report,
  headingSlot,
}: {
  journey: DeckJourney;
  view: "swipe" | "list";
  analysis: DeckAnalysis;
  /** Deck stats for the deck as it stands; null for a deck with no targets. */
  report: DeckStatsReport | null;
  /** Where the swipe view's heading goes, beside the round's controls; null before it is on the page. */
  headingSlot: HTMLElement | null;
}) {
  const { state: replaceState, targets } = journey.replace;
  const commanderKeyId = analysis.commanderKey.id;
  const facts: SwapFacts = {
    commanderName: commanderShortName(analysis.commanderKey.commanders) || null,
    roles: report?.stats.filter((stat) => stat.group === "roles") ?? [],
    cardRoles: analysis.cardRoles,
  };
  const swaps = journey.state?.swaps ?? [];
  const [focus, setFocus] = useState<CardId | null>(null);
  /** A picked swap the player tapped to take back: the sitting reopens on its card. Belongs to one version of the list. */
  const [reopened, setReopened] = useState<{ targetId: CardId; replacementId: CardId; version: number; n: number } | null>(null);
  /** The list version whose swipe sitting ended without dealing a replacement: no open card had one on any rung (T088). */
  const [nothingDealt, setNothingDealt] = useState<number | null>(null);
  const sitting = useRef<HTMLDivElement>(null);
  const toReview = () => journey.goTo("review");
  const context = journey.workingContext;
  const reopen = reopened?.version === journey.replace.version ? reopened : null;

  // A swap taken back from the list below the sitting: the sitting, which reopened on its card, comes into view.
  useEffect(() => {
    if (reopened) sitting.current?.scrollIntoView({ block: "start", behavior: "smooth" });
  }, [reopened]);

  const intro = <PhaseIntro title="Swap" brief={view === "swipe" ? "Swap or keep each card. ‹ › shows other options." : undefined} />;

  if (replaceState.status === "loading" || replaceState.status === "idle" || !context) {
    return (
      <div className="flex flex-col gap-4">
        {intro}
        <ShuffleDeck label="Looking at the deck again" />
      </div>
    );
  }
  if (replaceState.status === "error") {
    return (
      <div className="flex flex-col gap-4">
        {intro}
        <PanelError message={replaceState.message} />
      </div>
    );
  }

  const picked = swaps.map((s) => ({ target: s.target, replacement: s.replacement }));
  // The swap and the options passed over for it are one choice, so one Undo takes both back.
  const onPick = (swap: { target: CardSummary; replacement: CardSummary }, passedOver: readonly CardId[]) =>
    journey.dispatch(
      { type: "swap", target: swap.target, replacement: swap.replacement },
      ...passedOver.map((replacementId) => ({ type: "declineSwap" as const, targetId: swap.target.id, replacementId })),
    );
  const onKeep = (card: CardSummary) => journey.replace.keep(card.id);
  // A card the player chose to replace (a swap taken back, a tile tapped) always gets a list, whatever the pairs say.
  const chosen = (cardId: CardId) => cardId === reopen?.targetId || cardId === focus;
  // A card swapped out or kept is decided, and so is one an undone addition took back out of the deck; one with nothing
  // better is no decision. The swipe view steps over them when their turn comes, since it deals by position, so coming
  // back picks up at the first card still open.
  const skipTarget = (card: CardSummary) =>
    !journey.replace.inDeck(card.id) || journey.replace.isKept(card.id) || (!journey.replace.hasPair(card.id) && !chosen(card.id));
  /** A card's replacements: its pair, and for a card the player chose without one, asked for by itself. */
  const load = async (targetCardId: CardId) =>
    (await journey.replace.replacementsFor(targetCardId)) ??
    (chosen(targetCardId) ? getApis().recs.swap({ context, targetCardId }) : { ok: true as const, data: { suggestions: [] } });
  const toSwipe = targets.map((s) => ({ card: s.card, reasons: s.reasons, corpus: s.corpus }));
  const open = targets.filter((s) => !skipTarget(s.card));
  // The list shows open cards and swapped ones, marked; kept cards were decided on and leave it.
  const listed = targets.filter((s) => !skipTarget(s.card) || journey.replace.swapFor(s.card.id));
  const focused = focus === null ? null : toSwipe.find((t) => t.card.id === focus && !skipTarget(t.card));
  const declined = journey.replace.declined;
  // What the player has decided on, kept or swapped. Derived from the round, so Undo and taking a swap back lower it.
  const kept = journey.state?.keptInReplace.length ?? 0;
  const progress = (
    <StepStatus
      count={
        // The words in the body face; only the numbers are set as numbers.
        <span className="font-sans">
          <span className="font-mono">{kept + swaps.length}</span> reviewed · <span className="font-mono">{swaps.length}</span> swapped
        </span>
      }
    />
  );

  /** Takes a picked swap back and deals its card again, with the replacement the player had picked first. */
  function takeBack(swap: JourneySwap) {
    journey.dispatch({ type: "unswap", targetId: swap.target.id });
    setReopened((prev) => ({
      targetId: swap.target.id,
      replacementId: swap.replacement.id,
      version: journey.replace.version,
      n: (prev?.n ?? 0) + 1,
    }));
    if (view === "list") setFocus(swap.target.id);
  }

  const swapList =
    swaps.length > 0 ? (
      <section aria-labelledby="journey-swaps" className="flex flex-col gap-2">
        <h3 id="journey-swaps" className={SECTION_TITLE}>
          Swaps <span className="text-sm font-normal text-muted-foreground font-mono">{swaps.length}</span>
        </h3>
        <ul aria-label="Swaps picked" className="flex flex-col divide-y divide-seam overflow-hidden rounded-lg border border-seam">
          {swaps.map((s) => (
            <li key={s.target.id}>
              <button
                type="button"
                aria-label={`Change the swap for ${displayName(s.target)}`}
                onClick={() => takeBack(s)}
                className="grid w-full grid-cols-[3.5rem_1fr_3.5rem] items-center gap-3 p-3 text-left transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary"
              >
                <DealtCard card={s.target} variant="small" alt="" sizes="56px" className="opacity-80 saturate-50" />
                <span className="text-sm leading-snug">
                  <span className="block text-muted-foreground">Out: {displayName(s.target)}</span>
                  <span className="block font-semibold">In: {displayName(s.replacement)}</span>
                </span>
                <DealtCard card={s.replacement} variant="small" alt="" sizes="56px" />
              </button>
            </li>
          ))}
        </ul>
        <p className="text-xs text-muted-foreground">Tap a swap to change it.</p>
      </section>
    ) : null;

  // A sitting that dealt nothing had nothing to deal, not a player who has seen every card. Either way Swap moves on to
  // Finish by itself (`StepDone`); one that had nothing to deal gives Finish its place in the history.
  const noSwaps = nothingDealt === journey.replace.version && open.length > 0;
  const nothingLeft = (
    <StepDone
      journey={journey}
      message={
        journey.replace.counts.decided + journey.replace.counts.open === 0 || noSwaps
          ? "Nothing to swap."
          : "That's every card worth a second look."
      }
      onNext={noSwaps ? () => journey.moveTo("review") : toReview}
    />
  );

  if (view === "list") {
    return (
      // The list's intro sits over a card dealt among its tiles, which is sized to allow for it.
      <div className="flex flex-col gap-4 lg:[--pair-chrome:43rem]">
        {intro}
        {progress}
        {focused && (
          <SwipeRater
            key={`${focused.card.id}:${reopen?.n ?? 0}:${journey.undoCount}`}
            targets={[focused]}
            startAt={reopen?.targetId}
            preferred={reopen?.replacementId}
            cache={journey.replace.candidates}
            context={context}
            commanderKeyId={commanderKeyId}
            picked={picked}
            onPick={onPick}
            onKeep={onKeep}
            declined={declined}
            facts={facts}
            load={load}
            onFinish={() => setFocus(null)}
          />
        )}
        {open.length === 0 && nothingLeft}
        {listed.length > 0 && (
          <PocketGrid
            zoomable
            label="Cards worth replacing"
            onSelect={(card: CardSummary) => {
              const swap = journey.replace.swapFor(card.id);
              if (swap) takeBack(swap);
              else setFocus(card.id);
            }}
            items={listed.map((s) => {
              const swap = journey.replace.swapFor(s.card.id);
              return {
                card: s.card,
                selected: swap !== null || s.card.id === focus,
                caption: swap ? (
                  <span className="font-semibold text-replace">Swapping for {displayName(swap.replacement)}</span>
                ) : (
                  <span className="text-muted-foreground">
                    {shownReasons(s.reasons)
                      .map((reason) => cutReasonShortLabel[reason])
                      .join(", ")}
                  </span>
                ),
              };
            })}
          />
        )}
        {swapList}
        {/* With a pair dealt, the bar waits its turn below: stuck, it would cover the pair's text and answers. */}
        <NextBar label="Next: finish" onNext={toReview} inFlow={Boolean(focused)}>
          {swaps.length} swap{swaps.length === 1 ? "" : "s"}
        </NextBar>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      {intro}
      {progress}
      {open.length === 0 || nothingDealt === journey.replace.version ? (
        nothingLeft
      ) : (
        // Keyed by the targets' version: new settings ask for new targets, and replacements already fetched were made
        // with the old ones, so the sitting starts over rather than keep them. A swap taken back reopens it on its card.
        <div ref={sitting} className="scroll-mt-44">
          <PageTour id="swap" />
          <SwipeRater
            key={`${journey.replace.version}:${reopen?.n ?? 0}:${journey.undoCount}`}
            targets={toSwipe}
            startAt={reopen?.targetId}
            preferred={reopen?.replacementId}
            cache={journey.replace.candidates}
            context={context}
            commanderKeyId={commanderKeyId}
            picked={picked}
            onPick={onPick}
            onKeep={onKeep}
            declined={declined}
            skipTarget={skipTarget}
            // A card with no replacement on any rung is stepped over, never dealt empty; when that is every card, the
            // step moves on to Finish (`nothingLeft`).
            skipEmpty
            onFinish={toReview}
            // The stepper's Finish is on screen above.
            finishButton={false}
            facts={facts}
            load={load}
            headingSlot={headingSlot}
            onNothingDealt={() => setNothingDealt(journey.replace.version)}
          />
        </div>
      )}
      {swapList}
    </div>
  );
}
