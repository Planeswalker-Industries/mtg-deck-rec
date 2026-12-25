"use client";

import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { motion, useReducedMotion } from "motion/react";
import Link from "next/link";
import type { Route } from "next";
import { ChevronDown, CircleCheck, CircleHelp, Info, LoaderCircle, TriangleAlert, X } from "lucide-react";
import type { Bracket, BracketLimits, BuildResult, CardId, CardSummary, StatChoice, StatChoices } from "@mtg/core/contract";
import { CEDH_BRACKET, gameChangerLimit, isTournament, limitOver, limitUseText, underBracket } from "@mtg/core/commander";
import { CURVE_LINE, cardsShort, deckDiff, shortOfTarget, sortCards, type CardSort, type StatLine } from "@mtg/core/journey";
import { PriceTag } from "@/components/cards/buy-price";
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
import { BuyStore } from "@/lib/cart-store";
import { useShownPrices } from "@/lib/shown-prices";
import { preparePowerOffer, type PowerOffer } from "./power-offer";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { TopDeckLink } from "@/components/cards/deck-sources";
import { TournamentSwitch } from "../start-settings";
import { Button } from "@/components/ui/button";
import { ErrorText } from "@/components/ui/error-text";
import { PageTour } from "@/components/tour/page-tour";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { BRACKETS, bracketLabel, cardCategoryLabel } from "@/lib/labels";
import { cn } from "cn";
import {
  PHONE_HIT_AREA,
  CENTS_PER_USD,
  PILL_OFF,
  PILL_ON,
  SEAL_BUTTON,
  SEAL_OUTLINE_BUTTON,
  TEXT_LINK,
  TIP_TEXT,
  BOOK_COUNT_TITLE,
  PAGE_TITLE,
  FOCAL_TITLE,
  SECTION_TITLE,
  FOCUS_RING,
  PLATE_COLUMNS,
} from "@/lib/constants";
import { asOfSuffix, formatUsd } from "@/lib/format";
import type { ShownPrice } from "@mtg/core/shop";
import { ShuffleDeck } from "../shuffle-deck";
import { ColorIdentity } from "../color-identity";
import { commandersIdentity } from "@/lib/cards";
import { ScoreExplainer } from "../score-explainer";
import {
  buildCart,
  buildCards,
  buildDecklist,
  buildEntries,
  buildExportEntries,
  type BuildRequest,
  type BuildState,
} from "./use-deck-build";
import { useBuildStats } from "./use-build-stats";
import { OptionalUpgrades } from "./optional-upgrades";
import { BookSpread } from "@/components/ui/book-spread";
import { Sheet } from "@/components/ui/sheet";
import { Tip } from "@/components/ui/tip";

/** What the open slots panel says, behind its (?). */
const OPEN_SLOTS_HELP = "Your collection ran out of auto-includes. Hit Next Steps and we'll fill the missing pieces together.";

/** What a budget build without a collection says when the budget couldn't fill the deck: the popup and the open slots' (?). */
const BUDGET_SHORT_TITLE = "Insufficient budget";
const BUDGET_SHORT_HELP =
  "A competitive deck cannot be assembled at this budget. Increase the budget or upload your collection to build from.";
/** The same, for a player whose collection the build left out ("Use my collection" off). */
const BUDGET_SHORT_SET_ASIDE_HELP =
  "A competitive deck cannot be assembled at this budget. Increase the budget or turn on Use my collection to build from it.";

/**
 * What a collection build says when the collection couldn't fill the deck (T144: slots left open): a popup once per
 * commander and budget (answering a gap rebuilds, and shouldn't ask again). The budget is what the player can change,
 * so it names the budget (owner, 2026-12-15). Basics standing in for nonbasic lands it lacks are a gap of their own
 * (Nonbasic lands), asked about in the list.
 */
const COLLECTION_SHORT_TITLE = "Insufficient Budget";
const COLLECTION_SHORT_HELP = "Your current collection doesn't support this commander well. Increase your budget and try again.";

/** What the overlay says while Next Steps or Save for Later opens the deck. */
export const OPENING_COPY: Record<"upgrade" | "save", { label: string }> = {
  upgrade: { label: "Opening your deck" },
  save: { label: "Opening the Deckbuilder" },
};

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

