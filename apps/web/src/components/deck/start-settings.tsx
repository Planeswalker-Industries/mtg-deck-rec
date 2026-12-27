"use client";

import { useId, useState, type ReactNode, type Ref } from "react";
import Link from "next/link";
import type { Route } from "next";
import type { Bracket, DeckBudget } from "@mtg/core/contract";
import { CEDH_BRACKET } from "@mtg/core/commander";
import { capBlocksSpend } from "@mtg/core/scoring";
import { deckBudgetSchema } from "@mtg/core/schemas";
import { cn } from "cn";
import { ErrorText } from "@/components/ui/error-text";
import { HintLabel } from "@/components/ui/hint-label";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { TEXT_LINK, PHONE_HIT_AREA } from "@/lib/constants";
import { BRACKETS, bracketLabel } from "@/lib/labels";

/** The most a budget field takes: "$100,000.00" plus a stray space. */
const MAX_BUDGET_INPUT_CHARS = 12;

/** The spend field's name, which the deck tool's over-budget warning sends focus back to. */
export const SPEND_FIELD_LABEL = "Max to spend";

/** A budget field as typed: blank is no limit. */
type Field = "cardCapUsd" | "spendUsd";

const FIELDS: readonly { key: Field; label: string; help: string }[] = [
  {
    key: "spendUsd",
    label: SPEND_FIELD_LABEL,
    help: "The cards to buy add up to no more than this: the ones you don't own. Cards you own cost nothing.",
  },
  {
    key: "cardCapUsd",
    label: "Max per card",
    help: "No card you don't own comes in above this. Cards you own and basic lands always can.",
  },
];

/** The typed text as a dollar amount: blank is none, anything else not a number is NaN (the schema refuses it). */
const amountOf = (text: string): number | undefined => (text.trim() === "" ? undefined : Number(text.trim().replace(/^\$/, "")));

/** What the form says when Max per card is $0 and there is money to spend: nothing could be bought. */
export const CAP_BLOCKS_SPEND_ERROR = "Max per card is $0, so nothing can be bought. Raise it or leave it blank.";

/** What the Bracket label opens. */
const BRACKET_HELP =
  "How strong the deck should play. Suggestions keep to it, and a deck above it is brought down to it. 3 (Clash) suits most tables.";

/** The Tournament switch's label (v49), and what it opens. */
const TOURNAMENT_LABEL = "cEDH";
const TOURNAMENT_HELP =
  "On: suggestions follow tournament decks and aim for tournament power. Off: bracket 5 has no limits, and suggestions follow high-power casual decks.";

/**
 * Bracket 5's Tournament (cEDH) switch (v49), beside the Bracket select and shown only while bracket 5 is chosen. Off by
 * default. `compact` is for the dark bars (the deck bar, the build header): no row height of its own, so the bar keeps
 * its height, and an off track that shows on the dark.
 */
export function TournamentSwitch({ on, onChange, compact = false }: { on: boolean; onChange: (on: boolean) => void; compact?: boolean }) {
  const id = useId();
  return (
    <div className={cn("flex items-center gap-2", !compact && "min-h-11")}>
      <HintLabel
        title={TOURNAMENT_LABEL}
        describes={`${id}-tournament`}
        explanation={TOURNAMENT_HELP}
        className={compact ? cn(PHONE_HIT_AREA, "min-h-0 text-xs") : undefined}
      >
        {TOURNAMENT_LABEL}
      </HintLabel>
      <Switch
        id={`${id}-tournament`}
        aria-label={TOURNAMENT_LABEL}
        // The switch's own hit area, 44 px tall, as the collection switch's. Over the dark bar and art the off track is
        // the bar's muted ink, so it reads as a switch at rest.
        className={cn("after:-inset-y-3.5", compact && "data-unchecked:bg-(--wood-muted)/60")}
        checked={on}
        onCheckedChange={onChange}
      />
    </div>
  );
}

/** The collection switch's label, and what it opens. */
const COLLECTION_LABEL = "Use my collection";
const COLLECTION_HELP =
  "On: cards you own come first, and the budget counts only the cards you'd buy. Off: we pick from every card as if you owned none, handy for building a friend's deck.";

/** Whose prices a budget counts, said on its heading and opened from it. */
const BUDGET_TITLE = "Budget, TCGplayer estimates";
const BUDGET_HELP = "Budgets count TCGplayer's estimated prices. What you pay at a store can differ.";

