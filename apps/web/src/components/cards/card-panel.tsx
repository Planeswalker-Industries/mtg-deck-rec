"use client";

import { useState, type ReactNode } from "react";
import { Check, X, type LucideIcon } from "lucide-react";
import type { CardFace, CardRules, CardSummary } from "@mtg/core/contract";
import { cn } from "cn";
import { CardBack } from "@/components/deck/card-back";
import { Skeleton } from "@/components/ui/skeleton";
import { WARMING_UP_LABEL, useWarmingUpPhrase } from "@/lib/api/warm-up";
import { displayName } from "@/lib/cards";
import { ZoomableCard } from "./card-zoom";
import { DealtCard } from "./dealt-card";
import { ManaCost } from "./mana-cost";
import { OwnedCorner } from "./owned-corner";
import { RulesText } from "./rules-text";
import { SUBSECTION_TITLE, FOCUS_RING } from "@/lib/constants";

/**
 * Rules text lines shown before "More". A phone shows fewer, so the swipe buttons stay above the Deck stats footer at
 * 390×844 with a wordy card.
 */
const PHONE_CLAMP = "max-sm:line-clamp-4";
const CLAMP = `${PHONE_CLAMP} sm:line-clamp-6`;
/** Rules text longer than this many characters gets "More"; shorter text always fits the clamp. */
const CLAMP_CHARS = 220;
/** The same on a phone's narrower column, where fewer characters fill the clamp. */
const PHONE_CLAMP_CHARS = 90;
/** Placeholder lines while a card's rules are on their way. */
const LOADING_LINES = 4;

/** "2/1", "Loyalty 4", "Defense 3": the printed stat in the card's lower right, or null when it has none. */
export function printedStat(stats: Pick<CardFace, "power" | "toughness" | "loyalty" | "defense">): string | null {
  if (stats.power != null && stats.toughness != null) return `${stats.power}/${stats.toughness}`;
  if (stats.loyalty != null) return `Loyalty ${stats.loyalty}`;
  if (stats.defense != null) return `Defense ${stats.defense}`;
  return null;
}

/** The text of a card: each face's when it has several, so a double-faced card reads front then back. */
function RulesBlock({ rules }: { rules: CardRules | null | undefined }) {
  const [open, setOpen] = useState(false);
  if (rules === undefined) {
    return (
      <div role="status" aria-label="Loading rules text" className="flex flex-col gap-1.5 pt-0.5">
        {Array.from({ length: LOADING_LINES }, (_, i) => (
          <Skeleton key={i} className={cn("h-3.5 bg-seam", i === LOADING_LINES - 1 ? "w-2/3" : "w-full")} />
        ))}
      </div>
    );
  }
  if (rules === null) return null;
  const faces = rules.faces ?? [];
  const text = faces.length > 0 ? faces.map((f) => f.oracleText).join("\n") : (rules.oracleText ?? "");
  if (text.trim() === "") return null;
  const long = text.length > CLAMP_CHARS;
  const longOnPhone = text.length > PHONE_CLAMP_CHARS;
  return (
    <div className="text-sm leading-snug">
      <div className={cn("flex flex-col gap-1.5 whitespace-pre-line", !open && (long ? CLAMP : longOnPhone && PHONE_CLAMP))}>
        {faces.length > 0 ? (
          faces.map((face, i) => (
            <p key={i}>
              {i > 0 && <span className="font-semibold">{face.name}: </span>}
              <RulesText text={face.oracleText} />
            </p>
          ))
        ) : (
          <p>
            <RulesText text={text} />
          </p>
        )}
      </div>
      {(long || longOnPhone) && (
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          className={cn(
            !long && "sm:hidden",
            `${FOCUS_RING} relative mt-1 cursor-pointer text-sm font-semibold text-primary after:absolute after:-inset-2 after:content-['']`,
          )}
        >
          {open ? "Less" : "More"}
        </button>
      )}
    </div>
  );
}

/**
 * What a card is and says, beside its image: name and cost, type line and printed stat, then the rules text. `children`
 * goes under it: why the card is here, its play rate, its price.
 */
function CardFacts({ card, rules, children }: { card: CardSummary; rules: CardRules | null | undefined; children?: ReactNode }) {
  const stat = rules ? printedStat(rules) : null;
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <div className="flex items-start justify-between gap-2">
        <p className={`${SUBSECTION_TITLE} min-w-0 text-balance`}>{displayName(card)}</p>
        <ManaCost cost={card.manaCost} className="mt-0.5 text-sm" />
      </div>
      <p className="flex items-baseline justify-between gap-2 text-xs text-muted-foreground">
        <span className="min-w-0 truncate">{card.typeLine}</span>
        {stat && <span className="shrink-0 rounded border border-seam px-1.5 font-mono text-sm text-foreground">{stat}</span>}
      </p>
      <div aria-hidden className="h-px bg-seam" />
      <RulesBlock rules={rules} />
      {children && <div className="mt-auto flex flex-col gap-0.5 pt-1 text-xs text-muted-foreground">{children}</div>}
    </div>
  );
}

