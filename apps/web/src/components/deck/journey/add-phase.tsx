"use client";

import { useState } from "react";
import { Library, TriangleAlert } from "lucide-react";
import { COMMANDER_DECK_SIZE } from "@mtg/core/commander";
import type { AddSuggestion, CardSummary } from "@mtg/core/contract";
import { shortOfTarget, type StatLine } from "@mtg/core/journey";
import { cn } from "cn";
import type { Route } from "next";
import { CardPanelLoading, DecisionButtons } from "@/components/cards/card-panel";
import { PocketGrid, PocketGridLoading } from "@/components/cards/pocket-grid";
import { PageTour } from "@/components/tour/page-tour";
import { tourPending } from "@/lib/tour-store";
import { useChipsFor } from "../deck-stats/stat-preview";
import { Button } from "@/components/ui/button";
import { ErrorText } from "@/components/ui/error-text";
import { PHONE_HIT_AREA, PILL_OFF, PILL_ON } from "@/lib/constants";
import { PriceTag } from "@/components/cards/buy-price";
import { formatAsOf, formatPercent } from "@/lib/format";
import { PanelError } from "../panel-state";
import { ShuffleDeck } from "../shuffle-deck";
import { CombosPhase } from "./combos-phase";
import { NextBar, PhaseIntro, StepStatus } from "./journey-stepper";
import { StepDone } from "./step-done";
import { SingleSwipe, SwipeDone } from "./single-swipe";
import { AddsCounter, SlotTray } from "./slot-tray";
import type { AddFilter, DeckJourney } from "./use-deck-journey";

/** How many suggestions the list view shows at once; the rest follow as these are added or skipped. */
const LIST_SUGGESTIONS = 18;
/** Cards after the one on screen whose rules text is fetched ahead, so it's there when they're dealt. */
const PREFETCH_CARDS = 4;

/**
 * The roles a suggestion fills, as the counts it moves: "protection: 3 → 4 of 8". Read from the card's tracked roles
 * against Deck stats' lines, for the lines still short of their target (the ones the server picked it for); without the
 * card's roles, the role names the server gave. The list view only: the swipe view shows the same as chips under the
 * card, so a line there would repeat them (owner, 2026-12-10).
 */
function fills({ card, fillsRoles }: AddSuggestion, roles: readonly StatLine[]): string | null {
  const moved = card.roles
    ? roles
        .filter((role) => card.roles?.includes(role.key) && role.value < role.target)
        .map((role) => `${role.label.toLowerCase()}: ${role.value} → ${role.value + 1} of ${Math.round(role.target)}`)
    : [];
  const named = moved.length > 0 ? moved : fillsRoles.map((r) => r.label.toLowerCase());
  return named.length > 0 ? `Adds ${named.join(", ")}` : null;
}

/**
 * Why a suggestion is here, in one or two short lines. With a collection, an owned card says "Owned" where the price
 * would be and only the others show a price, so a price reads as a card to buy (owner, 2026-12-10).
 */
function Why({
  suggestion,
  roles,
  hasCollection,
  counts = true,
}: {
  suggestion: AddSuggestion;
  roles: readonly StatLine[];
  hasCollection: boolean;
  /** False where the roles show as chips under the card (the swipe view). Prices of cards to buy carry no date (owner, 2026-11-18). */
  counts?: boolean;
}) {
  const { card, corpus, owned } = suggestion;
  const adds = counts ? fills(suggestion, roles) : null;
  return (
    <span className="flex flex-col items-start gap-0.5">
      {adds && <span className="font-semibold text-add">{adds}</span>}
      {corpus && (
        <span className="font-mono">
          {corpus.limited ? "New card, little play data yet" : `In ${formatPercent(corpus.inclusionRate)} of decks`}
        </span>
      )}
      {hasCollection && owned ? (
        <span className="inline-flex items-center gap-1">
          <Library aria-hidden className="size-3.5" />
          Owned
        </span>
      ) : (
        // Inside a pocket that adds its card (the list), the price is plain text; the intro gives the date.
        <PriceTag price={card.price} cardId={card.id} interactive={!counts} />
      )}
    </span>
  );
}

