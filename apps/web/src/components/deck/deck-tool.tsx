"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import type { Route } from "next";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { GalleryHorizontalEnd, List, TriangleAlert } from "lucide-react";
import type {
  Bracket,
  BuildResult,
  CardId,
  CardSummary,
  DeckAnalysis,
  DeckBudget,
  DeckId,
  DeckInput,
  IsoDateTime,
  ResolvedLine,
  StatChoices,
} from "@mtg/core/contract";
import { COMMANDER_DECK_SIZE, isTournament, needsCommanderPick } from "@mtg/core/commander";
import {
  countableCopies,
  BRACKET_LINE,
  CURVE_LINE,
  builtBuys,
  deckBeforeUpgrades,
  deckKey,
  finishedReport,
  missingSpendUsd,
  placementIn,
  placementOf,
  toTallyCard,
  upgradeSpendUsd,
  upgradeSwaps,
  withSpent,
  withUpgrades,
  type DeckPlacement,
  type JourneyPhase,
  type JourneySwap,
  type StatLine,
} from "@mtg/core/journey";
import { pendingSaveInput, SHARE_SITE_NAMES, type LineFixes, type PendingSave } from "@mtg/core/parse";
import { capBlocksSpend, ownedModeFor, ownedOnlyBudget } from "@mtg/core/scoring";
import { expectedMissing, learnMissing, missingFromCoverage } from "@mtg/core/shop";
import { cn } from "cn";
import { CardPrintings } from "@/components/cards/card-printings";
import { useDeckPrintings } from "./use-deck-printings";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { FEATURED_DECKS } from "@/lib/featured-decks";
import { CommanderLookupBar, CommanderLookupSheet } from "./commander-lookup";
import { DeckBar } from "./deck-bar";
import { DeckCoverage } from "./deck-coverage";
import { DecklistInput, useDecklistInput } from "./decklist-input";
import { readReviewView, writeReviewView, type ReviewView } from "@/lib/review-view";
import { PanelError } from "./panel-state";
import { Sheet, SHEET_STACK } from "@/components/ui/sheet";
import { LineFixList } from "./line-fix-list";
import { ResolutionIssues } from "./resolution-issues";
import { ResumeDeckDialog } from "./resume-deck-dialog";
import { OpenDeckBar } from "@/components/decks/open-deck-bar";
import { DeckWorkspaceMark } from "@/components/layout/deck-workspace-mark";
import type { BuySaveState, RoundBuy } from "@/components/decks/buy-buttons";
import { SaveDeckSheet, deckNameFor, suggestedDeckName, type SavedFromSheet, type SheetDeck } from "@/components/decks/save-deck-sheet";
import { LeaveGuard } from "@/components/ui/leave-guard";
import { useShoppingCart } from "@/components/decks/use-shopping-cart";
import { ShuffleDeck } from "./shuffle-deck";
import { PageLoading } from "@/components/ui/page-loading";
import { PageHero } from "@/components/ui/page-hero";
import { PageTour } from "@/components/tour/page-tour";
import { TourHelp } from "@/components/tour/tour-help";
import { CollectionImportInPlace } from "@/components/collection/collection-import";
import { BuildFrom, NoneOwned, PickedNotOwned, Spending, type BuildSource } from "./build-from";
import { CommanderCostWarning } from "./build/commander-cost-warning";
import { useCommanderCost } from "./build/use-commander-cost";
import { BracketRow, BudgetGroup, SPEND_FIELD_LABEL, StartSettings } from "./start-settings";
import { readBudgetPref, writeBudgetPref, type BudgetPrefMode } from "@/lib/budget-prefs";
import { saveDeck as rememberDeck, updateSavedDeck } from "@/lib/saved-deck";
import { loadPriceOf, requestStore } from "@/lib/shown-prices";
import { isBudgeted } from "./deck-stats/budget-row";
import { collectionTotals } from "@/lib/collection-store";
import { asOfSuffix, formatUsd } from "@/lib/format";
import type { BuildPopular } from "@/lib/server/commander-index";
import { PopularCommanders, useOwnedPopular } from "./popular-commanders";
import { TopDeckCredit } from "./topdeck-credit";
import { BuildStart } from "./build/build-start";
import { BuildView, OPENING_COPY } from "./build/build-view";
import { buildDecklist, buildEntries, builtDeckOf, useDeckBuild, type BuildState } from "./build/use-deck-build";
import { useBuiltUpgrades } from "./build/use-built-upgrades";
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
import { CopySaveStatus, RoundControls, RoundSaveButton, StepStatusSlot, type CopyState, type RoundSave } from "./journey/round-bar";
import { useDeckJourney, type DeckJourney } from "./journey/use-deck-journey";
import { useFix } from "./journey/use-fix";
import { useCollectionSource } from "@/components/collection/use-collection-source";
import { useCommanderLookup } from "./use-commander-lookup";
import { SwapSide } from "./swap/swap-side";
import { useSwapImpact } from "./swap/use-swap-impact";
import { useDeckGroups } from "./use-deck-groups";
import { CommanderPick } from "./commander-pick";
import { SelectedCommander } from "./selected-commander";
import { useDeckTool, type SubmitOutcome } from "./use-deck-tool";
import { useDeckCoverage } from "./use-deck-coverage";
import { CommanderPicker } from "@/components/rater/commander-picker";
import { partnerFieldLabel } from "@/lib/labels";
import { MAX_DECK_NAME_CHARS } from "@mtg/core/schemas";
import {
  BUILD_BRACKET_PARAM,
  BUILD_CEDH_ON,
  BUILD_CEDH_PARAM,
  BUILD_COLLECTION_ON,
  BUILD_COMMANDER_PARAM,
  BUILD_COLLECTION_PARAM,
  BUILD_DECK_HREF,
  DECK_SAVED_PARAM,
  DECK_SAVED_VALUE,
  SEAL_BUTTON,
  START_PARAM,
  START_SAVE,
  TEXT_LINK,
  UPGRADE_DECK_HREF,
} from "@/lib/constants";
import { LINK_SITES_TEXT } from "@/lib/import-guides";
import { collectionCounts } from "@/lib/deck-collection";
import { bracketOfParam, buildReturnHref } from "@/lib/build-return";
import { getApis } from "@/lib/api/client";
import { countCommanderPick } from "@/lib/steps";
import { DECK_TOOL_RETURN_HREF, RESUME_DECK, RESUME_PARAM, RESUME_ROUND, RESUME_SAVE, takePendingSave } from "@/lib/pending-save";
import { builtOnScreen, useBuiltDeck, useSaveOnArrival } from "./build/use-built-deck";
import { rememberedSaveChoice, saveBuiltDeck } from "@/lib/built-deck";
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

/** A deck's commanders as one comparable value, to tell whether the deck lookup offer needs checking again. */
const commandersOf = (analysis: DeckAnalysis) => analysis.deck.commanders.join(",");
/** A build's commanders the same way, so the deck its Buy saved is the one the round's Buy and Save write to. */
const builtCommandersOf = (state: Extract<BuildState, { status: "ready" }>) =>
  state.result.commanderKey.commanders.map((c) => c.id).join(",");

/** What the built page's Buy saves (T102): the built deck, its commanders key and name, and the build's settings. */
interface BuiltForBuy {
  deck: DeckInput;
  commanders: string;
  name: string;
  /** The lead commander's slug, for the saved deck's address. */
  slug: string | undefined;
  statChoices: StatChoices;
  bracket: Bracket;
  /** The Tournament (cEDH) switch the build was made with. */
  competitive: boolean;
  budget: DeckBudget | undefined;
  /** The player chose Private in the Save sheet before. */
  isPrivate: boolean;
  /** The build as it came, when `deck` has picked upgrades in: kept as the deck's original. */
  original: DeckInput;
  /** The build's picks, the app's cards (T135), and the player's upgrades. */
  placement: DeckPlacement;
}

/**
 * What the player told the Save sheet about a built deck: kept with the build, or with the remembered deck of the same
 * commanders when it was a round's save that was given up.
 */
function builtSaveChoice({ request, result }: Extract<BuildState, { status: "ready" }>): { name: string | null; isPrivate: boolean } {
  const remembered = rememberedSaveChoice(result.commanderKey.commanders.map((c) => c.id));
  const { savedAs } = request;
  return {
    name: savedAs?.name ?? remembered?.name ?? null,
    // Private if either says so: a deck meant to be private is never preselected as public.
    isPrivate: savedAs?.isPublic === false || remembered?.isPrivate === true,
  };
}

/**
 * A build's picks as the app's cards (T135), and the upgrades picked on it as the player's: kept cards were the player's
 * too, and basic lands are never marked.
 */
const builtPlacement = (result: BuildResult, upgrades: readonly JourneySwap[] = []): DeckPlacement =>
  placementIn(
    { appPlaced: builtBuys(result).map((c) => c.id), playerChosen: upgrades.map((swap) => swap.replacement.id) },
    builtDeckOf(withUpgrades(result, upgrades)),
  );

