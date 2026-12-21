"use client";

import { useContext, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Check, ClipboardList, Infinity as InfinityIcon, Plus, Repeat2, Scissors, Wrench } from "lucide-react";
import type { JourneyPhase } from "@mtg/core/journey";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { PILL_OFF, PILL_ON, SEAL_BUTTON, SECTION_TITLE, FOCUS_RING } from "@/lib/constants";
import { SaveControl, StepStatusSlot, type RoundSave } from "./round-bar";

/** Each step's name and icon. Steps are tabs drawn as outline buttons: the current one has a thicker espresso edge. */
const STEPS: Record<JourneyPhase, { name: string; Icon: typeof Scissors }> = {
  cut: { name: "Cut", Icon: Scissors },
  add: { name: "Add", Icon: Plus },
  combos: { name: "Combos", Icon: InfinityIcon },
  fix: { name: "Fix", Icon: Wrench },
  replace: { name: "Swap", Icon: Repeat2 },
  review: { name: "Finish", Icon: ClipboardList },
};

/** A round runs four steps (a deck at 100) or five (Add or Cut first): the row's columns, spelled out for Tailwind. */
const STEP_COLUMNS: Readonly<Record<number, string>> = { 4: "grid-cols-4", 5: "grid-cols-5" };
/** Rounds of this many steps tighten the row on phones, so every step's name fits whole beside the view toggle. */
const TIGHT_STEP_COUNT = 5;
/** On phones in a five-step round: closer tabs, less padding, smaller words (owner, 2026-12-21). */
const TIGHT_ROW = "max-sm:gap-1";
const TIGHT_TAB = "max-sm:px-1 max-sm:text-xs";

/**
 * Where the player is in the journey. Earlier steps can be revisited, and the next step does what the current one's
 * Next does. A step further on opens only when the round has been there and nothing since changed what it shows
 * (`canOpen`), because each step asks for its suggestions against the choices made before it.
 *
 * On Finish its own step is the page's seal and does what the round's Save does (`save`; owner, 2026-12-10).
 */