/**
 * Add ran out with the deck under 100 (T076). Kept to the collection, it first offers cards the player doesn't own;
 * after that, or when the player keeps to owned cards, a warning offers basic lands for the holes.
 */
function RunOut({
  journey,
  open,
  onNext,
  nextLabel,
  onShowUnowned,
}: {
  journey: DeckJourney;
  open: number;
  onNext: () => void;
  nextLabel: string;
  /** Allow Singles: switches the collection setting to Owned first, so Add suggests cards the player doesn't own too. */
  onShowUnowned: () => void;
}) {
  const { collectionOnly, keptToOwned, keepToOwned, fillBasics, basicsFill } = journey.add;
  if (collectionOnly && !keptToOwned) {
    return (
      <SwipeDone title="Insufficient Collection" message="You don't have a large enough collection.">
        <Button type="button" size="lg" onClick={onShowUnowned}>
          Allow Singles
        </Button>
        <Button type="button" size="lg" variant="outline" onClick={keepToOwned}>
          Owned only
        </Button>
      </SwipeDone>
    );
  }
  const adding = basicsFill.status === "loading";
  return (
    <SwipeDone
      title={
        <span className="inline-flex items-center gap-2">
          <TriangleAlert aria-hidden className="size-5 shrink-0 text-warning" />
          {open} open
        </span>
      }
      message={
        collectionOnly
          ? "No more owned cards to suggest. Fill the holes with basics?"
          : "No more cards to suggest. Fill the holes with basics?"
      }
    >
      <Button type="button" size="lg" disabled={adding} onClick={() => void fillBasics()}>
        {adding ? "Adding basics…" : `Add ${open} ${open === 1 ? "basic" : "basics"}`}
      </Button>
      {collectionOnly && (
        <Button type="button" size="lg" variant="outline" onClick={onShowUnowned}>
          Allow Singles
        </Button>
      )}
      <Button type="button" size="lg" variant="link" onClick={onNext}>
        {nextLabel}
      </Button>
      {basicsFill.status === "error" && <ErrorText className="w-full justify-center">{basicsFill.message}</ErrorText>}
    </SwipeDone>
  );
}

/** Narrows Add to one short role, or shows every suggestion: blue pills, the chosen one solid. */
function RolePills({
  short,
  filter,
  onChange,
}: {
  short: readonly StatLine[];
  filter: AddFilter | null;
  onChange: (filter: AddFilter | null) => void;
}) {
  if (short.length === 0) return null;
  const pill = (pressed: boolean) =>
    cn(
      PHONE_HIT_AREA,
      "shrink-0 rounded-full border px-3 py-1 text-sm font-semibold whitespace-nowrap transition-colors",
      pressed ? PILL_ON : PILL_OFF,
    );
  return (
    <div
      role="group"
      aria-label="Show suggestions for"
      data-tour="add.roles"
      className="-mx-4 flex gap-1.5 overflow-x-auto px-4 pb-0.5 sm:mx-0 sm:flex-wrap sm:px-0"
    >
      <button
        type="button"
        data-tour="add.all"
        aria-pressed={filter === null}
        className={pill(filter === null)}
        onClick={() => onChange(null)}
      >
        All
      </button>
      {short.map((role) => {
        const pressed = filter?.roleId === role.key;
        return (
          <button
            key={role.key}
            type="button"
            aria-pressed={pressed}
            className={pill(pressed)}
            onClick={() => onChange(pressed ? null : { kind: "role", roleId: role.key, label: role.label })}
          >
            {role.label}{" "}
            <span className="font-mono font-normal">
              {role.value}/{Math.round(role.target)}
            </span>
          </button>
        );
      })}
    </div>
  );
}

