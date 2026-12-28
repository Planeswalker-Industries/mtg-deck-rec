"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { Route } from "next";
import { useRouter, useSearchParams } from "next/navigation";
import { GalleryHorizontalEnd, List, TriangleAlert } from "lucide-react";
import type { CardSummary, DeckAnalysis, RecContext } from "@mtg/core/contract";
import { COMMANDER_DECK_SIZE, isTournament } from "@mtg/core/commander";
import {
  BRACKET_LINE,
  CURVE_LINE,
  countableCopies,
  finishedReport,
  toTallyCard,
  upgradeSpendUsd,
  withSpent,
  type JourneyPhase,
  type StatLine,
} from "@mtg/core/journey";
import { cn } from "cn";
import type { RoundBuy } from "@/components/decks/buy-buttons";
import { suggestedDeckName } from "@/components/decks/save-deck-sheet";
import { DeckWorkspaceMark } from "@/components/layout/deck-workspace-mark";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Sheet } from "@/components/ui/sheet";
import { START_PARAM, START_SAVE } from "@/lib/constants";
import { readReviewView, writeReviewView, type ReviewView } from "@/lib/review-view";
import { OPENING_COPY } from "./build/build-view";
import { CommanderLookupBar } from "./commander-lookup";
import { DeckBar } from "./deck-bar";
import { DeckCoverage } from "./deck-coverage";
import { useDeckSession } from "./deck-session";
import { isBudgeted } from "./deck-stats/budget-row";
import { DeckStatsFooter, type StatsSheetView } from "./deck-stats/deck-stats-footer";
import type { StatAction } from "./deck-stats/deck-stats-panel";
import { DeckStatsRail } from "./deck-stats/deck-stats-rail";
import { statChips } from "./deck-stats/stat-chips";
import { StatPreviewProvider, type StatPreview } from "./deck-stats/stat-preview";
import { useDeckStats } from "./deck-stats/use-deck-stats";
import { AddPhase } from "./journey/add-phase";
import { CutPhase } from "./journey/cut-phase";
import { FixPhase } from "./journey/fix-phase";
import { JourneyStepper } from "./journey/journey-stepper";
import { ReplacePhase, SwapProgress } from "./journey/replace-phase";
import { ReviewPhase } from "./journey/review-phase";
import { CopySaveStatus, RoundControls, RoundSaveButton, StepStatusSlot } from "./journey/round-bar";
import { SIDE_SHEETS } from "./journey/sheet-layout";
import { useFix } from "./journey/use-fix";
import { roundAddressWith, useStepAddress } from "./journey/use-step-address";
import { NewDeckSheet } from "./new-deck-sheet";
import { ShuffleDeck } from "./shuffle-deck";
import { SwapSide } from "./swap/swap-side";
import { useSwapImpact } from "./swap/use-swap-impact";
import { TopDeckCredit } from "./topdeck-credit";
import { useDeckGroups } from "./use-deck-groups";
import { useRoundCart } from "./use-round-cart";
import { useRoundSaves } from "./use-round-saves";

/** The journey's steps column, which a correction (Review's Find, Deck stats' "Fix") scrolls back to. */
const STEPS_ID = "deck-journey-steps";

/** Swipe or list as one icon beside the steps, on every width: it shows the view it switches to. */
function ViewToggle({ view, onChange }: { view: ReviewView; onChange: (view: ReviewView) => void }) {
  const toList = view === "swipe";
  const label = toList ? "Show as a list" : "Swipe one card at a time";
  return (
    <Button
      type="button"
      size="icon"
      variant="ghost"
      aria-label={label}
      title={label}
      onClick={() => onChange(toList ? "list" : "swipe")}
      className="bg-muted"
    >
      {toList ? <List aria-hidden className="size-4" /> : <GalleryHorizontalEnd aria-hidden className="size-4" />}
    </Button>
  );
}

/**
 * The Deck stats footer's height below lg (its bar, --deck-stats-dock-height in globals.css), which
 * the swipe cards and the sticky Next bars sit above (T045), and none from lg, where the readout is a rail. A class
 * rather than an inline style, so the lg value can override it.
 */
