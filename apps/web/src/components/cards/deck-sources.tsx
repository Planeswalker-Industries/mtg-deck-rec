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
 * The same sources as bare links, for a line that is already there and says it is about decks ("From 83 decks ·",
 * "Decks:"): on its own a site's name reads as a way to go there. /privacy says the rest ("Credits and legal").
 */
export function SourceLinks({ topdeck }: { topdeck: boolean }) {
  return (
    <>
      <a href="https://archidekt.com" className={TEXT_LINK}>
        Archidekt
      </a>
      {topdeck && (
        <>
          , <TopDeckLink />
        </>
      )}
    </>
  );
}

/** TopDeck.gg alone, where only its tournament decks are behind what is shown. */
export function TopDeckLink() {
  return (
    <a href="https://topdeck.gg" className={cn(TEXT_LINK, "text-xs text-muted-foreground")}>
      TopDeck.gg
    </a>
  );
}
