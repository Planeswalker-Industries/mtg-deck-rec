"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import type { Route } from "next";
import { ArrowLeftRight, ChevronDown, Library, RotateCcw } from "lucide-react";
import { COMMANDER_DECK_SIZE } from "@mtg/core/commander";
import type { CardId, ComboSuggestion } from "@mtg/core/contract";
import { compareCards } from "@mtg/core/journey";
import { cn } from "cn";
import { DecisionButtons } from "@/components/cards/card-panel";
import { DealtCard } from "@/components/cards/dealt-card";
import { ZoomableCard } from "@/components/cards/card-zoom";
import { MOVE_PAIR_GRID, MoveCard, SwapMark } from "@/components/cards/move-card";
import { useBrowseSwipe } from "@/components/cards/use-browse-swipe";
import { Button, buttonVariants } from "@/components/ui/button";
import { PHONE_HIT_AREA, TEXT_LINK, SUBSECTION_TITLE } from "@/lib/constants";
import { PriceTag } from "@/components/cards/buy-price";
import { displayName } from "@/lib/cards";
import { formatAsOf } from "@/lib/format";
import { CardBack } from "../card-back";
import { StatChips, compareCardOf } from "../deck-stats/stat-chips";
import { useStatPreview } from "../deck-stats/stat-preview";
import { PanelError } from "../panel-state";
import { ShuffleDeck } from "../shuffle-deck";
import { SWIPE_COOLDOWN_MS } from "../swipe-rater";
import { NextBar, PhaseIntro, StepStatus } from "./journey-stepper";
import { StepDone } from "./step-done";
import type { DeckJourney } from "./use-deck-journey";
import type { Fix } from "./use-fix";

/** Commander Spellbook's home page, which the credit line links to. */
const SPELLBOOK_HOME = "https://commanderspellbook.com/";
/** What the step's own Next says: Combos always hands over to Fix. */
const NEXT_LABEL = "Next: fix";
/** Tailwind's sm breakpoint: from here up both sections start open; on phones the second waits, so Next stays near. */
const WIDE_QUERY = "(min-width: 40rem)";
const GRID_SIZES = "(min-width: 1024px) 160px, (min-width: 640px) 25vw, 33vw";
/** MoveCard's own sizes, for the card back that holds the card going out's place while the pool loads. */
const MOVE_CARD_SIZES = "(max-width: 640px) 40vw, 208px";
/** At 100 a combo's card goes in only for a card out; when no card may come out (all protected), the step says so. */
const NO_OUT = "No card can come out.";

/** "via Sanguine Bond + Swords to Plowshares": the pieces already in the deck, then the ones Spellbook describes. */
const viaLine = (combo: ComboSuggestion, names: (id: CardId) => string) =>
  `via ${[...combo.pieceIds.map(names), ...combo.alsoNeeded].join(" + ")}`;

/** One combo: the card that finishes it, what it does, its pieces (linked to its Spellbook page), and Add Combo. */
function ComboEntry({
  combo,
  names,
  priced,
  canAdd,
  onAdd,
}: {
  combo: ComboSuggestion;
  names: (id: CardId) => string;
  /** Combo Upgrades show what the card costs; ready combos are owned, so they don't. */
  priced: boolean;
  /** False at 100 when no card may come out for it: the button is disabled, and the step's line says why. */
  canAdd: boolean;
  onAdd: () => void;
}) {
  const result = combo.results[0] ?? "Combo";
  return (
    <li className="flex min-w-0 flex-col gap-1.5">
      <ZoomableCard card={combo.card}>
        <DealtCard card={combo.card} variant="normal" alt={combo.card.name} sizes={GRID_SIZES} />
      </ZoomableCard>
      <span className="text-sm leading-tight font-semibold">{result}</span>
      <a href={combo.url} target="_blank" rel="noreferrer" className={cn(TEXT_LINK, PHONE_HIT_AREA, "w-fit text-xs leading-snug")}>
        {viaLine(combo, names)}
      </a>
      {priced && <PriceTag price={combo.card.price} cardId={combo.card.id} className="w-fit text-xs" />}
      <Button
        type="button"
        size="sm"
        className="mt-auto w-full"
        disabled={!canAdd}
        title={canAdd ? undefined : NO_OUT}
        onClick={onAdd}
        aria-label={`Add ${combo.card.name}, completes ${result}`}
      >
        Add Combo
      </Button>
    </li>
  );
}

