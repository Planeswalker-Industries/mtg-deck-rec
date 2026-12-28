"use client";

import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { motion, useReducedMotion } from "motion/react";
import Link from "next/link";
import type { Route } from "next";
import { ChevronDown, CircleCheck, CircleHelp, Info, LoaderCircle, TriangleAlert, X } from "lucide-react";
import type { AffiliateStore, Bracket, BracketLimits, BuildResult, CardId, CardSummary, StatChoice, StatChoices } from "@mtg/core/contract";
import { CEDH_BRACKET, gameChangerLimit, isTournament, limitOver, limitUseText, underBracket } from "@mtg/core/commander";
import {
  buildCards,
  buildDecklist,
  buildEntries,
  buildExportEntries,
  builtDeckOf,
  builtRequest,
  cardsShort,
  CURVE_LINE,
  deckDiff,
  deckKey,
  readyBuild,
  shortOfTarget,
  sortCards,
  type BuildRequest,
  type CardSort,
  type ReadyBuild,
  type StatLine,
} from "@mtg/core/journey";
import { PriceTag } from "@/components/cards/buy-price";
import { Upgrades } from "../journey/upgrades";
import { BuiltProof, BuiltProofLoading } from "./built-proof";
import { BelowBracketLine, OwnedLead } from "./owned-lead";
import { PickedDock } from "./picked-dock";
import { useUpgradeRound, type BuiltUpgrades } from "./use-built-upgrades";
import {
  deckPips,
  EMPTY_CARD_FILTERS,
  FilterWheels,
  hasCardFilters,
  matchesCardFilters,
  type CardFilterValue,
} from "@/components/cards/card-filters";
import { CardPlate } from "@/components/cards/card-plate";
import { PlateScope } from "@/components/cards/plate-scope";
import { CardZoomLayer } from "@/components/cards/card-zoom";
import { CommanderPlate } from "@/components/cards/commander-plate";
import { PocketGrid } from "@/components/cards/pocket-grid";
import { BuyButtons, CartTotal, type BuySaveState } from "@/components/decks/buy-buttons";
import { DeckExport } from "@/components/decks/deck-export";
import { DeckViewToggle, SortMenu, useCardSort, useDeckView, type DeckView } from "@/components/decks/deck-view";
import { useShoppingCart } from "@/components/decks/use-shopping-cart";
import { usePricedCards, useRequestStore, useShownPrices } from "@/lib/shown-prices";
import { preparePowerOffer, type PowerOffer } from "./power-offer";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { TopDeckLink } from "@/components/cards/deck-sources";
import { TournamentSwitch } from "../start-settings";
import { Button } from "@/components/ui/button";
import { ErrorText } from "@/components/ui/error-text";
import { TourHelp } from "@/components/tour/tour-help";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { BRACKETS, bracketLabel, cardCategoryLabel } from "@/lib/labels";
import { cn } from "cn";
import {
  PHONE_HIT_AREA,
  PILL_OFF,
  PILL_ON,
  ACTION_PAIR,
  SEAL_BUTTON,
  SEAL_OUTLINE_BUTTON,
  TEXT_LINK,
  BASIC_LANDS_NOTE,
  BOOK_BUY,
  BOOK_COUNT_TITLE,
  BOOK_PLATE_COLUMNS,
  PAGE_TITLE,
  FOCAL_TITLE,
  SECTION_TITLE,
  FOCUS_RING,
} from "@/lib/constants";
import { asOfSuffix, formatUsd } from "@/lib/format";
import { withStore, type ShownPrice } from "@mtg/core/shop";
import { ShuffleDeck } from "../shuffle-deck";
import { ColorIdentity } from "../color-identity";
import { commandersIdentity } from "@/lib/cards";
import { ScoreExplainer } from "../score-explainer";
import { buildCart, type BuildState } from "./use-deck-build";
import { useBuildStats } from "./use-build-stats";
import { BookSpread } from "@/components/ui/book-spread";
import { Skeleton } from "@/components/ui/skeleton";
import { Sheet } from "@/components/ui/sheet";

/** What the open slots panel says, behind its (?). */
const OPEN_SLOTS_HELP = "Your collection ran out of auto-includes. Hit Tune deck and we'll fill the missing pieces together.";

/** What a budget build without a collection says when the budget couldn't fill the deck: the popup and the open slots' (?). */
const BUDGET_SHORT_TITLE = "Insufficient budget";
const BUDGET_SHORT_HELP =
  "A competitive deck cannot be assembled at this budget. Increase the budget or upload your collection to build from.";
/** The same, for a player with a collection who built from any card. */
const BUDGET_SHORT_SET_ASIDE_HELP = "A competitive deck cannot be assembled at this budget. Increase the budget or build from Cards I own.";

/**
 * What a collection build says when the collection couldn't fill the deck (T144: slots left open): a popup once per
 * commander and budget (answering a gap rebuilds, and shouldn't ask again). The budget is what the player can change,
 * so it names the budget (owner, 2026-12-15). Basics standing in for nonbasic lands it lacks are a gap of their own
 * (Nonbasic lands), asked about in the list.
 */
const COLLECTION_SHORT_TITLE = "Insufficient Budget";
const COLLECTION_SHORT_HELP = "Your current collection doesn't support this commander well. Increase your budget and try again.";

/** What the overlay says while Tune deck opens the deck. */
export const OPENING_COPY = { label: "Opening your deck" };
/** What it says while a deck is built, from the press on. */
export const BUILDING_COPY = { label: "Building your deck" };

/**
 * What a tournament Build (bracket 5 with the Tournament switch on) says when it reads under it, in place of the Sub Bracket warning (owner, 2026-12-14):
 * bracket 5 is read against tournament decks, so under it is expected, not a fault.
 */
const TOURNAMENT_NOTE =
  "We only rate tournament decks at Bracket 5. This is as close as we can get until your deck is in a real tournament!";

/** The Sub Bracket alert's frame: `border-2`, which the text's width allows for while the alert grows. */
const ALERT_BORDER_PX = 2;
/** The alert as a pill before it grows: its icon (40 px) and the padding either side, inside the frame. */
const ALERT_PILL_PX = 68;
/** The pill fades in this long, then grows to its full width over the next: quick, and slow enough to read as a reveal. */
const ALERT_FADE_S = 0.25;
const ALERT_GROW_S = 0.5;
/** After Approve: the green check holds a moment to be read, then narrows to its icon and fades, in this many seconds. */
const ALERT_LEAVE_S = 2;
/** Hold, narrow, fade, as shares of `ALERT_LEAVE_S`: about a second held, half a second each to narrow and to fade. */
const ALERT_LEAVE_TIMES = [0, 0.5, 0.75, 1];
/** Fix Now and Dismiss share one width, in the alert and its modal, never the row's (owner, 2026-12-14). */
const FIX_BUTTON = "w-32 lg:w-24";

/** A disclosure's summary in the modal: espresso text with a chevron, the app's own marker, not the browser's. */
const DISCLOSURE =
  "flex w-fit cursor-pointer list-none items-center gap-1 font-semibold text-primary marker:content-none [&::-webkit-details-marker]:hidden";
const DISCLOSURE_CHEVRON = "size-4 shrink-0 transition-transform";

/** The built page's cart before there is a build: nothing to buy. */
const NO_CART = { entries: [], missing: null };
/** The built page's cart is the whole deck, whatever its round holds. */
const NO_ROUND: readonly CardId[] = [];

/** The built page's Upgrades. */
const UPGRADES_ID = "build-upgrades";

const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

/** A card bought to fill a line, as its note says it: "$1.10", or "no price". */
const notOwnedPrice = (price: ShownPrice | null): string => (price ? formatUsd(price.usd) : "no price");