export function JourneyStepper({
  phases,
  phase,
  canOpen,
  onSelect,
  save,
}: {
  /** The steps this round runs, in order (`phasesFor`). */
  phases: readonly JourneyPhase[];
  phase: JourneyPhase;
  canOpen: (phase: JourneyPhase) => boolean;
  onSelect: (phase: JourneyPhase) => void;
  /** The round's Save, for Finish's seal; without it Finish stays a step like the others. */
  save?: { save: RoundSave; busy: boolean };
}) {
  const at = phases.indexOf(phase);
  const tight = phases.length >= TIGHT_STEP_COUNT;
  return (
    <nav aria-label="Deck upgrade steps">
      <ol className={cn("grid items-center gap-1.5", STEP_COLUMNS[phases.length] ?? "grid-cols-4", tight && TIGHT_ROW)}>
        {phases.map((step, i) => {
          const { name, Icon } = STEPS[step];
          const current = i === at;
          const done = i < at;
          if (current && step === "review" && save) {
            return (
              // Finish's tour ends on it: `finish.save`.
              <li key={step} data-tour="finish.save" className="min-w-0">
                <SaveControl
                  save={save.save}
                  busy={save.busy}
                  trigger={({ menu, ...props }) => (
                    <button
                      type="button"
                      aria-current="step"
                      data-tour={`journey.step.${step}`}
                      className={cn(SEAL_BUTTON, "w-full gap-1 px-1.5 sm:gap-1.5", tight && TIGHT_TAB)}
                      {...props}
                    >
                      <Icon aria-hidden className="size-4 shrink-0 max-sm:hidden" strokeWidth={2.5} />
                      <span className="truncate">{name}</span>
                      {/* What the seal does, for screen readers: the step's name alone reads as where the player is. */}
                      <span className="sr-only">{menu ? ": save options" : ": save the deck"}</span>
                    </button>
                  )}
                />
              </li>
            );
          }
          return (
            <li key={step} className="min-w-0">
              <button
                type="button"
                disabled={i > at && !canOpen(step)}
                aria-current={current ? "step" : undefined}
                // The journey tour lights the step the round is on: `journey.step.add`.
                data-tour={current ? `journey.step.${step}` : undefined}
                onClick={() => onSelect(step)}
                className={cn(
                  "flex min-h-9 w-full items-center justify-center gap-1 rounded-lg border px-1.5 py-1 text-sm font-semibold transition-colors max-sm:min-h-11 sm:gap-1.5 sm:px-2",
                  `${FOCUS_RING} disabled:cursor-default`,
                  current ? PILL_ON : done || canOpen(step) ? PILL_OFF : "border-primary/20 text-muted-foreground/50",
                  tight && TIGHT_TAB,
                )}
              >
                {/* Phones drop the icons, so every step's name fits its share of the row; the current step keeps its edge. */}
                {done ? (
                  <Check aria-hidden className="size-4 shrink-0 max-sm:hidden" strokeWidth={2.5} />
                ) : (
                  <Icon aria-hidden className="size-4 shrink-0 max-sm:hidden" strokeWidth={2.5} />
                )}
                <span className="truncate">{name}</span>
              </button>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

/**
 * The heading and one line of explanation each phase opens with. In the swipe view the stepper above already names
 * the phase, each card carries its own reasons and ✓ and ✕ say what the gestures do, so the heading and `brief` (a
 * line of what to do) are for screen readers only: on a phone every line above the cards costs card height.
 */
export function PhaseIntro({
  title,
  children,
  brief,
  aside,
}: {
  title: string;
  children: ReactNode;
  brief?: ReactNode;
  /** The buddy's line under the heading, in `font-drama`, where the phase earns one. */
  aside?: string;
}) {
  if (brief !== undefined) {
    return (
      <div className="sr-only">
        <h2>{title}</h2>
        <p>{brief}</p>
      </div>
    );
  }
  return (
    <div>
      <h2 className={SECTION_TITLE}>
        {title}
        {aside && <span className="mt-1.5 block font-drama text-xl font-normal tracking-normal italic text-foreground/85">{aside}</span>}
      </h2>
      <p className="mt-1.5 max-w-prose text-sm text-muted-foreground">{children}</p>
    </div>
  );
}

/**
 * Where the round stands, beside the round's Undo, Start over and Save (`StepStatusSlot`): the step's count on the
 * right, any control of its own (Combos) after the buttons. The `reason` ("Cut 3 to get back to 100") is read out but
 * not shown: the card on the sheet already says why (owner, 2026-11-21).
 */
export function StepStatus({
  reason,
  count,
  children,
  tour,
}: {
  reason?: ReactNode;
  count?: ReactNode;
  children?: ReactNode;
  /** The step's tour id: the count carries `<tour>.count`. */
  tour?: string;
}) {
  const slot = useContext(StepStatusSlot);
  if (!slot) return null;
  return createPortal(
    <>
      {children}
      <p role="status" data-tour={tour && `${tour}.count`} className="ml-auto shrink-0 text-sm text-foreground">
        {reason !== undefined && <span className="sr-only">{reason} </span>}
        {count !== undefined && <span className="font-mono">{count}</span>}
      </p>
    </>,
    slot,
  );
}

/**
 * A bar that stays at the bottom of the screen while a list scrolls, with the step's Next: above the Deck stats footer
 * where that docks (--deck-stats-dock).
 */
export function NextBar({
  label,
  onNext,
  disabled = false,
  children,
}: {
  label: string;
  onNext: () => void;
  disabled?: boolean;
  /** A short status beside the button, e.g. how many cards are marked. */
  children?: ReactNode;
}) {
  return (
    <div className="sticky bottom-[var(--deck-stats-dock,0px)] z-20 -mx-4 flex items-center justify-between gap-3 border-t border-seam bg-background/95 px-4 py-3 backdrop-blur sm:mx-0 sm:rounded-lg sm:border">
      <span className="text-sm text-muted-foreground font-mono">{children}</span>
      <Button type="button" onClick={onNext} disabled={disabled}>
        {label}
      </Button>
    </div>
  );
}
