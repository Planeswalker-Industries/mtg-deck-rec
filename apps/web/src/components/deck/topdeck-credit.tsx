import { TEXT_LINK } from "@/lib/constants";

export function TopDeckCredit() {
  return (
    <p className="text-xs text-muted-foreground">
      Tournament data from{" "}
      <a href="https://topdeck.gg/" target="_blank" rel="noreferrer" className={TEXT_LINK}>
        TopDeck.gg
      </a>
    </p>
  );
}