/** A collapsible section of combos: its heading and count are the summary, a rotating chevron says which way it goes. */
function ComboSection({
  title,
  count,
  asOf,
  open,
  onToggle,
  children,
}: {
  title: string;
  count?: number;
  /** The prices' as-of date, shown after the count. */
  asOf?: string | null;
  open: boolean;
  onToggle: (open: boolean) => void;
  children: ReactNode;
}) {
  return (
    <details open={open} onToggle={(e) => onToggle(e.currentTarget.open)} className="group rounded-panel border border-seam">
      <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 px-4 py-3 text-primary [&::-webkit-details-marker]:hidden">
        <h3 className={`${SUBSECTION_TITLE} text-foreground`}>
          {title} {count !== undefined && <span className="font-mono text-base font-normal text-muted-foreground">{count}</span>}
          {asOf && <span className="text-sm font-normal text-muted-foreground"> · prices {formatAsOf(asOf)}</span>}
        </h3>
        <ChevronDown aria-hidden className="size-5 transition-transform group-open:rotate-180" />
      </summary>
      <div className="px-4 pb-4">{children}</div>
    </details>
  );
}

function ComboGrid({ children }: { children: ReactNode }) {
  return (
    <div className="@container">
      <ul className="grid grid-cols-3 gap-x-2 gap-y-6 @md:grid-cols-4 @xl:grid-cols-5 @3xl:grid-cols-6">{children}</ul>
    </div>
  );
}

/** The card going out's place while Fix's pool loads: OUT over a card back, level with the card going in. */
function OutWaiting() {
  return (
    <div role="status" aria-label="Finding a card to take out" className="flex min-w-0 flex-col items-center gap-1.5">
      <div className="flex min-h-11 items-center">
        <span className="text-sm font-semibold tracking-wide text-cut uppercase">Out</span>
      </div>
      <div className="w-full max-w-28 sm:max-w-52">
        <CardBack sizes={MOVE_CARD_SIZES} eager />
      </div>
    </div>
  );
}

/**
 * Add Combo at 100: the combo's card in (fixed) for a card out, as Fix pairs them. The card going out is the weakest
 * that keeps every Deck stats line in range; ‹ ›, a swipe or the arrow keys browse the others. When every card would put
 * a line out of range, the ones moving the fewest come first, and the line says which. Swap makes the trade (one Undo
 * takes it back); ✕ goes back to the list and records nothing. Only this waits on Fix's pool, never the list.
 */
