import { useId } from "react";
import type { CardId, CardSummary } from "@mtg/core/contract";
import { limitOver } from "@mtg/core/commander";
import { BRACKET_LINE, type DeckStatsReport } from "@mtg/core/journey";
import { Check, TriangleAlert, X } from "lucide-react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { PHONE_HIT_AREA, SUBSECTION_TITLE, TEXT_LINK } from "@/lib/constants";
import { Mark } from "../deck-stats/level";
import { TopDeckCredit } from "../topdeck-credit";

/** Where the deck stands against the bracket asked, the limits it uses and the combos it holds. */
export function ReviewBracket({
  bracket,
  tournamentTargets,
  cards,
  onFind,
  combosAction,
}: {
  bracket: DeckStatsReport["bracket"];
  /** The verdict already credits TopDeck.gg when the targets are its tournament decks'. */
  tournamentTargets: boolean;
  /** Names for combo pieces. */
  cards: ReadonlyMap<CardId, CardSummary>;
  onFind: ((key: string) => void) | null;
  combosAction: { label: string; onSelect: () => void } | null;
}) {
  const heading = useId();
  const under = bracket.state === "under";
  const over = bracket.state === "over";
  return (
    <section aria-labelledby={heading} className="flex flex-col gap-3 border-t border-seam pt-4">
      <div className="flex items-baseline gap-2">
        <h3 id={heading} className={cn(SUBSECTION_TITLE, "flex-1")}>
          Bracket
        </h3>
        <span className="text-xs text-muted-foreground">Estimated</span>
      </div>
      <p className="flex items-center gap-2">
        {under ? (
          <TriangleAlert aria-hidden className="size-5 shrink-0 text-warning" />
        ) : over ? (
          <X aria-hidden className="size-5 shrink-0 text-destructive" />
        ) : (
          <Check aria-hidden className="size-5 shrink-0 text-success" />
        )}
        {/* Never how the deck plays as a number: the row says where it stands against the bracket asked. */}
        <span className="font-semibold">
          {under ? "Under" : over ? "Over" : "Fits"} bracket {bracket.chosen}
        </span>
      </p>
      {bracket.limits.length > 0 && (
        <ul aria-label="Bracket limits" className="flex flex-col divide-y divide-seam border-y border-seam text-sm">
          {bracket.limits.map((use) => {
            const exceeded = limitOver(use);
            return (
              <li key={use.key} className="flex min-h-9 items-center gap-2">
                <Mark state={exceeded ? "off" : "ok"} />
                <span className="flex-1">{use.label}</span>
                <span className={cn("font-mono", exceeded && "text-destructive")}>
                  {use.count}
                  {use.limit !== null && <span className="text-muted-foreground"> of {use.limit}</span>}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {/* "Under" is the power reading, from TopDeck.gg's tournament decks. */}
      {under && !tournamentTargets && <TopDeckCredit />}
      {over && onFind && (
        <Button type="button" variant="outline" size="lg" className="self-start" onClick={() => onFind(BRACKET_LINE)}>
          Find a trade
        </Button>
      )}
      {bracket.combos.length > 0 && (
        <ul aria-label="Combos in your deck" className="flex flex-col divide-y divide-seam text-sm">
          {bracket.combos.map((combo) => (
            <li key={combo.id} className="flex flex-col gap-0.5 py-2 first:pt-0 last:pb-0">
              <span className="font-semibold">{combo.results[0] ?? "Combo"}</span>
              <span className="text-xs text-muted-foreground">
                {combo.pieceIds.map((id) => cards.get(id)?.name ?? "Unknown card").join(" + ")}
                {combo.alsoNeeded.length > 0 ? ` + ${combo.alsoNeeded.join(", ")}` : ""}
              </span>
              <a href={combo.url} target="_blank" rel="noreferrer" className={cn(TEXT_LINK, PHONE_HIT_AREA, "self-start text-xs")}>
                Commander Spellbook
              </a>
            </li>
          ))}
        </ul>
      )}
      {combosAction && (
        <Button type="button" variant="outline" size="lg" className="self-start" onClick={combosAction.onSelect}>
          {combosAction.label}
        </Button>
      )}
    </section>
  );
}