const DECK_STATS_DOCK = "[--deck-stats-dock:var(--deck-stats-dock-height)] lg:[--deck-stats-dock:0px]";
/** From lg the round and the Deck stats rail sit side by side. */
const WITH_STATS_RAIL = "lg:grid lg:grid-cols-[minmax(0,1fr)_20rem] lg:items-start lg:gap-6";
/**
 * The round's column of sheets. On phones they run edge to edge: the negative margin cancels the page column's 1rem
 * gutter, so the swipe cards keep their width.
 */
const ROUND_COLUMN = "flex min-w-0 scroll-mt-24 flex-col gap-4 max-sm:-mx-4";

/** The steps with a swipe view and a list view: Review and Finish (phases `fix` and `review`) have one view each. */
const hasViews = (phase: JourneyPhase) => phase !== "fix" && phase !== "review";

/**
 * The round of the deck that was read, on its page: the deck bar, then the step the player is on beside Deck stats.
 */
export function RoundScreen({
  analysis,
  context,
  topdeck,
  collectionImportHref,
  onEditDecklist,
}: {
  analysis: DeckAnalysis;
  context: RecContext;
  /** TopDeck.gg's decks count in the play rates, for its credit line. */
  topdeck: boolean;
  /** The collection import that comes back here. */
  collectionImportHref: Route;
  onEditDecklist: () => void;
}) {
  const { source, collectionRefreshing, signedIn, tool, printings, journey, openDeck, lookup, saves } = useDeckSession();
  useStepAddress(journey);
  const { slug, roundSave, savingChanges, sheet, openSheet, saveForBuy, buySaved } = useRoundSaves();
  const { cart, coverage, retryCoverage } = useRoundCart();
  const deckGroups = useDeckGroups(tool.lines);
  const [view, setView] = useState<ReviewView>(readReviewView);
  function changeView(next: ReviewView) {
    setView(next);
    writeReviewView(next);
  }
  /** The space beside the round's buttons that each step's `StepStatus` renders into. */
  const [statusSlot, setStatusSlot] = useState<HTMLElement | null>(null);
  /** Where Swap's pair heading goes, beside the round's controls (from lg). */
  const [headingSlot, setHeadingSlot] = useState<HTMLElement | null>(null);

  // ── Deck stats (T045) ──────────────────────────────────────────────────────────────────────────────────────────
  const deckStats = useDeckStats({
    analysis,
    entries: journey.after,
    bracket: context.bracket,
    competitive: context.competitive,
    overBracketAdds: journey.overBracketAdds,
    // The round's starting deck, so a deck lookup finishing mid-round (a new analysis of the same deck) keeps the ticks.
    start: journey.before,
    choices: tool.statChoices,
  });
  // ── Fix (T087) ─────────────────────────────────────────────────────────────────────────────────────────────────
  const fix = useFix({
    printings,
    journey,
    analysis,
    // Fix keeps a running spend from the money the round has left (T091). Review asks for its pool when it opens.
    context: withSpent(context, journey.spentUsd),
    report: deckStats,
    choices: tool.statChoices,
    overBracketAdds: journey.overBracketAdds,
  });
  const toSteps = () => document.getElementById(STEPS_ID)?.scrollIntoView({ block: "start", behavior: "smooth" });
  /**
   * What a line that is off offers: "Fix", which opens Fix at that line. Offered once the deck may go on to Fix (Cut
   * keeps it shut while the deck is over 100).
   */
  const canFix = journey.state !== null && journey.stepper.canOpen("fix");
  /** Opens a correction at a line and brings the steps into view. */
  const openCorrection = (line: string) => {
    fix.openAt(line);
    toSteps();
  };
  // A line with no trade that costs nothing offers no Fix, as on Review.
  const fixAction = (line: string): StatAction | null =>
    canFix && fix.blocked(line) === null ? { label: "Fix", onSelect: () => openCorrection(line) } : null;
  const statAction = (stat: StatLine): StatAction | null => (stat.state === "off" ? fixAction(stat.key) : null);
  const curveAction = deckStats?.curve.state === "off" ? fixAction(CURVE_LINE) : null;
  const bracketAction = deckStats && !deckStats.bracket.ok ? fixAction(BRACKET_LINE) : null;
  const comboCount = journey.add.combos.length;
  /** "Find combos" under Bracket: Add's Combos part, in a round that runs Add, when the last Add list had any. */
  const combosAction: StatAction | null =
    comboCount > 0 && journey.stepper.canOpen("add")
      ? {
          label: `Find combos (${comboCount})`,
          onSelect: () => {
            journey.add.openCombos();
            toSteps();
          },
        }
      : null;
  /** The card on screen in a swipe view, which Deck stats previews answering (and on Swap, Deck impact). */
  const [statPreview, setStatPreview] = useState<StatPreview | null>(null);
  const tallyOf = (card: CardSummary | null) => card && toTallyCard(card, card.roles ?? analysis.cardRoles[card.id] ?? []);
  /** The deck graded again with the card on screen in and out: the score and the lines it would flip, for Deck stats. */
  const previewReport = useMemo(
    () => (statPreview ? fix.reportWith([{ in: statPreview.add, out: statPreview.remove }]) : null),
    // reportWith is rebuilt every render; it reads the deck's tally, the bracket and the choices, which are what move it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [statPreview, journey.tally, context.bracket, tool.statChoices, journey.overBracketAdds],
  );
  /** Swap's Deck impact for the pair on screen: beside the cards from lg, in the docked bar below. */
  const swapImpact = useSwapImpact({
    analysis,
    entries: journey.after,
    report: deckStats,
    after: previewReport,
    preview: statPreview,
    hasCollection: journey.add.hasCollection,
  });
  /** What the Deck stats sheet shows; Swap's side sheet opens it too. */
  const [statsSheet, setStatsSheet] = useState<StatsSheetView>("closed");
  /** The cards that can't be in the deck, which count toward no line. */
  const barred = countableCopies(analysis.issues);
  /** The Deck stats lines a card in and a card out would move: the chips shown by the card on screen. */
  const chipsFor = (add: CardSummary | null, remove: CardSummary | null) =>
    deckStats ? statChips(deckStats, tallyOf(add), remove && barred.get(remove.id) === 0 ? null : tallyOf(remove)) : [];
  /** Buy from Deck stats: Finish's cart, once the round is under way and the collection is checked. */
  const roundBuy: RoundBuy | null =
    journey.state && cart.list !== null ? { lines: cart.buyLines, onBuy: () => void saveForBuy(), saved: buySaved } : null;
  // Under a budget the round's money is every card at the price it shows, a card the store lacks at its fallback; without
  // one it is what Buy shows. Finish has Buy's own total, so a budget's isn't shown there beside it: the docked bar shows
  // Buy's, where a pick from Upgrades is seen to count on a phone.
  const budgeted = isBudgeted(tool.budget);
  // Upgrades the player picked are theirs to buy on top of the budget: left out of what is weighed against it.
  const upgradesUsd =
    budgeted && journey.state
      ? upgradeSpendUsd(
          journey.state,
          (id) => cart.lines.some((line) => line.card.id === id),
          (card) => journey.cards.get(card.id) ?? card,
        )
      : 0;
  const showsMoney = !(budgeted && journey.state?.phase === "review");
  // Finish asks whether the deck has enough of what it needs, so its page and docked bar read the lines that way.
  const onFinish = journey.state?.phase === "review";
  const shownStats = useMemo(() => (deckStats && onFinish ? finishedReport(deckStats) : deckStats), [deckStats, onFinish]);
  const statsPanel = shownStats
    ? {
        report: shownStats,
        cards: journey.cards,
        actionFor: statAction,
        curveAction,
        bracketAction,
        combosAction,
        after: previewReport,
        money: showsMoney
          ? {
              totalUsd: !budgeted
                ? cart.totalUsd
                : cart.budgetTotalUsd === null
                  ? null
                  : Math.max(0, Math.round((cart.budgetTotalUsd - upgradesUsd) * 100) / 100),
              notStocked: cart.notStocked,
              upgradesUsd,
              asOf: budgeted ? cart.budgetAsOf : cart.asOf,
              store: cart.store,
              lines: cart.lines,
              buy: roundBuy,
              budget: tool.budget,
              unpricedSkipped: journey.add.state.status === "ready" ? journey.add.state.data.unpricedSkipped : undefined,
              onBudget: tool.changeBudget,
              importHref: tool.collectionMode === null ? collectionImportHref : null,
            }
          : null,
      }
    : null;

  /** Start over goes back to the round's first step as it opens: on Review that is the overview. */
  const startOver = () => {
    fix.close();
    journey.restart();
  };
  // Finish (phase `review`) shows the same controls in its own first sheet.
  /** Review (phase `fix`) lays out its own two sheets, in place of the step's sheet and the Deck stats rail. */
  const onReview = journey.state?.phase === "fix";
  // Review has no step status, and no room kept for one, so its controls end flush with the sheet's edge.
  const roundControls = journey.state && (
    <RoundControls canUndo={journey.canUndo} onUndo={journey.undo} onStartOver={startOver} slotRef={onReview ? undefined : setStatusSlot} />
  );
  /** Swap has two sheets of its own too: the pair, and Deck impact where the rail would be. */
  const onSwap = journey.state?.phase === "replace";
  /** A step that shows a pair with Deck impact, which the docked bar says below lg: Swap, and a correction. */
  const comparing = onSwap || (onReview && fix.correction !== null);
  /** The docked Deck stats bar: not over Review's overview, which says the same things. */
  // Without stat targets there is no Deck stats, but Swap's pair still has its impact to show in the bar.
  const statsDocked = (statsPanel !== null || swapImpact !== null) && !(onReview && fix.correction === null);

  /*
   * The opening shuffle: up from the player's arrival until the step they land on has its cards (a step that failed
   * counts), then away for the visit, as a later step's loading has its own. Add asks for nothing in a full deck.
   */
  const step = journey.state?.phase;
  const isLoading = (status: string) => status === "loading" || status === "idle";
  const isReady =
    step === "cut"
      ? !isLoading(tool.cut.status)
      : step === "add" && journey.openSlots > 0
        ? !isLoading(journey.add.state.status)
        : step === "replace"
          ? !isLoading(journey.replace.state.status)
          : // Review's overview needs only the deck's stats, which the analysis gives.
            step !== undefined;
  const { bfcacheId } = useRouter();
  const [openedAt, setOpenedAt] = useState<string | null>(null);
  if (isReady && openedAt !== bfcacheId) setOpenedAt(bfcacheId);

  // Home's "Save deck" (`start=save`): saving starts with the round.
  const savesOnArrival = useSearchParams().get(START_PARAM) === START_SAVE;
  const savedOnArrival = useRef(false);
  const hasDeck = journey.deck !== null;
  useEffect(() => {
    if (!savesOnArrival || !hasDeck || savedOnArrival.current) return;
    savedOnArrival.current = true;
    window.history.replaceState(
      null,
      "",
      roundAddressWith((params) => params.delete(START_PARAM)),
    );
    queueMicrotask(openSheet);
    // Once, when the round is up.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savesOnArrival, hasDeck]);

  return (
    <>
      <section aria-label="Recommendations" className="flex flex-col gap-2">
        <DeckBar
          collectionImportHref={collectionImportHref}
          analysis={analysis}
          context={context}
          companion={journey.companion[0]?.card ?? null}
          deckName={tool.openDeck?.name ?? tool.deckName ?? suggestedDeckName(analysis)}
          openDeck={openDeck ? { deck: openDeck, onClose: tool.closeSavedDeck } : undefined}
          onRename={tool.renameDeck}
          coverage={
            journey.deck && (source.kind === "browser" || source.kind === "account") ? (
              collectionRefreshing ? (
                <span role="status" className="whitespace-nowrap">
                  Checking collection…
                </span>
              ) : coverage ? (
                <DeckCoverage status={coverage} retry={retryCoverage} />
              ) : undefined
            ) : undefined
          }
          onBracketChange={tool.changeBracket}
          competitive={tool.competitive}
          onCompetitiveChange={tool.changeCompetitive}
          collectionMode={tool.collectionMode}
          onCollectionModeChange={tool.changeCollectionMode}
          onEditDecklist={onEditDecklist}
        />
        <CommanderLookupBar lookup={lookup} />
        {journey.state && (
          <StatPreviewProvider onChange={setStatPreview} chipsFor={chipsFor}>
            {/* While a round is on screen the site alert stands still, and News is hidden. */}
            <DeckWorkspaceMark />
            <StepStatusSlot value={statusSlot}>
              {/* Finish carries its own Deck stats sheet, Review is one and Swap has Deck impact: from lg the rail steps
                  aside on all three. */}
              <div
                className={cn(
                  statsDocked && DECK_STATS_DOCK,
                  statsPanel && !onReview && !onSwap && journey.state.phase !== "review" && WITH_STATS_RAIL,
                )}
              >
                {/* scroll-mt clears the sticky deck bar when "Pick cuts" brings the steps back into view. */}
                <div id={STEPS_ID} className={ROUND_COLUMN}>
                  {/* Paper sheets on the wood, one per section: the tabs with Save, then the step (with this round's controls). */}
                  <Sheet as="div" padding="bar" inset className="flex flex-col gap-2">
                    {/* The tabs share the row's start. Save wraps under them only on screens narrower than 360 px. */}
                    <div className="flex flex-wrap items-center gap-2">
                      <div className="min-w-0 flex-auto">
                        <JourneyStepper
                          phases={journey.phases}
                          phase={journey.state.phase}
                          canOpen={journey.stepper.canOpen}
                          onSelect={journey.stepper.select}
                        />
                      </div>
                      {hasViews(journey.state.phase) && <ViewToggle view={view} onChange={changeView} />}
                      <RoundSaveButton save={roundSave} busy={savingChanges} />
                    </div>
                    <CopySaveStatus save={roundSave} />
                  </Sheet>
                  {onReview && (
                    <FixPhase
                      journey={journey}
                      fix={fix}
                      analysis={analysis}
                      report={deckStats}
                      hasCollection={journey.add.hasCollection}
                      controls={roundControls}
                      combosAction={combosAction}
                      money={statsPanel?.money ?? null}
                      onFind={openCorrection}
                      impact={swapImpact}
                      onAllStats={statsPanel && (() => setStatsSheet("stats"))}
                    />
                  )}
                  {journey.state.phase !== "review" && journey.state.phase !== "fix" && (
                    // Swap sets the step's sheet beside Deck impact, as Review's two sheets sit.
                    <div className={onSwap ? SIDE_SHEETS : "contents"}>
                      <Sheet as="div" padding="compact" inset className={cn("flex min-w-0 flex-col gap-3", onSwap && "short-phone:gap-2")}>
                        {onSwap ? (
                          // As on a correction: from lg the pair's heading takes the left of the controls' row, to keep
                          // the height. Below it, a seam sets the controls apart from the pair. The rule under the
                          // heading is the step's progress.
                          <div
                            className={cn(
                              "flex flex-col gap-3 lg:grid lg:grid-cols-[minmax(0,1fr)_auto] lg:items-start lg:gap-x-4",
                              // The list view deals its heading with the pair, so there is none here to rule off.
                              view === "swipe" && "short-phone:gap-2 lg:gap-y-2",
                            )}
                          >
                            <div className="border-b border-seam pb-2 lg:col-start-2 lg:row-start-1 lg:border-b-0 lg:pb-0">
                              {roundControls}
                            </div>
                            <div ref={setHeadingSlot} className="min-w-0 empty:hidden lg:col-start-1 lg:row-start-1" />
                            {view === "swipe" && (
                              <div className="lg:col-span-2">
                                <SwapProgress journey={journey} />
                              </div>
                            )}
                          </div>
                        ) : (
                          roundControls
                        )}
                        {journey.state.phase === "cut" && (
                          <CutPhase
                            journey={journey}
                            cutState={tool.cut}
                            view={view}
                            deckGroups={deckGroups}
                            trim={
                              deckStats
                                ? {
                                    stats: deckStats.stats,
                                    cardRoles: analysis.cardRoles,
                                    everyDeck: analysis.statTargets?.bracketLimits.everyDeckIds ?? [],
                                  }
                                : undefined
                            }
                            onShowList={() => changeView("list")}
                          />
                        )}
                        {journey.state.phase === "add" && (
                          <AddPhase
                            journey={journey}
                            view={view}
                            roles={deckStats?.stats.filter((stat) => stat.group === "roles") ?? []}
                            onShowUnowned={() => tool.changeCollectionMode("first")}
                            uploadHref={
                              (signedIn
                                ? `${collectionImportHref}&ifEmpty=1`
                                : `/sign-in?next=${encodeURIComponent(`${collectionImportHref}&ifEmpty=1`)}`) as Route
                            }
                          />
                        )}
                        {onSwap && (
                          <ReplacePhase
                            journey={journey}
                            view={view}
                            analysis={analysis}
                            report={deckStats}
                            // The list deals a card among its tiles, so there the heading stays with the pair.
                            headingSlot={view === "swipe" ? headingSlot : null}
                          />
                        )}
                        {isTournament(context.bracket, context.competitive) && journey.state.phase !== "cut" && <TopDeckCredit />}
                      </Sheet>
                      {onSwap && (
                        <SwapSide
                          impact={swapImpact}
                          listView={view === "list"}
                          onAllStats={statsPanel && (() => setStatsSheet("stats"))}
                        />
                      )}
                    </div>
                  )}
                  {journey.state.phase === "review" && (
                    <ReviewPhase
                      journey={journey}
                      report={shownStats}
                      busy={savingChanges}
                      fix={fix}
                      choices={tool.statChoices}
                      onChoice={tool.setStatChoice}
                      collectionOnly={journey.add.collectionOnly}
                      cart={cart}
                      onBuy={() => void saveForBuy()}
                      buySaved={buySaved}
                      analysis={analysis}
                      context={context}
                      topdeck={topdeck}
                    />
                  )}
                </div>
                {statsPanel && journey.state.phase !== "review" && !onReview && !onSwap && (
                  <DeckStatsRail className="hidden lg:flex" {...statsPanel} />
                )}
                {statsDocked && (
                  <DeckStatsFooter
                    className="lg:hidden"
                    dock="lg"
                    comparing={comparing}
                    impact={swapImpact}
                    view={statsSheet}
                    onViewChange={setStatsSheet}
                    stats={statsPanel}
                    cart={showsMoney ? null : cart}
                  />
                )}
              </div>
            </StepStatusSlot>
          </StatPreviewProvider>
        )}
      </section>
      {sheet && (
        <NewDeckSheet
          start={sheet.start}
          slot={tool.slotNow()}
          slug={slug}
          read={sheet.read}
          // The round goes on in the deck just saved.
          onSaved={(saved, written) => tool.trackSavedDeck(saved, written.deck, written.placement ?? saves.roundPlacement())}
          onClose={sheet.close}
        />
      )}
      <Dialog open={journey.stepper.leaving !== null} onOpenChange={(open) => !open && journey.stepper.cancelLeave()}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <TriangleAlert aria-hidden className="size-5 text-warning" />
              Deck Under 100
            </DialogTitle>
            <DialogDescription>
              The deck is at {COMMANDER_DECK_SIZE - journey.openSlots} of {COMMANDER_DECK_SIZE}. Continue anyway?
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline">
                Keep adding
              </Button>
            </DialogClose>
            <Button type="button" onClick={journey.stepper.confirmLeave}>
              Continue
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {/* Last, so it sits over the step's own loading shuffle: one shuffle from the page before to the step's first card. */}
      {!isReady && openedAt !== bfcacheId && <ShuffleDeck {...OPENING_COPY} loader />}
    </>
  );
}
