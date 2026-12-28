"use client";

import { useEffect, useMemo, useRef, useState, useTransition, type ReactNode } from "react";
import Link from "next/link";
import type { Route } from "next";
import { useRouter, useSearchParams } from "next/navigation";
import { GalleryHorizontalEnd, List, TriangleAlert } from "lucide-react";
import type { CardId, CardSummary, DeckAnalysis, IsoDateTime } from "@mtg/core/contract";
import { COMMANDER_DECK_SIZE, isTournament, needsCommanderPick } from "@mtg/core/commander";
import {
  countableCopies,
  BRACKET_LINE,
  CURVE_LINE,
  IDLE_SAVE_MENU,
  deckBeforeUpgrades,
  deckKey,
  deckScreen,
  finishedReport,
  missingSpendUsd,
  placementIn,
  saveMenuReducer,
  showsRound,
  toTallyCard,
  upgradeSpendUsd,
  upgradeSwaps,
  withSpent,
  type GatedDeck,
  type JourneyPhase,
  type SaveMenuAction,
  type StatLine,
} from "@mtg/core/journey";
import { pendingSaveInput, type LineFixes, type PendingSave } from "@mtg/core/parse";
import { capBlocksSpend, ownedModeFor } from "@mtg/core/scoring";
import { expectedMissing, learnMissing, missingFromCoverage } from "@mtg/core/shop";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { FEATURED_DECKS } from "@/lib/featured-decks";
import { CommanderLookupBar, CommanderLookupSheet } from "./commander-lookup";
import { DeckBar } from "./deck-bar";
import { DeckCoverage } from "./deck-coverage";
import { DecklistInput, useDecklistInput } from "./decklist-input";
import { readReviewView, writeReviewView, type ReviewView } from "@/lib/review-view";
import { Sheet, SHEET_STACK } from "@/components/ui/sheet";
import { LineFixList } from "./line-fix-list";
import { ResumeDeckDialog } from "./resume-deck-dialog";
import { OpenDeckBar } from "@/components/decks/open-deck-bar";
import { DeckWorkspaceMark } from "@/components/layout/deck-workspace-mark";
import type { BuySaveState, RoundBuy } from "@/components/decks/buy-buttons";
import { deckNameFor, suggestedDeckName, type SheetDeck } from "@/components/decks/save-deck-sheet";
import { LeaveGuard } from "@/components/ui/leave-guard";
import { useShoppingCart } from "@/components/decks/use-shopping-cart";
import { ShuffleDeck } from "./shuffle-deck";
import { PageHero } from "@/components/ui/page-hero";
import { PageTour } from "@/components/tour/page-tour";
import { SPEND_FIELD_LABEL, StartSettings } from "./start-settings";
import { loadPriceOf, requestStore } from "@/lib/shown-prices";
import { isBudgeted } from "./deck-stats/budget-row";
import { asOfSuffix, formatUsd } from "@/lib/format";
import { TopDeckCredit } from "./topdeck-credit";
import { BUILDING_COPY, OPENING_COPY } from "./build/build-view";
import { DeckStatsFooter, type StatsSheetView } from "./deck-stats/deck-stats-footer";
import { DeckStatsRail } from "./deck-stats/deck-stats-rail";
import type { StatAction } from "./deck-stats/deck-stats-panel";
import { useDeckStats } from "./deck-stats/use-deck-stats";
import { statChips } from "./deck-stats/stat-chips";
import { StatPreviewProvider, type StatPreview } from "./deck-stats/stat-preview";
import { AddPhase } from "./journey/add-phase";
import { CutPhase } from "./journey/cut-phase";
import { FixPhase } from "./journey/fix-phase";
import { JourneyStepper } from "./journey/journey-stepper";
import { SIDE_SHEETS } from "./journey/sheet-layout";
import { ReplacePhase, SwapProgress } from "./journey/replace-phase";
import { ReviewPhase, roundInIds } from "./journey/review-phase";
import { CopySaveStatus, RoundControls, RoundSaveButton, StepStatusSlot, type RoundSave } from "./journey/round-bar";
import { useFix } from "./journey/use-fix";
import { SwapSide } from "./swap/swap-side";
import { useSwapImpact } from "./swap/use-swap-impact";
import { useDeckGroups } from "./use-deck-groups";
import { CommanderPick } from "./commander-pick";
import { useDeckSession, commandersOf } from "./deck-session";
import { NewDeckSheet, type SheetStart } from "./new-deck-sheet";
import { ImportedFrom, ReadingFailure, ReadingIssues } from "./reading-notes";
import { editorUrl, savedDeckUrl } from "./use-deck-saves";
import { type SubmitRead } from "./use-deck-tool";
import { useOnScreen } from "@/lib/use-on-screen";
import { useDeckCoverage } from "./use-deck-coverage";
import { MAX_DECK_NAME_CHARS } from "@mtg/core/schemas";
import { BUILD_COMMANDER_PARAM, BUILT_DECK_HREF, START_PARAM, START_SAVE, TEXT_LINK, UPGRADE_DECK_HREF } from "@/lib/constants";
import { LINK_SITES_TEXT } from "@/lib/import-guides";
import { collectionCounts } from "@/lib/deck-collection";
import { getApis } from "@/lib/api/client";
import { DECK_TOOL_RETURN_HREF, RESUME_DECK, RESUME_PARAM, RESUME_ROUND, RESUME_SAVE, takePendingSave } from "@/lib/pending-save";
import { useSignInReturn } from "@/lib/use-sign-in-return";
import { ErrorText } from "@/components/ui/error-text";

/** Basic lands' type lines start so ("Basic Land", "Basic Snow Land"): a fitted list keeps them, as every player owns them. */
const BASIC_TYPE_PREFIX = "Basic ";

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
 * The page at /upgrade: the decklist box, then the round of the deck that was read (`useDeckSession`). `topdeck`:
 * TopDeck.gg's decks count in the play rates, for its credit line. `about`: how the tool works (`ToolAbout`), shown on the
 * start screen only.
 */