type DeckToolProps = {
  prefill: CardSummary[] | null;
  popular: BuildPopular | null;
  /** TopDeck.gg's decks count in the play rates, for the built page's credit line. */
  topdeck: boolean;
  /** How the tool works (`ToolAbout`), shown on the start screens only. */
  about: ReactNode;
};

/**
 * Next keeps this page alive while the player is elsewhere (Activity), so a link to the tool would land back on the
 * deck they were working on. A fresh link to it (a push, not Back) starts a new tool instead: the paste screen, the
 * commander picker, or the deck the link names. The one exception is the tool's own way back (`?resume=round`, after a
 * collection import), which carries on with the deck. The deck they left stays in this browser's storage for the
 * decklist box, and a saved one stays in their account.
 */
export function DeckTool({ prefill, popular, topdeck, about }: DeckToolProps) {
  const { bfcacheId } = useRouter();
  const searchParams = useSearchParams();
  const resumeRound = searchParams.get(RESUME_PARAM) === RESUME_ROUND;
  // A link naming another commander is fresh too: between two /build addresses the id above stays the same.
  const commander = searchParams.get(BUILD_COMMANDER_PARAM);
  const [session, setSession] = useState({ bfcacheId, links: 0 });
  const [seen, setSeen] = useState({ bfcacheId, commander });
  if (seen.bfcacheId !== bfcacheId || seen.commander !== commander) {
    setSeen({ bfcacheId, commander });
    // The address losing its commander (a finished build, a pick changed) is not a new link.
    const linked = seen.bfcacheId !== bfcacheId || commander !== null;
    // Counted while the id stands still, so the same commander linked twice starts twice.
    const again = seen.bfcacheId === bfcacheId;
    if (linked && !resumeRound) setSession(({ links }) => ({ bfcacheId, links: again ? links + 1 : links }));
  }
  const key = `${session.bfcacheId} ${session.links}`;
  return <DeckToolSession key={key} prefill={prefill} popular={popular} topdeck={topdeck} about={about} />;
}

/**
 * `prefill`: the commanders a `/build?commander=<slug>` link names, resolved on the server; null without one.
 * `popular`: Build's Popular commanders (`PopularCommanders`); null on Upgrade.
 */
