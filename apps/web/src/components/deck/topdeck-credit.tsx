import { TopDeckLink } from "@/components/cards/deck-sources";

/** The credit TopDeck.gg's terms ask for, where its tournament decks set the numbers shown. */
export function TopDeckCredit() {
  return (
    <p className="text-xs text-muted-foreground">
      Decks: <TopDeckLink />
    </p>
  );
}