/** The roles the build is still short of, by how many cards. Two equal columns on phones, a row from sm up. */
function RoleShortfalls({ lines }: { lines: readonly StatLine[] }) {
  return (
    <div className="flex flex-col gap-2">
      <p className="flex items-start gap-2">
        <TriangleAlert aria-hidden className="mt-0.5 size-5 shrink-0 text-warning" />
        Adjustments needed:
      </p>
      <ul aria-label="Roles the deck is short of" className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:pl-7">
        {lines.map((line) => (
          <li
            key={line.key}
            className="flex min-w-0 items-center justify-between gap-2 rounded-full border border-warning/40 bg-warning/10 px-3 py-1 text-sm"
          >
            <span className="truncate">{line.label}</span>
            <span className="shrink-0 font-mono text-warning">
              −{cardsShort(line)}
              <span className="sr-only"> {cardsShort(line) === 1 ? "card" : "cards"} short</span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * A gap the collection left: a Deck stats line it had too few cards for (how many short, where that is a count), or
 * its nonbasic lands (basics filled in). `choice` is the player's answer, once given.
 */
interface CollectionGap {
  key: string;
  label: string;
  short: number | null;
  choice: StatChoice | null;
}

/** Names for the gap keys Deck stats has no row for, and for every key until the deck's stats are in. */
const GAP_LABEL: Readonly<Record<string, string>> = { basicLands: "Nonbasic lands", [CURVE_LINE]: "Mana curve" };
const UNNAMED_GAP = "A Deck stats line";

/** The two answers to a gap, in the order shown. */
const GAP_CHOICES: readonly { choice: StatChoice; label: string }[] = [
  { choice: "ignore", label: "Ignore" },
  { choice: "buy", label: "Allow buying" },
];

/**
 * What the build couldn't do from the collection, said as a fact rather than a warning: there was nothing more to
 * pick. Each gap asks for an answer before the deck opens: ignore the line (it leaves the Deck stats score), or allow
 * buying for it (the deck is built again with cards the player doesn't own for that line).
 */
function CollectionGaps({
  gaps,
  onChoice,
  disabled,
}: {
  gaps: readonly CollectionGap[];
  onChoice: (line: string, choice: StatChoice) => void;
  disabled: boolean;
}) {
  return (
    <div className="flex flex-col gap-2">
      <p className="flex items-start gap-2 text-muted-foreground">
        <Info aria-hidden className="mt-0.5 size-5 shrink-0" />
        Not in your collection:
      </p>
      <ul aria-label="What your collection ran out of" className="flex flex-col gap-2 sm:pl-7">
        {gaps.map((gap) => (
          <li key={gap.key} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 text-sm">
            <span className="flex min-w-0 items-baseline gap-2">
              <span className="truncate">{gap.label}</span>
              {gap.short !== null && gap.short > 0 && (
                <span className="shrink-0 font-mono text-muted-foreground">
                  −{gap.short}
                  <span className="sr-only"> {gap.short === 1 ? "card" : "cards"} short</span>
                </span>
              )}
            </span>
            <span role="group" aria-label={`${gap.label}: ignore it or allow buying`} className="flex shrink-0 gap-1.5">
              {GAP_CHOICES.map(({ choice, label }) => (
                <button
                  key={choice}
                  type="button"
                  aria-pressed={gap.choice === choice}
                  disabled={disabled}
                  onClick={() => onChoice(gap.key, choice)}
                  className={cn(
                    PHONE_HIT_AREA,
                    "rounded-full border px-3 py-1 text-sm font-semibold whitespace-nowrap transition-colors disabled:opacity-50",
                    FOCUS_RING,
                    gap.choice === choice ? PILL_ON : PILL_OFF,
                  )}
                >
                  {label}
                </button>
              ))}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** What a fitted list lost and gained against the build; null when the build fitted no list. */
function fitDiff(request: BuildRequest, result: BuildResult) {
  if (!request.list) return null;
  const commanders = request.commanders.map((c) => c.id);
  return deckDiff({ commanders, cards: request.list.entries }, { commanders, cards: buildEntries(result) });
}

const copies = (changes: readonly { quantity: number }[]) => changes.reduce((n, c) => n + c.quantity, 0);

/** What fitting a list changed, as a sentence: how much of it stayed, and how much came from the collection instead. */
function fitSummary(listCopies: number, removed: number, added: number): string {
  const kept = listCopies - removed;
  return `Kept ${kept} of the list's ${listCopies} cards. ${count(removed, "card")} you don't own ${removed === 1 ? "was" : "were"} swapped for ${count(added, "card")} from your collection.`;
}

/** One cause a Build fell under its bracket, and what it kept out: "Insufficient budget", then its lines. */
interface ShortfallBlame {
  blame: string;
  lines: string[];
}

/** The cause named when the player's own cards are why. */
const COLLECTION_BLAME = "Insufficient Collection";

/**
 * Why a Build fell under its bracket (owner, 2026-12-18): one of three causes, each with what it kept out, a few words
 * a line. The rules give two ways to a bracket a build can be short of: a combo at that bracket (Build's
 * one-card-short combos the bracket allows) and more Game Changers than the bracket below allows. The collection is
 * blamed unless the same search without it fell short too (T139); the budget when one applied; otherwise the
 * commander's play data, the decks the build learns from. Game Changers switched off is a line of the first cause.
 */
function shortfallBlames(
  result: BuildResult,
  bracket: Bracket,
  request: { collection: boolean; includeGameChangers: boolean },
  limits: Pick<BracketLimits, "gameChangerLimits"> | null,
): ShortfallBlame[] {
  const { bracketSignals: signals, shortfall: s } = result;
  // Game Changers lift a deck only past a finite limit of the bracket below: bracket 5 has none to pass.
  const below = limits && bracket > 1 ? gameChangerLimit((bracket - 1) as Bracket, limits) : Number.POSITIVE_INFINITY;
  const gameChangersShort = Number.isFinite(below) ? Math.max(0, below + 1 - signals.gameChangerCount) : 0;
  const wantsGameChangers = gameChangersShort > 0 && request.includeGameChangers;
  const comboShort = (signals.comboBracket ?? 0) < bracket;
  // Combos one card short that would reach the bracket (template pieces can't be checked, so they don't count).
  const nearCombos = comboShort ? result.combos.filter((c) => c.minBracket >= bracket && c.alsoNeeded.length === 0) : [];
  const unowned = nearCombos.filter((c) => !c.owned);
  const missingGameChangers = `Missing ${count(gameChangersShort, "Game Changer")}`;
  const blames: ShortfallBlame[] = [];

  if (request.collection && !(s && s.unrestricted !== null && s.unrestricted < bracket)) {
    const lines: string[] = [];
    if (comboShort) lines.push(unowned.length ? `Missing ${count(unowned.length, "Combo")}` : "No owned Combos");
    if (wantsGameChangers) lines.push(signals.gameChangerCount === 0 ? "No Game Changers Owned" : missingGameChangers);
    blames.push({ blame: COLLECTION_BLAME, lines });
  }
  if (s?.budgeted) {
    const lines: string[] = [];
    if (wantsGameChangers) lines.push("Cannot afford Game Changers");
    if (nearCombos.length) lines.push("Cannot afford Combo");
    blames.push({ blame: "Low Budget", lines });
  }
  if (!blames.length) {
    const lines: string[] = [];
    if (comboShort) lines.push(nearCombos.length ? `Missing ${count(nearCombos.length, "Combo")}` : "No played Combos");
    if (wantsGameChangers) lines.push(missingGameChangers);
    blames.push({ blame: "Low Play Data", lines });
  }
  const first = blames[0]!;
  if (!request.includeGameChangers && gameChangersShort > 0) first.lines.push("Game Changers excluded");
  if (s && s.openSlots > 0) first.lines.push("Not enough Cards");
  if (!first.lines.length) first.lines.push("Card power too low");
  return blames;
}

/** The newest price date among the quoted cards, for the fix's total. */
const quoteAsOf = (cards: readonly CardSummary[]) =>
  cards
    .map((c) => c.price?.asOf)
    .filter((date) => date !== undefined)
    .sort()
    .at(-1) ?? null;

/**
 * The Build's Sub Bracket alert (owner, 2026-12-14): the bracket asked and why the build fell short, and Fix Now, which
 * opens the verified power offer. With no offer to make, Dismiss. TopDeck.gg's credit sits under it. It arrives like a
 * notification pill: the icon fades in, then the box widens sideways and uncovers the text. Once the player approves the
 * offer it turns to a green check, then leaves the same way backwards: it narrows to the check and fades out.
 */
function BracketWarning({
  build,
  analysisIds,
  limits,
  onInclude,
  onGone,
  disabled,
}: {
  build: ReadyBuild;
  analysisIds: CardId[] | undefined;
  /** The bracket limits the built deck's analysis read: null until it is in. */
  limits: BracketLimits | null;
  onInclude: (offer: PowerOffer) => void;
  /** Where focus goes once the alert closes (dismissed, or approved and gone): the alert can't keep it. */
  onGone: () => void;
  disabled: boolean;
}) {
  const { result, context, upgrade } = build;
  const titleId = useId();
  const [prepared, setPrepared] = useState<{ before: BuildResult; offer: PowerOffer | null } | null>(null);
  const [dismissed, setDismissed] = useState<BuildResult | null>(null);
  const [gone, setGone] = useState(false);
  const [fixOpen, setFixOpen] = useState(false);
  /** Approve closes the modal: focus goes on past the alert, which is about to leave, not back to Fix Now. */
  const approving = useRef(false);
  const fixButton = useRef<HTMLButtonElement>(null);
  const reduceMotion = useReducedMotion() ?? false;
  /** The width the alert grows to: the row it sits in, kept current while it animates. Null until read. */
  const track = useRef<HTMLDivElement>(null);
  const [fullPx, setFullPx] = useState<number | null>(null);
  const [grown, setGrown] = useState(reduceMotion);
  useLayoutEffect(() => {
    const el = track.current;
    if (!el) return;
    setFullPx(el.clientWidth);
    const observer = new ResizeObserver(() => setFullPx(el.clientWidth));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  // Bracket 5's notice offers no fix (owner, 2026-12-14): nothing to prepare.
  const tournament = upgrade === undefined && isTournament(context.bracket, context.competitive);
  // Under a budget the fix is priced at the store picked now, which may not be the one the deck was built at.
  const store = useRequestStore();
  const offerContext = useMemo(() => (context.budget ? withStore(context, store) : context), [context, store]);
  const builtCards = useMemo(() => [...buildCards(result).values()], [result]);
  const { priceOf, loading: pricesLoading } = usePricedCards(builtCards);
  const awaitingPrices = context.budget !== undefined && pricesLoading;
  // The offer is asked for again when what it is priced by changes, not as other cards' prices arrive.
  const pricedKey = context.budget ? builtCards.map((card) => priceOf(card).price?.usd ?? "").join() : "";
  useEffect(() => {
    if (upgrade || tournament || !analysisIds || awaitingPrices) return;
    let active = true;
    void preparePowerOffer(result, offerContext, analysisIds, limits?.everyDeckIds, priceOf).then((offer) => {
      if (active) setPrepared({ before: result, offer });
    });
    return () => {
      active = false;
    };
    // `pricedKey` stands for `priceOf`, which is a new function whenever any price arrives.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [result, offerContext, analysisIds, limits, upgrade, tournament, awaitingPrices, pricedKey]);
  if (gone || dismissed === result) return null;
  const approved = upgrade !== undefined;
  // Bracket 5: a green notice that the build is as close as it gets, not a warning, with Dismiss alone.
  const good = approved || tournament;
  const current = prepared?.before === result ? prepared : null;
  const offer = current?.offer ?? null;
  // Still asking Build whether a fix exists: the button holds its place, so nothing jumps when the answer lands.
  const finding = !approved && !tournament && !current;
  const blames = shortfallBlames(
    result,
    context.bracket,
    { collection: build.fromCollection, includeGameChangers: context.includeGameChangers },
    limits,
  );
  // The alert has room for one line: the first cause.
  const reason = blames[0]?.blame ?? "Couldn’t reach the target";
  // No fix reaches the bracket within the budget: the alert asks for a larger one (owner, 2026-12-15), unless the
  // Game Changers switch is what holds the build back.
  const shortfall = result.shortfall;
  // Where the player's own cards are why, the alert says that, never "Insufficient budget".
  const askBudget =
    !offer && !finding && !tournament && reason !== COLLECTION_BLAME && shortfall?.budgeted === true && !shortfall.excludesGameChangers;
  const description = askBudget ? `${BUDGET_SHORT_TITLE}. Increase it to reach bracket ${context.bracket}.` : reason;
  const dismiss = () => {
    setDismissed(result);
    onGone();
  };

  const alert = (
    <Alert
      variant="warning"
      // A group, not a live region: nothing in it changes in a way worth announcing, and it holds a button.
      role="group"
      aria-labelledby={titleId}
      icon={
        good ? (
          <CircleCheck aria-hidden className="size-10 self-center lg:size-8 text-success" strokeWidth={1.75} />
        ) : (
          <TriangleAlert aria-hidden className="size-10 self-center lg:size-8" strokeWidth={1.75} />
        )
      }
      // While it grows or shrinks the text keeps its full width, so the box uncovers it instead of rewrapping it.
      style={(grown && !approved) || fullPx === null ? undefined : { width: fullPx - 2 * ALERT_BORDER_PX }}
      className={cn(
        "gap-y-0 rounded-none border-0 bg-transparent py-3 has-[>svg]:gap-x-3 *:[svg]:translate-y-0",
        good && "*:[svg]:text-success",
      )}
    >
      {/* One bar, like a notification pill: what happened on the left, the action at the end. */}
      {/* A sentence has no room beside its button on a book's left page: the button goes under it. */}
      <div className={cn("flex items-center justify-between gap-3", (tournament || askBudget) && "lg:flex-col lg:items-start")}>
        <div className="flex min-w-0 flex-col gap-0.5">
          {tournament ? (
            <AlertDescription id={titleId} className="leading-5 text-foreground">
              {TOURNAMENT_NOTE}
            </AlertDescription>
          ) : (
            <>
              <AlertTitle
                id={titleId}
                className={cn("text-base leading-5 font-bold whitespace-nowrap", approved ? "text-success" : "text-primary")}
              >
                {approved ? "Cards added" : `Sub Bracket ${context.bracket}`}
              </AlertTitle>
              <AlertDescription className="leading-5 text-foreground">
                {approved ? `Brings deck to bracket ${result.estimatedBracket}!` : description}
              </AlertDescription>
            </>
          )}
        </div>
        {!approved && (
          <div className="shrink-0">
            {!tournament && (offer || finding) ? (
              <Button
                ref={fixButton}
                type="button"
                size="lg"
                // Second to the page's seal under it: Buy.
                variant="outline"
                className={cn(FIX_BUTTON, "aria-disabled:pointer-events-none aria-disabled:opacity-50")}
                // aria-disabled, not disabled, while it checks: the button stays in the Tab order and says why it waits.
                aria-disabled={disabled || finding}
                onClick={() => {
                  if (!disabled && !finding) setFixOpen(true);
                }}
              >
                {finding && <LoaderCircle aria-hidden className="animate-spin motion-reduce:animate-none" />}
                Fix Now
                {finding && <span className="sr-only">: checking for a fix</span>}
              </Button>
            ) : (
              <Button type="button" size="lg" variant="outline" className={FIX_BUTTON} onClick={dismiss}>
                Dismiss
              </Button>
            )}
          </div>
        )}
      </div>
    </Alert>
  );
  const frame = cn("overflow-hidden rounded-lg border-2", good ? "border-success" : "border-primary");
  const width = fullPx ?? ALERT_PILL_PX;
  return (
    <div ref={track} className="w-full">
      {approved ? (
        // Held long enough to read, then narrowed to the check and faded: the arrival backwards.
        <motion.div
          key="leave"
          className={frame}
          initial={{ opacity: 1, width }}
          animate={{ opacity: [1, 1, 1, 0], width: reduceMotion ? width : [width, width, ALERT_PILL_PX, ALERT_PILL_PX] }}
          transition={{ duration: ALERT_LEAVE_S, times: ALERT_LEAVE_TIMES, ease: "easeInOut" }}
          onAnimationComplete={() => setGone(true)}
        >
          {alert}
        </motion.div>
      ) : grown ? (
        <div className={frame}>{alert}</div>
      ) : (
        <motion.div
          className={frame}
          initial={{ opacity: 0, width: ALERT_PILL_PX }}
          animate={fullPx === null ? { opacity: 0 } : { opacity: 1, width: fullPx }}
          transition={{
            opacity: { duration: ALERT_FADE_S, ease: "easeOut" },
            width: { delay: ALERT_FADE_S, duration: ALERT_GROW_S, ease: "easeInOut" },
          }}
          onAnimationComplete={() => {
            if (fullPx !== null) setGrown(true);
          }}
        >
          {alert}
        </motion.div>
      )}
      {offer && (
        <FixDialog
          open={fixOpen}
          onOpenChange={setFixOpen}
          offer={offer}
          asked={context.bracket}
          blames={blames}
          disabled={disabled}
          onCloseAutoFocus={(e) => {
            // Radix has no trigger to return to (the modal opens from state): send focus on by hand.
            e.preventDefault();
            if (approving.current) onGone();
            else fixButton.current?.focus();
            approving.current = false;
          }}
          onFix={() => {
            approving.current = true;
            setFixOpen(false);
            onInclude(offer);
          }}
        />
      )}
    </div>
  );
}

/**
 * Fix Now's modal: why the build fell short, what the fix costs (its cards in a dropdown that opens expanded (owner,
 * 2026-12-18), two and a half plates tall so the cut plate says it scrolls) and the bracket it brings the deck to.
 * Approve adds the cards; Dismiss closes it, the alert stays.
 */
function FixDialog({
  open,
  onOpenChange,
  offer,
  asked,
  blames,
  disabled,
  onFix,
  onCloseAutoFocus,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  offer: PowerOffer;
  asked: Bracket;
  /** Why the build fell short: each cause and what it kept out (`shortfallBlames`). */
  blames: readonly ShortfallBlame[];
  disabled: boolean;
  onFix: () => void;
  onCloseAutoFocus: (event: Event) => void;
}) {
  // The cards and their total at the store picked now: an offer made without a budget keeps the prices it was made with.
  const { priceOf } = usePricedCards(offer.cards);
  const quoted = offer.cards.map(priceOf);
  // An offer of cards the player already owns costs nothing, whatever they are priced at.
  const usd = offer.usd === 0 ? 0 : quoted.reduce((cents, card) => cents + Math.round((card.price?.usd ?? 0) * 100), 0) / 100;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent onCloseAutoFocus={onCloseAutoFocus}>
        <DialogHeader>
          <DialogTitle className="flex items-center justify-center gap-2">
            <TriangleAlert aria-hidden className="size-5 shrink-0 text-warning" />
            Sub Bracket {asked}
          </DialogTitle>
          <DialogDescription asChild>
            <div className="flex flex-col gap-3">
              {blames.map(({ blame, lines }) => (
                <section key={blame} aria-label={blame}>
                  <h3 className="border-b border-seam pb-1 font-semibold text-foreground">{blame}</h3>
                  <ul className="flex flex-col gap-0.5 pt-1.5">
                    {lines.map((line) => (
                      <li key={line} className="flex items-center gap-2">
                        <X aria-hidden className="size-4 shrink-0 text-destructive" strokeWidth={2.5} />
                        {line}
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
            </div>
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-3 text-sm">
          <details open className="group/cards border-t border-seam pt-1">
            <summary className={cn(DISCLOSURE, "min-h-11")}>
              Add {count(offer.cards.length, "card")} · <span className="font-mono">{formatUsd(usd)}</span>
              <span className="text-xs font-normal text-muted-foreground">{asOfSuffix(quoteAsOf(quoted))}</span>
              <ChevronDown aria-hidden className={cn(DISCLOSURE_CHEVRON, "group-open/cards:rotate-180")} />
            </summary>
            <ul aria-label="Cards to add" className="max-h-27.5 divide-y divide-seam overflow-y-auto border-y border-seam sm:max-h-22.5">
              {offer.cards.map((card) => (
                <CardPlate
                  key={card.id}
                  card={card}
                  quantity={1}
                  slim
                  showCost={false}
                  trailing={<PriceTag price={card.price} cardId={card.id} lower />}
                />
              ))}
            </ul>
          </details>
          {/* What the cards do, in the good news's green: the cost sits in the dropdown above (owner, 2026-12-14). */}
          <p className="flex items-center gap-2 font-semibold text-success">
            <CircleCheck aria-hidden className="size-4 shrink-0" />
            Brings deck to bracket {offer.improved.estimatedBracket}!
          </p>
        </div>
        <DialogFooter className="flex-row justify-end">
          <Button type="button" size="lg" variant="outline" className={FIX_BUTTON} onClick={() => onOpenChange(false)}>
            Dismiss
          </Button>
          <Button type="button" size="lg" className={FIX_BUTTON} disabled={disabled} onClick={onFix}>
            Approve
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Where the build stands against the bracket asked: a status, so its colour comes with an icon and words. Over it, the
 * limits it breaks ("Permanent Fast Mana 4 of 3"): the build never breaks one itself, so they are the kept cards' or the
 * commanders'.
 */
function BracketEstimate({ asked, estimated, broken }: { asked: Bracket; estimated: Bracket; broken: readonly string[] }) {
  const fits = estimated <= asked;
  const Icon = fits ? CircleCheck : TriangleAlert;
  return (
    <p className="flex flex-wrap items-center gap-x-2">
      <Icon aria-hidden className={cn("size-5 shrink-0", fits ? "text-success" : "text-destructive")} />
      {fits ? `Bracket ${asked}` : `Over bracket ${asked}`}
      {!fits && broken.length > 0 && <span className="basis-full text-sm">{broken.join(", ")}</span>}
    </p>
  );
}

/**
 * One group of the build's cards, as whole card images or as plates (the toggle above the groups), in the sort chosen
 * above them. In the image grid a card with several copies says how many; `alwaysCount` says it for one copy too
 * (basic lands).
 */
function BuildCards({
  view,
  sort,
  label,
  entries: unsorted,
  mark,
  alwaysCount = false,
  store,
  onSelect,
}: {
  view: DeckView;
  sort: CardSort;
  label: string;
  /** `note`: a line under a card's image, e.g. that it isn't owned and what it costs. `owned`: its plate shows no price. */
  entries: readonly { card: CardSummary; quantity: number; note?: string; owned?: boolean }[];
  mark?: "cut" | "add";
  alwaysCount?: boolean;
  /** The store the deck's Buy opens on, whose prices the plates show. */
  store?: AffiliateStore;
  /** Opens a card's zoom with its score. */
  onSelect?: (cardId: CardId) => void;
}) {
  const listed = useMemo(() => unsorted.map((e) => e.card), [unsorted]);
  const { priceOf } = usePricedCards(listed);
  // A price sort goes by the price shown.
  const entries = sortCards(unsorted, sort, (e) => priceOf(e.card));
  if (view === "plates") {
    return (
      <PlateScope>
        <ul aria-label={label} className={BOOK_PLATE_COLUMNS}>
          {entries.map(({ card, quantity, note, owned }) => (
            <CardPlate
              key={card.id}
              card={card}
              quantity={quantity}
              mark={mark}
              onSelect={onSelect ? () => onSelect(card.id) : undefined}
              // The note goes at the end of the row, as the shopping list puts its prices; the mana cost makes room for it.
              // Every other card there is to buy shows its price (T102), a copy's price for a stack of basics.
              {...(note !== undefined
                ? {
                    showCost: false,
                    trailing: <span className="px-1 font-mono text-xs whitespace-nowrap text-muted-foreground">{note}</span>,
                  }
                : owned
                  ? {}
                  : {
                      trailing: (
                        <PriceTag
                          price={card.price}
                          cardId={card.id}
                          store={store}
                          lower
                          className="mx-1 text-xs whitespace-nowrap text-muted-foreground"
                        />
                      ),
                    })}
            />
          ))}
        </ul>
      </PlateScope>
    );
  }
  return (
    <PocketGrid
      // A pocket that opens the zoom with its score doesn't need the magnifier.
      zoomable={!onSelect}
      label={label}
      {...(onSelect ? { onSelect: (card: CardSummary) => onSelect(card.id) } : {})}
      items={entries.map(({ card, quantity, note }) => ({
        card,
        ...(mark ? { mark } : {}),
        ...(note !== undefined
          ? { caption: <span className="font-mono text-muted-foreground">{note}</span> }
          : alwaysCount || quantity > 1
            ? { caption: <span className="font-mono text-muted-foreground">{count(quantity, "copy", "copies")}</span> }
            : {}),
      }))}
    />
  );
}

/**
 * A section of the built deck that folds from its heading; every one starts open. A seam closes each one, open or
 * folded, so the groups read apart on the one sheet; the sheet's own edge closes the last.
 */
function BuildSection({ id, title, className, children }: { id: string; title: ReactNode; className?: string; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="border-b border-seam pb-3 last:border-b-0 last:pb-0">
      <details open className="group/section">
        <summary
          className={`${FOCUS_RING} flex min-h-11 cursor-pointer list-none items-center gap-2 marker:content-none [&::-webkit-details-marker]:hidden`}
        >
          <h2 id={id} className={cn(SECTION_TITLE, className)}>
            {title}
          </h2>
          <ChevronDown aria-hidden className="size-5 shrink-0 text-primary rotate-180 transition-transform group-open/section:rotate-0" />
        </summary>
        <div className="mt-2">{children}</div>
      </details>
    </section>
  );
}

/** The list's cards and the build's, side by side as what went out and what came in. */
function FitChanges({ request, result, view, sort }: { request: BuildRequest; result: BuildResult; view: DeckView; sort: CardSort }) {
  const list = request.list;
  const diff = fitDiff(request, result);
  if (!list || !diff) return null;
  const built = buildCards(result);
  const named = (changes: { cardId: CardId; quantity: number }[], from: ReadonlyMap<CardId, CardSummary>) =>
    changes.flatMap(({ cardId, quantity }) => {
      const card = from.get(cardId);
      return card ? [{ card, quantity }] : [];
    });
  const grid = (entries: { card: CardSummary; quantity: number }[], label: string, mark: "cut" | "add") => (
    // What came in is from the collection; what went out isn't owned, so it keeps its price.
    <BuildCards
      view={view}
      sort={sort}
      label={label}
      entries={mark === "add" ? entries.map((e) => ({ ...e, owned: true })) : entries}
      mark={mark}
    />
  );
  const out = named(diff.removed, list.cards);
  const into = named(diff.added, built);
  return (
    <>
      {out.length > 0 && (
        <BuildSection id="fit-out" className="text-cut" title="Out: not in your collection">
          {grid(out, "Cards from the list you don't own", "cut")}
        </BuildSection>
      )}
      {into.length > 0 && (
        <BuildSection id="fit-in" className="text-add" title="In: from your collection">
          {grid(into, "Cards from your collection that took their place", "add")}
        </BuildSection>
      )}
    </>
  );
}

/**
 * A deck built for one commander: what the build picked, grouped like the deck tool's lists, the basic lands, and
 * what it couldn't fill. From here the player tunes it card by card (Tune deck), saves it (the Save sheet, over this
 * page), buys it, or copies or downloads it. Buying cards for the open slots is shelved: a placeholder says so. A pasted
 * list fitted to the collection also shows what went out of the list and what came in.
 *
 * The reason comes before the price. Without a collection that is the deck's checks (`BuiltProof`), then what it costs.
 * From a collection it is what the player owns of it (`OwnedLead`), with Upgrades offered below, the same list and picks
 * as Finish's (`use-built-upgrades.ts`).
 *
 * A collection build asks about each Deck stats line the collection couldn't fill before the deck opens (T087): ignore
 * it, or allow buying for it, which builds the deck again with unowned cards for that line. Tune deck waits for every
 * answer, and the answers go into the deck tool with the deck.
 *
 * A budget build without a collection that couldn't fill every slot says so in a popup, once per build: change the
 * budget or upload a collection. Closing it leaves the build as it is.
 *
 * Buy is the page's seal when there is anything to buy, and Save deck when there isn't. A collection build whose only
 * cards to buy are picked upgrades has its Buy under them (`PickedDock`).
 */
export function BuildView({
  state,
  upgrades,
  topdeck,
  collectionImportHref,
  collectionSetAside,
  onBracket,
  onCompetitive,
  onInclude,
  onChoice,
  onUpgrade,
  onSave,
  onPickAnother,
  onChangeBudget,
  ownedCopies,
  onRetryOwnedCopies = null,
  onBuy,
  buySaved,
}: {
  state: Exclude<BuildState, { status: "none" }>;
  /** The deck with its picked upgrades, and the round they are picked in. */
  upgrades: BuiltUpgrades;
  /** TopDeck.gg's decks count in the play rates, so Upgrades credits it. */
  topdeck: boolean;
  collectionImportHref: Route;
  /** The player has a collection and built from any card: nothing to import. */
  collectionSetAside: boolean;
  /** The collection's copies, for the cart: null without a collection, undefined while they load. */
  ownedCopies: ReadonlyMap<CardId, number> | null | undefined;
  /** Set when reading those copies failed: the cart can't be counted, so the page says so with another try. */
  onRetryOwnedCopies?: (() => void) | null;
  /** Called as a cart opens: saves the built deck to My Decks for a signed-in player. */
  onBuy: (choices: StatChoices) => void;
  /** What became of that save. */
  buySaved: BuySaveState;
  onBracket: (bracket: Bracket) => void;
  /** Bracket 5's Tournament (cEDH) switch: builds again with it. */
  onCompetitive: (on: boolean) => void;
  onInclude: (offer: PowerOffer) => void;
  /** The player's answer for a line the collection couldn't fill. */
  onChoice: (line: string, choice: StatChoice) => void;
  /** Takes the built deck into the deck tool's round, with the answers. */
  onUpgrade: (choices: StatChoices) => Promise<void>;
  /** Save deck: the Save sheet opens over the built deck, with the answers. */
  onSave: (choices: StatChoices) => void;
  onPickAnother: () => void;
  /** Back to the build start, the commander kept, to set another budget. */
  onChangeBudget: () => void;
}) {
  const [view, setView] = useDeckView("build");
  const [sort, setSort] = useCardSort("build");
  const [filters, setFilters] = useState<CardFilterValue>(EMPTY_CARD_FILTERS);
  const [detail, setDetail] = useState<CardId | null>(null);
  const [opening, setOpening] = useState(false);
  /** Tune deck: where focus goes when the Sub Bracket alert closes. */
  const tuneButton = useRef<HTMLButtonElement>(null);
  /** Set at once, so a second tap before the re-render can't open the deck twice. */
  const openingNow = useRef(false);
  const ready = readyBuild(state);
  const request = builtRequest(state);
  /** The deck as the page shows it: the build with its picked upgrades in. */
  const shown = ready ? (upgrades.result ?? ready.result) : null;
  // The built deck graded by Deck stats, the report Review reads after Tune deck; shown once the analysis is in.
  const builtList = useMemo(() => (ready ? buildDecklist(ready.result) : null), [ready]);
  const { stats, pending, targetSource, liftIds, bracketLimits, analysis } = useBuildStats(
    shown,
    builtList,
    request.bracket,
    request.competitive,
    request.choices,
  );
  const fromCollectionNow = ready?.fromCollection === true;
  const cartInput = useMemo(
    () => (shown ? buildCart(shown, fromCollectionNow ? ownedCopies : null) : NO_CART),
    [shown, fromCollectionNow, ownedCopies],
  );
  const cart = useShoppingCart({ ...cartInput, roundIds: NO_ROUND, scopeToggle: false });
  // Whether the build itself has cards to buy, picks aside: then its Buy is up with the lead, and stays there.
  const buildMisses = useMemo(() => {
    if (!ready?.fromCollection) return true;
    // Until the copies are counted, the build's own marks say it, so Buy's room is held from the start.
    if (ownedCopies === undefined) return ready.result.groups.some((group) => group.cards.some((c) => c.owned === null));
    return (buildCart(ready.result, ownedCopies).missing?.size ?? 0) > 0;
  }, [ready, ownedCopies]);
  // The built cards' prices where Buy opens, for the "Not owned · $1.10" notes.
  const builtForPrices = useMemo(() => (shown ? shown.groups.flatMap((g) => g.cards.map((c) => c.card)) : []), [shown]);
  const shownPriceOf = useShownPrices(builtForPrices, cart.store);
  // The budget left slots open with nothing but the player's money to fill them from.
  const budgetShort = ready !== null && !ready.fromCollection && ready.request.budget !== undefined && ready.result.feasibility.open > 0;
  /** The build result whose shortfall popup was closed: a new build asks again. */
  const [budgetSeen, setBudgetSeen] = useState<BuildResult | null>(null);
  // The collection ran out of cards for the deck: slots left open.
  const collectionShort = ready !== null && ready.fromCollection && ready.result.feasibility.open > 0;
  /** The commanders and budget whose "Insufficient Budget" popup was closed. */
  const shortKey = `${request.commanders.map((c) => c.id).join(",")}|${request.budget?.cardCapUsd ?? ""}|${request.budget?.spendUsd ?? ""}`;
  const [shortSeen, setShortSeen] = useState<string | null>(null);
  // Upgrades trade a card the player doesn't own into a whole deck from their collection, as on Finish.
  const offersUpgrades = ready !== null && ready.fromCollection && ready.result.feasibility.open === 0;
  const upgradeRound = useUpgradeRound({ upgrades, build: ready, analysis });
  /** Upgrades starts closed for every deck, read at once behind its heading (owner, 2026-12-25). */
  const builtKey = useMemo(() => (ready ? deckKey(builtDeckOf(ready.result)) : null), [ready]);
  const [upgradesOpenFor, setUpgradesOpenFor] = useState<string | null>(null);
  // A line the collection had nothing more for is a fact about the collection, not an adjustment to make. The lines
  // the player answered stay listed after a rebuild fills them, so the answer can still be changed.
  const choices: StatChoices = request.choices ?? {};
  // With a budget the build filled the gaps within it (or, at $0, left them), so nothing is asked.
  const gapKeys = request.budget ? [] : [...new Set([...(ready?.result.feasibility.collectionGaps ?? []), ...Object.keys(choices)])];
  const shortRoles = (stats?.stats.filter((s) => s.group === "roles" && shortOfTarget(s)) ?? []).filter((s) => !gapKeys.includes(s.key));
  const collectionGaps: CollectionGap[] = gapKeys.map((key) => {
    const line = stats?.stats.find((s) => s.key === key);
    return {
      key,
      label: GAP_LABEL[key] ?? line?.label ?? UNNAMED_GAP,
      // Nonbasic lands are a gap because basics stand in for them: nothing is short.
      short: line && key !== "basicLands" ? cardsShort(line) : null,
      choice: choices[key] ?? null,
    };
  });
  const unanswered = collectionGaps.some((gap) => gap.choice === null);
  /** One open at a time: the deck tool reads the list first, which takes a moment on a phone. */
  async function openDeck() {
    if (openingNow.current) return;
    openingNow.current = true;
    setOpening(true);
    try {
      await onUpgrade(choices);
    } finally {
      openingNow.current = false;
      setOpening(false);
    }
  }
  const fitting = request.list !== undefined;
  const commanderName = request.commanders.map((c) => c.name).join(" and ");
  const header = (
    <CommanderPlate commanders={request.commanders} onPage>
      <div className="flex min-h-32 flex-col justify-between gap-4 p-4 sm:min-h-40 sm:max-lg:p-6 lg:-mt-6 lg:min-h-0 lg:gap-3 lg:px-6 lg:py-0">
        <h1 className={`${PAGE_TITLE} max-w-xl max-lg:text-(--wood-ink) max-lg:shade-on-art lg:text-2xl lg:text-balance`}>
          {commanderName}
        </h1>
        <ColorIdentity identity={commandersIdentity(request.commanders)} className="max-lg:hidden" />
        <div className="flex flex-wrap items-center gap-2 lg:border-t lg:border-seam lg:pt-4">
          <Select
            value={String(request.bracket)}
            onValueChange={(value) => onBracket(Number(value) as Bracket)}
            disabled={state.status === "building"}
          >
            <SelectTrigger aria-label="Bracket" size="sm" className="lg:w-full lg:data-[size=sm]:h-9">
              <SelectValue>Bracket {request.bracket}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              {BRACKETS.map((b) => (
                <SelectItem key={b} value={String(b)}>
                  {bracketLabel[b]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {request.bracket === CEDH_BRACKET && <TournamentSwitch on={request.competitive ?? false} onChange={onCompetitive} compact />}
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="max-lg:bg-background/70 lg:border-transparent lg:px-0 lg:underline lg:decoration-primary/50 lg:underline-offset-2 lg:hover:bg-transparent"
            onClick={onPickAnother}
          >
            {fitting ? "Back to the list" : "Change commander"}
          </Button>
          {state.status === "ready" && <TourHelp id="build-result" className="ml-auto max-lg:border-input max-lg:bg-background/70" />}
        </div>
      </div>
    </CommanderPlate>
  );

  if (state.status === "building") {
    return (
      <section aria-label="Building your deck">
        {/* The right page lies blank while the cards are looked for. */}
        <BookSpread left={header} right={<div className="max-lg:hidden lg:min-h-[36rem]" />} />
        <ShuffleDeck {...BUILDING_COPY} />
      </section>
    );
  }
  if (state.status === "failed") {
    return (
      <section aria-label="Building your deck">
        <BookSpread
          left={header}
          right={
            <Sheet as="div" role="alert" className="flex flex-col items-start gap-3 lg:min-h-[36rem]">
              <p>{state.message}</p>
              <Button type="button" variant="outline" size="lg" onClick={() => onBracket(request.bracket)}>
                Try again
              </Button>
            </Sheet>
          }
        />
      </section>
    );
  }

  /** Brought back (Back from its round, a reload, a link): the popups it opened with stay closed. */
  const seenBefore = state.seen;
  const { fromCollection, upgrade } = state.build;
  /** The build as it came, and as the page shows it. */
  const built = state.build.result;
  const result = shown ?? built;
  const under = underBracket(built.estimatedBracket, request.bracket, built.bracketSignals, request.competitive);
  const tournament = isTournament(request.bracket, request.competitive);
  const { open, slots, filled } = built.feasibility;
  // Colors and Cost narrow the list (not the fit changes above it); the colour wheel offers only the deck's colours.
  const pips = deckPips([...result.groups.flatMap((group) => group.cards.map((c) => c.card)), ...result.basics.map((b) => b.card)]);
  const matches = (card: CardSummary) => matchesCardFilters(card, "", filters);
  const shownGroups = result.groups.flatMap((group) => {
    const cards = group.cards.filter((c) => matches(c.card));
    return cards.length > 0 ? [{ ...group, cards }] : [];
  });
  const shownBasics = result.basics.filter((b) => matches(b.card));
  const builtCards = new Map(result.groups.flatMap((g) => g.cards).map((c) => [c.card.id, c]));
  const detailCard = detail === null ? null : (builtCards.get(detail) ?? null);
  // An upgrade put in was never scored by the build.
  const detailPicked = upgrades.picks.some((swap) => swap.replacement.id === detail);
  const fit = fitDiff(request, built);
  const buying = cart.buyLines.length > 0 && (cart.list?.count ?? 0) > 0;
  // The page's one Buy: here, unless the only cards to buy are picked upgrades, whose Buy is under them.
  const buysHere = !fromCollection || buildMisses;
  const offersImport = !fromCollection && !collectionSetAside;
  // The reason before the price, for a commander with decks enough to measure against; its room is held meanwhile.
  const showsProof =
    !fromCollection && built.confidence !== "none" && (pending || (stats !== null && targetSource !== null && targetSource !== "typical"));
  const spendUsd = (upgrade ? upgrade.budget : request.budget)?.spendUsd;
  const proofBudget =
    spendUsd === undefined || cart.list === null || cart.budgetTotalUsd === null
      ? null
      : { totalUsd: cart.budgetTotalUsd, spendUsd, asOf: cart.budgetAsOf, notStocked: cart.notStocked };
  // The store lacks a card the budget counts: Buy, whose cart can't hold it, names no total, and the line over it says
  // the budget's, the card at its fallback price. (A collection build's lead says it already.)
  const overBuy = !fromCollection && proofBudget?.notStocked ? { ...cart, totalUsd: proofBudget.totalUsd, asOf: proofBudget.asOf } : null;
  const commandersToBuy = ownedCopies ? request.commanders.filter((c) => (ownedCopies.get(c.id) ?? 0) === 0).length : 0;
  // TopDeck.gg's tournament decks are behind the power reading, tournament play's cards and its targets: its credit.
  const credit = under || tournament || stats?.tournamentTargets === true;
  // With upgrades picked the bracket is read again for the deck they make, as Review reads it.
  const picked = upgrades.picks.length > 0;
  // Fix Now builds the deck again, which would drop the picks: with some in, the page says only where the deck stands.
  const showsBelowLine = under && !tournament && picked && stats !== null && stats.bracket.under;
  const reachedByPicks = under && !tournament && picked && stats !== null && stats.bracket.state === "ok";
  const copiesUnread = onRetryOwnedCopies !== null && ownedCopies === undefined;
  const hasBasics = result.basics.length > 0;
  // A card bought for a line the player opened says so, with its price; the date is on the cart's line. What the
  // collection holds shows no price.
  const entryFor = (c: (typeof result.groups)[number]["cards"][number]) => ({
    card: c.card,
    quantity: 1,
    owned: fromCollection && c.owned !== null,
    ...(c.origin === "fill" ? { note: `Not owned · ${notOwnedPrice(shownPriceOf(c.card))}` } : {}),
  });
  const saveButton = (
    <button
      key="save"
      type="button"
      className={cn(
        // Nothing to buy: Save deck is the page's seal.
        cart.list !== null && !buying ? SEAL_BUTTON : SEAL_OUTLINE_BUTTON,
        "px-2 disabled:pointer-events-none disabled:opacity-50",
      )}
      disabled={opening}
      onClick={() => onSave(choices)}
    >
      Save deck
    </button>
  );
  const tune = (
    <button
      key="tune"
      ref={tuneButton}
      type="button"
      className={cn(SEAL_OUTLINE_BUTTON, "px-2 disabled:pointer-events-none disabled:opacity-50")}
      disabled={opening || unanswered}
      aria-busy={opening}
      onClick={() => void openDeck()}
    >
      Tune deck
    </button>
  );

  return (
    <section aria-label="Your built deck">
      {opening && <ShuffleDeck {...OPENING_COPY} loader />}
      <BookSpread
        left={
          <>
            {header}
            {/* On a tablet what the deck is and what to do with it stand side by side. */}
            <Sheet as="div" className="flex flex-col gap-4 sm:max-lg:grid sm:max-lg:grid-cols-2 sm:max-lg:gap-x-8">
              <div className="flex min-w-0 flex-col gap-4">
                {fromCollection ? (
                  copiesUnread ? (
                    <div className="flex flex-wrap items-center gap-3">
                      <ErrorText>Couldn&apos;t check your collection.</ErrorText>
                      <Button type="button" variant="outline" size="lg" onClick={onRetryOwnedCopies ?? undefined}>
                        Try again
                      </Button>
                    </div>
                  ) : (
                    <OwnedLead cart={cart} cards={slots + commandersToBuy} open={open} credit={credit} basics={hasBasics} />
                  )
                ) : (
                  showsProof &&
                  (stats && !pending ? (
                    <BuiltProof
                      report={stats}
                      missingCards={open}
                      budget={proofBudget}
                      onAll={() => void openDeck()}
                      disabled={opening || unanswered}
                    />
                  ) : (
                    <BuiltProofLoading />
                  ))
                )}
                {budgetShort && (
                  <p className={cn("flex items-center gap-2", BOOK_COUNT_TITLE)}>
                    <TriangleAlert aria-hidden className="size-5 shrink-0 text-warning" />
                    {filled} of {slots} cards
                  </p>
                )}
                {request.list && fit && <p>{fitSummary(copies(request.list.entries), copies(fit.removed), copies(fit.added))}</p>}
                {/* Under the bracket, or just approved: the alert then turns green and leaves by itself. */}
                {(under || upgrade) && !picked && (
                  <BracketWarning
                    build={state.build}
                    analysisIds={liftIds}
                    limits={bracketLimits}
                    onInclude={onInclude}
                    onGone={() => tuneButton.current?.focus()}
                    disabled={opening}
                  />
                )}
                {showsBelowLine && <BelowBracketLine bracket={request.bracket} />}
                {/* Said unless the checks stand above, which count it: over the bracket always, and where picked upgrades brought the
                  deck to it. */}
                {(reachedByPicks || (!under && (built.estimatedBracket > request.bracket || !showsProof))) && (
                  <BracketEstimate
                    asked={request.bracket}
                    estimated={reachedByPicks ? request.bracket : built.estimatedBracket}
                    broken={(stats?.bracket.limits ?? []).filter(limitOver).map(limitUseText)}
                  />
                )}
                {!fromCollection && credit && <TopDeckLink />}
                {!showsProof && shortRoles.length > 0 && <RoleShortfalls lines={shortRoles} />}
                {collectionGaps.length > 0 && <CollectionGaps gaps={collectionGaps} onChoice={onChoice} disabled={opening} />}
                {unanswered && (
                  <p role="status" className="text-sm text-muted-foreground">
                    Choose Ignore or Allow buying for each to go on.
                  </p>
                )}
              </div>
              <div
                // Its foot is a little tighter in the book, so all of it fits a 900 px window.
                className={cn(
                  "flex min-w-0 flex-col gap-3 lg:-mb-2",
                  showsProof && "max-sm:border-t max-sm:pt-4 lg:border-t lg:pt-4 border-seam",
                )}
              >
                {/* From a collection the lead has the count, its total and what it leaves out. */}
                {buysHere && buying && !fromCollection && (
                  <CartTotal
                    cart={overBuy ?? cart}
                    {...(overBuy ? {} : { besideBuy: "builtPage" as const })}
                    note={hasBasics ? BASIC_LANDS_NOTE : undefined}
                    // The saved deck's heading over its Buy, so the count looks the same before and after a save.
                    className={cn(SECTION_TITLE, "[&_.font-mono]:font-normal")}
                  />
                )}
                <div data-tour={buying ? "build-result.actions" : "build-result.actions-owned"} className="flex flex-col gap-3">
                  {buysHere && cart.list === null && (
                    <div aria-hidden className="flex flex-col gap-1">
                      <Skeleton className="h-13 w-full" />
                      <Skeleton className="h-3 w-24" />
                    </div>
                  )}
                  {buysHere && cart.list !== null && (
                    <BuyButtons
                      placement="builtPage"
                      lines={cart.buyLines}
                      onBuy={() => onBuy(choices)}
                      saved={buySaved}
                      seal
                      // Beside the lead's total the store is named alone: it is said once.
                      showTotal={!fromCollection && !overBuy}
                      className={cn("max-lg:items-stretch max-lg:[&>div>*]:flex-1 max-lg:[&_a]:flex-1", BOOK_BUY)}
                    />
                  )}
                  <div className="@container">
                    <div className={ACTION_PAIR}>{fromCollection ? [saveButton, tune] : [tune, saveButton]}</div>
                  </div>
                </div>
                {offersImport && (
                  <p className="text-sm">
                    <Link href={collectionImportHref} className={cn(TEXT_LINK, PHONE_HIT_AREA, "font-semibold")}>
                      Import your collection
                    </Link>
                  </p>
                )}
              </div>
            </Sheet>
          </>
        }
        right={
          <>
            {(fromCollection || budgetShort) && open > 0 && (
              // The buy side is shelved. The slot it will fill stays visible, honestly empty.
              <Sheet as="aside" aria-labelledby="build-open-slots" padding="bar" className="lg:border-b lg:border-seam">
                {/* What the slots mean waits behind the (?). */}
                <div className="flex items-center justify-between gap-2">
                  <h2 id="build-open-slots" className="font-semibold max-sm:text-sm">
                    {count(open, "open slot")}
                  </h2>
                  <Dialog>
                    <DialogTrigger asChild>
                      <Button type="button" variant="ghost" size="icon" className={PHONE_HIT_AREA} aria-label="What open slots mean">
                        <CircleHelp aria-hidden />
                      </Button>
                    </DialogTrigger>
                    <DialogContent>
                      <DialogHeader>
                        <DialogTitle>{count(open, "open slot")}</DialogTitle>
                        <DialogDescription>{budgetShort ? BUDGET_SHORT_HELP : OPEN_SLOTS_HELP}</DialogDescription>
                      </DialogHeader>
                    </DialogContent>
                  </Dialog>
                </div>
              </Sheet>
            )}
            {offersUpgrades && (
              <Upgrades
                key={builtKey}
                id={UPGRADES_ID}
                inset={false}
                readAhead
                round={upgradeRound}
                topdeck={topdeck}
                cart={cart}
                open={builtKey !== null && upgradesOpenFor === builtKey}
                onOpenChange={(open) => setUpgradesOpenFor(open ? builtKey : null)}
                // The round couldn't be taken, or the page's analysis failed: taking the deck reads both again.
                onRetryRound={upgrades.failed || (!pending && analysis === null) ? upgrades.take : null}
                foot={(_, totalCapUsd) =>
                  upgrades.picks.length > 0 && (
                    <PickedDock
                      picked={upgrades.picks}
                      totalCapUsd={totalCapUsd}
                      cart={cart}
                      buy={buysHere ? null : { onBuy: () => onBuy(choices), saved: buySaved }}
                      onSave={() => onSave(choices)}
                      disabled={opening}
                    />
                  )
                }
              />
            )}
            <Sheet as="div" className="flex flex-col gap-3">
              {/*
          One toolbar row: taking the list away on the left, Colors and Cost in the middle, how the cards show on the
          right. On phones and in a narrow book the two filter buttons take a row of their own under it.
        */}
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-seam pb-3 sm:max-lg:grid sm:max-lg:grid-cols-[1fr_auto_1fr]">
                <h2 className={cn(FOCAL_TITLE, "mr-auto max-lg:hidden")}>Decklist</h2>
                <DeckExport entries={buildExportEntries(result)} commanders={result.commanderKey.commanders.map((c) => c.name)} />
                <FilterWheels
                  value={filters}
                  onChange={setFilters}
                  pips={pips}
                  className="order-last w-full sm:max-lg:order-none sm:max-lg:w-88 xl:order-none xl:w-60"
                />
                <div className="flex items-center gap-1 sm:justify-self-end">
                  <DeckViewToggle view={view} onChange={setView} className="self-center" />
                  <SortMenu sort={sort} onChange={setSort} />
                </div>
              </div>

              <FitChanges request={request} result={built} view={view} sort={sort} />

              {shownGroups.length === 0 && shownBasics.length === 0 && hasCardFilters(filters) && (
                <div className="flex flex-col items-start gap-2">
                  <p>No cards in this build match those filters.</p>
                  <Button type="button" variant="outline" onClick={() => setFilters(EMPTY_CARD_FILTERS)}>
                    Clear filters
                  </Button>
                </div>
              )}
              {shownGroups.map((group) => (
                <BuildSection
                  key={group.category}
                  id={`build-${group.category}`}
                  title={
                    <>
                      {cardCategoryLabel[group.category]}{" "}
                      <span className="font-mono text-base font-normal text-muted-foreground">{group.cards.length}</span>
                    </>
                  }
                >
                  <BuildCards
                    view={view}
                    sort={sort}
                    label={cardCategoryLabel[group.category]}
                    entries={group.cards.map(entryFor)}
                    store={cart.store}
                    onSelect={setDetail}
                  />
                </BuildSection>
              ))}
              {shownBasics.length > 0 && (
                <BuildSection
                  id="build-basics"
                  title={
                    <>
                      Basic Lands{" "}
                      <span className="font-mono text-base font-normal text-muted-foreground">
                        {shownBasics.reduce((n, b) => n + b.quantity, 0)}
                      </span>
                    </>
                  }
                >
                  <BuildCards
                    view={view}
                    sort={sort}
                    label="Basic Lands"
                    entries={shownBasics.map((b) => ({ card: b.card, quantity: b.quantity, owned: fromCollection }))}
                    alwaysCount
                    store={cart.store}
                  />
                </BuildSection>
              )}
            </Sheet>
          </>
        }
      />
      <Dialog open={!seenBefore && budgetShort && budgetSeen !== built} onOpenChange={(isOpen) => !isOpen && setBudgetSeen(built)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <TriangleAlert aria-hidden className="size-5 text-warning" />
              {BUDGET_SHORT_TITLE}
            </DialogTitle>
            <DialogDescription>{collectionSetAside ? BUDGET_SHORT_SET_ASIDE_HELP : BUDGET_SHORT_HELP}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            {!collectionSetAside && (
              <Button asChild size="lg" variant="outline">
                <Link href={collectionImportHref}>Upload collection</Link>
              </Button>
            )}
            <Button type="button" size="lg" className="lit" onClick={onChangeBudget}>
              Change budget
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={!seenBefore && collectionShort && shortSeen !== shortKey} onOpenChange={(isOpen) => !isOpen && setShortSeen(shortKey)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <TriangleAlert aria-hidden className="size-5 text-warning" />
              {COLLECTION_SHORT_TITLE}
            </DialogTitle>
            <DialogDescription>{COLLECTION_SHORT_HELP}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" size="lg" variant="outline" onClick={() => setShortSeen(shortKey)}>
              Keep this build
            </Button>
            <Button type="button" size="lg" className="lit" onClick={onChangeBudget}>
              Change budget
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {detailCard && (
        <CardZoomLayer
          card={detailCard.card}
          onClose={() => setDetail(null)}
          footer={detailPicked ? undefined : <ScoreExplainer score={detailCard.score} className="mt-0 bg-sleeve" />}
        />
      )}
    </section>
  );
}
