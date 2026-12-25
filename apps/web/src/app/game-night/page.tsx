import type { Metadata } from "next";
import { GameNight } from "@/components/game-night/game-night";
import { GAME_NIGHT_HREF } from "@/lib/constants";
import { shareMetadata } from "@/lib/share-metadata";

const TITLE = "Game Night: Commander decks for the whole table";
const DESCRIPTION =
  "Deal two to four full Commander (EDH) decks from your own Magic: The Gathering collection, all built at the same time, and let your friends pick.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: GAME_NIGHT_HREF },
  ...shareMetadata({ title: TITLE, description: DESCRIPTION }),
};

export default function GameNightPage() {
  return <GameNight />;
}
