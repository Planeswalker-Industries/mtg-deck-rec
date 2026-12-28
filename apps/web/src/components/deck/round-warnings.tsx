"use client";

import type { RefObject } from "react";
import { TriangleAlert } from "lucide-react";
import type { DeckAnalysis } from "@mtg/core/contract";
import type { GatedDeck } from "@mtg/core/journey";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { asOfSuffix, formatUsd } from "@/lib/format";
import { useDeckSession } from "./deck-session";
import { SPEND_FIELD_LABEL } from "./start-settings";

/**
 * What is said over the paste form before a round starts: the deck is above the chosen bracket (T091), or its missing copies
 * already cost more than Max to spend (T102; only with a collection, as without one a pasted deck counts as their own).
 * Cancel goes back to the form, at the field it was about.
 */
export function RoundWarnings({
  form,
  bracketSelect,
  onProceed,
  onRaise,
}: {
  /** The paste form, and the Bracket select in it. */
  form: RefObject<HTMLFormElement | null>;
  bracketSelect: RefObject<HTMLButtonElement | null>;
  /** On to the budget check, then the round. */
  onProceed: (deck: GatedDeck) => void;
  /** On to the round, with the budget raised to cover the deck. */
  onRaise: (analysis: DeckAnalysis) => void;
}) {
  const { tool, gate } = useDeckSession();
  const { state } = gate;
  const bracketWarning = state.status === "bracketWarning" ? state : null;
  const budgetWarning = state.status === "budgetWarning" ? state : null;
  const backToForm = () => gate.send({ type: "sentBack" });

  /** Whether a warning that closes was cancelled, so its field takes the focus its dialog hands back. */
  function returnsTo(field: "bracket" | "budget"): boolean {
    const at = gate.now();
    return at.status === "form" && at.focus === field;
  }
  function focusField(e: Event, field: HTMLElement | null) {
    e.preventDefault();
    field?.scrollIntoView({ block: "center", behavior: "smooth" });
    field?.focus({ preventScroll: true });
  }

  return (
    <>
      <Dialog open={bracketWarning !== null} onOpenChange={(open) => !open && backToForm()}>
        <DialogContent onCloseAutoFocus={(e) => returnsTo("bracket") && focusField(e, bracketSelect.current)}>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <TriangleAlert aria-hidden className="size-5 text-warning" />
              Deck Bracket {bracketWarning?.estimated}
            </DialogTitle>
            <DialogDescription>
              Your deck is above your selected bracket. We will reduce its power level to your selected Bracket (Bracket{" "}
              {bracketWarning?.chosen}).
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={backToForm}>
              Cancel
            </Button>
            <Button type="button" className="lit" onClick={() => bracketWarning && onProceed(bracketWarning.deck)}>
              Proceed
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={budgetWarning !== null} onOpenChange={(open) => !open && backToForm()}>
        <DialogContent
          onCloseAutoFocus={(e) =>
            returnsTo("budget") &&
            focusField(e, form.current?.querySelector<HTMLElement>(`input[aria-label="${SPEND_FIELD_LABEL}"]`) ?? null)
          }
        >
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <TriangleAlert aria-hidden className="size-5 text-warning" />
              Over budget
            </DialogTitle>
            <DialogDescription>
              Cards you don&apos;t own cost {formatUsd(budgetWarning?.costUsd ?? 0)}, prices
              {asOfSuffix(budgetWarning?.asOf)}, over your {formatUsd(budgetWarning?.spendUsd ?? 0)} budget.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={backToForm}>
              Cancel
            </Button>
            <Button
              type="button"
              className="lit"
              onClick={() => {
                if (!budgetWarning) return;
                const { deck, costUsd } = budgetWarning;
                // Whole dollars, so the new budget reads as a round amount and still covers the cents.
                tool.changeBudget({ ...tool.budget, spendUsd: Math.ceil(costUsd) });
                onRaise(deck.analysis);
              }}
            >
              Raise to {formatUsd(Math.ceil(budgetWarning?.costUsd ?? 0))}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
