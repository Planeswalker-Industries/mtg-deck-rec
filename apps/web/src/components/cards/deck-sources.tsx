import { cn } from "cn";
import { TEXT_LINK } from "@/lib/constants";

/**
 * The sources of the counted decks as bare links: Archidekt always, TopDeck.gg while its tournament decks count
 * (`getCorpusCredits`). They go on a line that says it is about decks ("From 83 decks ·", "Decks:"): on its own a site's
 * name reads as a way to go there. /privacy says the rest ("Credits and legal").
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