function ComboPair({
  combo,
  fix,
  hasCollection,
  size,
  onSwap,
  onClose,
}: {
  combo: ComboSuggestion;
  fix: Fix;
  hasCollection: boolean;
  /** The deck's size, for the step's count. */
  size: number;
  onSwap: (out: ComboSuggestion["card"]) => void;
  onClose: () => void;
}) {
  // Found once per pair (about 10 ms), and again only when the pool or the deck changes; null while the pool loads.
  const { outsFor } = fix;
  const outs = useMemo(() => outsFor(combo), [outsFor, combo]);
  const [at, setAt] = useState(0);
  const option = outs?.[Math.min(at, outs.length - 1)] ?? null;
  const out = option?.out ?? null;
  const canNext = outs !== null && at + 1 < outs.length;
  const canPrevious = at > 0;
  const next = () => canNext && setAt(at + 1);
  const previous = () => canPrevious && setAt(at - 1);
  const swipe = useBrowseSwipe({ onNext: next, onPrevious: previous, canNext, canPrevious });
  useStatPreview(combo.card, out);
  const lastAt = useRef(0);
  const top = useRef<HTMLElement>(null);

  // Opened from a card far down the list, the pair starts above the screen: it comes into view, its buttons with it.
  useEffect(() => {
    if ((top.current?.getBoundingClientRect().top ?? 0) < 0) top.current?.scrollIntoView({ block: "start", behavior: "smooth" });
  }, []);

  // Arrow keys browse the cards to take out (as ‹ ›), unless the player is typing somewhere.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      const el = e.target as HTMLElement | null;
      if (el && (el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName))) return;
      if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
      e.preventDefault();
      if (e.key === "ArrowRight") next();
      else previous();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // A double tap would otherwise answer twice; the second tap lands on the list the swap went back to.
  const swap = () => {
    if (!out || Date.now() - lastAt.current < SWIPE_COOLDOWN_MS) return;
    lastAt.current = Date.now();
    onSwap(out);
  };

  const inName = displayName(combo.card);
  const result = combo.results[0] ?? "Combo";
  const notOwned = hasCollection && combo.owned === null;
  const browsable = outs !== null && outs.length > 1;
  const pushed = option?.lines[0];
  const loading = outs === null && fix.status !== "error";

  return (
    // scroll-mt clears the sticky deck bar and the stepper when the pair scrolls into view.
    <section ref={top} aria-label="Combo: one card out, one card in" className="mx-auto flex w-full max-w-2xl scroll-mt-44 flex-col gap-3">
      <StepStatus reason={result} count={`${size} / ${COMMANDER_DECK_SIZE}`} />
      {fix.status === "error" ? (
        <>
          <PanelError message={fix.message ?? "Couldn't find a card to take out."} />
          <Button type="button" variant="outline" className="w-fit gap-2 self-center" onClick={fix.retry}>
            <RotateCcw aria-hidden className="size-4" />
            Try again
          </Button>
        </>
      ) : (
        <>
          <div aria-live="polite" className={MOVE_PAIR_GRID}>
            {out ? (
              <MoveCard
                card={out}
                side="out"
                {...(browsable && { browse: { canPrevious, canNext, onPrevious: previous, onNext: next } })}
                swipe={swipe.bind}
              />
            ) : loading ? (
              <OutWaiting />
            ) : (
              <div className="flex min-h-11 items-start justify-center pt-3 text-center text-sm text-muted-foreground">{NO_OUT}</div>
            )}
            <SwapMark />
            <MoveCard
              card={combo.card}
              side="in"
              owned={hasCollection && combo.owned !== null}
              note={
                <>
                  {/* What the card completes, as the list said: the pair's reason. */}
                  <span className="font-semibold text-foreground">{result}</span>
                  {notOwned && (
                    <span className="font-mono">
                      Not owned · <PriceTag price={combo.card.price} cardId={combo.card.id} lower />
                    </span>
                  )}
                </>
              }
            />
          </div>
          {out && (
            <StatChips
              add={combo.card}
              remove={out}
              marks={compareCards(compareCardOf(out), compareCardOf(combo.card))}
              all
              ruled
              className="justify-center"
            />
          )}
          {pushed !== undefined && (
            <p className="text-center text-sm font-semibold text-warning">Puts {fix.lineLabel(pushed).label} out of range.</p>
          )}
        </>
      )}
      <DecisionButtons
        tone="primary"
        pass={{ word: "", label: "Back to Combos", onClick: onClose }}
        accept={{
          word: "Swap",
          label: out ? `Swap ${displayName(out)} for ${inName}` : `Swap a card for ${inName}`,
          icon: ArrowLeftRight,
          onClick: swap,
          disabled: !out,
        }}
      />
    </section>
  );
}

/**
 * The Combos step, after Add or Cut and before Fix: combos the deck is one card short of, asked for as the step opens
 * for the deck as it stands. Collection Ready Combos are the ones whose missing card the player owns; Combo Upgrades
 * need a card bought. Without a collection, the first section is the way to upload one. A deck with no combos moves on
 * to Fix by itself (`StepDone`).
 */