/** The tip on a collection build's count when nothing is left to buy. */
const OWNS_EVERY_CARD = "You own every card.";

/** The built page's cart before there is a build: nothing to buy. */
const NO_CART = { entries: [], missing: null };
/** The built page has no round: its cart is the whole build. */
const NO_ROUND: readonly CardId[] = [];

const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

/**
 * What the build managed, in a few words: how many slots the collection filled, or the budget when it fell short (the
 * open ones get their own panel).
 */
/** A card bought to fill a line, as its note says it: "$1.10", or "no price". */
const notOwnedPrice = (price: ShownPrice | null): string => (price ? formatUsd(price.usd) : "no price");

function summary(result: BuildResult, fromCollection: boolean, budgetShort: boolean): string {
  const { slots, filled } = result.feasibility;
  if (budgetShort) return `${filled} of ${slots} cards`;
  if (!fromCollection) return `All ${slots} cards picked from every card in print.`;
  return count(filled, "match", "matches");
}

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
    blames.push({ blame: "Insufficient Collection", lines });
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

/**
 * The Build's Sub Bracket alert (owner, 2026-12-14): the bracket asked and why the build fell short, and Fix Now, which
 * opens the verified power offer. With no offer to make, Dismiss. TopDeck.gg's credit sits under it. It arrives like a
 * notification pill: the icon fades in, then the box widens sideways and uncovers the text. Once the player approves the
 * offer it turns to a green check, then leaves the same way backwards: it narrows to the check and fades out.
 */
function BracketWarning({
  state,
  analysisIds,
  limits,
  onInclude,
  onGone,
  disabled,
}: {
  state: Extract<BuildState, { status: "ready" }>;
  analysisIds: CardId[] | undefined;
  /** The bracket limits the built deck's analysis read: null until it is in. */
  limits: BracketLimits | null;
  onInclude: (offer: PowerOffer) => void;
  /** Where focus goes once the alert closes (dismissed, or approved and gone): the alert can't keep it. */
  onGone: () => void;
  disabled: boolean;
}) {
  const { result, context, upgrade } = state;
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
  useEffect(() => {
    if (upgrade || tournament || !analysisIds) return;
    let active = true;
    void preparePowerOffer(result, context, analysisIds).then((offer) => {
      if (active) setPrepared({ before: result, offer });
    });
    return () => {
      active = false;
    };
  }, [result, context, analysisIds, upgrade, tournament]);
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
    { collection: state.fromCollection, includeGameChangers: context.includeGameChangers },
    limits,
  );
  // The alert has room for one line: the first cause.
  const reason = blames[0]?.blame ?? "Couldn’t reach the target";
  // No fix reaches the bracket within the budget: the alert asks for a larger one (owner, 2026-12-15), unless the
  // Game Changers switch is what holds the build back.
  const shortfall = result.shortfall;
  const askBudget = !offer && !finding && !tournament && shortfall?.budgeted === true && !shortfall.excludesGameChangers;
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
                // Second to the page's seal beside it: Next Steps, or Buy.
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
  // At the prices its cards show, those of the store the page's Buy opens on.
  const priceOf = useShownPrices(offer.cards);
  const quoted = offer.cards.map(priceOf);
  const costUsd = offer.toBuy.reduce((sum, card) => sum + Math.round((priceOf(card)?.usd ?? 0) * CENTS_PER_USD), 0) / CENTS_PER_USD;
  const quotedAt =
    quoted
      .flatMap((price) => (price ? [price.asOf] : []))
      .sort()
      .at(-1) ?? null;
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
              Add {count(offer.cards.length, "card")} · <span className="font-mono">{formatUsd(costUsd)}</span>
              <span className="text-xs font-normal text-muted-foreground">{asOfSuffix(quotedAt)}</span>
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

/** The build's estimated bracket against the one asked for: a status, so its colour comes with an icon and a word. */
/**
 * Where the build stands against the bracket asked. Over it, the limits it breaks ("Permanent Fast Mana 4 of 3"): the
 * build never breaks one itself, so they are the kept cards' or the commanders'.
 */
