"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import type { CardId, CardSummary, CommanderKeyId, CutReason } from "@mtg/core/contract";
import { DealtCard } from "@/components/cards/dealt-card";
import { PocketGrid } from "@/components/cards/pocket-grid";
import { PageTour } from "@/components/tour/page-tour";
import type { JourneySwap } from "@mtg/core/journey";
import { displayName } from "@/lib/cards";
import { cutReasonShortLabel } from "@/lib/labels";
import { PanelError } from "../panel-state";
import { ShuffleDeck } from "../shuffle-deck";
import { SwipeRater } from "../swipe-rater";
import { NextBar, PhaseIntro } from "./journey-stepper";
import { StepDone } from "./step-done";
import type { DeckJourney } from "./use-deck-journey";
import { EASE_TABLE, SECTION_TITLE } from "@/lib/constants";

/** A picked swap opens its row in the list this fast, and a taken-back one closes it. */
const SWAP_ROW_S = 0.22;

/** Reasons under a card in the list. */
const MAX_REASONS = 2;
/** Tailwind's `lg`, where Deck stats is the rail beside the round rather than the bar docked at a phone's foot. */
const RAIL_QUERY = "(min-width: 64rem)";

const onRailChange = (change: () => void) => {
  const query = window.matchMedia(RAIL_QUERY);
  query.addEventListener("change", change);
  return () => query.removeEventListener("change", change);
};
/** Whether Deck stats is the rail; false on the server and before hydration. */
const useRail = () =>
  useSyncExternalStore(
    onRailChange,
    () => window.matchMedia(RAIL_QUERY).matches,
    () => false,
  );

function shownReasons(reasons: readonly CutReason[]): CutReason[] {
  const notOwned = reasons.includes("NOT_OWNED");
  const others = reasons.filter((reason) => reason !== "NOT_OWNED").slice(0, notOwned ? MAX_REASONS - 1 : MAX_REASONS);
  return notOwned ? [...others, "NOT_OWNED"] : others;
}

/**
 * Replace: the deck is looked at again as it now stands, and its weaker fits are dealt with a replacement each, like
 * the swipe view always has. The list shows the same cards; tapping one deals just that card.
 *
 * The list stays for the round while the deck before swaps is unchanged, so leaving and coming back picks up at the
 * first card not yet decided, and a swap picked earlier stays on the list with its replacement. Tapping a picked swap
 * takes it back and deals that card again, its replacement first.
 */
export function ReplacePhase({
  journey,
  view,
  commanderKeyId,
}: {
  journey: DeckJourney;
  view: "swipe" | "list";
  commanderKeyId: CommanderKeyId | null;
}) {
  const { state: replaceState, targets } = journey.replace;
  const rail = useRail();
  const reduceMotion = useReducedMotion() ?? false;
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

  const intro = (
    <PhaseIntro title="Swap" brief={view === "swipe" ? "Swap or skip each card. ‹ › shows other options." : undefined}>
      Cards that do their job less well than something else could. Swap one for the replacement shown, or skip it; ‹ › shows the other
      replacements.
    </PhaseIntro>
  );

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
  // A card swapped out or kept is decided, and so is one an undone addition took back out of the deck. The swipe view
  // steps over decided cards when their turn comes, since it deals by position, so coming back picks up at the first
  // card still open.
  const skipTarget = (card: CardSummary) => !journey.replace.inDeck(card.id) || journey.replace.isKept(card.id);
  const toSwipe = targets.map((s) => ({ card: s.card, reasons: s.reasons, corpus: s.corpus }));
  const open = targets.filter((s) => !skipTarget(s.card));
  // The list shows open cards and swapped ones, marked; kept cards were decided on and leave it.
  const listed = targets.filter((s) => !skipTarget(s.card) || journey.replace.swapFor(s.card.id));
  const focused = focus === null ? null : toSwipe.find((t) => t.card.id === focus && !skipTarget(t.card));
  const declined = journey.replace.declined;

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
          {/* A new swap opens its row; a taken-back one folds away. */}
          <AnimatePresence initial={false}>
            {swaps.map((s) => (
              <motion.li
                key={s.target.id}
                className="overflow-hidden"
                initial={{ height: 0, opacity: 0 }}
                animate={{ height: "auto", opacity: 1 }}
                exit={{ height: 0, opacity: 0 }}
                transition={{ duration: reduceMotion ? 0 : SWAP_ROW_S, ease: EASE_TABLE }}
              >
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
              </motion.li>
            ))}
          </AnimatePresence>
        </ul>
        <p className="text-xs text-muted-foreground">Tap a swap to change it.</p>
      </section>
    ) : null;

  // A sitting that dealt nothing had nothing to deal, not a player who has seen every card. Either way Swap moves on to
  // Finish by itself (`StepDone`).
  const noSwaps = nothingDealt === journey.replace.version && open.length > 0;
  const nothingLeft = (
    <StepDone
      journey={journey}
      message={targets.length === 0 || noSwaps ? "Nothing to swap." : "That's every card worth a second look."}
      onNext={toReview}
    />
  );

  if (view === "list") {
    return (
      <div className="flex flex-col gap-4">
        {intro}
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
        <NextBar label="Next: finish" onNext={toReview}>
          {swaps.length} swap{swaps.length === 1 ? "" : "s"}
        </NextBar>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      {intro}
      {open.length === 0 || nothingDealt === journey.replace.version ? (
        nothingLeft
      ) : (
        // Keyed by the targets' version: new settings ask for new targets, and replacements already fetched were made
        // with the old ones, so the sitting starts over rather than keep them. A swap taken back reopens it on its card.
        <div ref={sitting} className="scroll-mt-44">
          {/* Swap's own tour first, then on desktop Deck stats', with a swap's card on screen to score. On a phone Deck
              stats' tour waits for a tap on the docked bar (owner, 2026-11-25). */}
          <PageTour id="swap" />
          {rail && <PageTour id="deck-stats" />}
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
            // The stepper's Finish is on screen above; the card's line keeps to the count.
            finishButton={false}
            onNothingDealt={() => setNothingDealt(journey.replace.version)}
          />
        </div>
      )}
      {swapList}
    </div>
  );
}