/** A budget's heading: what the fields under it are, and whose prices they count. */
export function BudgetTitle({ id }: { id?: string }) {
  return (
    <h3 id={id} className="flex">
      {/* A heading over two labelled fields: no row height of its own, so it sits close to them. */}
      <HintLabel title="Budget" explanation={BUDGET_HELP} className={cn(PHONE_HIT_AREA, "min-h-0")}>
        {BUDGET_TITLE}
      </HintLabel>
    </h3>
  );
}

/** The text a budget field starts with. */
const textOf = (usd: number | undefined) => (usd === undefined ? "" : String(usd));

/** A budget as one comparable value. */
const keyOf = (budget: DeckBudget | undefined) => `${budget?.cardCapUsd ?? ""}|${budget?.spendUsd ?? ""}`;

/**
 * The two budget fields (T091), on the start form and in the Deck stats sheet: Max per card and Max to spend, in
 * dollars. A field left blank is no limit; a typed one that isn't a dollar amount says so and keeps the last good
 * budget. A $0 spend without a collection says what that leaves, with the import.
 */
export function BudgetFields({
  budget,
  onBudget,
  importHref,
  fill = false,
}: {
  budget: DeckBudget | undefined;
  onBudget: (budget: DeckBudget | undefined) => void;
  /** The collection import, offered beside a $0 spend; null when the player has a collection. */
  importHref: Route | null;
  /** Half the form's width each, in line with the choices above them (the build start). */
  fill?: boolean;
}) {
  const id = useId();
  const [text, setText] = useState<Record<Field, string>>({ cardCapUsd: textOf(budget?.cardCapUsd), spendUsd: textOf(budget?.spendUsd) });
  const [error, setError] = useState<string | null>(null);
  // A budget set from elsewhere (a remembered or reopened deck, the other copy of these fields) shows here too; the
  // player's own typing is the budget already, so it isn't rewritten ("5." stays "5.").
  const [shown, setShown] = useState(keyOf(budget));
  if (keyOf(budget) !== shown) {
    setShown(keyOf(budget));
    setText({ cardCapUsd: textOf(budget?.cardCapUsd), spendUsd: textOf(budget?.spendUsd) });
    setError(null);
  }
  // $0 a card with money to spend: Max per card is the field to fix, and Build and Analyze wait until it is.
  const capBlocks = error === null && capBlocksSpend(budget);

  function change(field: Field, value: string) {
    const next = { ...text, [field]: value };
    setText(next);
    const typed: Record<string, number> = {};
    for (const { key } of FIELDS) {
      const amount = amountOf(next[key]);
      if (amount !== undefined) typed[key] = amount;
    }
    const parsed = deckBudgetSchema.safeParse(typed);
    if (!parsed.success) {
      // A typed amount that isn't a number reads as the field's own message ("Enter a price per card.").
      setError(parsed.error.issues[0]?.message ?? "Enter an amount in dollars.");
      return;
    }
    setError(null);
    setShown(keyOf(parsed.data));
    onBudget(parsed.data);
  }

  return (
    <div className="flex flex-col gap-2">
      <div className={cn("grid grid-cols-2 gap-3", !fill && "sm:max-w-md")}>
        {FIELDS.map(({ key, label, help }) => (
          <div key={key} className="flex flex-col">
            <HintLabel title={label} describes={`${id}-${key}`} explanation={`${help} Leave it blank for no limit.`}>
              {label}
            </HintLabel>
            <div className="relative">
              <span aria-hidden className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 font-mono text-muted-foreground">
                $
              </span>
              <Input
                id={`${id}-${key}`}
                aria-label={label}
                inputMode="decimal"
                autoComplete="off"
                placeholder="No limit"
                value={text[key]}
                aria-invalid={(error !== null && amountOf(text[key]) !== undefined) || (capBlocks && key === "cardCapUsd")}
                aria-describedby={capBlocks && key === "cardCapUsd" ? `${id}-cap-error` : undefined}
                onChange={(e) => change(key, e.target.value)}
                maxLength={MAX_BUDGET_INPUT_CHARS}
                className="pl-6 font-mono"
              />
            </div>
          </div>
        ))}
      </div>
      {error && <ErrorText>{error}</ErrorText>}
      {capBlocks && <ErrorText id={`${id}-cap-error`}>{CAP_BLOCKS_SPEND_ERROR}</ErrorText>}
      {budget?.spendUsd === 0 && importHref && (
        <p className="text-sm text-muted-foreground">
          With $0 we can only use cards you own.{" "}
          <Link href={importHref} className={cn(TEXT_LINK, "font-semibold")}>
            Import collection
          </Link>
        </p>
      )}
    </div>
  );
}

