import { useId } from "react";
import type { StatLine } from "@mtg/core/journey";
import { SUBSECTION_TITLE } from "@/lib/constants";
import { ColoursHelp } from "./colours-help";
import type { Finder } from "./find-button";
import { StatRows, type CardsFor } from "./fundamentals";

/** Each colour's sources against the least it needs. A minimum: more is never a problem. */
export function ManaSources({
  lines,
  cardsFor,
  find,
  help,
}: {
  lines: readonly StatLine[];
  cardsFor: CardsFor;
  find: Finder | null;
  /** The estimate's (?) goes here when no hard-to-cast part below carries it. */
  help: boolean;
}) {
  const heading = useId();
  if (lines.length === 0) return null;
  return (
    <section aria-labelledby={heading} className="flex flex-col gap-2">
      <div className="flex items-center gap-2">
        <h3 id={heading} className={`${SUBSECTION_TITLE} flex-1`}>
          Mana sources
        </h3>
        {help && <ColoursHelp />}
      </div>
      <p className="text-sm text-muted-foreground">Sources of each colour, to cast your spells on time. An estimate.</p>
      <StatRows label="Mana sources" lines={lines} cardsFor={cardsFor} find={find} />
    </section>
  );
}