function DeckToolSession({ prefill, popular, topdeck, about }: DeckToolProps) {
  // ?deck=<code> opens one of the signed-in player's saved decks instead of the deck from their last visit.
  // ?commander=<slug> opens a featured deck from the landing page carousel.
  // /build builds a deck for a commander picked by name (from the collection when there is one); there,
  // ?commander=<slug> picks that commander for them (a commander page's build seal). Read from the address,
  // not the page, so leaving the picker's address after a build (`openBuilt`) leaves the picker too.
  const searchParams = useSearchParams();
  const openCode = searchParams.get("deck");
  const commanderSlug = searchParams.get(BUILD_COMMANDER_PARAM);
  const buildStart = usePathname() === BUILD_DECK_HREF;
  // ?collection=on is a Discover result's Build link: the build is from the collection, whatever the switch was left at.
  const collectionAsked = buildStart && searchParams.get(BUILD_COLLECTION_PARAM) === BUILD_COLLECTION_ON;
  // ?resume=save finishes a save a signed-out player started, now that they have signed in.
  const resumeSave = searchParams.get(RESUME_PARAM) === RESUME_SAVE;
  // ?resume=round is the tool's own way back (a collection import): the last deck is offered even when it is saved.
  const resumeRound = searchParams.get(RESUME_PARAM) === RESUME_ROUND;
  // ?resume=deck is Home's Continue: the remembered deck is read and its round opens, with no question first.
  const continuing = searchParams.get(RESUME_PARAM) === RESUME_DECK;
  const { source, setSource, refresh: refreshCollection, refreshing: collectionRefreshing } = useCollectionSource();
  const collectionLoaded = source.kind !== "loading";
  /**
   * The journey as of the latest render. The tool is created first (the journey is built on its analysis) but tells
   * the journey when settings change, so it reaches it through this.
   */
  const journeyRef = useRef<DeckJourney | null>(null);
  const tool = useDeckTool(source, {
    onContextChange: (ctx) => journeyRef.current?.reload(ctx) ?? Promise.resolve(),
    useCollection: collectionAsked,
    initialBracket: buildStart ? bracketOfParam(searchParams.get(BUILD_BRACKET_PARAM)) : null,
    initialCompetitive: buildStart && searchParams.get(BUILD_CEDH_PARAM) === BUILD_CEDH_ON,
  });
  // The art each card shows (v51): the decklist's own printing, else the collection's.
  const printings = useDeckPrintings(source, tool.listed);
  const lookup = useCommanderLookup(tool.refreshRecommendations);
  const collectionDeckCode = tool.openDeck?.code ?? openCode;
  const collectionReturnPath = collectionDeckCode
    ? `${UPGRADE_DECK_HREF}?deck=${encodeURIComponent(collectionDeckCode)}`
    : DECK_TOOL_RETURN_HREF;
  const collectionImportHref = `/collection/import?next=${encodeURIComponent(collectionReturnPath)}` as Route;
  const deckBuild = useDeckBuild(tool.buildOwnership);
  /** The commanders picked on the build start (both partners of a pair from a link); Build deck builds them. */
  const [picked, setPicked] = useState<CardSummary[] | null>(prefill && prefill.length > 0 ? prefill : null);
  // Every way of picking lands here: the picker, a tile, a link. One opened from Discover stays Discover's.
  useEffect(() => {
    if (picked) countCommanderPick(picked.map((card) => card.id));
  }, [picked]);
  /**
   * A pick changed by hand is no longer the link's: the address drops its commander, so following that link again
   * counts as a new one and starts it (see `DeckTool`).
   */
  function dropLinkedCommander() {
    const params = new URLSearchParams(window.location.search);
    if (!params.has(BUILD_COMMANDER_PARAM)) return;
    params.delete(BUILD_COMMANDER_PARAM);
    const rest = params.toString();
    window.history.replaceState(null, "", rest ? `${window.location.pathname}?${rest}` : window.location.pathname);
  }
  /** The next thing to press is Build deck: focus goes there once it takes a press. */
  const focusBuildAfterPick = useRef(false);
  function focusBuildNext() {
    focusBuildAfterPick.current = true;
  }
  /** A Popular commanders tile picks its commanders as its link would have, without loading the page again. */
  function pickLinked(commanders: CardSummary[]) {
    focusBuildNext();
    setPicked(commanders);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }
  /** The tile that was pressed unmounts with the grid; focus goes on to Build deck, the next step, not the page. */
  const buildButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    // A button waiting on the collection takes focus once it lands.
    if (!focusBuildAfterPick.current || !picked || buildButton.current?.disabled) return;
    focusBuildAfterPick.current = false;
    buildButton.current?.focus({ preventScroll: true });
  }, [picked, source.kind]);
  /** Builds the picked commander with the form's settings; false when there's nothing picked or the budget forbids it. */
  function buildPicked(budget: DeckBudget | undefined): boolean {
    if (!picked || capBlocksSpend(budget)) return false;
    void deckBuild.build({
      commanders: picked,
      bracket: tool.startBracket,
      competitive: tool.competitive,
      ...(budget ? { budget } : {}),
    });
    void getApis().actions.recordJourneyStart({ kind: "build" });
    return true;
  }
  /** "Use my collection", one setting for both start screens and the round after them; off without a collection. */
  const collectionOn = tool.collectionMode !== null && tool.collectionMode !== "off";
  /** "Build from" without a collection: the player's choice on this visit. With one, it is the collection setting. */
  const [askedOwned, setAskedOwned] = useState(collectionAsked);
  const buildFrom: BuildSource = (tool.collectionMode === null ? askedOwned : collectionOn) ? "owned" : "any";
  /** The import is open in the form: "Cards I own" with no collection. It stays to say what it left out. */
  const [importOpen, setImportOpen] = useState(false);
  /** "Up to an amount" once the player chose a Spending or typed an amount; null follows the budget. */
  const [amountChosen, setAmountChosen] = useState<boolean | null>(null);
  const spendingAmount = amountChosen ?? (!ownedOnlyBudget(tool.budget) || capBlocksSpend(tool.budget));
  /** The amounts they had before "Only my cards", put back when they ask to spend again. */
  const lastAmounts = useRef<DeckBudget | undefined>(undefined);
  /**
   * The paste screen's "Use my collection". Off sets the collection aside; on applies it (T091): owned cards only at a
   * $0 budget, owned cards first otherwise, then cards they don't own within the budget. The budget moves with the
   * setting and the setting with the budget (`settingForBudget`, `budgetForSetting` in the deck tool).
   */
  function chooseCollection(on: boolean) {
    tool.changeCollectionMode(on ? ownedModeFor(tool.budget) : "off");
  }
  /** The start form's Bracket; with a deck already analyzed, the round goes on at the new one. */
  function chooseStartBracket(bracket: Bracket) {
    tool.setStartBracket(bracket);
    if (tool.analysis) tool.changeBracket(bracket);
  }
  /** The start form's Bracket select, for the above-bracket warning's Cancel. */
  const bracketSelect = useRef<HTMLButtonElement>(null);
  /** A pasted deck estimated above the chosen bracket (T091), until the player goes on or goes back to the Bracket. */
  const [bracketWarning, setBracketWarning] = useState<{
    estimated: Bracket;
    chosen: Bracket;
    analysis: DeckAnalysis | null;
    lines: readonly ResolvedLine[];
  } | null>(null);
  /**
   * A pasted deck whose missing copies already cost more than Max to spend (T102), with a collection, until the player
   * raises the budget or goes back to it. Without a collection a pasted deck counts as their own, so it never shows.
   */
  const [budgetWarning, setBudgetWarning] = useState<{
    costUsd: number;
    asOf: IsoDateTime | null;
    spendUsd: number;
    analysis: DeckAnalysis | null;
  } | null>(null);
  /** The round waits behind the form from that warning until the player goes on: Cancel is back to the form alone. */
  const [roundHeld, setRoundHeld] = useState(false);
  /** A copy of the round's result saved as a new deck, from an open saved deck's Save menu; a new deck starts without one. */
  const [copy, setCopy] = useState<CopyState>({ status: "idle" });
  /** The round's deck as last saved as a copy (`deckKey`): leaving it then loses nothing, so it isn't asked about. */
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  /** Why the round's last Save changes didn't write, shown where Save is; null once it is tried again. */
  const [changesError, setChangesError] = useState<string | null>(null);
  /**
   * The new deck a Buy saved (signed in, no deck open): the built page's, or one in the round. A later press, or the
   * round's Save, writes to it rather than save another, while the commanders stay the same. The built page's Save for
   * Later is kept here too, with `onlyFor` its cards: pressing again updates it, and another build never overwrites it.
   */
  const buyDeck = useRef<{ deckId: DeckId; code: string; name: string; commanders: string; onlyFor?: string } | null>(null);
  /** What became of the last Buy's save, for the commanders it saved: another deck's Buy shows nothing. */
  const [buySave, setBuySave] = useState<{ commanders: string; state: BuySaveState } | null>(null);
  const buySaveFor = (commanders: string): BuySaveState => (buySave?.commanders === commanders ? buySave.state : { status: "idle" });
  /** The deck already saved from this page that a save of `deck` goes into, or null. */
  function earlierSave(commanders: string, deck: DeckInput | undefined) {
    const made = buyDeck.current;
    if (!made || made.commanders !== commanders) return null;
    return made.onlyFor === undefined || (deck && made.onlyFor === deckKey(deck)) ? made : null;
  }
  /** The build the round was taken from: Tune deck on it again goes back to that round. */
  const openedBuild = useRef<BuildState | null>(null);
  /** Buy was pressed with a deck open: its write shows as the open deck's auto-save status. */
  const [boughtOpen, setBoughtOpen] = useState(false);
  const [copyRound, setCopyRound] = useState(tool.round);
  if (copyRound !== tool.round) {
    setCopyRound(tool.round);
    setCopy({ status: "idle" });
    setChangesError(null);
  }
  /** The commanders the deck lookup offer was last checked for; a deckbuilder edit that changes them checks again. */
  const lookupCheckedFor = useRef<string | null>(null);
  const deckGroups = useDeckGroups(tool.lines);
  const [editing, setEditing] = useState(true);
  const [openError, setOpenError] = useState<string | null>(null);
  const [view, setView] = useState<ReviewView>(readReviewView);
  /** Tune deck opened the round: the opening shuffle stays up until the round's first step has its cards. */
  const [openingRound, setOpeningRound] = useState(false);
  const router = useRouter();
  /**
   * The Save sheet, open over the page it was asked for on: the round's Save on a deck that isn't saved yet, or a built
   * deck's Save deck with the answers its lines took.
   */
  const [saveSheet, setSaveSheet] = useState<
    ({ name: string; isPrivate: boolean; commanders: string } & ({ from: "round" } | { from: "built"; statChoices: StatChoices })) | null
  >(null);
  /** The space beside the round's buttons that each step's `StepStatus` renders into. */
  const [statusSlot, setStatusSlot] = useState<HTMLElement | null>(null);
  /** Where Swap's pair heading goes, beside the round's controls (from lg). */
  const [headingSlot, setHeadingSlot] = useState<HTMLElement | null>(null);
  const [committing, setCommitting] = useState(false);
  /** The decklist box and its file, kept here so they are as they were when the box opens again over a round. */
  const decklist = useDecklistInput(tool.text, tool.setText);
  const restoreStarted = useRef(false);
  /** The commander picker opened the tool, so the remembered deck wasn't put back in the box. */
  const restoreSkipped = useRef(false);
  const resumeStarted = useRef(false);
  /** Until the resumed save settles; shown only once the visitor is known to be signed in. */
  const [resuming, setResuming] = useState(resumeSave);
  /**
   * The deck from the last visit goes back in the box on arrival, and the player is asked whether to carry on with it.
   * Once they answer or wave the question away it stays answered, and the box keeps whatever they chose.
   */
  const [resumeAnswered, setResumeAnswered] = useState(false);
  const signedIn = source.kind === "account" || (source.kind !== "loading" && source.signedIn);
  const { analysis, context } = tool;
  /**
   * The collection's copies (T091): the round's spend counts only cards the player doesn't own. Read whenever there is
   * a collection, and again when it changes; until they are in, the money slot stays empty.
   */
  const [ownedCopies, setOwnedCopies] = useState<{ source: typeof source; copies: ReadonlyMap<CardId, number> } | null>(null);
  /** A failed read of those copies, for the source it failed on: the built page says so and offers another try. */
  const [copiesFailed, setCopiesFailed] = useState<typeof source | null>(null);
  /** Bumped by that Retry, to read the copies again. */
  const [copiesAttempt, setCopiesAttempt] = useState(0);
  const wantsOwned = source.kind === "browser" || source.kind === "account";
  useEffect(() => {
    if (!wantsOwned) return;
    let live = true;
    void collectionCounts(source)
      .then((copies) => live && setOwnedCopies({ source, copies }))
      .catch(() => live && setCopiesFailed(source));
    return () => {
      live = false;
    };
  }, [wantsOwned, source, copiesAttempt]);
  const copies = ownedCopies?.source === source ? ownedCopies.copies : null;
  const copiesError = copies === null && copiesFailed === source;
  function retryCopies() {
    setCopiesFailed(null);
    setCopiesAttempt((n) => n + 1);
  }
  const owns = useCallback((cardId: CardId) => (copies?.get(cardId) ?? 0) > 0, [copies]);
  /** The last deck taken from a build, by key, with the cards the build bought: its round counts them as spent (T099). */
  const [built, setBuilt] = useState<{ key: string; cards: readonly CardSummary[] } | null>(null);
  const journey = useDeckJourney({
    analysis,
    round: tool.round,
    context,
    lines: tool.lines,
    cut: tool.cut,
    resume: tool.resumed,
    accountCode: tool.openDeck?.code,
    choices: tool.statChoices,
    owns,
    ownedCopies: copies,
    built,
  });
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
  const workingDeckKey = journey.deck ? deckKey(journey.deck) : null;
  /** The round has moved on from what the open saved deck holds: it must not say "Saved", and leaving asks first. */
  const unsaved = tool.openDeck?.saved !== undefined && workingDeckKey !== null && workingDeckKey !== tool.openDeck.saved;
  const openDeck =
    tool.openDeck && unsaved && tool.openDeck.status === "saved" ? { ...tool.openDeck, status: "dirty" as const } : tool.openDeck;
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
  useEffect(() => {
    journeyRef.current = journey;
  });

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
    // Fix keeps a running spend from the money the round has left (T091). Nothing is read while the built page is on
    // screen, where an upgrade changes the round's deck: Review asks for its pool when it opens.
    context: builtOnScreen(deckBuild.state, deckBuild.parked, searchParams.get(RESUME_PARAM)) ? null : withSpent(context, journey.spentUsd),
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

  /** Offers a deck lookup when the deck's commander has no play data, remembering which commanders it checked. */
  function checkLookup(checked: DeckAnalysis | null) {
    lookupCheckedFor.current = checked ? commandersOf(checked) : null;
    void lookup.check(checked);
  }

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
    // On /build the slug names the commander to build instead (resolved on the server into `prefill`).
    const featured = !buildStart && commanderSlug !== null ? FEATURED_DECKS.find((d) => d.slug === commanderSlug) : undefined;
    const hasLink = openCode !== null || featured !== undefined;

    if (!hasLink) {
      restoreStarted.current = true;
      // The commander picker starts a new deck: the remembered one stays in storage for the decklist box, unoffered here.
      if (buildStart) restoreSkipped.current = true;
      // A fresh paste screen offers back only a deck this browser alone holds; a saved one waits in My decks.
      else tool.restoreLastDeck({ unsavedOnly: !resumeRound });
      return;
    }

    if (!collectionLoaded) return;
    restoreStarted.current = true;

    if (featured) {
      void tool.submit({ text: featured.decklist, bracketOverride: null, importedFrom: null }, { appListed: true }).then((outcome) => {
        if (outcome.parsed) {
          setEditing(false);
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
      if (!r.data.parsed) return;
      setEditing(false);
      checkLookup(r.data.analysis);
    });
    // checkLookup is rebuilt with every render, like tool and lookup; restoreStarted is what keeps this to one run.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tool, lookup, collectionLoaded, openCode, commanderSlug, buildStart, resumeRound]);
  // Leaving the picker for the decklist box without building anything offers the remembered deck there after all.
  useEffect(() => {
    if (buildStart || !restoreSkipped.current) return;
    restoreSkipped.current = false;
    if (!analysis && deckBuild.state.status === "idle") tool.restoreLastDeck({ unsavedOnly: true });
    // Runs when the picker is left; analysis, deckBuild and tool are read as they are then.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [buildStart]);
  /*
   * Back from signing in to save: the deck they asked to save was kept in this browser, so it is saved to the account
   * now and opened in its editor. Their collection needs nothing here: a browser collection moves to the account on
   * its own at sign-in. Waits until the collection source knows they are signed in; a player who came back signed out
   * keeps the stash for their next try.
   */
  useEffect(() => {
    if (!resumeSave || resumeStarted.current || source.kind === "loading") return;
    if (source.kind !== "account" && !source.signedIn) return;
    resumeStarted.current = true;
    const pending = takePendingSave();
    void (pending ? getApis().actions.saveDeck(pendingSaveInput(pending)) : Promise.resolve(null)).then((r) => {
      setResuming(false);
      if (!r) return;
      if (r.ok) {
        // The remembered deck is this one now, saved: a fresh paste screen leaves it in My decks.
        updateSavedDeck({ accountCode: r.data.code });
        router.replace(`/decks/deck/${r.data.code}?${DECK_SAVED_PARAM}=${DECK_SAVED_VALUE}` as Route);
      } else setOpenError(`Couldn't save your deck: ${r.error.message}`);
    });
  }, [resumeSave, source, router]);

  const showInput = editing || !analysis;
  // Building from nothing asks for a commander in place of the decklist box, until there is a deck to build on.
  const showPicker = buildStart && !analysis;

  /**
   * The build start's budget follows the list it builds from, each remembered in this browser (`budget-prefs.ts`):
   * opening the picker or switching lists fills the fields with that list's budget. Waits until the collection is
   * known, so the fields don't flash the Any commander budget first.
   */
  const budgetPrefMode: BudgetPrefMode | null = !showPicker || !collectionLoaded ? null : collectionOn ? "collection" : "any";
  const appliedBudgetPref = useRef<BudgetPrefMode | null>(null);
  /** A budget typed before the list was known: kept for that list once it is, rather than replaced by its stored one. */
  const typedBudget = useRef<{ budget: DeckBudget | undefined } | null>(null);
  // Before paint, so Spending never shows the other list's amounts for a frame.
  useLayoutEffect(() => {
    if (budgetPrefMode === null) {
      // The picker closed: opening it again fills the fields afresh.
      if (!showPicker) appliedBudgetPref.current = null;
      return;
    }
    if (budgetPrefMode === appliedBudgetPref.current) return;
    appliedBudgetPref.current = budgetPrefMode;
    if (typedBudget.current) {
      writeBudgetPref(budgetPrefMode, typedBudget.current.budget);
      typedBudget.current = null;
      return;
    }
    tool.changeBudget(readBudgetPref(budgetPrefMode), { keepSavedDeck: true });
  }, [budgetPrefMode, showPicker, tool]);
  /** A budget typed on the build start: used now and remembered for the list it was typed under. */
  function chooseBuildBudget(budget: DeckBudget | undefined) {
    // Typing keeps the fields open, a $0 on the way to $0.50 included.
    if (budgetPrefMode === "collection") setAmountChosen(true);
    tool.changeBudget(budget, { keepSavedDeck: true });
    if (budgetPrefMode) writeBudgetPref(budgetPrefMode, budget);
    else typedBudget.current = { budget };
  }
  /**
   * "Build from" on the build start. With a collection it is the collection setting, and the budget follows to the list's
   * own (the effect above); without one, "Cards I own" opens the import. The commander and Bracket stay as they are.
   */
  function chooseBuildFrom(from: BuildSource) {
    if (from === buildFrom) return;
    setAskedOwned(from === "owned");
    setAmountChosen(null);
    if (from === "any") setImportOpen(false);
    if (tool.collectionMode === null) return;
    tool.changeCollectionMode(from === "owned" ? ownedModeFor(readBudgetPref("collection")) : "off", { keepSavedDeck: true });
  }
  /** Building from their cards: spend nothing ($0 each), or up to the two amounts, which start where they left them. */
  function chooseSpending(amount: boolean) {
    if (amount === spendingAmount) return;
    setAmountChosen(amount);
    if (!amount) lastAmounts.current = tool.budget;
    let budget = tool.changeCollectionMode(amount ? "first" : "only", { keepSavedDeck: true });
    const last = lastAmounts.current;
    if (amount && last && !ownedOnlyBudget(last)) {
      tool.changeBudget(last, { keepSavedDeck: true });
      budget = last;
    }
    writeBudgetPref("collection", budget);
  }
  /** The import in the form landed: the build draws on it, and focus goes on to Build deck. */
  function importedInPlace() {
    tool.changeCollectionMode(ownedModeFor(readBudgetPref("collection")), { keepSavedDeck: true });
    if (picked) focusBuildNext();
  }
  /** The built deck across reloads, Back and the links that ask for it (Home, Discover's Build Now). */
  const builtDeck = useBuiltDeck({
    deckBuild,
    collectionLoaded,
    ownership: tool.ownedOnly,
    buildReady: budgetPrefMode !== null,
    hasPick: picked !== null,
    onRestored: (request) => {
      // As the form was when it was built, for Tune deck and for going back to change it.
      setPicked(request.commanders);
      tool.setStartBracket(request.bracket);
      tool.changeCompetitive(request.competitive ?? false, { keepSavedDeck: true });
      tool.changeBudget(request.budget, { keepSavedDeck: true });
    },
    onBuild: () => buildPicked(budgetPrefMode ? readBudgetPref(budgetPrefMode) : tool.budget),
  });
  const buildForm = showPicker && !builtDeck.shown && !builtDeck.preparing;
  if (!importOpen && buildForm && buildFrom === "owned" && source.kind === "none") setImportOpen(true);
  if (importOpen && !buildForm) setImportOpen(false);
  /**
   * The commander box takes focus on arrival and after Change, but not on arrival where focusing it lists the
   * collection's commanders over the form.
   */
  const [focusPicker, setFocusPicker] = useState<boolean | null>(null);
  if (focusPicker === null && collectionLoaded) setFocusPicker(buildFrom !== "owned");
  /** The collection as the commander fields search it, while the build draws on it. */
  const ownedSearch = buildFrom === "owned" ? (tool.ownedOnly ?? undefined) : undefined;
  const ownedCount = useMemo(() => {
    if (buildFrom !== "owned") return null;
    if (source.kind === "account") return source.totals.uniqueCards;
    return source.kind === "browser" ? collectionTotals(source.collection).uniqueCards : null;
  }, [buildFrom, source]);
  const ownedPopular = useOwnedPopular(popular, copies);
  /** Picked commanders the collection doesn't hold, said while the build draws on it. */
  const notOwned = buildFrom === "owned" && copies && picked ? picked.filter((card) => !owns(card.id)) : [];
  /** The commanders a build would buy, against what may be spent: asked while the amounts are on screen. */
  const spendShown = buildFrom === "any" || (tool.collectionMode !== null && spendingAmount);
  const commanderCost = useCommanderCost(
    buildForm && collectionLoaded && spendShown && picked
      ? {
          bought: buildFrom === "any" ? picked : notOwned,
          request: { commanders: picked, bracket: tool.startBracket, competitive: tool.competitive, budget: tool.budget },
          ownership: tool.buildOwnership,
        }
      : null,
  );
  /** One tap on the warning: the limit goes up to the sum it offers, and Build deck is next. */
  function raiseSpend(spendUsd: number) {
    chooseBuildBudget({ ...tool.budget, spendUsd });
    buildButton.current?.focus({ preventScroll: true });
  }
  const costWarning = commanderCost && <CommanderCostWarning cost={commanderCost} onRaise={raiseSpend} />;
  // The way through the import and back keeps the commander, the Bracket and that the build is from their cards.
  const builtRequest = deckBuild.state.status === "idle" ? null : deckBuild.state.request;
  const buildImportHref = `/collection/import?next=${encodeURIComponent(
    buildReturnHref(
      builtRequest?.commanders ?? picked ?? [],
      builtRequest?.bracket ?? tool.startBracket,
      builtRequest ? (builtRequest.competitive ?? false) : tool.competitive,
    ),
  )}` as Route;
  /** Home's "Save deck": saving starts once the deck it continued has its round. */
  const saveAfterRound = useRef(false);
  // The paste screen's tour waits for the collection, which decides what its budget step lights.
  const startTourReady = collectionLoaded && !collectionRefreshing && !continuing;
  /** A built deck, or a deck being brought back, is on screen in place of the opening forms: nothing is asked over it. */
  const broughtBack = builtDeck.shown || builtDeck.preparing || continuing;
  const asksResume =
    !broughtBack && tool.restoredDeck !== null && tool.showsRestoredDeck && !resumeAnswered && !analysis && !collectionRefreshing;

  /** A saved deck's deckbuilder has its own address; the commander segment is decoration, the code finds the deck. */
  const editorUrl = (code: string, slug = analysis?.commanderKey.commanders[0]?.slug) => `/decks/${slug ?? "deck"}/${code}/edit` as Route;
  /** A saved deck's own page, where a save lands (owner, 2026-11-25) and says it is saved. */
  const savedDeckUrl = (code: string, slug = analysis?.commanderKey.commanders[0]?.slug) =>
    `/decks/${slug ?? "deck"}/${code}?${DECK_SAVED_PARAM}=${DECK_SAVED_VALUE}` as Route;

  /** The deck bar's pencil: the decklist box opens at the top of the page, so the page goes there with it. */
  function editDecklist() {
    setEditing(true);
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
    fitsOnceRead.current = false;
    const outcome = await tool.submit();
    if (!outcome.parsed) return;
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
    if (outcome.parsed) startRound(outcome);
  }

  /** "Fit it to my collection" read the list, so that is what follows once its unmatched lines are settled. */
  const fitsOnceRead = useRef(false);

  /** The unmatched lines are all fixed or skipped: the deck is read again and goes on as it would have. */
  async function settleLines(fixes: LineFixes): Promise<boolean> {
    const outcome = await tool.fixLines(fixes);
    if (!outcome.parsed) return false;
    const picks = outcome.analysis !== null && needsCommanderPick(outcome.analysis.issues);
    if (fitsOnceRead.current && !picks) await fitRead(outcome);
    else startRound(outcome);
    return true;
  }

  /** After a deck is read: the bracket and budget warnings, then the round. */
  function startRound(outcome: SubmitOutcome) {
    // Lines that matched no card are settled first (`LineFixList`), under the box they came from.
    if (outcome.lines?.some((l) => l.resolution.status !== "resolved")) {
      setRoundHeld(false);
      return;
    }
    // A deck without a commander to play asks for one first (the picker); the warnings wait for the deck it picks.
    if (outcome.analysis && needsCommanderPick(outcome.analysis.issues)) {
      beginRound(outcome.analysis);
      return;
    }
    // A deck stronger than the bracket asked for is said so first: the round would bring it down (T091).
    const estimated = outcome.analysis?.estimatedBracket;
    if (estimated !== undefined && outcome.bracket != null && estimated > outcome.bracket) {
      setBracketWarning({ estimated, chosen: outcome.bracket, analysis: outcome.analysis, lines: outcome.lines ?? [] });
      setRoundHeld(true);
      return;
    }
    void beginOrWarnBudget(outcome.analysis, outcome.lines ?? []);
  }

  /**
   * What the copies a pasted deck lacks cost (T102), the shopping list's money at the round's start, with the newest
   * price date among them. Null until the collection's copies are in, and without a collection.
   */
  function missingEntriesOf(
    analyzed: DeckAnalysis | null,
    read: readonly ResolvedLine[],
  ): { card: CardSummary; quantity: number }[] | null {
    if (!analyzed || !copies) return null;
    const byId = new Map<CardId, CardSummary>();
    for (const { resolution } of read) if (resolution.status === "resolved") byId.set(resolution.card.id, resolution.card);
    // The companion is one more copy to buy (T126).
    const main = analyzed.deck.cards.flatMap((c) => {
      const card = c.section === "main" || c.section === "companion" ? byId.get(c.cardId) : undefined;
      return card ? [{ card, quantity: c.section === "companion" ? 1 : c.quantity }] : [];
    });
    return [...analyzed.commanderKey.commanders.map((card) => ({ card, quantity: 1 })), ...main];
  }

  /** Which budget check is the newest: reading a store's prices can outlast a second start. */
  const budgetCheck = useRef(0);

  /** The round starts, unless the deck's missing copies already cost more than Max to spend: that is said first. */
  async function beginOrWarnBudget(analyzed: DeckAnalysis | null, read: readonly ResolvedLine[]) {
    const check = ++budgetCheck.current;
    const spendUsd = tool.budget?.spendUsd;
    const entries = spendUsd === undefined ? null : missingEntriesOf(analyzed, read);
    if (spendUsd !== undefined && entries !== null && copies) {
      let priced = entries;
      // At the store they buy from, which takes a read: the round waits for it.
      if (requestStore()) {
        setRoundHeld(true);
        const priceOf = await loadPriceOf(entries.map((e) => e.card));
        if (check !== budgetCheck.current) return;
        priced = entries.map((e) => ({ ...e, card: priceOf(e.card) }));
      }
      const costUsd = missingSpendUsd(priced, copies);
      if (costUsd > spendUsd) {
        const asOf = priced
          .filter((e) => e.card.price && e.quantity > (copies.get(e.card.id) ?? 0))
          .reduce<IsoDateTime | null>((newest, e) => (newest === null || e.card.price!.asOf > newest ? e.card.price!.asOf : newest), null);
        setBudgetWarning({ costUsd, asOf, spendUsd, analysis: analyzed });
        setRoundHeld(true);
        return;
      }
    }
    beginRound(analyzed);
  }

  /** The over-budget warning's Cancel: back to the form, at Max to spend. */
  function backToBudget() {
    setBudgetWarning(null);
    returnToBudget.current = true;
  }
  /** Set by Cancel, read when the dialog hands focus back: then it goes to the start form's Max to spend. */
  const returnToBudget = useRef(false);
  function focusBudget(e: Event) {
    if (!returnToBudget.current) return;
    returnToBudget.current = false;
    e.preventDefault();
    const field = document.querySelector<HTMLInputElement>(`input[aria-label="${SPEND_FIELD_LABEL}"]`);
    field?.scrollIntoView({ block: "center", behavior: "smooth" });
    field?.focus({ preventScroll: true });
  }

  /** A round opens at its top, wherever the form or the built deck was scrolled to: Review's verdict is the first thing up. */
  const toTop = () => window.scrollTo({ top: 0, behavior: "instant" });

  /** The analyzed deck's round starts: the decklist box folds away on Upgrade. */
  function beginRound(analyzed: DeckAnalysis | null) {
    setRoundHeld(false);
    setEditing(false);
    toTop();
    checkLookup(analyzed);
    if (saveAfterRound.current && analyzed) {
      saveAfterRound.current = false;
      const name = tool.restoredDeck?.deckName ?? tool.deckName ?? suggestedDeckName(analyzed);
      setSaveSheet({ from: "round", commanders: commandersOf(analyzed), name, isPrivate: tool.keptPrivate() });
    }
  }

  /** The above-bracket warning's Cancel: back to the form, at the Bracket select. */
  function backToBracket() {
    setBracketWarning(null);
    returnToBracket.current = true;
  }
  /** Set by Cancel, read when the dialog hands focus back: then it goes to the Bracket select instead. */
  const returnToBracket = useRef(false);
  function focusBracket(e: Event) {
    if (!returnToBracket.current) return;
    returnToBracket.current = false;
    e.preventDefault();
    const select = bracketSelect.current;
    select?.scrollIntoView({ block: "center", behavior: "smooth" });
    select?.focus({ preventScroll: true });
  }

  /** Empties the tool: the decklist box, the deck and everything built on it. */
  function clearAll() {
    tool.clearDeck();
    lookup.reset();
    lookupCheckedFor.current = null;
    setRoundHeld(false);
    setEditing(true);
  }

  /**
   * From the built deck into its round, on a history entry of its own, so Back shows the built deck again. Both
   * addresses are the one deck page (next.config.ts rewrites), so the tool stays mounted.
   */
  function showRound() {
    deckBuild.park();
    router.push(UPGRADE_DECK_HREF, { scroll: false });
    setEditing(false);
    toTop();
  }

  /** Leaving a built deck for the form: a round opened from it goes too, though the browser still remembers the deck. */
  function dropRound() {
    if (!analysis) return;
    tool.clearDeck({ keepRemembered: true });
    lookup.reset();
    lookupCheckedFor.current = null;
    setEditing(true);
  }

  /** The reading under way, so Tune deck pressed while Upgrades is still reading doesn't read the deck twice. */
  const takingBuild = useRef<{ state: BuildState; read: Promise<DeckAnalysis | null> } | null>(null);

  /**
   * Takes the built deck into the tool without leaving its page: the round Upgrades picks into, and Tune deck opens. It
   * is a new deck, so an open account deck is let go first rather than overwritten. The answers the build page took for
   * the lines the collection couldn't fill (ignore, or allow buying) go with it. Resolves to the deck as analyzed, or
   * null when it couldn't be read.
   */
  function takeBuilt(statChoices: StatChoices): Promise<DeckAnalysis | null> {
    const state = deckBuild.state;
    if (state.status !== "ready") return Promise.resolve(null);
    if (takingBuild.current?.state === state) return takingBuild.current.read;
    const read = readBuilt(state, statChoices).finally(() => {
      if (takingBuild.current?.state === state) takingBuild.current = null;
    });
    takingBuild.current = { state, read };
    return read;
  }

  async function readBuilt(state: Extract<BuildState, { status: "ready" }>, statChoices: StatChoices): Promise<DeckAnalysis | null> {
    const builtNow = builtDeckOf(state.result);
    // Taken already with nothing changed since: the round is still here.
    if (openedBuild.current === state && analysis && !tool.originalOf(builtNow)) return analysis;
    if (tool.openDeck) tool.closeSavedDeck();
    const { request, result, upgrade } = state;
    if (upgrade?.budget) tool.changeBudget(upgrade.budget, { keepSavedDeck: true });
    const bracket = request.bracket;
    // Set before the analysis lands, so the round it starts already counts what the build spent.
    setBuilt({
      key: deckKey({ commanders: result.commanderKey.commanders.map((c) => c.id), cards: buildEntries(result) }),
      cards: builtBuys(result),
    });
    const outcome = await tool.submit(
      {
        text: buildDecklist(result),
        bracketOverride: bracket,
        competitive: request.competitive ?? false,
        importedFrom: null,
        statChoices,
        // What the Save sheet was told before a sign-in that wasn't finished.
        ...(request.savedAs ? { deckName: request.savedAs.name, isPublic: request.savedAs.isPublic } : {}),
      },
      // A round already kept for this very deck (before a reload, say) picks up where it was.
      { placement: builtPlacement(result), resume: true },
    );
    if (!outcome.parsed || !outcome.analysis) return null;
    openedBuild.current = state;
    // Buy on the built page saved it already: the deck the tool just remembered is that one, not an unsaved one.
    const bought = earlierSave(builtCommandersOf(state), builtNow);
    if (bought) updateSavedDeck({ accountCode: bought.code });
    return outcome.analysis;
  }

  /** Tune deck: the built deck's round, card by card. */
  async function openBuilt(statChoices: StatChoices) {
    const taken = await takeBuilt(statChoices);
    if (!taken) return;
    showRound();
    setOpeningRound(true);
    if (lookupCheckedFor.current !== commandersOf(taken)) checkLookup(taken);
  }

  /** The built deck's Upgrades: the round's picks, on the page the deck was built on. */
  const builtUpgrades = useBuiltUpgrades({
    state: deckBuild.state,
    shown: builtDeck.shown,
    journey,
    analysis,
    context,
    choices: tool.statChoices,
    onTake: () => takeBuilt(deckBuild.state.status === "ready" ? (deckBuild.state.request.choices ?? {}) : {}),
  });

  // Home's "Save deck", on the built deck or on the deck it continues. Both sit here, below what they call.
  useSaveOnArrival({ state: deckBuild.state, collectionLoaded, onSave: openBuiltSave });
  const continued = useRef(false);
  useEffect(() => {
    if (!continuing || continued.current || !tool.showsRestoredDeck || !collectionLoaded || collectionRefreshing) return;
    continued.current = true;
    saveAfterRound.current = searchParams.get(START_PARAM) === START_SAVE;
    if (saveAfterRound.current) window.history.replaceState(null, "", `${UPGRADE_DECK_HREF}?${RESUME_PARAM}=${RESUME_DECK}`);
    void tool.submit().then((outcome) => {
      if (outcome.parsed) startRound(outcome);
    });
    // Once, when the remembered deck is in the box and the collection is known.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [continuing, tool.showsRestoredDeck, collectionLoaded, collectionRefreshing]);

  /**
   * Fits a list to the collection: the list fixes the commander and the bracket, its owned cards (and its
   * basic lands, assumed owned) are kept, and the build fills the rest from the collection.
   */
  async function fitToCollection() {
    fitsOnceRead.current = true;
    await fitRead(await tool.submit(undefined, { recs: false }));
  }

  /** The fit itself, once the list is read; nothing while a line of it matched no card. */
  async function fitRead(outcome: SubmitOutcome) {
    if (!outcome.parsed || !outcome.analysis || !outcome.lines) return;
    const commanders = outcome.analysis.commanderKey.commanders;
    if (commanders.length === 0) return;
    const owned = await collectionCounts(source);
    const cards = new Map<CardId, CardSummary>();
    for (const { resolution } of outcome.lines) if (resolution.status === "resolved") cards.set(resolution.card.id, resolution.card);
    const entries = outcome.analysis.deck.cards.filter((c) => c.section === "main");
    const kept = entries.flatMap((entry) => {
      const basic = cards.get(entry.cardId)?.typeLine.startsWith(BASIC_TYPE_PREFIX) ?? false;
      const quantity = basic ? entry.quantity : Math.min(entry.quantity, owned.get(entry.cardId) ?? 0);
      return quantity > 0 ? [{ ...entry, quantity }] : [];
    });
    setEditing(false);
    void deckBuild.build({
      commanders,
      bracket: outcome.bracket ?? outcome.analysis.estimatedBracket,
      competitive: tool.competitive,
      kept,
      list: { entries, cards },
      ...(tool.budget ? { budget: tool.budget } : {}),
    });
  }

  /**
   * Who placed the cards of the round's deck (T135): what the tool knew before the round, with the round's own moves.
   * For saves in event handlers; the deck tool's every save sends it.
   */
  function roundPlacement(): DeckPlacement {
    const carried = tool.carriedPlacement();
    return journey.state ? placementOf(journey.state, carried) : carried;
  }

  /**
   * Save changes: the round's result is written into the open account deck, before the tool takes it as its deck, so a
   * failed write leaves the round, its choices and Undo as they were. Once stored, the player goes to the deck's page,
   * and the tool starts a new round on the result.
   */
  async function saveChanges() {
    const text = journey.resultText();
    const deck = journey.deck;
    const open = tool.openDeck;
    if (text === null || !deck || !open) return;
    const placement = roundPlacement();
    setCommitting(true);
    setChangesError(null);
    const failure = await tool.saveRoundChanges(deck, placement);
    if (failure === null) await tool.commitText(text, { placement, persist: false });
    setCommitting(false);
    if (failure === null) router.push(savedDeckUrl(open.code));
    else setChangesError(failure);
  }

  /** The round's Save on a deck that isn't saved yet: the sheet, over the step the player is on. */
  function openRoundSave() {
    if (!analysis) return;
    const commanders = commandersOf(analysis);
    const name = earlierSave(commanders, journey.deck ?? undefined)?.name ?? tool.deckName ?? suggestedDeckName(analysis);
    setSaveSheet({ from: "round", commanders, name, isPrivate: tool.keptPrivate() });
  }

  /** The built page's Save deck: the same sheet, over the built deck. */
  function openBuiltSave(statChoices: StatChoices) {
    if (deckBuild.state.status !== "ready") return;
    const commanders = builtCommandersOf(deckBuild.state);
    const { result } = deckBuild.state;
    const deck = builtDeckOf(withUpgrades(result, builtUpgrades.picks));
    const choice = builtSaveChoice(deckBuild.state);
    const name = earlierSave(commanders, deck)?.name ?? choice.name ?? deckNameFor(result.commanderKey.commanders);
    setSaveSheet({ from: "built", commanders, name, isPrivate: choice.isPrivate, statChoices });
  }

  /** What the sheet saves, as the page holds it when Save is pressed. */
  function sheetDeck(): SheetDeck | null {
    if (saveSheet?.from === "built") {
      if (deckBuild.state.status !== "ready") return null;
      const { request, result, upgrade } = deckBuild.state;
      const { picks } = builtUpgrades;
      return {
        deck: builtDeckOf(withUpgrades(result, picks)),
        ...(picks.length > 0 ? { original: builtDeckOf(result) } : {}),
        bracket: request.bracket,
        competitive: request.competitive ?? false,
        statChoices: saveSheet.statChoices,
        budget: upgrade?.budget ?? request.budget,
        placement: builtPlacement(result, picks),
      };
    }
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
      placement: placementIn(roundPlacement(), deck),
    };
  }

  /**
   * Sent to sign in: a player who never finishes is offered the deck back, with the name they typed and, above all, their
   * choice of Private, so the sheet never comes back set to Public. A built deck is also the deck this browser remembers;
   * a round is kept in this browser as it goes.
   */
  function rememberForSignIn({ name, isPublic }: PendingSave) {
    if (saveSheet?.from === "round") tool.keepSaveChoice(name, isPublic);
    if (saveSheet?.from !== "built" || deckBuild.state.status !== "ready") return;
    const { request, result, upgrade } = deckBuild.state;
    const budget = upgrade?.budget ?? request.budget;
    rememberDeck({
      text: buildDecklist(result),
      bracketOverride: request.bracket,
      importedFrom: null,
      commanderName: deckNameFor(result.commanderKey.commanders),
      deckName: name,
      ...(isPublic ? {} : { isPublic }),
      statChoices: saveSheet.statChoices,
      ...(budget ? { budget } : {}),
      competitive: request.competitive ?? false,
      placement: builtPlacement(result),
      deck: builtDeckOf(result),
      commanders: result.commanderKey.commanders,
    });
    // Written after it, so the built deck is the newer of the two and Home offers its page back.
    const kept = deckBuild.keepSavedAs({ name, isPublic });
    if (kept) saveBuiltDeck(kept);
  }

  /** The sheet's save landed: the player goes to the deck's page. */
  function onSheetSaved(saved: SavedFromSheet, written: SheetDeck) {
    if (!saveSheet) return;
    // A later Buy or Save for the same commanders writes into this deck rather than make another.
    if (saveSheet.from === "built") buyDeck.current = { ...saved, commanders: saveSheet.commanders, onlyFor: deckKey(written.deck) };
    else tool.trackSavedDeck(saved, written.deck, written.placement ?? roundPlacement());
    setSaveSheet(null);
    const slug =
      saveSheet.from === "built" && deckBuild.state.status === "ready"
        ? deckBuild.state.result.commanderKey.commanders[0]?.slug
        : undefined;
    router.push(savedDeckUrl(saved.code, slug));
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
    if (!deck || !open || !analysis) return;
    setCopy({ status: "saving" });
    const name = `${open.name} (copy)`.slice(0, MAX_DECK_NAME_CHARS);
    const { actions } = getApis();
    const duplicate = await actions.duplicateDeck({ deckId: open.deckId, name });
    if (!duplicate.ok) {
      setCopy({ status: "error", message: duplicate.error.message });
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
      ...placementIn(roundPlacement(), deck),
    });
    if (result.ok) setCopiedKey(deckKey(deck));
    setCopy(result.ok ? { status: "saved", name, href: editorUrl(result.data.code) } : { status: "error", message: result.error.message });
  }
  /** What became of the last Buy press's save: the open deck's own status when one is open. */
  function buySaveState(): BuySaveState {
    const open = tool.openDeck;
    if (!open) return analysis ? buySaveFor(commandersOf(analysis)) : { status: "idle" };
    if (!boughtOpen) return { status: "idle" };
    if (open.status === "saving" || open.status === "dirty") return { status: "saving" };
    if (open.status === "error") return { status: "error", message: open.message ?? "Couldn't save." };
    return { status: "saved", href: editorUrl(open.code) };
  }

  /**
   * Every Buy (T102): a signed-in player's deck is saved to My Decks as the cart opens (owner, 2026-11-18). From the
   * built page (`built`) that is the built deck itself, before any analysis, with the built list as its original. In
   * the round an open deck takes the round's deck as an auto-save; otherwise the first press saves a new deck (public, as
   * every new deck is) and later presses, the built page's included, update it. The round goes on either way. Signed
   * out, nothing is saved.
   */
  async function saveForBuy(built?: BuiltForBuy) {
    if (!signedIn) return;
    if (built) {
      await writeBuyDeck(built.commanders, built.name, built.slug, {
        deck: built.deck,
        ...(built.isPrivate ? { isPublic: false } : {}),
        bracket: built.bracket,
        ...(built.competitive ? { competitive: true } : {}),
        original: built.original,
        statChoices: built.statChoices,
        ...(built.budget ? { budget: built.budget } : {}),
        placement: built.placement,
      });
      return;
    }
    const deck = journey.deck;
    if (!deck || !analysis) return;
    if (tool.openDeck) {
      setBoughtOpen(true);
      tool.saveRoundDeck(deck, roundPlacement());
      return;
    }
    await writeBuyDeck(commandersOf(analysis), tool.deckName ?? suggestedDeckName(analysis), undefined, {
      deck,
      ...(tool.keptPrivate() ? { isPublic: false } : {}),
      ...(tool.bracketOverride === null ? {} : { bracket: tool.bracketOverride }),
      ...(tool.competitive ? { competitive: true } : {}),
      original: analysis.deck,
      statChoices: tool.statChoices,
      ...(tool.budget ? { budget: tool.budget } : {}),
      placement: placementIn(roundPlacement(), deck),
    });
  }

  /** Saves Buy's deck: a new one, or the one an earlier Buy saved for the same commanders (keeping its name). */
  async function writeBuyDeck(
    commanders: string,
    fallbackName: string,
    slug: string | undefined,
    fields: {
      deck: DeckInput;
      isPublic?: boolean;
      bracket?: Bracket;
      competitive?: boolean;
      original: DeckInput;
      statChoices: StatChoices;
      budget?: DeckBudget;
      placement: DeckPlacement;
    },
  ) {
    const earlier = earlierSave(commanders, fields.deck);
    const name = earlier?.name ?? fallbackName.slice(0, MAX_DECK_NAME_CHARS);
    setBuySave({ commanders, state: { status: "saving" } });
    const { placement, ...rest } = fields;
    const result = await getApis().actions.saveDeck({
      ...(earlier ? { deckId: earlier.deckId } : {}),
      name,
      isPublic: true,
      ...rest,
      ...placement,
    });
    if (!result.ok) {
      setBuySave({ commanders, state: { status: "error", message: result.error.message } });
      return;
    }
    buyDeck.current = { deckId: result.data.deckId, code: result.data.code, name, commanders };
    setBuySave({ commanders, state: { status: "saved", href: editorUrl(result.data.code, slug) } });
  }

  /** The built page's Buy: the deck it shows, with the answers its lines took. */
  function buyBuilt(statChoices: StatChoices) {
    if (deckBuild.state.status !== "ready") return;
    const ready = deckBuild.state;
    const commanders = ready.result.commanderKey.commanders;
    const { picks } = builtUpgrades;
    void saveForBuy({
      deck: builtDeckOf(withUpgrades(ready.result, picks)),
      original: builtDeckOf(ready.result),
      commanders: builtCommandersOf(ready),
      name: deckNameFor(commanders),
      slug: commanders[0]?.slug,
      statChoices,
      bracket: ready.request.bracket,
      competitive: ready.request.competitive ?? false,
      budget: ready.upgrade?.budget ?? ready.request.budget,
      isPrivate: builtSaveChoice(ready).isPrivate,
      placement: builtPlacement(ready.result, picks),
    });
  }

  const roundSave: RoundSave = tool.openDeck
    ? {
        kind: "open",
        deckName: tool.openDeck.name,
        onSaveChanges: () => void saveChanges(),
        onSaveCopy: () => {
          setChangesError(null);
          void saveCopy();
        },
        copy,
        changesError,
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
  // Lifted once, during render: a later step's loading has its own shuffle.
  if (openingRound && roundReady) setOpeningRound(false);
  // The deck bar (and the open deck's menu in it) is on screen only with an analysed deck outside a build or held round.
  const deckBarShown = Boolean(analysis && context) && !builtDeck.shown && !roundHeld;
  // The paste box or the commander picker with nothing else on screen: no build, no deck under it.
  const onStart = (showInput || showPicker) && !builtDeck.shown && !builtDeck.preparing && !deckBarShown;
  // A deck whose list names no commander we can play asks for one in place of the round (T138).
  const pickingCommander =
    analysis !== null && needsCommanderPick(analysis.issues) && !showInput && !showPicker && !builtDeck.shown && !roundHeld;

  return (
    <CardPrintings printings={printings}>
      <div className={SHEET_STACK}>
        {/* The open deck stays named while the deck bar is away (loading, a build, a held round); with the bar, its menu says it. */}
        {openDeck && !deckBarShown && <OpenDeckBar deck={openDeck} onClose={tool.closeSavedDeck} />}
        {builtDeck.shown && deckBuild.state.status !== "idle" ? (
          <BuildView
            state={deckBuild.state}
            upgrades={builtUpgrades}
            topdeck={topdeck}
            seenBefore={deckBuild.seenBefore}
            collectionImportHref={buildImportHref}
            collectionSetAside={tool.collectionMode !== null && !collectionOn}
            ownedCopies={deckBuild.state.status === "ready" && deckBuild.state.fromCollection ? (copies ?? undefined) : null}
            onRetryOwnedCopies={copiesError ? retryCopies : null}
            onBuy={buyBuilt}
            buySaved={deckBuild.state.status === "ready" ? buySaveFor(builtCommandersOf(deckBuild.state)) : { status: "idle" }}
            onBracket={(bracket) => {
              if (deckBuild.state.status !== "idle") void deckBuild.build({ ...deckBuild.state.request, bracket });
            }}
            onCompetitive={(competitive) => {
              tool.changeCompetitive(competitive, { keepSavedDeck: true });
              if (deckBuild.state.status !== "idle") void deckBuild.build({ ...deckBuild.state.request, competitive });
            }}
            onChoice={deckBuild.choose}
            onInclude={deckBuild.include}
            onUpgrade={openBuilt}
            onSave={openBuiltSave}
            onPickAnother={() => {
              // Back from a fitted list goes to the list; back from a build goes to the commander picker.
              if (deckBuild.state.status !== "idle" && deckBuild.state.request.list) setEditing(true);
              else {
                dropRound();
                setPicked(null);
                setFocusPicker(true);
              }
              builtDeck.leave();
            }}
            // The picked commander stays, so the build start opens on it with the budget fields.
            onChangeBudget={() => {
              setAmountChosen(true);
              dropRound();
              builtDeck.leave();
            }}
          />
        ) : builtDeck.preparing ? (
          // The book it opens as, so the footer stays off the screen until the deck is back.
          <PageLoading shape="book" label="Building your deck" view="build" />
        ) : showPicker ? (
          <BuildStart
            popular={
              popular && (
                <PopularCommanders
                  popular={popular}
                  ownedTiles={ownedPopular}
                  onPick={pickLinked}
                  className={picked ? "max-lg:hidden" : ""}
                />
              )
            }
          >
            <div className="flex flex-col gap-4">
              {/* All there is to fill in, for the tour. */}
              <div data-tour="build-start.form" className="flex flex-col gap-4">
                {picked ? (
                  <>
                    <SelectedCommander
                      commanders={picked}
                      onChange={() => {
                        setPicked(null);
                        setFocusPicker(true);
                        dropLinkedCommander();
                      }}
                    />
                    {notOwned.length > 0 && <PickedNotOwned commanders={notOwned} onBuildFromAny={() => chooseBuildFrom("any")} />}
                  </>
                ) : (
                  <CommanderPicker
                    autoFocus={focusPicker === true}
                    ownedOnly={ownedSearch}
                    none={
                      ownedSearch
                        ? (query) => (
                            <NoneOwned
                              query={query}
                              onBuild={(card) => {
                                chooseBuildFrom("any");
                                focusBuildNext();
                                setPicked([card]);
                              }}
                            />
                          )
                        : undefined
                    }
                    onPick={(card) => setPicked([card])}
                  />
                )}
                {/* A commander that can share the command zone opens a second field; Change on the plate clears both. */}
                {picked?.length === 1 && picked[0]?.partner && (
                  <CommanderPicker
                    key={picked[0].id}
                    partnerFor={picked[0]}
                    label={partnerFieldLabel[picked[0].partner].label}
                    placeholder={partnerFieldLabel[picked[0].partner].placeholder}
                    ownedOnly={ownedSearch}
                    onPick={(card) => setPicked((current) => (current?.length === 1 && current[0] ? [current[0], card] : current))}
                  />
                )}
                <BuildFrom value={collectionLoaded ? buildFrom : null} onChange={chooseBuildFrom} ownedCount={ownedCount}>
                  {importOpen && <CollectionImportInPlace source={source} setSource={setSource} onImported={importedInPlace} />}
                </BuildFrom>
                {buildFrom === "any" ? (
                  <BudgetGroup
                    budget={tool.budget}
                    onBudget={chooseBuildBudget}
                    importHref={tool.ownedOnly ? null : buildImportHref}
                    fill
                    tour="build-start"
                    note={costWarning}
                  />
                ) : (
                  tool.collectionMode !== null && (
                    <Spending
                      amount={spendingAmount}
                      onAmount={chooseSpending}
                      budget={tool.budget}
                      onBudget={chooseBuildBudget}
                      tour="build-start"
                      note={costWarning}
                    />
                  )
                )}
                <BracketRow
                  fill
                  bracket={tool.startBracket}
                  onBracket={tool.setStartBracket}
                  competitive={{ on: tool.competitive, onChange: (on) => tool.changeCompetitive(on, { keepSavedDeck: true }) }}
                />
              </div>
              {/* The page's main action, so the seal. The Bracket and budget are read at the tap, so a change after the pick still counts. */}
              <button
                type="button"
                ref={buildButton}
                className={cn(SEAL_BUTTON, "w-full disabled:pointer-events-none disabled:opacity-50")}
                disabled={
                  picked === null ||
                  !collectionLoaded ||
                  (buildFrom === "owned" && tool.collectionMode === null) ||
                  capBlocksSpend(tool.budget)
                }
                onClick={() => buildPicked(tool.budget)}
              >
                Build deck
              </button>
            </div>
          </BuildStart>
        ) : showInput ? (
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
                <DecklistInput id="decklist" input={decklist} busy={tool.parse.status === "loading"} tour="deck-start">
                  <StartSettings
                    bracket={tool.startBracket}
                    onBracket={chooseStartBracket}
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
                    disabled={!tool.text.trim() || decklist.refusedLink || tool.parse.status === "loading" || capBlocksSpend(tool.budget)}
                  >
                    {tool.parse.status === "loading" ? "Reading decklist…" : "Analyze deck"}
                  </Button>
                  {collectionOn && tool.ownedOnly && (
                    <Button
                      type="button"
                      size="lg"
                      variant="outline"
                      disabled={!tool.text.trim() || decklist.refusedLink || tool.parse.status === "loading"}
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
                    <Button
                      type="button"
                      size="lg"
                      variant="ghost"
                      onClick={() => {
                        setRoundHeld(false);
                        setEditing(false);
                      }}
                    >
                      Cancel
                    </Button>
                  )}
                </div>
              </form>
              {!analysis && tool.parse.status === "loading" && <ShuffleDeck label="Reading your decklist" />}
            </div>
          </PageHero>
        ) : null}
        {resuming && signedIn && (
          <p role="status" className="text-sm text-muted-foreground">
            Saving your deck to your new account…
          </p>
        )}
        {openError && <ErrorText>{openError}</ErrorText>}

        {tool.importedFrom && tool.parse.status === "ready" && (
          <p className="text-sm text-muted-foreground">
            Imported from{" "}
            <a href={tool.importedFrom.url} target="_blank" rel="noreferrer" className={TEXT_LINK}>
              {SHARE_SITE_NAMES[tool.importedFrom.source]}
            </a>
            . Edit the decklist to change it here.
          </p>
        )}
        {tool.parse.status === "error" && (
          // On a sheet of its own: this sits between the form and the round, where a bare alert lies on the walnut.
          <Sheet as="div" padding="compact">
            <PanelError message={tool.parse.message} />
          </Sheet>
        )}
        {tool.unresolvedLines.length > 0 && (
          <LineFixList key={tool.round} lines={tool.unresolvedLines} onSettled={settleLines} outdated={tool.linesOutdated} />
        )}
        <ResolutionIssues
          skipped={tool.skippedLines}
          issues={analysis?.issues ?? []}
          hideIssues={Boolean(analysis && (context || pickingCommander))}
        />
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
              onEditDecklist={showInput ? undefined : editDecklist}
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
                          <RoundSaveButton save={roundSave} busy={committing || tool.stale} />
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
                          busy={committing}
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
          <SaveDeckSheet
            read={sheetDeck}
            defaultName={saveSheet.name}
            defaultPrivate={saveSheet.isPrivate}
            collection={source}
            earlier={(deck) => earlierSave(saveSheet.commanders, deck)}
            onSaved={onSheetSaved}
            onSignIn={rememberForSignIn}
            onClose={() => setSaveSheet(null)}
          />
        )}
        <LeaveGuard
          when={unsaved && workingDeckKey !== copiedKey && !builtDeck.shown}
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
        <Dialog open={bracketWarning !== null} onOpenChange={(open) => !open && backToBracket()}>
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
              <Button type="button" variant="outline" onClick={backToBracket}>
                Cancel
              </Button>
              <Button
                type="button"
                className="lit"
                onClick={() => {
                  const analyzed = bracketWarning?.analysis ?? null;
                  const read = bracketWarning?.lines ?? [];
                  setBracketWarning(null);
                  void beginOrWarnBudget(analyzed, read);
                }}
              >
                Proceed
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
        <Dialog open={budgetWarning !== null} onOpenChange={(open) => !open && backToBudget()}>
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
              <Button type="button" variant="outline" onClick={backToBudget}>
                Cancel
              </Button>
              <Button
                type="button"
                className="lit"
                onClick={() => {
                  if (!budgetWarning) return;
                  const { analysis: analyzed, costUsd } = budgetWarning;
                  setBudgetWarning(null);
                  // Whole dollars, so the new budget reads as a round amount and still covers the cents.
                  tool.changeBudget({ ...tool.budget, spendUsd: Math.ceil(costUsd) });
                  beginRound(analyzed);
                }}
              >
                Raise to {formatUsd(Math.ceil(budgetWarning?.costUsd ?? 0))}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
        {tool.restoredDeck && asksResume && (
          <ResumeDeckDialog
            name={tool.restoredDeck.deckName ?? tool.restoredDeck.commanderName ?? null}
            onYes={() => {
              setResumeAnswered(true);
              void analyze();
            }}
            onNo={() => {
              setResumeAnswered(true);
              clearAll();
            }}
            onDismiss={() => setResumeAnswered(true)}
          />
        )}
        {/* Last, so it sits over the step's own loading shuffle: one shuffle from Tune deck to the step's first card. */}
        {openingRound && !roundReady && <ShuffleDeck {...OPENING_COPY} loader />}
      </div>
    </CardPrintings>
  );
}