/** The Bracket to aim for (3 until the player picks another), with the cEDH switch at bracket 5. */
export function BracketRow({
  bracket,
  onBracket,
  competitive,
  bracketRef,
  fill = false,
}: {
  bracket: Bracket;
  onBracket: (bracket: Bracket) => void;
  /** From `sm` the select takes the rest of the row, so the form keeps one right edge (the build start). */
  fill?: boolean;
  /** Bracket 5's Tournament (cEDH) switch; shown only at bracket 5. */
  competitive?: { on: boolean; onChange: (on: boolean) => void } | undefined;
  /** The Bracket select, for the above-bracket warning's Cancel to bring the player back to it. */
  bracketRef?: Ref<HTMLButtonElement> | undefined;
}) {
  const id = useId();
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <HintLabel title="Bracket" describes={`${id}-bracket`} explanation={BRACKET_HELP}>
        Bracket
      </HintLabel>
      <Select value={String(bracket)} onValueChange={(value) => onBracket(Number(value) as Bracket)}>
        <SelectTrigger ref={bracketRef} id={`${id}-bracket`} aria-label="Bracket" className={cn("h-11 min-w-40", fill && "sm:flex-1")}>
          <SelectValue>{bracketLabel[bracket]}</SelectValue>
        </SelectTrigger>
        <SelectContent position="popper" align="start">
          {BRACKETS.map((b) => (
            <SelectItem key={b} value={String(b)}>
              {bracketLabel[b]}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {competitive && bracket === CEDH_BRACKET && <TournamentSwitch on={competitive.on} onChange={competitive.onChange} />}
    </div>
  );
}

/**
 * The budget under its heading. With a collection on the paste screen, "Use my collection" sits beside it: off,
 * suggestions come from every card and the budget covers every card (a deck for a friend). The build start asks what to
 * build from in its own control (`BuildFrom`).
 */
export function BudgetGroup({
  budget,
  onBudget,
  importHref,
  collection,
  tour,
  note,
  fill = false,
}: {
  budget: DeckBudget | undefined;
  onBudget: (budget: DeckBudget | undefined) => void;
  /** The collection import, offered beside a $0 spend; null when the player has a collection. */
  importHref: Route | null;
  /** The "Use my collection" switch; absent without a collection to use. */
  collection?: { on: boolean; onChange: (on: boolean) => void } | undefined;
  /**
   * The screen's tour id: the budget carries `<tour>.budget` while cards come from the collection, where $0 means only
   * those, and `<tour>.budget-any` otherwise.
   */
  tour?: string | undefined;
  /** What is wrong with the amounts, said under their fields (the build start's commander cost). */
  note?: ReactNode;
  /** The fields take the form's width (the build start). */
  fill?: boolean;
}) {
  const id = useId();
  return (
    <div
      role="group"
      aria-labelledby={`${id}-budget`}
      data-tour={tour && `${tour}.${collection?.on ? "budget" : "budget-any"}`}
      className="flex flex-col gap-2"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-4">
        <BudgetTitle id={`${id}-budget`} />
        {collection && (
          <div className="flex min-h-11 items-center gap-3">
            <HintLabel title={COLLECTION_LABEL} describes={`${id}-collection`} explanation={COLLECTION_HELP}>
              {COLLECTION_LABEL}
            </HintLabel>
            <Switch
              id={`${id}-collection`}
              aria-label={COLLECTION_LABEL}
              // The switch's own hit area, 44 px tall now that its label opens the explanation (as `DeckToggle` does).
              className="after:-inset-y-3.5"
              checked={collection.on}
              onCheckedChange={collection.onChange}
            />
          </div>
        )}
      </div>
      <BudgetFields budget={budget} onBudget={onBudget} importHref={importHref} fill={fill} />
      {note}
    </div>
  );
}

/** The paste screen's settings (T091): the Bracket to aim for and an optional budget, always shown. */
export function StartSettings({
  bracket,
  onBracket,
  competitive,
  bracketRef,
  ...budget
}: Parameters<typeof BracketRow>[0] & Parameters<typeof BudgetGroup>[0]) {
  return (
    <div className="flex flex-col gap-3">
      <BracketRow bracket={bracket} onBracket={onBracket} competitive={competitive} bracketRef={bracketRef} />
      <BudgetGroup {...budget} />
    </div>
  );
}