export function CombosPhase({ journey, fix, uploadHref }: { journey: DeckJourney; fix: Fix; uploadHref: Route }) {
  const { state: listState, list: combos, accept, hasCollection, retry } = journey.combos;
  /** The combo whose pair is open (at 100), by id: it closes by itself once its card is in the deck. */
  const [pairId, setPairId] = useState<string | null>(null);
  const toNext = journey.nextStep;
  const [readyOpen, setReadyOpen] = useState(true);
  // Combos only ever render in the browser (after a deck is read), so the window is there to ask.
  const [upgradesOpen, setUpgradesOpen] = useState(() => window.matchMedia(WIDE_QUERY).matches);
  const names = (id: CardId) => journey.cards.get(id)?.name ?? "Unknown card";
  const room = journey.openSlots;
  const size = COMMANDER_DECK_SIZE - journey.openSlots;
  const ready = hasCollection ? combos.filter((c) => c.owned !== null) : [];
  const upgrades = hasCollection ? combos.filter((c) => c.owned === null) : combos;
  const asOf = upgrades.find((c) => c.card.price)?.card.price?.asOf;
  // Under 100 Add Combo adds the card; at 100 it opens the pair. Until Fix's pool is in, every combo may open its pair.
  const canAdd = (combo: ComboSuggestion) => room > 0 || fix.canTakeOutFor(combo) !== false;
  const blocked = combos.some((combo) => !canAdd(combo));
  const pair = room === 0 ? (combos.find((c) => c.id === pairId) ?? null) : null;
  const entries = (list: readonly ComboSuggestion[], priced: boolean) => (
    <ComboGrid>
      {list.map((combo) => (
        <ComboEntry
          key={combo.id}
          combo={combo}
          names={names}
          priced={priced}
          canAdd={canAdd(combo)}
          onAdd={() => (room > 0 ? accept(combo.card) : setPairId(combo.id))}
        />
      ))}
    </ComboGrid>
  );

  const intro = <PhaseIntro title="Combos">Cards that finish a combo your deck is one card short of.</PhaseIntro>;
  const head = (
    <>
      {intro}
      <StepStatus count={`${size} / ${COMMANDER_DECK_SIZE}`} />
    </>
  );

  if (listState.status === "idle" || listState.status === "loading") {
    return (
      <div className="flex flex-col gap-3">
        {head}
        <ShuffleDeck label="Finding Combos" />
      </div>
    );
  }
  // A failed list never holds the round: Try again asks once more, and Next still goes on to Fix.
  if (listState.status === "error") {
    return (
      <div className="flex flex-col gap-3">
        {head}
        <PanelError message={listState.message} />
        <Button type="button" variant="outline" className="w-fit gap-2" onClick={retry}>
          <RotateCcw aria-hidden className="size-4" />
          Try again
        </Button>
        <NextBar label={NEXT_LABEL} onNext={toNext} />
      </div>
    );
  }
  if (combos.length === 0) {
    return (
      <div className="flex flex-col gap-3">
        {head}
        <StepDone journey={journey} message="No Combos for this deck." onNext={toNext} />
      </div>
    );
  }

  const credit = (
    <p className="text-xs text-muted-foreground">
      via{" "}
      <a href={SPELLBOOK_HOME} target="_blank" rel="noreferrer" className={TEXT_LINK}>
        Commander Spellbook
      </a>
    </p>
  );

  if (pair) {
    return (
      <div className="flex flex-col gap-3">
        {intro}
        {credit}
        <ComboPair
          key={pair.id}
          combo={pair}
          fix={fix}
          hasCollection={hasCollection}
          size={size}
          onSwap={(out) => {
            accept(pair.card, out);
            setPairId(null);
          }}
          onClose={() => setPairId(null)}
        />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      {head}
      {credit}
      {blocked && <p className="text-sm">{NO_OUT}</p>}

      {hasCollection ? (
        <ComboSection title="Collection Ready Combos" count={ready.length} open={readyOpen} onToggle={setReadyOpen}>
          {ready.length > 0 ? (
            entries(ready, false)
          ) : (
            <p className="text-sm text-muted-foreground">None of your cards finish a combo for this deck yet.</p>
          )}
        </ComboSection>
      ) : (
        <div className="flex flex-col items-start gap-3 rounded-panel border border-dashed border-seam p-4">
          <p className="text-sm">Upload a collection to see the combos you can make from cards you own.</p>
          <Link href={uploadHref} className={buttonVariants({ variant: "outline", className: "gap-2" })}>
            <Library aria-hidden className="size-4" />
            Upload a collection
          </Link>
        </div>
      )}

      <ComboSection title="Combo Upgrades" count={upgrades.length} asOf={asOf} open={upgradesOpen} onToggle={setUpgradesOpen}>
        {upgrades.length > 0 ? (
          entries(upgrades, true)
        ) : (
          <p className="text-sm text-muted-foreground">No combos to buy into for this deck.</p>
        )}
      </ComboSection>

      <NextBar label={NEXT_LABEL} onNext={toNext}>
        {combos.length} {combos.length === 1 ? "combo" : "combos"}
      </NextBar>
    </div>
  );
}
