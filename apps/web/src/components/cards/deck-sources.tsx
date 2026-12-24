import { cn } from "cn";
import { TEXT_LINK } from "@/lib/constants";

/**
 * The card and commander page footers' credit for the counted decks: Archidekt always, TopDeck.gg while its tournament
 * decks count (`getCorpusCredits`). A whole sentence: "Deck data shared publicly via Archidekt, TopDeck.gg."
 */
export function DeckSources({ topdeck }: { topdeck: boolean }) {
  return (
    <>
      Deck data shared publicly via{" "}
      <a href="https://archidekt.com" className={TEXT_LINK}>
        Archidekt
      </a>
      {topdeck && (
        <>
          ,{" "}
          <a href="https://topdeck.gg" className={TEXT_LINK}>
            TopDeck.gg
          </a>
        </>
      )}
      .
    </>
  );
}

/**
 * TopDeck.gg's credit as a bare link, for a line that is already there: its terms ask for one wherever its decks count.
 * Every other source is credited on /privacy, which the footer opens ("Credits and legal").
 */
export function TopDeckLink() {
  return (
    <a href="https://topdeck.gg" className={cn(TEXT_LINK, "text-xs text-muted-foreground")}>
      TopDeck.gg
    </a>
  );
}
