import type { Finish } from "@mtg/core/contract";
import { FinishInk } from "@/components/cards/foil-card";

/**
 * The shiny finish of the copy a tile or row shows ("Foil", "Etched"), or of another copy owned ("Also foil"): a nonfoil
 * shown can otherwise hide a foil in the same pocket.
 */
export function FinishLabel({ shown, owned }: { shown: Finish | undefined; owned: readonly { finish: Finish }[] }) {
  if (shown === "foil" || shown === "etched") return <FinishInk finish={shown}>{shown === "foil" ? "Foil" : "Etched"}</FinishInk>;
  const other = owned.find((copy) => copy.finish !== "nonfoil");
  if (!other) return null;
  return other.finish === "foil" ? <FinishInk finish="foil">Also foil</FinishInk> : <FinishInk finish="etched">Also etched</FinishInk>;
}