/**
 * Add, the first step of a deck under 100: cards decks like this one run and it doesn't, best first, led by the roles
 * it is short of, until the deck is at 100. It deals no card that would put a Deck stats line above its band. Adding
 * one asks for the list again, because the card just added may fill the gap the next ones were suggested for. Skipping
 * just moves on.
 *
 * The role pills narrow the list to one short role; "All" puts the whole list back.
 */
export function AddPhase({
  journey,
  view,
  roles,
  onShowUnowned,
  uploadHref,
}: {
  journey: DeckJourney;
  view: "swipe" | "list";
  roles: readonly StatLine[];
  onShowUnowned: () => void;
  /** Where Combos' "Upload a collection" goes: sign-in first when signed out, then the import. */
  uploadHref: Route;
}) {
  const { state: addState, queue, shown, filter, setFilter, landsShort, accept, pass, undo } = journey.add;
  /**
   * The swipe view's place in the cards it deals, moved by browsing; clamped below when the list shortens. Null until
   * the player browses: the view then opens on `start`.
   */
  const [cursor, setCursor] = useState<number | null>(null);
  const changeFilter = (next: AddFilter | null) => {
    setCursor(null);
    setFilter(next);
  };
  // While Add's tour is still to come, the swipe view opens on the first card with STAT CHANGE PIPS, so the tour has
  // some to show (owner, 2026-11-24). Off once the player answers a card.
  const chipsFor = useChipsFor();
  const [tourFirst, setTourFirst] = useState(() => tourPending("add"));
  // The step's first list shuffles, as a page load does; the reload after each choice waits on a card back instead
  // (owner, 2026-12-19: shuffling is for page loads, one card loading shows its back).
  const [dealt, setDealt] = useState(false);
  if (!dealt && addState.status === "ready") setDealt(true);
  const onClearFilter = () => changeFilter(null);
  const adds = journey.state?.adds ?? [];
  const open = journey.openSlots;
  // Add stops at 100: the room left is the slots still open.
  const room = open;
  const size = COMMANDER_DECK_SIZE - open;
  // This round's additions plus the holes a short deck came in with.
  const slots = open + adds.length;
  const short = roles.filter(shortOfTarget);
  // Add's own way on: through Combos when there are any (the stepper's next step jumps straight there). A deck still
  // under 100 asks before it goes.
  const toNext = journey.add.next;
  const fixLabel = "Next: fix";
  const combos = journey.add.combos;
  // Next goes through Combos when there are any.
  const nextLabel = combos.length > 0 ? "Next: combos" : fixLabel;
  const hasCollection = journey.add.hasCollection;
  // Owned cards are marked only where they mix with cards to buy: in Owned only every card is owned.
  const markOwned = hasCollection && !journey.add.collectionOnly;
  // The list's as-of date ends the intro (the swipe card's price carries its own): with a collection, only cards not
  // owned show a price.
  const asOf = queue.find((s) => s.card.price && !(hasCollection && s.owned))?.card.price?.asOf;
  const filterName = filter ? filter.label.toLowerCase() : null;

  if (journey.add.part === "combos") return <CombosPhase journey={journey} uploadHref={uploadHref} nextLabel={fixLabel} />;

  const intro = (
    <PhaseIntro title="Add" brief={view === "swipe" && room > 0 ? "Tap ✓ to add, ✕ to skip. Swipe to browse." : undefined}>
      Cards decks like yours run and this one doesn&apos;t, best first{landsShort ? ", lands first while the mana base is short" : ""}. Each
      card you add changes what&apos;s suggested next.
      {view === "list" && room > 0 && asOf && ` Prices from ${formatAsOf(asOf)}.`}
    </PhaseIntro>
  );

  const body = (() => {
    // A full deck has nothing to add: Add moves on (to Combos when there are any).
    if (room === 0) return <StepDone journey={journey} message="The deck is at 100." onNext={toNext} />;
    if (addState.status === "loading" || addState.status === "idle") {
      if (!dealt) return <ShuffleDeck label="Finding cards to add" />;
      return view === "list" ? (
        <PocketGridLoading count={LIST_SUGGESTIONS} label="Finding cards to add" />
      ) : (
        // The swipe view's own frame, its buttons held off, so nothing under the thumb moves while the next card comes.
        <div className="mx-auto flex w-full max-w-2xl flex-col gap-3">
          <CardPanelLoading label="Finding cards to add" />
          <DecisionButtons
            disabled
            tone="add"
            pass={{ word: "Skip", label: "Skip", onClick: () => undefined }}
            accept={{ word: "Add", label: "Add", onClick: () => undefined }}
          />
        </div>
      );
    }
    if (addState.status === "error") return <PanelError message={addState.message} />;
    if (queue.length === 0)
      return <RunOut journey={journey} open={open} onNext={toNext} nextLabel={nextLabel} onShowUnowned={onShowUnowned} />;
    if (shown.length === 0) {
      return (
        <SwipeDone title={`No ${filterName} to suggest right now`} message="Every suggestion for it is already in the deck or skipped.">
          <Button type="button" size="lg" onClick={onClearFilter}>
            Show all
          </Button>
        </SwipeDone>
      );
    }

    if (view === "list") {
      return (
        <div className="flex flex-col gap-6">
          <PocketGrid
            zoomable
            label="Cards to add"
            onSelect={(card: CardSummary) => accept(card)}
            items={shown.slice(0, LIST_SUGGESTIONS).map((s) => ({
              card: s.card,
              owned: markOwned && s.owned !== null,
              caption: <Why suggestion={s} roles={roles} hasCollection={hasCollection} />,
            }))}
          />
        </div>
      );
    }

    const withChips = tourFirst && chipsFor ? shown.findIndex((s) => chipsFor(s.card, null).length > 0) : -1;
    const at = Math.min(cursor ?? Math.max(withChips, 0), shown.length - 1);
    const next = shown[at]!;
    return (
      <SingleSwipe
        card={next.card}
        // No "n of m" (owner): Add encourages adding, and the step's status already shows the deck's size.
        label="Cards to add"
        tone="add"
        previewAs="add"
        upcoming={shown.slice(at + 1, at + PREFETCH_CARDS + 1).map((s) => s.card)}
        acceptLabel={`Add ${next.card.name}`}
        passLabel={`Skip ${next.card.name}`}
        acceptWord="Add"
        passWord="Skip"
        caption={<Why suggestion={next} roles={roles} hasCollection={hasCollection} counts={false} />}
        owned={markOwned && next.owned !== null}
        onAccept={() => {
          setTourFirst(false);
          accept(next.card);
        }}
        onPass={() => {
          setTourFirst(false);
          pass(next.card);
        }}
        onNext={() => setCursor(at + 1)}
        onPrevious={() => setCursor(at - 1)}
        canNext={at < shown.length - 1}
        canPrevious={at > 0}
        tour="add"
      />
    );
  })();

  return (
    <div className="flex flex-col gap-3">
      {intro}
      {/* No Combos link here: Next goes through Combos when there are any (owner, 2026-12-10). */}
      <StepStatus count={<AddsCounter count={`${size} / ${COMMANDER_DECK_SIZE}`} adds={adds} onTakeOut={undo} />} />
      {/* Add's tour, once its swipe card is dealt. */}
      {view === "swipe" && room > 0 && <PageTour id="add" />}
      {room > 0 && <RolePills short={short} filter={filter} onChange={changeFilter} />}
      {slots > 0 && <SlotTray slots={slots} adds={adds} onTakeOut={undo} />}
      {body}
      {view === "list" && room > 0 && (
        <NextBar label={nextLabel} onNext={toNext}>
          {adds.length} added
        </NextBar>
      )}
    </div>
  );
}
