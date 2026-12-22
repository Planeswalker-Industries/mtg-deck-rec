"use client";

import { useEffect, useMemo, useRef } from "react";
import { ArrowLeftRight, ChevronLeft } from "lucide-react";
import type { CardId, CardSummary, CommanderKeyId, RecContext } from "@mtg/core/contract";
import { comparablePlayRates, compareCards } from "@mtg/core/journey";
import { ownedOnly, swapMatchLabel } from "@mtg/core/scoring";
import { cn } from "cn";
import { BuyPrice } from "@/components/cards/buy-price";
import { useShownPrices } from "@/lib/shown-prices";
import { usePreloadCardImages } from "@/components/cards/dealt-card";
import { useBrowseSwipe } from "@/components/cards/use-browse-swipe";
import { DecisionButtons } from "@/components/cards/card-panel";
import { ManaCost } from "@/components/cards/mana-cost";
import { BrowseCount, LARGE_CARD_SIZES, MOVE_CARD_LARGE, MOVE_PAIR_GRID, MoveCard, SwapMark } from "@/components/cards/move-card";
import { Button } from "@/components/ui/button";
import { displayName } from "@/lib/cards";
import { useCardRules } from "@/lib/card-rules";
import { useCardTags, useCardTagsRequest } from "@/lib/card-tags";
import { CARD_IMAGES_AHEAD, SECTION_TITLE } from "@/lib/constants";
import { sweeperFrom } from "@/lib/sweepers";
import { StatChips, compareCardOf } from "./deck-stats/stat-chips";
import { useStatPreview } from "./deck-stats/stat-preview";
import { cutReasonShortLabel, emptySwapMessage } from "@/lib/labels";
import { PanelError } from "./panel-state";
import { CardBack } from "./card-back";
import { ShuffleDeck } from "./shuffle-deck";
import { Comparison, sharedJob, type SwapFacts } from "./swap/comparison";
import { useSwipeRater, type Candidates, type PickedSwap, type RaterTarget, type SwipeMode, type SwipeVote } from "./use-swipe-rater";

/**
 * After an answer lands, the next one waits this long. A double tap on a button would otherwise answer the card that
 * just came up, which the player never saw.
 */
export const SWIPE_COOLDOWN_MS = 500;
/** The rater: cut reasons under the card being replaced. */
const MAX_REASONS = 2;
/** The rater: shared jobs named under the replacement. */
const MAX_JOBS = 4;
/**
 * Replacements fetched ahead of the one on screen, in blocks of this many: at least this many are always in hand past
 * it, and browsing asks for more once a block rather than at every step.
 */
const PREFETCH_CANDIDATES = 4;
/** The words over Swap's two cards. */
const IN_DECK_LABEL = "In your deck";
const SUGGESTED_LABEL = "Suggested";

/**
 * A card to replace and one replacement at a time, side by side as in Fix: the deck's card on the left, the suggested
 * one on the right. The replacement's ‹ › go through its options; Keep and Swap cards under them decide about the card
 * (owner, 2026-11-23: browsing sits with what it browses, the bottom row only decides, like a spell checker). Swiping
 * browses and never decides (owner, 2026-11-24): a swipe on the deck's card shows the next or previous card to replace,
 * one on the suggested card the next or previous option, as ‹ › and the arrow keys do.
 *
 * In the deck tool (Swap) the pair is a comparison: a heading naming the job both do, mana costs and prices under the
 * cards, and sentences on what changes (`Comparison`); what the swap does to the deck is Deck impact's, beside it. The
 * rater keeps its own: Out and In, chips for how the replacement compares, Not a fit and Good fit with Skip under them,
 * and the arrow keys answer those.
 */
