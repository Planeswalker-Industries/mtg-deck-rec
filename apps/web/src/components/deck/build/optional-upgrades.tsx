"use client";

import { useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import type { Result, BuildResult, RecContext, UpgradesResult } from "@mtg/core/contract";
import type { BuySaveState } from "@/components/decks/buy-buttons";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Sheet } from "@/components/ui/sheet";
import { getApis } from "@/lib/api/client";
import { FOCUS_RING, SECTION_TITLE } from "@/lib/constants";
import { formatUsd } from "@/lib/format";
import { Upgrades } from "../journey/upgrades";
import { upgradeContext } from "./upgrade-context";

/** The totals a player can hold all the upgrades to; "any" holds them to none. */
const UPGRADE_BUDGETS = [5, 10, 25, "any"] as const;
type UpgradeBudget = (typeof UPGRADE_BUDGETS)[number];
/** A first guess at the total a player with a finished deck would spend, to be tested. */
const DEFAULT_UPGRADE_BUDGET_USD: UpgradeBudget = 10;

/**
 * The built page's offer of upgrades, under the summary of a deck the collection supplies in full: closed until the
 * player asks, and nothing is read before then (it costs the server up to 12 swap reads). Looking changes nothing in
 * the deck.
 */
export function OptionalUpgrades({
  context,
  result,
  onBuy,
  saved,
}: {
  /** The build's own request. */
  context: RecContext;
  result: BuildResult;
  onBuy: () => void;
  saved: BuySaveState;
}) {
  const [opened, setOpened] = useState(false);
  const [budget, setBudget] = useState<UpgradeBudget>(DEFAULT_UPGRADE_BUDGET_USD);
  /** Answers by budget, so switching back reads nothing twice. A failure isn't kept. */
  const answers = useRef(new Map<UpgradeBudget, Promise<Result<UpgradesResult>>>());
  const capUsd = budget === "any" ? undefined : budget;
  const asked = upgradeContext(context, result, capUsd);
  const cardCapUsd = asked.budget?.cardCapUsd;

  function load(input: { context: RecContext; limit?: number }) {
    const kept = answers.current.get(budget);
    if (kept) return kept;
    const answer = getApis().recs.upgrades(input);
    answers.current.set(budget, answer);
    void answer.then((r) => {
      if (!r.ok) answers.current.delete(budget);
    });
    return answer;
  }

  return (
    <Sheet as="div">
      <details className="group/upgrades" onToggle={(e) => e.currentTarget.open && setOpened(true)}>
        <summary
          className={`${FOCUS_RING} flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 marker:content-none [&::-webkit-details-marker]:hidden`}
        >
          <span className="flex flex-col gap-0.5">
            <h2 className={SECTION_TITLE}>Optional upgrades</h2>
            <span className="text-sm text-muted-foreground">Your deck is ready to play. These would make it stronger.</span>
          </span>
          <ChevronDown aria-hidden className="size-5 shrink-0 text-primary transition-transform group-open/upgrades:rotate-180" />
        </summary>
        {opened && (
          <div className="mt-3 flex flex-col gap-3">
            <div className="flex flex-col gap-1">
              <p className="text-sm font-semibold">Total for all upgrades, not per card</p>
              <SegmentedControl
                label="Total for all upgrades"
                options={UPGRADE_BUDGETS.map((value) => ({ value, label: value === "any" ? "Any" : `$${value}` }))}
                value={budget}
                onChange={setBudget}
              />
              {cardCapUsd !== undefined && (
                <p className="text-xs text-muted-foreground">Each card also stays within your {formatUsd(cardCapUsd)} max per card.</p>
              )}
            </div>
            <Upgrades key={budget} asked context={asked} totalCapUsd={capUsd} load={load} onBuy={onBuy} saved={saved} />
          </div>
        )}
      </details>
    </Sheet>
  );
}
