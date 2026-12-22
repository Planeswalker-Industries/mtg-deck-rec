import { useId } from "react";
import type { CardId, CardSummary } from "@mtg/core/contract";
import { limitOver, type BracketLimitUse } from "@mtg/core/commander";
import { BRACKET_LINE, type DeckStatsReport } from "@mtg/core/journey";
import { Check, TriangleAlert, X } from "lucide-react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { PHONE_HIT_AREA, SUBSECTION_TITLE, TEXT_LINK } from "@/lib/constants";
import { Mark } from "../deck-stats/level";
import { TopDeckCredit } from "../topdeck-credit";
import { FindButton, type Finder } from "./find-button";

/** "Permanent Fast Mana 1 of 0": each bracket limit the deck uses, against the bracket chosen (T141). */
export function BracketLimitRows({ uses }: { uses: readonly BracketLimitUse[] }) {
  return (
    <ul aria-label="Bracket limits" className="flex flex-col divide-y divide-seam border-y border-seam text-sm">
      {uses.map((use) => {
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
  );
}

/** Each combo in the deck: what it does, its pieces and Commander Spellbook's page for it. */
export function ComboList({
  combos,
  cards,
  label,
}: {
  combos: DeckStatsReport["bracket"]["combos"];
  /** Names for combo pieces. */
  cards: ReadonlyMap<CardId, CardSummary>;
  label: string;
}) {
  return (
    <ul aria-label={label} className="flex flex-col divide-y divide-seam text-sm">
      {combos.map((combo) => (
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
  );
}

/** Where the deck stands against the bracket asked, the limits it uses and the combos it holds. */
export function ReviewBracket({
  bracket,
  tournamentTargets,
  cards,
  find,
  combosAction,
}: {
  bracket: DeckStatsReport["bracket"];
  /** The verdict already credits TopDeck.gg when the targets are its tournament decks'. */
  tournamentTargets: boolean;
  /** Names for combo pieces. */
  cards: ReadonlyMap<CardId, CardSummary>;
  find: Finder | null;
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
      {bracket.limits.length > 0 && <BracketLimitRows uses={bracket.limits} />}
      {/* "Under" is the power reading, from TopDeck.gg's tournament decks. */}
      {under && !tournamentTargets && <TopDeckCredit />}
      {over && find && <FindButton find={find} lineKey={BRACKET_LINE} label="Find a trade" className="self-start" />}
      {bracket.combos.length > 0 && <ComboList combos={bracket.combos} cards={cards} label="Combos in your deck" />}
      {combosAction && (
        <Button type="button" variant="outline" size="lg" className="self-start" onClick={combosAction.onSelect}>
          {combosAction.label}
        </Button>
      )}
    </section>
  );
}