export function SwipeRater({
  targets,
  context,
  commanderKeyId,
  mode = "deck",
  picked,
  onPick,
  onVote,
  onKeep,
  declined,
  skipTarget,
  startAt,
  preferred,
  cache,
  skipEmpty,
  onFinish,
  finishButton = true,
  onNothingDealt,
  viewRef,
  facts,
}: {
  targets: readonly RaterTarget[];
  context: RecContext;
  commanderKeyId: CommanderKeyId | null;
  mode?: SwipeMode;
  /** Deck tool: swaps already picked in this sitting, and where new picks go. */
  picked?: readonly PickedSwap[];
  /** Deck tool: a swap picked, with the options seen before it, passed over (see useSwipeRater). */
  onPick?: (swap: PickedSwap, passedOver: readonly CardId[]) => void;
  onVote?: (vote: SwipeVote) => void;
  /** Deck tool: the player kept the card on screen instead of swapping it. */
  onKeep?: (card: CardSummary) => void;
  /** Deck tool: replacements passed on in earlier sittings, not offered again for that card. */
  declined?: readonly { targetId: CardId; replacementId: CardId }[];
  /** Deck tool: a card to step over when its turn comes (no longer in the deck). */
  skipTarget?: (card: CardSummary) => boolean;
  /** Deck tool: the card to open on, rather than the first. */
  startAt?: CardId;
  /** Deck tool: a replacement to deal first for `startAt`. */
  preferred?: CardId;
  /** Deck tool: replacements already fetched for this list, by card (see useSwipeRater). */
  cache?: Map<CardId, Candidates>;
  /** Deck tool: step over a card with no replacement on any rung instead of showing it empty (see useSwipeRater). */
  skipEmpty?: boolean;
  onFinish: () => void;
  /** Show the Finish (Done) button beside the count; false where the page already offers it (Swap's stepper). */
  finishButton?: boolean;
  /** The sitting ended without dealing a replacement (see useSwipeRater). */
  onNothingDealt?: () => void;
  /** Receives the view's element once it shows cards (not while the deck is still shuffling), e.g. to scroll it into place. */
  viewRef?: (element: HTMLElement | null) => void;
  /** Deck tool: what the heading and the sentences read about the deck. */
  facts?: SwapFacts;
}) {
  const rater = useSwipeRater({
    targets,
    context,
    commanderKeyId,
    mode,
    picked,
    onPick,
    onVote,
    onKeep,
    declined,
    skipTarget,
    startAt,
    preferred,
    cache,
    skipEmpty,
    onFinish,
    onNothingDealt,
  });
  /** When the last answer landed, for SWIPE_COOLDOWN_MS. */
  const lastAt = useRef(0);
  const { target, loaded, candidate } = rater;
  const inRater = mode === "rater";
  // Deck tool: left shows the next card or option, right the previous one. The rater doesn't browse.
  const targetSwipe = useBrowseSwipe({
    onNext: rater.nextTarget,
    onPrevious: rater.previousTarget,
    canNext: rater.canNextTarget,
    canPrevious: rater.canPreviousTarget,
    tourTarget: inRater ? undefined : "swap.out",
  });
  const optionSwipe = useBrowseSwipe({
    onNext: rater.nextOption,
    onPrevious: rater.back,
    canNext: rater.canNextOption,
    canPrevious: rater.canBackOption,
    tourTarget: inRater ? undefined : "swap.in",
  });
  // The list's first options as it arrives, and always the one on screen with those after it, to the next block's end.
  const fetchEnd = (Math.floor(rater.candidateIndex / PREFETCH_CANDIDATES) + 2) * PREFETCH_CANDIDATES;
  const upcoming = [
    ...new Set(
      [
        ...(loaded?.status === "ready" ? loaded.suggestions.slice(0, PREFETCH_CANDIDATES + 1) : []),
        ...(candidate ? [candidate, ...rater.nextCandidates.slice(0, fetchEnd - rater.candidateIndex - 1)] : []),
      ].map((s) => s.card.id),
    ),
  ];
  // Every card's store price in one request as a list arrives, rather than one as each card is dealt.
  const priceCards = useMemo(
    () => (inRater ? [] : [...targets.map((t) => t.card), ...(loaded?.status === "ready" ? loaded.suggestions.map((s) => s.card) : [])]),
    [inRater, targets, loaded],
  );
  useShownPrices(priceCards);
  const nextTarget = targets[rater.targetIndex + 1]?.card.id;
  const ahead = [...(target ? [target.card.id] : []), ...upcoming, ...(nextTarget === undefined ? [] : [nextTarget])];
  const rulesFor = useCardRules(ahead);
  // Swap's tags, fetched ahead like the rules text; the pair on screen is asked about apart, to know if it failed.
  useCardTags(inRater ? [] : ahead);
  const { tagsOf, error: tagsError } = useCardTagsRequest(!inRater && target && candidate ? [target.card.id, candidate.card.id] : []);
  useStatPreview(
    candidate?.card ?? null,
    candidate && target ? target.card : null,
    candidate && target ? { suggestion: candidate, targetCorpus: target.corpus ?? null } : undefined,
  );
  // The cards a browse deals next, on either side, so they show face up (T104).
  usePreloadCardImages([
    ...rater.nextCandidates.slice(0, CARD_IMAGES_AHEAD).map((s) => s.card),
    ...targets.slice(rater.targetIndex + 1, rater.targetIndex + 1 + CARD_IMAGES_AHEAD).map((t) => t.card),
  ]);

  /** Every answer waits out the cooldown, so a double tap can't answer what came up after the first. */
  const act = (answer: "swap" | "pass" | "skip") => {
    if (!candidate || Date.now() - lastAt.current < SWIPE_COOLDOWN_MS) return;
    lastAt.current = Date.now();
    if (answer === "swap") rater.swapIn();
    else if (answer === "pass") rater.pass();
    else rater.keep();
  };

  // Arrow keys browse the options here (as ‹ ›) and answer in the rater, unless the player is typing somewhere.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      const el = e.target as HTMLElement | null;
      if (el && (el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName))) return;
      // All deck stats opens over Swap: arrows pressed in it mustn't change the pair behind it.
      if (!inRater && el?.closest('[role="dialog"]')) return;
      if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
      e.preventDefault();
      // The rater: Good fit or Not a fit, as the buttons under the cards.
      if (inRater) act(e.key === "ArrowRight" ? "swap" : "pass");
      else if (e.key === "ArrowRight") rater.nextOption();
      else rater.back();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  if (!target) return null;
  // Until the first card's replacements arrive, the deck keeps shuffling.
  if (rater.targetIndex === 0 && !loaded) {
    return <ShuffleDeck label="Finding replacements" />;
  }
  const targetName = displayName(target.card);
  const reasons = (target.reasons ?? []).map((r) => cutReasonShortLabel[r]).slice(0, MAX_REASONS);
  const jobs = candidate
    ? [...new Set(candidate.matchedTags.map((m) => (m.distance === 0 || !m.via ? m.candidateTag.label : m.via.label)))].slice(0, MAX_JOBS)
    : [];
  // A looser rung of the swap ladder says which one it is (T088): "Same job: ramp", "Similar slot: 5-mana creature".
  const rungLabel = candidate ? swapMatchLabel(candidate, target.card) : null;
  const targetRules = rulesFor(target.card.id);
  const candidateRules = candidate ? rulesFor(candidate.card.id) : undefined;
  // Owned replacements are marked only where they mix with cards to buy: in Owned only every one is owned.
  const markOwned = context.ownership !== null && !ownedOnly(context);
  // The rater's chips. A play rate is only higher or lower than one counted over the same decks.
  const ratesCompare = candidate !== null && comparablePlayRates(target.corpus ?? null, candidate.corpus);
  const marks =
    inRater && candidate && targetRules !== undefined && candidateRules !== undefined
      ? compareCards(
          compareCardOf(
            target.card,
            targetRules?.power ?? null,
            targetRules?.toughness ?? null,
            ratesCompare ? (target.corpus?.inclusionRate ?? null) : null,
          ),
          compareCardOf(
            candidate.card,
            candidateRules?.power ?? null,
            candidateRules?.toughness ?? null,
            ratesCompare ? (candidate.corpus?.inclusionRate ?? null) : null,
          ),
        )
      : [];
  const skipLabel = `Skip ${targetName}`;
  const keepLabel = `Keep ${targetName}`;
  const job =
    !inRater && facts && candidate
      ? sharedJob(target.card, candidate.card, tagsOf, tagsError !== null, facts, (id) =>
          id === target.card.id
            ? sweeperFrom(target.card, tagsOf(id), targetRules)
            : sweeperFrom(candidate.card, tagsOf(id), candidateRules),
        )
      : null;

  /** The rater's counts over each card ("1 of 14"); the deck tool shows none (owner, 2026-11-24). */
  const cardCount = inRater ? <BrowseCount word="Card" index={rater.targetIndex} count={rater.targetCount} /> : undefined;
  const optionCount = inRater ? <BrowseCount word="Option" index={rater.candidateIndex} count={rater.candidateCount} /> : undefined;
  /** Swap's facts under a card: its printed cost and its price. */
  const costAndPrice = (card: CardSummary) => (
    <div className="flex flex-wrap items-center justify-center gap-x-2 text-sm text-foreground">
      <ManaCost cost={card.manaCost} />
      <BuyPrice price={card.price} cardId={card.id} />
    </div>
  );
  const targetCard = (
    <MoveCard
      card={target.card}
      side="out"
      nav={cardCount}
      note={
        inRater
          ? reasons.length > 0 && <span>{reasons.join(", ")}</span>
          : // Why it is up for a swap is behind "Why this suggestion?": the sentence under the cards comes first.
            costAndPrice(target.card)
      }
      deal={!inRater}
      {...(inRater
        ? {}
        : {
            label: IN_DECK_LABEL,
            large: true,
            swipe: targetSwipe.bind,
            tourTarget: "swap.out",
            browse: {
              canPrevious: rater.canPreviousTarget,
              canNext: rater.canNextTarget,
              onPrevious: rater.previousTarget,
              onNext: rater.nextTarget,
            },
          })}
    />
  );

  return (
    <section
      ref={viewRef}
      aria-label={inRater ? "Rate replacements" : "Swipe through cards to replace"}
      // Swap fills its sheet, so its heading lines up with the round's controls; the rater stands alone.
      className={cn("mx-auto flex w-full scroll-mt-44 flex-col gap-3", inRater ? "max-w-2xl" : "max-w-3xl lg:max-w-none")}
    >
      {finishButton && (
        <div className="flex justify-end">
          <Button type="button" size="sm" variant="ghost" onClick={onFinish}>
            {inRater ? "Done" : "Finish"}
          </Button>
        </div>
      )}

      {/* The job both cards do. Held, unseen, until their tags are in, so nothing jumps when it is named. */}
      {!inRater && (!loaded || candidate) && <h2 className={cn(SECTION_TITLE, job === null && "invisible")}>{job ?? "Compare cards"}</h2>}

      {!loaded ? (
        // The tour opens on the pair, so it is there while the replacement is still on its way.
        <div data-tour={inRater ? undefined : "swap.pair"} className={MOVE_PAIR_GRID}>
          {targetCard}
          <SwapMark />
          <div role="status" aria-label="Finding replacements" className="flex min-w-0 flex-col items-center gap-1.5">
            {/* As tall as the word row (and the rater's count row) on the card going in, so both sides stay level. */}
            <div aria-hidden className="min-h-11" />
            {inRater && <div aria-hidden className="-my-1.5 min-h-11" />}
            <CardBack
              sizes={inRater ? "(min-width: 640px) 208px, 112px" : LARGE_CARD_SIZES}
              eager
              className={inRater ? "max-w-28 sm:max-w-52" : MOVE_CARD_LARGE}
            />
          </div>
        </div>
      ) : loaded.status === "error" || !candidate ? (
        <>
          <div className="grid grid-cols-2 items-center gap-3">
            {targetCard}
            {loaded.status === "error" ? (
              <PanelError message={loaded.message} />
            ) : (
              <p className="text-center text-sm">
                {loaded.suggestions.length === 0
                  ? emptySwapMessage[rater.emptyReason ?? "NO_CANDIDATES"]
                  : rater.candidateCount === 0
                    ? `No other replacements for ${targetName}.`
                    : `That's every replacement for ${targetName}.`}
              </p>
            )}
          </div>
          <div className="flex flex-wrap justify-center gap-2">
            {/* Past the last option (the options grew fewer while one was on screen): one tap goes back to the last. */}
            {!inRater && rater.candidateIndex > 0 && loaded.status === "ready" && (
              <Button
                type="button"
                size="lg"
                variant="outline"
                onClick={rater.back}
                // The › that had focus went with the options: focus lands here rather than on the page.
                ref={(el) => {
                  if (el && document.activeElement === document.body) el.focus();
                }}
              >
                <ChevronLeft aria-hidden />
                Back to the options
              </Button>
            )}
            <Button
              type="button"
              size="lg"
              variant={inRater ? "default" : "outline"}
              aria-label={inRater ? skipLabel : keepLabel}
              onClick={rater.keep}
              className="max-w-full"
            >
              <span className="truncate">{inRater ? "Skip" : keepLabel}</span>
            </Button>
          </div>
        </>
      ) : (
        <>
          <div aria-live="polite" data-tour={inRater ? undefined : "swap.pair"} className={MOVE_PAIR_GRID}>
            {targetCard}
            <SwapMark />
            <MoveCard
              card={candidate.card}
              side="in"
              owned={markOwned && candidate.owned !== null}
              deal={!inRater}
              {...(inRater ? {} : { label: SUGGESTED_LABEL, large: true, swipe: optionSwipe.bind, tourTarget: "swap.in" })}
              nav={optionCount}
              browse={
                inRater
                  ? undefined
                  : { canPrevious: rater.canBackOption, canNext: rater.canNextOption, onPrevious: rater.back, onNext: rater.nextOption }
              }
              note={
                <>
                  {!inRater && costAndPrice(candidate.card)}
                  {candidate.functionalTwin ? (
                    <span className="font-drama text-sm text-foreground/85 italic">
                      Same rules as {targetName}, under a different name.
                    </span>
                  ) : rungLabel ? (
                    // Shown at every width, phones included: it is why this card is offered.
                    <span>{rungLabel}</span>
                  ) : (
                    // On Swap the jobs are behind "Why this suggestion?", in plain words.
                    inRater &&
                    jobs.length > 0 && (
                      <span className="max-sm:hidden">Also does: {jobs.join(", ").replaceAll("-", " ").toLowerCase()}</span>
                    )
                  )}
                </>
              }
            />
          </div>
          {inRater ? (
            <>
              <StatChips add={candidate.card} remove={target.card} marks={marks} className="justify-center" />
              <DecisionButtons
                tone="primary"
                pass={{ word: "Not a fit", label: `Not a fit: ${candidate.card.name}`, onClick: () => act("pass") }}
                accept={{ word: "Good fit", label: `Good fit: ${candidate.card.name}`, onClick: () => act("swap") }}
              />
              <div className="-mt-1 flex justify-center">
                <Button type="button" size="sm" variant="link" aria-label={skipLabel} onClick={() => act("skip")}>
                  Skip
                </Button>
              </div>
            </>
          ) : (
            <>
              <Comparison
                target={target}
                suggestion={candidate}
                targetRules={targetRules}
                incomingRules={candidateRules}
                tagsOf={tagsOf}
                tagsFailed={tagsError !== null}
                facts={facts ?? null}
              />
              {/* Stuck above the docked bar where the pair and its sentences run past the screen, so both answers stay
                  in reach. */}
              <div className="paper-ground sticky bottom-[var(--deck-stats-dock,0px)] z-20 -my-2 py-2">
                <DecisionButtons
                  tone="primary"
                  tour="swap"
                  pass={{ word: keepLabel, label: keepLabel, icon: null, onClick: () => act("skip") }}
                  accept={{
                    word: "Swap cards",
                    label: `Swap cards: ${candidate.card.name} in, ${target.card.name} out`,
                    icon: ArrowLeftRight,
                    onClick: () => act("swap"),
                  }}
                />
              </div>
            </>
          )}
        </>
      )}
      {rater.voteError && <p className="text-center text-xs text-muted-foreground">{`Your last vote wasn't saved: ${rater.voteError}`}</p>}
    </section>
  );
}
