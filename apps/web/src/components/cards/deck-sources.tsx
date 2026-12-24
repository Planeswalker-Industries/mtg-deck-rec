import { TEXT_LINK } from "@/lib/constants";

/**
 * The card and commander page footers' credit for the counted decks: Archidekt always, TopDeck.gg while its tournament
 * decks count (`getCorpusCredits`). A whole sentence: "Deck data shared publicly via Archidekt, TopDeck.gg." `short`
 * shares a row with something else: "Deck data: Archidekt, TopDeck.gg".
 */
export function DeckSources({ topdeck, short = false }: { topdeck: boolean; short?: boolean }) {
  return (
    <>
      {short ? "Deck data: " : "Deck data shared publicly via "}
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
      {!short && "."}
    </>
  );
}
