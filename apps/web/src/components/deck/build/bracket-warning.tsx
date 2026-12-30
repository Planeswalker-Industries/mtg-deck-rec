"use client";

import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { motion, useReducedMotion } from "motion/react";
import { ChevronDown, CircleCheck, LoaderCircle, TriangleAlert, X } from "lucide-react";
import type { Bracket, BracketLimits, BuildResult, CardId, CardSummary } from "@mtg/core/contract";
import { gameChangerLimit, isTournament } from "@mtg/core/commander";
import { buildCards, type ReadyBuild } from "@mtg/core/journey";
import { PriceTag } from "@/components/cards/buy-price";
import { CardPlate } from "@/components/cards/card-plate";
import { usePricedCards, useRequestStore } from "@/lib/shown-prices";
import { preparePowerOffer, type PowerOffer } from "./power-offer";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "cn";
import { asOfSuffix, formatUsd } from "@/lib/format";
import { withStore } from "@mtg/core/shop";
import { count } from "./build-cards";

/** What a build says when the budget couldn't fill the deck, and when no fix reaches the bracket within it. */
export const BUDGET_SHORT_TITLE = "Insufficient budget";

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
export function BracketWarning({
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
    // `pricedKey` stands for `priceOf`, which is a new function whenever one of the deck's prices arrives.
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
