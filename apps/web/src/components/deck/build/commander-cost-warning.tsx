"use client";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { formatUsd } from "@/lib/format";
import type { CommanderCost } from "./use-commander-cost";

/**
 * Under the build start's amounts: the commander costs more of them than a whole deck can bear, with the number and one
 * tap to a limit that works. Build deck stays as it was.
 */
export function CommanderCostWarning({ cost, onRaise }: { cost: CommanderCost; onRaise: (spendUsd: number) => void }) {
  const { names, count, priceUsd, alone, raiseToUsd } = cost;
  const price = formatUsd(priceUsd);
  return (
    <Alert variant="warning">
      <AlertTitle className="font-semibold">
        {alone
          ? `${names} alone ${count > 1 ? "are" : "is"} ${price}.`
          : `${names} at ${price} ${count > 1 ? "leave" : "leaves"} too little for a whole deck.`}
      </AlertTitle>
      {raiseToUsd !== null && (
        <AlertDescription>
          <Button type="button" variant="outline" size="lg" className="mt-1" onClick={() => onRaise(raiseToUsd)}>
            Raise to {formatUsd(raiseToUsd)}
          </Button>
        </AlertDescription>
      )}
    </Alert>
  );
}
