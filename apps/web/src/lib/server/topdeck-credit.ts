import { logError } from "@/lib/server/error-log";
import { getCorpusCredits } from "@/lib/server/recs-cache";

/**
 * Whether the deck tool credits TopDeck.gg, whose decks may count in the play rates. A failed read credits it anyway: a
 * credit too many is harmless, a missing one isn't.
 */
export const creditsTopdeck = (): Promise<boolean> =>
  getCorpusCredits().then(
    ({ topdeck }) => topdeck,
    (error: unknown) => {
      logError({ area: "deck.page.credits", error, level: "warning" });
      return true;
    },
  );