/**
 * One card in full, the way a binder page shows it: the image on the left (tap to enlarge; only the owned marker, in
 * the top corner, is drawn over it, so the artist line stays visible), what it says on the right. Replaces the big
 * swipe card, so a card can be judged without opening anything.
 */
/** The panel's two columns: the card, then what it says. */
const PANEL_COLUMNS = "grid grid-cols-[minmax(0,5fr)_minmax(0,7fr)] items-start gap-3 sm:grid-cols-[13rem_minmax(0,1fr)] sm:gap-4";
/** The card image's sizes in the panel: about 40% of a phone's width, 13rem beside the text from `sm` up. */
const PANEL_CARD_SIZES = "(max-width: 640px) 40vw, 208px";

export function CardPanel({
  card,
  rules,
  owned = false,
  children,
}: {
  card: CardSummary;
  rules: CardRules | null | undefined;
  /** Marks the card as owned (`OwnedCorner`). */
  owned?: boolean;
  children?: ReactNode;
}) {
  return (
    <div className={PANEL_COLUMNS}>
      <div className="relative">
        <ZoomableCard card={card}>
          {/* Dealt face down until its image has loaded (T104): every CardPanel is a journey swipe card. */}
          <DealtCard card={card} variant="normal" alt={card.name} sizes={PANEL_CARD_SIZES} eager alwaysTurn />
        </ZoomableCard>
        {owned && <OwnedCorner />}
      </div>
      <CardFacts card={card} rules={rules}>
        {children}
      </CardFacts>
    </div>
  );
}

/** The accept button's fill: the job's own colour for a cut or an add, the accent for a swap. */
const ACCEPT_FILL = {
  primary: "bg-primary text-primary-foreground hover:bg-primary/90",
  cut: "bg-cut text-background hover:bg-cut/90",
  add: "bg-add text-background hover:bg-add/90",
} as const;

export type DecisionTone = keyof typeof ACCEPT_FILL;

/**
 * The two answers to a card, as labelled buttons under it: pass on the left (a blue outline), accept on the right (the
 * job's colour). Each names its card for screen readers ("Cut Sol Ring"); the visible word is short.
 */
export function DecisionButtons({
  tone,
  pass,
  accept,
  disabled = false,
  tour,
}: {
  /** The screen's tour id: the two buttons together carry `<tour>.decide`. */
  tour?: string | undefined;
  tone: DecisionTone;
  /** `icon: null` draws none, where a card's name needs the room. */
  pass: { word: string; label: string; icon?: LucideIcon | null; onClick: () => void };
  accept: { word: string; label: string; icon?: LucideIcon; onClick: () => void };
  disabled?: boolean;
}) {
  const PassIcon = pass.icon === null ? null : (pass.icon ?? X);
  const AcceptIcon = accept.icon ?? Check;
  // min-w-0: a button named for a card truncates the name rather than widen its column.
  const base = `${FOCUS_RING} flex min-w-0 h-12 items-center justify-center gap-2 rounded-lg text-base font-semibold transition-colors disabled:opacity-40`;
  return (
    <div data-tour={tour && `${tour}.decide`} className="grid grid-cols-2 gap-2">
      <button
        type="button"
        aria-label={pass.label}
        title={pass.label}
        disabled={disabled}
        onClick={pass.onClick}
        className={cn(base, "border-2 border-primary/70 text-primary hover:bg-primary/10")}
      >
        {PassIcon && <PassIcon aria-hidden className="size-5 shrink-0" strokeWidth={2.75} />}
        <span className="truncate">{pass.word}</span>
      </button>
      <button
        type="button"
        aria-label={accept.label}
        title={accept.label}
        disabled={disabled}
        onClick={accept.onClick}
        className={cn(base, ACCEPT_FILL[tone])}
      >
        <AcceptIcon aria-hidden className="size-5 shrink-0" strokeWidth={2.75} />
        <span className="truncate">{accept.word}</span>
      </button>
    </div>
  );
}

/**
 * A swipe card on its way (Add's next list after a choice): the card back where the card will land and its text as
 * faint lines beside it, so the panel keeps its place. Only a step's first load shuffles; one card waits face down.
 */
export function CardPanelLoading({ label }: { label: string }) {
  // A retried request (a cold database, `warm-up.ts`) runs the shuffle's warming-up lines, so a long wait reads as work.
  const phrase = useWarmingUpPhrase();
  return (
    <div role="status" aria-label={phrase ? WARMING_UP_LABEL : label} className={PANEL_COLUMNS}>
      <CardBack sizes={PANEL_CARD_SIZES} eager />
      <div className="flex flex-col gap-1.5 pt-0.5">
        {Array.from({ length: LOADING_LINES }, (_, i) => (
          <Skeleton aria-hidden key={i} className={cn("h-3.5 bg-seam", i === LOADING_LINES - 1 ? "w-2/3" : "w-full")} />
        ))}
        {phrase && (
          <p aria-hidden className="text-sm text-muted-foreground">
            {phrase}
          </p>
        )}
      </div>
    </div>
  );
}
