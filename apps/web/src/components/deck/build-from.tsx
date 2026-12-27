"use client";

import { useEffect, useState, type ReactNode } from "react";
import { CircleCheck } from "lucide-react";
import type { CardSummary, DeckBudget } from "@mtg/core/contract";
import { Button } from "@/components/ui/button";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { getApis } from "@/lib/api/client";
import { displayName } from "@/lib/cards";
import { LABEL_TITLE } from "@/lib/constants";
import { BudgetFields, BudgetTitle } from "./start-settings";

/*
 * The build start's choices about the player's own cards: what to build from, what may be spent when it is those, and
 * what to say about a commander they don't own.
 */

/** What a build draws on. */
export type BuildSource = "any" | "owned";

/** Commanders offered from every card for a name the collection doesn't answer: enough to hold the one meant. */
const NOT_OWNED_LIMIT = 3;

/**
 * "Build from: Any card / Cards I own". `value` is null until the collection has been looked for, so neither shows as
 * chosen and then changes. Under it go how many cards the collection holds, or the import that fills it (`children`).
 */
export function BuildFrom({
  value,
  onChange,
  ownedCount,
  children,
}: {
  value: BuildSource | null;
  onChange: (value: BuildSource) => void;
  /** The collection's different cards, while the build draws on them; null without a collection or with any card. */
  ownedCount: number | null;
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-2">
      <h2 className={LABEL_TITLE}>Build from</h2>
      <SegmentedControl<BuildSource | "unknown">
        label="Build from"
        fill
        options={[
          { value: "any", label: "Any card" },
          { value: "owned", label: "Cards I own" },
        ]}
        value={value ?? "unknown"}
        onChange={(next) => {
          if (next !== "unknown") onChange(next);
        }}
      />
      {ownedCount !== null && (
        <p role="status" className="flex items-center gap-1.5 text-sm">
          <CircleCheck aria-hidden className="size-4 shrink-0 text-success" />
          <span>
            <span className="font-mono">{ownedCount.toLocaleString("en-US")}</span> different {ownedCount === 1 ? "card" : "cards"} in your
            collection
          </span>
        </p>
      )}
      {children}
    </div>
  );
}

/**
 * What may be spent on cards the player doesn't own, asked while the build draws on theirs: nothing, or up to the two
 * amounts, which only then show.
 */
export function Spending({
  amount,
  onAmount,
  budget,
  onBudget,
  tour,
  note,
}: {
  /** "Up to an amount" is chosen, and its fields are open. */
  amount: boolean;
  onAmount: (amount: boolean) => void;
  budget: DeckBudget | undefined;
  onBudget: (budget: DeckBudget | undefined) => void;
  /** The tour id of the screen this is on. */
  tour: string;
  /** What is wrong with the amounts, said under their fields. */
  note?: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-2">
      <h2 className={LABEL_TITLE}>Spending</h2>
      <SegmentedControl
        label="Spending"
        fill
        options={[
          { value: false, label: "Only my cards" },
          { value: true, label: "Up to an amount" },
        ]}
        value={amount}
        onChange={onAmount}
      />
      {amount && (
        <div data-tour={`${tour}.budget-any`} className="flex flex-col gap-2 pt-2">
          <BudgetTitle />
          <BudgetFields budget={budget} onBudget={onBudget} importHref={null} fill />
          {note}
        </div>
      )}
    </div>
  );
}

/**
 * Under the commander field, for a name none of the player's commanders answer: it says they don't own it and offers to
 * build it from any card. With no name typed, that they own no commander at all.
 */
export function NoneOwned({ query, onBuild }: { query: string; onBuild: (commander: CardSummary) => void }) {
  const [found, setFound] = useState<{ query: string; commanders: CardSummary[] } | null>(null);
  useEffect(() => {
    if (query === "") return;
    let live = true;
    void getApis()
      .catalog.searchCards({ q: query, commanderEligible: true, limit: NOT_OWNED_LIMIT })
      .then((r) => {
        if (live) setFound({ query, commanders: r.ok ? r.data : [] });
      });
    return () => {
      live = false;
    };
  }, [query]);

  if (query === "") return <p className="text-sm text-muted-foreground">No commanders in your collection yet. Type a name to find one.</p>;
  const commanders = found?.query === query ? found.commanders : null;
  const [only] = commanders ?? [];
  return (
    <div aria-live="polite" className="flex flex-col items-start gap-2">
      <p className="text-sm text-muted-foreground">
        {commanders === null
          ? "Searching…"
          : commanders.length === 0
            ? "No commanders match that name."
            : commanders.length === 1 && only
              ? `You don't own ${displayName(only)}.`
              : "You don't own a commander by that name."}
      </p>
      {commanders?.map((card) => (
        <Button
          key={card.id}
          type="button"
          variant="outline"
          size="lg"
          className="h-auto max-w-full whitespace-normal"
          onClick={() => onBuild(card)}
        >
          Build {displayName(card)} from any card
        </Button>
      ))}
    </div>
  );
}

/** Under a picked commander the collection doesn't hold, while the build draws on it. */
export function PickedNotOwned({ commanders, onBuildFromAny }: { commanders: readonly CardSummary[]; onBuildFromAny: () => void }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
      <p role="status" className="text-sm">
        You don&apos;t own {commanders.map(displayName).join(" or ")}.
      </p>
      <Button type="button" variant="outline" size="lg" className="lg:w-full" onClick={onBuildFromAny}>
        Build from any card
      </Button>
    </div>
  );
}