function BracketEstimate({ asked, estimated, broken }: { asked: Bracket; estimated: Bracket; broken: readonly string[] }) {
  const fits = estimated <= asked;
  const Icon = fits ? CircleCheck : TriangleAlert;
  return (
    <p className="flex flex-wrap items-center gap-x-2">
      <Icon aria-hidden className={cn("size-5 shrink-0", fits ? "text-success" : "text-destructive")} />
      {fits ? `Bracket ${asked}` : `Over bracket ${asked}`}
      <span className="text-xs text-muted-foreground">Estimated</span>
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
  onSelect,
}: {
  view: DeckView;
  sort: CardSort;
  label: string;
  /** `note`: a line under a card's image, e.g. that it isn't owned and what it costs. */
  entries: readonly { card: CardSummary; quantity: number; note?: string }[];
  mark?: "cut" | "add";
  alwaysCount?: boolean;
  /** Opens a card's zoom with its score. */
  onSelect?: (cardId: CardId) => void;
}) {
  const entries = sortCards(unsorted, sort, (e) => e.card);
  if (view === "plates") {
    return (
      <PlateScope>
        <ul aria-label={label} className={cn(PLATE_COLUMNS, "lg:grid-cols-2 2xl:grid-cols-3")}>
          {entries.map(({ card, quantity, note }) => (
            <CardPlate
              key={card.id}
              card={card}
              quantity={quantity}
              mark={mark}
              onSelect={onSelect ? () => onSelect(card.id) : undefined}
              // The note goes at the end of the row, as the shopping list puts its prices; the mana cost makes room for it.
              // Every other card shows its price there (T102), a copy's price for a stack of basics.
              {...(note !== undefined
                ? {
                    showCost: false,
                    trailing: <span className="px-1 font-mono text-xs whitespace-nowrap text-muted-foreground">{note}</span>,
                  }
                : {
                    trailing: (
                      <PriceTag
                        price={card.price}
                        cardId={card.id}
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

/** The list's cards and the build's, side by side as what went out and what came in. */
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
    <BuildCards view={view} sort={sort} label={label} entries={entries} mark={mark} />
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
 * what it couldn't fill. From here the player continues card by card (Upgrade), saves it for later (the Deckbuilder
 * with the name form open), or copies or downloads it. Buying cards for the open slots is shelved: a placeholder
 * says so. A pasted list fitted to the collection also shows what went out of the list and what came in.
 *
 * A collection build asks about each Deck stats line the collection couldn't fill before the deck opens (T087): ignore
 * it, or allow buying for it, which builds the deck again with unowned cards for that line. Next Steps waits for every
 * answer, and the answers go into the deck tool with the deck.
 *
 * A budget build without a collection that couldn't fill every slot says so in a popup, once per build: change the
 * budget or upload a collection. Closing it leaves the build as it is.
 *
 * The build's cart (T102) leads the actions: what it costs to buy every card the collection doesn't supply (the whole
 * deck without one), with Buy on TCGplayer as the page's seal beside Next Steps. A build the collection fully supplies
 * says so and offers no Buy.
 */
export function BuildView({
  state,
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
  state: Exclude<BuildState, { status: "idle" }>;
  /** TopDeck.gg's decks count in the play rates. */
  topdeck: boolean;
  collectionImportHref: Route;
  /** The player has a collection and built with "Use my collection" off: nothing to import. */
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
  /** Takes the built decklist into the deck tool's Upgrade round, or into the Deckbuilder to save it, with the answers. */
  onUpgrade: (decklist: string, choices: StatChoices) => Promise<void>;
  onSave: (decklist: string, choices: StatChoices) => Promise<void>;
  onPickAnother: () => void;
  /** Back to the build start, the commander kept, to set another budget. */
  onChangeBudget: () => void;
}) {
  const [view, setView] = useDeckView("build");
  const [sort, setSort] = useCardSort("build");
  const [filters, setFilters] = useState<CardFilterValue>(EMPTY_CARD_FILTERS);
  const [detail, setDetail] = useState<CardId | null>(null);
  const [opening, setOpening] = useState<"upgrade" | "save" | null>(null);
  /** Next Steps: where focus goes when the Sub Bracket alert closes. */
  const nextSteps = useRef<HTMLButtonElement>(null);
  /** Set at once, so a second tap before the re-render can't open the deck twice. */
  const openingNow = useRef(false);
  // The built deck graded by Deck stats, the report Add reads after Next Steps; shown once the analysis is in.
  const ready = state.status === "ready" ? state : null;
  const builtList = useMemo(() => (ready ? buildDecklist(ready.result) : null), [ready]);
  const { stats, liftIds, bracketLimits, analysis } = useBuildStats(
    ready?.result ?? null,
    builtList,
    state.request.bracket,
    state.request.competitive,
  );
  const cartInput = useMemo(
    () => (ready ? buildCart(ready.result, ready.fromCollection ? ownedCopies : null) : NO_CART),
    [ready, ownedCopies],
  );
  const cart = useShoppingCart({ ...cartInput, roundIds: NO_ROUND, scopeToggle: false });
  // Every price on the page is the store's that Buy opens on; with nothing to buy, the visitor's own pick decides.
  const buyStore = cart.buyLines.length > 0 ? cart.store : null;
  // The built cards' prices, for the "Not owned · $1.10" notes.
  const builtForPrices = useMemo(() => (ready ? ready.result.groups.flatMap((g) => g.cards.map((c) => c.card)) : []), [ready]);
  const shownPriceOf = useShownPrices(builtForPrices, buyStore);
  // The budget left slots open with nothing but the player's money to fill them from.
  const budgetShort = ready !== null && !ready.fromCollection && ready.request.budget !== undefined && ready.result.feasibility.open > 0;
  /** The build result whose shortfall popup was closed: a new build asks again. */
  const [budgetSeen, setBudgetSeen] = useState<BuildResult | null>(null);
  // The collection ran out of cards for the deck: slots left open.
  const collectionShort = ready !== null && ready.fromCollection && ready.result.feasibility.open > 0;
  /** The commanders and budget whose "Insufficient Budget" popup was closed. */
  const shortKey = `${state.request.commanders.map((c) => c.id).join(",")}|${state.request.budget?.cardCapUsd ?? ""}|${state.request.budget?.spendUsd ?? ""}`;
  const [shortSeen, setShortSeen] = useState<string | null>(null);
  // A line the collection had nothing more for is a fact about the collection, not an adjustment to make. The lines
  // the player answered stay listed after a rebuild fills them, so the answer can still be changed.
  const choices: StatChoices = state.request.choices ?? {};
  // With a budget the build filled the gaps within it (or, at $0, left them), so nothing is asked.
  const gapKeys = state.request.budget ? [] : [...new Set([...(ready?.result.feasibility.collectionGaps ?? []), ...Object.keys(choices)])];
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
  async function openDeck(kind: "upgrade" | "save", run: (decklist: string, choices: StatChoices) => Promise<void>, decklist: string) {
    if (openingNow.current) return;
    openingNow.current = true;
    setOpening(kind);
    try {
      await run(decklist, choices);
    } finally {
      openingNow.current = false;
      setOpening(null);
    }
  }
  const { request } = state;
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
            disabled={state.status === "loading"}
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
        </div>
      </div>
    </CommanderPlate>
  );

  if (state.status === "loading") {
    return (
      <section aria-label="Building your deck">
        {/* The right page lies blank while the cards are looked for. */}
        <BookSpread left={header} right={<div className="max-lg:hidden lg:min-h-[36rem]" />} />
        <ShuffleDeck label="Building your deck" />
      </section>
    );
  }
  if (state.status === "error") {
    return (
      <section aria-label="Building your deck">
        <BookSpread
          left={header}
          right={
            <Sheet as="div" role="alert" className="flex flex-col items-start gap-3 lg:min-h-[36rem]">
              <p>{state.message}</p>
              <Button type="button" variant="outline" onClick={() => onBracket(request.bracket)}>
                Try again
              </Button>
            </Sheet>
          }
        />
      </section>
    );
  }

  const { result, fromCollection } = state;
  const under = underBracket(result.estimatedBracket, request.bracket, result.bracketSignals, request.competitive);
  const ownsEvery = fromCollection && cart.list?.count === 0;
  const decklist = builtList ?? buildDecklist(result);
  const { open } = result.feasibility;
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
  const fit = fitDiff(request, result);
  const buying = cart.buyLines.length > 0 && (cart.list?.count ?? 0) > 0;
  const offersImport = !fromCollection && !collectionSetAside;
  // A card bought for a line the player opened says so, with its price; the date is on the cart's line.
  const noteFor = (c: (typeof result.groups)[number]["cards"][number]): { note: string } | Record<string, never> =>
    c.origin === "fill" ? { note: `Not owned · ${notOwnedPrice(shownPriceOf(c.card))}` } : {};

  return (
    <BuyStore value={buyStore}>
      <section aria-label="Your built deck">
        {opening !== null && <ShuffleDeck {...OPENING_COPY[opening]} loader />}
        <BookSpread
          left={
            <>
              {header}
              <Sheet as="div" className="flex flex-col gap-4">
                <div className="flex min-w-0 flex-col gap-4">
                  {/* The warning, then the count; the count first in the book, under the commander. */}
                  <div className="flex flex-col gap-4 lg:flex-col-reverse">
                    {/* Under the bracket, or just approved: the alert then turns green and leaves by itself. */}
                    {(under || state.upgrade) && (
                      <BracketWarning
                        state={state}
                        analysisIds={liftIds}
                        limits={bracketLimits}
                        onInclude={onInclude}
                        onGone={() => nextSteps.current?.focus()}
                        disabled={opening !== null}
                      />
                    )}
                    <div className="flex min-w-0 flex-col gap-2">
                      {request.list && fit && <p>{fitSummary(copies(request.list.entries), copies(fit.removed), copies(fit.added))}</p>}
                      <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
                        <p
                          className={cn(
                            "flex items-center gap-2",
                            request.list && "text-sm text-muted-foreground",
                            // What Buy pays for leads its line, above all a deck it would leave unfinished.
                            buying && !request.list && "font-semibold",
                            budgetShort && "text-lg",
                            // The count is the page's headline; the sentence for a deck from every card isn't.
                            (fromCollection || budgetShort) && !request.list && BOOK_COUNT_TITLE,
                          )}
                        >
                          {fromCollection && !collectionShort && <CircleCheck aria-hidden className="size-5 shrink-0 text-success" />}
                          {(budgetShort || collectionShort) && <TriangleAlert aria-hidden className="size-5 shrink-0 text-warning" />}
                          {ownsEvery ? (
                            // "You own every card" sits behind the count rather than on its own line (owner, 2026-12-14).
                            <Tip
                              content={OWNS_EVERY_CARD}
                              aria-label={`${summary(result, fromCollection, budgetShort)}. ${OWNS_EVERY_CARD}`}
                              className={cn(TIP_TEXT, "rounded-sm")}
                            >
                              {summary(result, fromCollection, budgetShort)}
                            </Tip>
                          ) : (
                            summary(result, fromCollection, budgetShort)
                          )}
                        </p>
                        {!under && (
                          <BracketEstimate
                            asked={request.bracket}
                            estimated={result.estimatedBracket}
                            broken={(stats?.bracket.limits ?? []).filter(limitOver).map(limitUseText)}
                          />
                        )}
                        {/* The alert's power reading and tournament play's cards come from TopDeck.gg's tournament decks: its credit. */}
                        {(under || isTournament(request.bracket, request.competitive)) && <TopDeckLink />}
                      </div>
                    </div>
                  </div>
                  {shortRoles.length > 0 && <RoleShortfalls lines={shortRoles} />}
                  {collectionGaps.length > 0 && <CollectionGaps gaps={collectionGaps} onChoice={onChoice} disabled={opening !== null} />}
                  {onRetryOwnedCopies && ownedCopies === undefined ? (
                    <div className="flex flex-wrap items-center gap-3">
                      <ErrorText>Couldn&apos;t check your collection.</ErrorText>
                      <Button type="button" variant="outline" onClick={onRetryOwnedCopies}>
                        Try again
                      </Button>
                    </div>
                  ) : (
                    <CartTotal
                      cart={cart}
                      className="text-base font-semibold [&_.font-mono]:text-lg [&_.font-mono]:font-normal [&_.text-xs]:font-normal"
                    />
                  )}
                  {unanswered && (
                    <p role="status" className="text-sm text-muted-foreground">
                      Choose Ignore or Allow buying for each to go on.
                    </p>
                  )}
                </div>
                <div className="min-w-0">
                  {/*
          Buy is the page's seal when there is anything to buy, full width on phones; Next Steps is its partner then, and
          the seal itself when the collection supplies every card. Save for Later is the partner of both.
        */}
                  <PageTour id="build-result" />
                  <div
                    data-tour={buying ? "build-result.actions" : "build-result.actions-owned"}
                    className="flex flex-col gap-3 sm:max-lg:flex-row sm:max-lg:flex-wrap sm:max-lg:items-start"
                  >
                    <BuyButtons
                      placement="builtPage"
                      lines={cart.buyLines}
                      onBuy={() => onBuy(choices)}
                      saved={buySaved}
                      seal
                      className="max-sm:items-stretch lg:items-stretch lg:[&>div>*]:flex-1 max-sm:[&_a]:flex-1 lg:[&_a]:flex-1"
                    />
                    <div className="grid grid-cols-2 gap-2 sm:max-lg:w-md sm:max-lg:grid-cols-[3fr_2fr] lg:grid-cols-1 lg:gap-3">
                      <button
                        ref={nextSteps}
                        type="button"
                        className={cn(buying ? SEAL_OUTLINE_BUTTON : SEAL_BUTTON, "disabled:pointer-events-none disabled:opacity-50")}
                        disabled={opening !== null || unanswered}
                        aria-busy={opening === "upgrade"}
                        onClick={() => void openDeck("upgrade", onUpgrade, decklist)}
                      >
                        Next Steps
                      </button>
                      <button
                        type="button"
                        className={cn(SEAL_OUTLINE_BUTTON, "px-2 disabled:pointer-events-none disabled:opacity-50")}
                        disabled={opening !== null}
                        aria-busy={opening === "save"}
                        onClick={() => void openDeck("save", onSave, decklist)}
                      >
                        Save for Later
                      </button>
                    </div>
                  </div>
                </div>
                {offersImport && (
                  <Link href={collectionImportHref} className={cn(TEXT_LINK, PHONE_HIT_AREA, "self-start text-sm font-semibold")}>
                    Import your collection
                  </Link>
                )}
              </Sheet>
            </>
          }
          right={
            <>
              {/* Only under a deck that is complete from the player's own cards: an offer, after the summary says it's ready. */}
              {ownsEvery && open === 0 && cart.removed.length === 0 && (
                <OptionalUpgrades
                  // Another deck (Fix Now's cards, a changed answer) starts closed, with nothing read.
                  key={decklist}
                  context={state.context}
                  result={result}
                  topdeck={topdeck}
                  analysis={analysis}
                  stats={stats}
                  onBuy={() => onBuy(choices)}
                  saved={buySaved}
                />
              )}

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
              <Sheet as="div" className="flex flex-col gap-3">
                {/*
          One toolbar row: taking the list away on the left, Colors and Cost in the middle, how the cards show on the
          right. On phones and in a narrow book the two filter buttons take a row of their own under it.
        */}
                <div className="flex flex-wrap items-center justify-between gap-2 sm:max-lg:grid sm:max-lg:grid-cols-[1fr_auto_1fr]">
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

                <FitChanges request={request} result={result} view={view} sort={sort} />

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
                      entries={group.cards.map((c) => ({ card: c.card, quantity: 1, ...noteFor(c) }))}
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
                      entries={shownBasics.map((b) => ({ card: b.card, quantity: b.quantity }))}
                      alwaysCount
                    />
                  </BuildSection>
                )}
              </Sheet>
            </>
          }
        />
        <Dialog open={budgetShort && budgetSeen !== result} onOpenChange={(isOpen) => !isOpen && setBudgetSeen(result)}>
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
        <Dialog open={collectionShort && shortSeen !== shortKey} onOpenChange={(isOpen) => !isOpen && setShortSeen(shortKey)}>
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
            footer={<ScoreExplainer score={detailCard.score} className="mt-0 bg-sleeve" />}
          />
        )}
      </section>
    </BuyStore>
  );
}