export function DeckTool({ topdeck, about }: { topdeck: boolean; about: ReactNode }) {
  // ?deck=<code> opens one of the signed-in player's saved decks instead of the deck from their last visit.
  // ?commander=<slug> opens a featured deck from the landing page carousel.
  const searchParams = useSearchParams();
  const openCode = searchParams.get("deck");
  const commanderSlug = searchParams.get(BUILD_COMMANDER_PARAM);
  // ?resume=save finishes a save a signed-out player started, now that they have signed in.
  const resumeSave = searchParams.get(RESUME_PARAM) === RESUME_SAVE;
  // ?resume=round is the tool's own way back (a collection import): the last deck is offered even when it is saved.
  const resumeRound = searchParams.get(RESUME_PARAM) === RESUME_ROUND;
  // ?resume=deck is Home's Continue: the remembered deck is read and its round opens, with no question first.
  const continuing = searchParams.get(RESUME_PARAM) === RESUME_DECK;
  const {
    source,
    collectionLoaded,
    refreshCollection,
    collectionRefreshing,
    signedIn,
    copies,
    tool,
    printings,
    collectionOn,
    gate,
    deckBuild,
    journey,
    workingDeckKey,
    unsaved,
    openDeck,
    lookup,
    checkLookup,
    clearAll,
    saves,
  } = useDeckSession();
  const { analysis, context } = tool;
  /** The commander's, for a saved deck's address. */
  const slug = analysis?.commanderKey.commanders[0]?.slug;
  const isOnScreen = useOnScreen();
  const collectionDeckCode = tool.openDeck?.code ?? openCode;
  const collectionReturnPath = collectionDeckCode
    ? `${UPGRADE_DECK_HREF}?deck=${encodeURIComponent(collectionDeckCode)}`
    : DECK_TOOL_RETURN_HREF;
  const collectionImportHref = `/collection/import?next=${encodeURIComponent(collectionReturnPath)}` as Route;
  /** What is on screen, which everything drawn below goes by. */
  const screen = deckScreen({ reading: tool.reading, gate: gate.state });
  /**
   * The paste screen's "Use my collection". Off sets the collection aside; on applies it (T091): owned cards only at a
   * $0 budget, owned cards first otherwise, then cards they don't own within the budget. The budget moves with the
   * setting and the setting with the budget (`settingForBudget`, `budgetForSetting` in the deck tool).
   */
  function chooseCollection(on: boolean) {
    tool.changeCollectionMode(on ? ownedModeFor(tool.budget) : "off");
  }
  /** The start form's Bracket select, for the above-bracket warning's Cancel. */
  const bracketSelect = useRef<HTMLButtonElement>(null);
  const warning = screen.name === "pasteForm" ? screen.warning : null;
  /** A pasted deck estimated above the chosen bracket (T091), until the player goes on or goes back to the Bracket. */
  const bracketWarning = warning?.status === "bracketWarning" ? warning : null;
  /**
   * A pasted deck whose missing copies already cost more than Max to spend (T102), with a collection, until the player
   * raises the budget or goes back to it. Without a collection a pasted deck counts as their own, so it never shows.
   */
  const budgetWarning = warning?.status === "budgetWarning" ? warning : null;
  /**
   * The open saved deck's Save menu: Save changes or Save as copy, one at a time. The open deck's own auto-saves are apart
   * from it (`tool.openDeck`), as they may run while a copy is made.
   */
  const [saveMenu, setSaveMenu] = useState(IDLE_SAVE_MENU);
  const sendSaveMenu = (action: SaveMenuAction) => setSaveMenu((menu) => saveMenuReducer(menu, action));
  const savingChanges = saveMenu.status === "saving" && saveMenu.action === "changes";
  const [copyRound, setCopyRound] = useState(tool.round);
  if (copyRound !== tool.round) {
    setCopyRound(tool.round);
    sendSaveMenu({ type: "newRound" });
  }
  const deckGroups = useDeckGroups(tool.lines);
  const [openError, setOpenError] = useState<string | null>(null);
  const [view, setView] = useState<ReviewView>(readReviewView);
  const router = useRouter();
  /** The Save sheet, for a deck that isn't saved yet. */
  const [saveSheet, setSaveSheet] = useState<SheetStart | null>(null);
  /** The built deck's page is on its way, for a list fitted to the collection. */
  const [leaving, startLeaving] = useTransition();
  /** The space beside the round's buttons that each step's `StepStatus` renders into. */
  const [statusSlot, setStatusSlot] = useState<HTMLElement | null>(null);
  /** Where Swap's pair heading goes, beside the round's controls (from lg). */
  const [headingSlot, setHeadingSlot] = useState<HTMLElement | null>(null);
  /** The decklist box and its file, kept here so they are as they were when the box opens again over a round. */
  const decklist = useDecklistInput(tool.text, tool.setText);
  const restoreStarted = useRef(false);
  const coverageEnabled = !tool.stale;
  const coverage = useDeckCoverage(journey.deck, source, tool.openDeck?.deckId, coverageEnabled && !collectionRefreshing);
  // Finish's shopping list: copies the collection doesn't supply. Undefined while the collection loads, refreshes or is
  // checked, so a collector never sees the no-collection list flash first. Null without a collection, where coverage is
  // off (build mode, a stale deck) or on an error: the list then offers this round's cards or the whole deck.
  const coverageData = coverage?.status === "ready" ? coverage.data.coverage : null;
  const hasCollectionSource = source.kind === "browser" || source.kind === "account";
  const coverageChecking =
    coverageEnabled && (source.kind === "loading" || (hasCollectionSource && coverage?.status !== "ready" && coverage?.status !== "error"));
  const freshMissing = useMemo(
    () => (coverageChecking ? undefined : coverageData ? missingFromCoverage(coverageData) : null),
    [coverageChecking, coverageData],
  );
  /*
   * The collection is read again whenever the window takes focus (back from a TCGplayer tab, say). While that read and
   * the coverage after it are out, the last answer for this same deck stays up, so the cart, the money slot and Finish's
   * upgrades don't blank and load again on every return. A different deck never inherits it, and only a collection's
   * answer is held: a collector must never see the no-collection list stand in while theirs is checked.
   */
  const [heldMissing, setHeldMissing] = useState<{
    deck: string;
    missing: ReadonlyMap<CardId, number>;
    /** The deck without its picked upgrades, and what is known of every card in it and in the mixes picked so far. */
    base: string;
    known: ReadonlyMap<CardId, number>;
  } | null>(null);
  /*
   * A pick on Finish's Upgrades is the exception: the deck changes by one swap whose card is known to be missing, so the
   * cart and its total take it at once, and the coverage read that follows confirms it.
   */
  const upgradeBaseKey = useMemo(() => (journey.state ? deckKey(deckBeforeUpgrades(journey.state)) : null), [journey.state]);
  const workingCardIds = useMemo(
    () => (journey.deck ? [...journey.deck.commanders, ...journey.deck.cards.map((c) => c.cardId)] : []),
    [journey.deck],
  );
  if (
    freshMissing &&
    workingDeckKey !== null &&
    upgradeBaseKey !== null &&
    (heldMissing?.deck !== workingDeckKey || heldMissing.missing !== freshMissing)
  ) {
    const known = heldMissing?.base === upgradeBaseKey ? heldMissing.known : new Map<CardId, number>();
    setHeldMissing({
      deck: workingDeckKey,
      missing: freshMissing,
      base: upgradeBaseKey,
      known: learnMissing(known, workingCardIds, freshMissing),
    });
  }
  const coverageMissing = useMemo(() => {
    if (freshMissing !== undefined || heldMissing === null) return freshMissing;
    if (heldMissing.deck === workingDeckKey) return heldMissing.missing;
    if (heldMissing.base !== upgradeBaseKey || !journey.state) return undefined;
    return expectedMissing(heldMissing.known, workingCardIds, new Set(upgradeSwaps(journey.state).map((s) => s.replacement.id)));
  }, [freshMissing, heldMissing, workingDeckKey, upgradeBaseKey, workingCardIds, journey.state]);
  const hasWorkingDeck = journey.deck !== null;
  useEffect(() => {
    if (!coverageEnabled || !hasWorkingDeck) return;
    const onFocus = () => {
      void refreshCollection();
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [coverageEnabled, hasWorkingDeck, refreshCollection]);

  // ── Deck stats (T045) ──────────────────────────────────────────────────────────────────────────────────────────
  const deckStats = useDeckStats({
    analysis,
    entries: journey.after,
    bracket: context?.bracket ?? null,
    competitive: context?.competitive,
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
    // Fix keeps a running spend from the money the round has left (T091). Nothing is read while the round is off the screen,
    // as for a list on its way to being fitted: Review asks for its pool when it opens.
    context: showsRound(screen) ? withSpent(context, journey.spentUsd) : null,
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
  const tallyOf = (card: CardSummary | null) =>
    card && analysis ? toTallyCard(card, card.roles ?? analysis.cardRoles[card.id] ?? []) : null;
  /** The deck graded again with the card on screen in and out: the score and the lines it would flip, for Deck stats. */
  const previewReport = useMemo(
    () => (statPreview ? fix.reportWith([{ in: statPreview.add, out: statPreview.remove }]) : null),
    // reportWith is rebuilt every render; it reads the deck's tally, the bracket and the choices, which are what move it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [statPreview, journey.tally, context?.bracket, tool.statChoices, journey.overBracketAdds],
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
  const barred = countableCopies(analysis?.issues ?? []);
  /** The Deck stats lines a card in and a card out would move: the chips shown by the card on screen. */
  const chipsFor = (add: CardSummary | null, remove: CardSummary | null) =>
    deckStats ? statChips(deckStats, tallyOf(add), remove && barred.get(remove.id) === 0 ? null : tallyOf(remove)) : [];
  /*
   * The round's cart (T102): Finish's shopping list, the docked Deck stats bar, the Budget line and Deck stats' Buy all
   * read it, so they show one total, the one Buy sends, and follow a line removed from the list. Requests keep the round
   * spend (`withSpent(context, journey.spentUsd)`): the money left for suggestions is a ranker input, this is a display.
   */
  const roundIds = roundInIds(journey);
  // The companion is bought with the deck (T126), so the cart lists it; Deck stats' counts stay on the 100.
  const cartEntries = useMemo(() => [...journey.after, ...journey.companion], [journey.after, journey.companion]);
  const cart = useShoppingCart({
    entries: cartEntries,
    missing: coverageMissing,
    roundIds,
    // Without a collection a pasted deck counts as the player's own cards: the cart is what the round puts in, and
    // "Whole deck" is there for a deck they don't own yet.
    scopeToggle: coverageMissing === null,
    // A built deck was bought whole, so its cart is the whole deck until the player picks this round's cards alone.
    defaultScope: (journey.state?.bought.length ?? 0) > 0 ? "deck" : "round",
    resetKey: tool.round,
  });
  /** Buy from Deck stats: Finish's cart, once the round is under way and the collection is checked. */
  const roundBuy: RoundBuy | null =
    journey.state && cart.list !== null ? { lines: cart.buyLines, onBuy: () => void saveForBuy(), saved: buySaveState() } : null;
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

  /*
   * Open where the player left off: a featured deck when the link named one and a saved deck when the link named one,
   * both analyzed; otherwise the deck from their last visit goes back in the decklist box, unanalyzed, for them to
   * run or clear. The two link paths analyze, so they wait for the saved collection first, so owned-only suggestions
   * apply from the first load; the remembered deck only fills the box, so it restores at once rather than risking the
   * player's own paste or "Use sample deck" click, made while the collection is still loading, being overwritten.
   */
  useEffect(() => {
    if (restoreStarted.current) return;

    // ?commander=<slug> loads a featured deck from the landing page carousel; an unknown slug falls through to the
    // remembered deck, same as no slug at all.
    const featured = commanderSlug !== null ? FEATURED_DECKS.find((d) => d.slug === commanderSlug) : undefined;
    const hasLink = openCode !== null || featured !== undefined;

    if (!hasLink) {
      restoreStarted.current = true;
      // A fresh paste screen offers back only a deck this browser alone holds; a saved one waits in My decks. Coming from
      // the built deck's page there is a deck already: its round, or the list it was fitted to.
      if (tool.reading.status === "empty") tool.restoreLastDeck({ unsavedOnly: !resumeRound, offered: continuing });
      return;
    }

    if (!collectionLoaded) return;
    restoreStarted.current = true;

    if (featured) {
      void tool.submitFeatured(featured.decklist).then((outcome) => {
        if (outcome.status === "read") {
          gate.send({ type: "opened" });
          checkLookup(outcome.analysis);
        }
      });
      return;
    }
    // hasLink is true and featured is undefined here, so openCode must be set; the check just gives TS proof of it.
    if (openCode === null) return;

    void tool.openSavedDeck(openCode).then((r) => {
      if (!r.ok) {
        setOpenError(r.error.message);
        // Fall back to the remembered deck, in the box, rather than an empty one: the link failing shouldn't cost them their work.
        tool.restoreLastDeck();
        return;
      }
      if (r.data.status !== "read") return;
      gate.send({ type: "opened" });
      checkLookup(r.data.analysis);
    });
    // checkLookup is rebuilt with every render, like tool and lookup; restoreStarted is what keeps this to one run.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tool, lookup, collectionLoaded, openCode, commanderSlug, resumeRound]);
  /*
   * Back from signing in to save: the deck they asked to save was kept in this browser, so it is saved to the account
   * now and opened in its editor. Their collection needs nothing here: a browser collection moves to the account on
   * its own at sign-in. Waits until the collection source knows they are signed in; a player who came back signed out
   * keeps the stash for their next try.
   */
  const { state: resumedSave } = useSignInReturn({
    asked: resumeSave,
    signedIn,
    take: takePendingSave,
    run: async (pending: PendingSave) => {
      const r = await getApis().actions.saveDeck(pendingSaveInput(pending));
      if (!r.ok) return r.error.message;
      saves.keptAfterSignIn(pending, r.data);
      router.replace(savedDeckUrl(r.data.code));
      return null;
    },
  });

  // The paste screen's tour waits for the collection, which decides what its budget step lights.
  const startTourReady = collectionLoaded && !collectionRefreshing && !continuing;
  /**
   * The deck from the last visit goes back in the box on arrival, and the player is asked whether to carry on with it.
   * Once they answer or wave the question away it stays answered, and the box keeps whatever they chose.
   */
  const waved = gate.state.status === "form" && gate.state.waved;
  const asksResume = screen.name === "pasteForm" && !continuing && tool.showsRestoredDeck && !waved && !collectionRefreshing;

  /** The deck bar's pencil: the decklist box opens at the top of the page, so the page goes there with it. */
  function editDecklist() {
    gate.send({ type: "edited" });
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function changeView(next: ReviewView) {
    setView(next);
    writeReviewView(next);
  }

  /**
   * Analyzes the decklist box. A decklist that couldn't be read keeps the box open with the error, rather than folding it
   * away over the last deck's suggestions.
   */
  async function analyze() {
    gate.send({ type: "asked", asked: "analyze" });
    const outcome = await tool.submit();
    if (outcome.status !== "read") return;
    // The admin home's usage numbers: a journey started from a pasted deck. A count, so a failure is let go.
    void getApis().actions.recordJourneyStart({ kind: "paste" });
    startRound(outcome);
  }

  /**
   * The commander picker's choice (T138): the deck is read again with those commanders, then the round starts as it
   * does for a pasted deck.
   */
  async function pickCommanders(picked: readonly CardId[]) {
    const outcome = await tool.pickCommanders(picked);
    if (outcome.status === "read") startRound(outcome);
  }

  /** The unmatched lines are all fixed or skipped: the deck is read again and goes on as it would have. */
  async function settleLines(fixes: LineFixes): Promise<boolean> {
    const outcome = await tool.fixLines(fixes);
    if (outcome.status !== "read") return false;
    const picks = outcome.analysis !== null && needsCommanderPick(outcome.analysis.issues);
    const at = gate.now();
    if (at.status === "form" && at.asked === "fit" && !picks) await fitRead(outcome);
    else startRound(outcome);
    return true;
  }

  /** After a deck is read: the bracket and budget warnings, then the round. */
  function startRound(outcome: SubmitRead) {
    const { analysis: analyzed, lines, bracket } = outcome;
    // Lines that matched no card are settled first (`LineFixList`), under the box they came from.
    if (lines.some((l) => l.resolution.status !== "resolved")) return;
    // An empty list has no round to open: the form stays.
    if (!analyzed) {
      toTop();
      checkLookup(null);
      return;
    }
    // A deck without a commander to play asks for one first (the picker); the warnings wait for the deck it picks.
    if (needsCommanderPick(analyzed.issues)) {
      beginRound(analyzed);
      return;
    }
    const deck: GatedDeck = { analysis: analyzed, lines };
    // A deck stronger than the bracket asked for is said so first: the round would bring it down (T091).
    if (bracket !== null && analyzed.estimatedBracket > bracket) {
      gate.send({ type: "overBracket", estimated: analyzed.estimatedBracket, chosen: bracket, deck });
      return;
    }
    void beginOrWarnBudget(deck);
  }

  /**
   * What the copies a pasted deck lacks cost (T102), the shopping list's money at the round's start, with the newest
   * price date among them. Null until the collection's copies are in, and without a collection.
   */
  function missingEntriesOf({ analysis: analyzed, lines }: GatedDeck): { card: CardSummary; quantity: number }[] | null {
    if (!copies) return null;
    const byId = new Map<CardId, CardSummary>();
    for (const { resolution } of lines) if (resolution.status === "resolved") byId.set(resolution.card.id, resolution.card);
    // The companion is one more copy to buy (T126).
    const main = analyzed.deck.cards.flatMap((c) => {
      const card = c.section === "main" || c.section === "companion" ? byId.get(c.cardId) : undefined;
      return card ? [{ card, quantity: c.section === "companion" ? 1 : c.quantity }] : [];
    });
    return [...analyzed.commanderKey.commanders.map((card) => ({ card, quantity: 1 })), ...main];
  }

  /**
   * The round starts, unless the deck's missing copies already cost more than Max to spend: that is said first. Reading a
   * store's prices can outlast the player's wish for it: Clear, Cancel or another read meanwhile stops it here.
   */
  async function beginOrWarnBudget(deck: GatedDeck) {
    const asked = tool.asked();
    const spendUsd = tool.budget?.spendUsd;
    const entries = spendUsd === undefined ? null : missingEntriesOf(deck);
    if (spendUsd !== undefined && entries !== null && copies) {
      gate.send({ type: "checkingBudget" });
      let priced = entries;
      // At the store they buy from, which takes a read: the round waits for it.
      if (requestStore()) {
        const priceOf = await loadPriceOf(entries.map((e) => e.card));
        if (!tool.stillFor(asked)) return;
        priced = entries.map((e) => ({ ...e, card: priceOf(e.card) }));
      }
      const costUsd = missingSpendUsd(priced, copies);
      if (costUsd > spendUsd) {
        const asOf = priced
          .filter((e) => e.card.price && e.quantity > (copies.get(e.card.id) ?? 0))
          .reduce<IsoDateTime | null>((newest, e) => (newest === null || e.card.price!.asOf > newest ? e.card.price!.asOf : newest), null);
        gate.send({ type: "overBudget", costUsd, asOf, spendUsd, deck });
        return;
      }
    }
    beginRound(deck.analysis);
  }

  /** A warning's Cancel: back to the form alone, at the field the warning was about. */
  const backToForm = () => gate.send({ type: "sentBack" });
  /** Whether a warning that closes was cancelled, so its field takes the focus its dialog hands back. */
  function returnsTo(field: "bracket" | "budget"): boolean {
    const at = gate.now();
    return at.status === "form" && at.focus === field;
  }
  function focusBudget(e: Event) {
    if (!returnsTo("budget")) return;
    e.preventDefault();
    const field = document.querySelector<HTMLInputElement>(`input[aria-label="${SPEND_FIELD_LABEL}"]`);
    field?.scrollIntoView({ block: "center", behavior: "smooth" });
    field?.focus({ preventScroll: true });
  }

  /** A round opens at its top, wherever the form or the built deck was scrolled to: Review's verdict is the first thing up. */
  const toTop = () => window.scrollTo({ top: 0, behavior: "instant" });

  /** The analyzed deck's round starts: the decklist box folds away on Upgrade. */
  function beginRound(analyzed: DeckAnalysis) {
    const before = gate.now();
    gate.send({ type: "opened" });
    toTop();
    checkLookup(analyzed);
    if (before.status !== "round" && before.thenSave) {
      const { name, isPrivate } = tool.saveChoice();
      setSaveSheet({ name: name ?? suggestedDeckName(analyzed), isPrivate });
    }
  }

  function focusBracket(e: Event) {
    if (!returnsTo("bracket")) return;
    e.preventDefault();
    const select = bracketSelect.current;
    select?.scrollIntoView({ block: "center", behavior: "smooth" });
    select?.focus({ preventScroll: true });
  }

  /** The form's Cancel: back to the deck on screen. A list being read, and a round about to start on one, are let go. */
  function cancelEdit() {
    tool.cancelRead();
    gate.send({ type: "cancelled" });
  }

  // Home's Continue and "Save deck". Down here, below what they call.
  const continued = useRef(false);
  useEffect(() => {
    if (!continuing || continued.current || !tool.showsRestoredDeck || !collectionLoaded || collectionRefreshing) return;
    continued.current = true;
    const thenSave = searchParams.get(START_PARAM) === START_SAVE;
    gate.send({ type: "asked", asked: "analyze", thenSave });
    if (thenSave) window.history.replaceState(null, "", `${UPGRADE_DECK_HREF}?${RESUME_PARAM}=${RESUME_DECK}`);
    void tool.submit().then((outcome) => {
      if (outcome.status === "read") startRound(outcome);
    });
    // Once, when the remembered deck is in the box and the collection is known.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [continuing, tool.showsRestoredDeck, collectionLoaded, collectionRefreshing]);

  /**
   * Fits a list to the collection: the list fixes the commander and the bracket, its owned cards (and its
   * basic lands, assumed owned) are kept, and the build fills the rest from the collection.
   */
  async function fitToCollection() {
    gate.send({ type: "asked", asked: "fit" });
    const outcome = await tool.submit({ recs: false });
    if (outcome.status === "read") await fitRead(outcome);
  }

  /** The fit itself, once the list is read; nothing while a line of it matched no card. */
  async function fitRead(outcome: SubmitRead) {
    if (!outcome.analysis) return;
    const commanders = outcome.analysis.commanderKey.commanders;
    if (commanders.length === 0) return;
    const asked = tool.asked();
    gate.send({ type: "fitting" });
    const counts = await collectionCounts(source);
    if (!tool.stillFor(asked)) return;
    if (!counts.ok) {
      // Fitting to a collection nobody could read would keep none of the list's cards: the form stays, with why.
      tool.blockRead(counts.error.message);
      gate.send({ type: "sentBack" });
      return;
    }
    const owned = counts.data;
    const cards = new Map<CardId, CardSummary>();
    for (const { resolution } of outcome.lines) if (resolution.status === "resolved") cards.set(resolution.card.id, resolution.card);
    const entries = outcome.analysis.deck.cards.filter((c) => c.section === "main");
    const kept = entries.flatMap((entry) => {
      const basic = cards.get(entry.cardId)?.typeLine.startsWith(BASIC_TYPE_PREFIX) ?? false;
      const quantity = basic ? entry.quantity : Math.min(entry.quantity, owned.get(entry.cardId) ?? 0);
      return quantity > 0 ? [{ ...entry, quantity }] : [];
    });
    if (!isOnScreen()) {
      gate.send({ type: "sentBack" });
      return;
    }
    void deckBuild.build({
      commanders,
      bracket: outcome.bracket ?? outcome.analysis.estimatedBracket,
      competitive: tool.competitive,
      kept,
      list: { entries, cards },
      ...(tool.budget ? { budget: tool.budget } : {}),
    });
    // Back from the built deck finds the form with the list in its box, and no question about it.
    gate.send({ type: "sentBack" });
    gate.send({ type: "waved" });
    startLeaving(() => router.push(BUILT_DECK_HREF));
  }

  /**
   * Save changes: the round's result is written into the open account deck, before the tool takes it as its deck, so a
   * failed write leaves the round, its choices and Undo as they were. Once stored, the player goes to the deck's page,
   * and the tool starts a new round on the result; one who cleared or went on with another list meanwhile stays there.
   */
  async function saveChanges() {
    const text = journey.resultText();
    const deck = journey.deck;
    const open = tool.openDeck;
    if (text === null || !deck || !open || saveMenu.status === "saving") return;
    const placement = saves.roundPlacement();
    sendSaveMenu({ type: "pressed", action: "changes" });
    const about = tool.askedAboutDeck();
    const failure = await tool.saveRoundChanges(deck, placement);
    if (failure !== null) {
      sendSaveMenu({ type: "failed", message: failure });
      return;
    }
    const wentOn = !tool.stillFor(about) || tool.isReading();
    const committed = !wentOn && (await tool.commitText(text, placement)).status !== "superseded";
    sendSaveMenu({ type: "finished" });
    if (committed) router.push(savedDeckUrl(open.code, slug));
  }

  /** The round's Save on a deck that isn't saved yet: the sheet, over the step the player is on. */
  function openRoundSave() {
    if (!analysis) return;
    const choice = tool.saveChoice();
    const name = saves.earlierSave(journey.deck)?.name ?? choice.name ?? suggestedDeckName(analysis);
    setSaveSheet({ name, isPrivate: choice.isPrivate });
  }

  /** What the sheet saves, as the page holds it when Save is pressed. */
  function sheetDeck(): SheetDeck | null {
    const deck = journey.deck;
    if (!deck || !analysis) return null;
    return {
      deck,
      bracket: tool.bracketOverride,
      original: tool.originalOf(deck),
      statChoices: tool.statChoices,
      budget: tool.budget,
      competitive: tool.competitive,
      printings: tool.printingsFor(deck),
      placement: placementIn(saves.roundPlacement(), deck),
    };
  }

  /**
   * Save as copy: the round's result as a new deck, leaving the open one as it is. The round goes on; the copy is a
   * link away. Saving never touches the collection. The copy starts as a duplicate of the open deck, which carries the
   * marks of the cards the app placed (T135; the tool doesn't hold them for a reopened deck), and its visibility; the
   * round's result is then saved into it. Should that save fail, the duplicate stays as the open deck was.
   */
  async function saveCopy() {
    const deck = journey.deck;
    const open = tool.openDeck;
    if (!deck || !open || !analysis || saveMenu.status === "saving") return;
    sendSaveMenu({ type: "pressed", action: "copy" });
    const name = `${open.name} (copy)`.slice(0, MAX_DECK_NAME_CHARS);
    const { actions } = getApis();
    const duplicate = await actions.duplicateDeck({ deckId: open.deckId, name });
    if (!duplicate.ok) {
      sendSaveMenu({ type: "failed", message: duplicate.error.message });
      return;
    }
    const result = await actions.saveDeck({
      deckId: duplicate.data.deckId,
      name,
      deck,
      isPublic: true,
      ...(tool.bracketOverride === null ? {} : { bracket: tool.bracketOverride }),
      ...(tool.competitive ? { competitive: true } : {}),
      original: analysis.deck,
      statChoices: tool.statChoices,
      ...(tool.budget ? { budget: tool.budget } : {}),
      printings: tool.printingsFor(deck),
      ...placementIn(saves.roundPlacement(), deck),
    });
    sendSaveMenu(
      result.ok ? { type: "copied", deck: deckKey(deck), name, code: result.data.code } : { type: "failed", message: result.error.message },
    );
  }

  /** What became of the last Buy press's save: the open deck's own status when one is open. */
  function buySaveState(): BuySaveState {
    const open = tool.openDeck;
    if (!open) return analysis ? saves.buySaveFor(commandersOf(analysis), slug) : { status: "idle" };
    if (!open.bought) return { status: "idle" };
    return open.status === "saved" ? { status: "saved", href: editorUrl(open.code, slug) } : open;
  }

  /**
   * The round's Buy (T102): a signed-in player's deck is saved to My Decks as the cart opens (owner, 2026-11-18). An open
   * deck takes the round's deck as an auto-save; otherwise the first press saves a new deck and later presses, the built
   * page's included, update it. The round goes on either way. Signed out, nothing is saved.
   */
  async function saveForBuy() {
    if (!signedIn) return;
    const deck = journey.deck;
    if (!deck || !analysis) return;
    if (tool.openDeck) {
      tool.saveRoundDeck(deck, saves.roundPlacement());
      return;
    }
    const { name, isPrivate } = tool.saveChoice();
    await saves.writeBuyDeck(tool.slotNow(), commandersOf(analysis), name ?? suggestedDeckName(analysis), {
      deck,
      ...(isPrivate ? { isPublic: false } : {}),
      ...(tool.bracketOverride === null ? {} : { bracket: tool.bracketOverride }),
      ...(tool.competitive ? { competitive: true } : {}),
      original: analysis.deck,
      statChoices: tool.statChoices,
      ...(tool.budget ? { budget: tool.budget } : {}),
      placement: placementIn(saves.roundPlacement(), deck),
    });
  }

  const roundSave: RoundSave = tool.openDeck
    ? {
        kind: "open",
        deckName: tool.openDeck.name,
        onSaveChanges: () => void saveChanges(),
        onSaveCopy: () => void saveCopy(),
        menu: saveMenu,
        copyHref: (code) => editorUrl(code, slug),
      }
    : { kind: "new", onSave: openRoundSave };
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

  // Whether the round's step on screen has its cards, so the opening shuffle can lift (a step that failed counts).
  const loadingStatus = (status: string) => status === "loading" || status === "idle";
  const roundPhase = journey.state?.phase;
  const roundReady =
    roundPhase === undefined ||
    (roundPhase === "cut"
      ? !loadingStatus(tool.cut.status)
      : roundPhase === "add"
        ? !loadingStatus(journey.add.state.status)
        : // Review's overview needs only the deck's stats, which the analysis gives: it waits for nothing.
          true);
  // Lifted once: a later step's loading has its own shuffle.
  const opening = gate.state.status === "round" && gate.state.opening;
  useEffect(() => {
    if (opening && roundReady) gate.send({ type: "settled" });
    // The gate's functions are new with every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opening, roundReady]);
  // The deck bar (and the open deck's menu in it) is on screen only with an analysed deck outside a build or held round.
  const deckBarShown = showsRound(screen);
  // The paste box with nothing else on screen: no deck under it.
  const onStart = screen.name === "pasteForm" && !deckBarShown;
  // A deck whose list names no commander we can play asks for one in place of the round (T138).
  const pickingCommander = screen.name === "commanderPick";
  // What couldn't be opened, or saved for a player back from signing in.
  const arrivalError = openError ?? (resumedSave.status === "failed" ? `Couldn't save your deck: ${resumedSave.message}` : null);

  return (
    <div className={SHEET_STACK}>
      {/* The open deck stays named while the deck bar is away (loading, a build, a held round); with the bar, its menu says it. */}
      {openDeck && !deckBarShown && <OpenDeckBar deck={openDeck} onClose={tool.closeSavedDeck} />}
      {screen.name === "pasteForm" && (
        <PageHero
          id="deck-input-heading"
          heading="Upgrade a deck"
          intro={
            <>
              {/* Phones go straight to the choice and the box: the heading says enough there. */}
              <p data-wide-only className="max-sm:hidden">
                Links to public decks on {LINK_SITES_TEXT} work too.
              </p>
              {tool.showsRestoredDeck && <p className="text-sm text-muted-foreground">Your last decklist is still here.</p>}
            </>
          }
        >
          <div className="flex flex-col gap-4">
            {startTourReady && <PageTour id="deck-start" afterFirstDeck />}
            {tool.collectionMode === null && source.kind === "none" && (
              <p className="text-sm text-muted-foreground">
                <Link href={collectionImportHref} className={cn(TEXT_LINK, "font-semibold")}>
                  Import your collection
                </Link>
              </p>
            )}
            <form
              className="flex flex-col gap-3"
              onSubmit={(e) => {
                e.preventDefault();
                if (capBlocksSpend(tool.budget)) return;
                void analyze();
              }}
            >
              <DecklistInput id="decklist" input={decklist} busy={screen.reading} tour="deck-start">
                <StartSettings
                  bracket={tool.startBracket}
                  onBracket={tool.changeBracket}
                  competitive={{ on: tool.competitive, onChange: tool.changeCompetitive }}
                  budget={tool.budget}
                  onBudget={tool.changeBudget}
                  importHref={tool.collectionMode === null ? collectionImportHref : null}
                  bracketRef={bracketSelect}
                  {...(tool.collectionMode === null ? {} : { collection: { on: collectionOn, onChange: chooseCollection } })}
                  tour="deck-start"
                />
              </DecklistInput>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="submit"
                  size="lg"
                  className="lit"
                  disabled={!tool.text.trim() || decklist.refusedLink || screen.reading || leaving || capBlocksSpend(tool.budget)}
                >
                  {screen.reading ? "Reading decklist…" : "Analyze deck"}
                </Button>
                {collectionOn && tool.ownedOnly && (
                  <Button
                    type="button"
                    size="lg"
                    variant="outline"
                    disabled={!tool.text.trim() || decklist.refusedLink || screen.reading || leaving}
                    onClick={() => void fitToCollection()}
                  >
                    Fit it to my collection
                  </Button>
                )}
                <Button type="button" size="lg" variant="outline" onClick={tool.loadSample}>
                  Use sample deck
                </Button>
                {tool.text && (
                  <Button type="button" size="lg" variant="ghost" onClick={clearAll}>
                    Clear
                  </Button>
                )}
                {analysis && (
                  <Button type="button" size="lg" variant="ghost" onClick={cancelEdit}>
                    Cancel
                  </Button>
                )}
              </div>
            </form>
            {!analysis && screen.reading && <ShuffleDeck label="Reading your decklist" />}
          </div>
        </PageHero>
      )}
      {resumedSave.status === "running" && (
        <p role="status" className="text-sm text-muted-foreground">
          Saving your deck to your new account…
        </p>
      )}
      {arrivalError && <ErrorText>{arrivalError}</ErrorText>}

      <ImportedFrom />
      <ReadingFailure />
      {screen.name === "pasteForm" && screen.below === "unmatchedLines" && (
        <LineFixList key={tool.round} lines={tool.unresolvedLines} onSettled={settleLines} outdated={tool.linesOutdated} />
      )}
      <ReadingIssues picking={pickingCommander} />
      {pickingCommander && analysis && (
        <CommanderPick
          key={tool.round}
          candidates={analysis.commanderCandidates ?? []}
          issues={analysis.issues}
          onPick={pickCommanders}
          onEditList={editDecklist}
        />
      )}

      {deckBarShown && analysis && context && (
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
              coverageEnabled && journey.deck && (source.kind === "browser" || source.kind === "account") ? (
                collectionRefreshing ? (
                  <span role="status" className="whitespace-nowrap">
                    Checking collection…
                  </span>
                ) : coverage ? (
                  <DeckCoverage status={coverage} retry={() => void refreshCollection()} />
                ) : undefined
              ) : undefined
            }
            onBracketChange={tool.changeBracket}
            competitive={tool.competitive}
            onCompetitiveChange={tool.changeCompetitive}
            collectionMode={tool.collectionMode}
            onCollectionModeChange={tool.changeCollectionMode}
            onEditDecklist={screen.name === "round" ? editDecklist : undefined}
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
                        <RoundSaveButton save={roundSave} busy={savingChanges || tool.stale} />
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
                        <Sheet
                          as="div"
                          padding="compact"
                          inset
                          className={cn("flex min-w-0 flex-col gap-3", onSwap && "short-phone:gap-2")}
                        >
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
                                deckStats && analysis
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
                          {context && isTournament(context.bracket, context.competitive) && journey.state.phase !== "cut" && (
                            <TopDeckCredit />
                          )}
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
                        stale={tool.stale}
                        fix={fix}
                        choices={tool.statChoices}
                        onChoice={tool.setStatChoice}
                        collectionOnly={journey.add.collectionOnly}
                        cart={cart}
                        onBuy={() => void saveForBuy()}
                        buySaved={buySaveState()}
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
      )}

      {onStart && about}

      <CommanderLookupSheet lookup={lookup} />
      {saveSheet && (
        <NewDeckSheet
          start={saveSheet}
          slot={tool.slotNow()}
          slug={slug}
          read={sheetDeck}
          // The round goes on in the deck just saved.
          onSaved={(saved, written) => tool.trackSavedDeck(saved, written.deck, written.placement ?? saves.roundPlacement())}
          onClose={() => setSaveSheet(null)}
        />
      )}
      <LeaveGuard
        when={unsaved && workingDeckKey !== saveMenu.copied}
        title="Unsaved changes"
        description={`Your latest changes aren't saved to ${tool.openDeck?.name}.`}
      />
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
      <Dialog open={bracketWarning !== null} onOpenChange={(open) => !open && backToForm()}>
        <DialogContent onCloseAutoFocus={focusBracket}>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <TriangleAlert aria-hidden className="size-5 text-warning" />
              Deck Bracket {bracketWarning?.estimated}
            </DialogTitle>
            <DialogDescription>
              Your deck is above your selected bracket. We will reduce its power level to your selected Bracket (Bracket{" "}
              {bracketWarning?.chosen}).
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={backToForm}>
              Cancel
            </Button>
            <Button
              type="button"
              className="lit"
              onClick={() => {
                if (bracketWarning) void beginOrWarnBudget(bracketWarning.deck);
              }}
            >
              Proceed
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={budgetWarning !== null} onOpenChange={(open) => !open && backToForm()}>
        <DialogContent onCloseAutoFocus={focusBudget}>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <TriangleAlert aria-hidden className="size-5 text-warning" />
              Over budget
            </DialogTitle>
            <DialogDescription>
              Cards you don&apos;t own cost {formatUsd(budgetWarning?.costUsd ?? 0)}, prices
              {asOfSuffix(budgetWarning?.asOf)}, over your {formatUsd(budgetWarning?.spendUsd ?? 0)} budget.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={backToForm}>
              Cancel
            </Button>
            <Button
              type="button"
              className="lit"
              onClick={() => {
                if (!budgetWarning) return;
                const { deck, costUsd } = budgetWarning;
                // Whole dollars, so the new budget reads as a round amount and still covers the cents.
                tool.changeBudget({ ...tool.budget, spendUsd: Math.ceil(costUsd) });
                beginRound(deck.analysis);
              }}
            >
              Raise to {formatUsd(Math.ceil(budgetWarning?.costUsd ?? 0))}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {tool.restoredDeck && asksResume && (
        <ResumeDeckDialog
          name={tool.restoredDeck.name ?? (tool.restoredDeck.commanders.length > 0 ? deckNameFor(tool.restoredDeck.commanders) : null)}
          onYes={() => void analyze()}
          onNo={clearAll}
          onDismiss={() => gate.send({ type: "waved" })}
        />
      )}
      {/* Last, so it sits over the step's own loading shuffle: one shuffle from Tune deck to the step's first card. */}
      {opening && !roundReady && <ShuffleDeck {...OPENING_COPY} loader />}
      {leaving && <ShuffleDeck {...BUILDING_COPY} />}
    </div>
  );
}
