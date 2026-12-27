"use client";

import { useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import type { Route } from "next";
import type { CardId, CardSummary } from "@mtg/core/contract";
import { cn } from "cn";
import { SourceLinks } from "@/components/cards/deck-sources";
import { PocketGrid, type PocketItem } from "@/components/cards/pocket-grid";
import { Sheet } from "@/components/ui/sheet";
import { getApis } from "@/lib/api/client";
import { reportClientError } from "@/lib/client-error-report";
import { displayName } from "@/lib/cards";
import {
  BUILD_POPULAR_TILES,
  buildCommanderHref,
  CHOICE_COLUMNS,
  DISCOVER_HREF,
  PHONE_HIT_AREA,
  SECTION_TITLE,
  TEXT_LINK,
} from "@/lib/constants";
import { formatDeckCount } from "@/lib/labels";
import type { BuildPopular, PopularCommander } from "@/lib/server/commander-index";
import { readCollectionMode } from "./use-deck-tool";

/**
 * Fewer popular commanders owned than this and the section keeps the most-built list: fewer than two rows on a phone
 * reads as a gap (owner, 2026-12-19).
 */
const MIN_OWNED_TILES = 6;

/** One tile: the key's address, its commanders (the first one's card shows) and its deck count. */
interface Tile {
  slug: string;
  commanders: CardSummary[];
  deckCount: number;
}

const tileOf = (entry: PopularCommander): Tile => ({
  slug: entry.slug,
  commanders: entry.partnerCard ? [entry.card, entry.partnerCard] : [entry.card],
  deckCount: entry.deckCount,
});

/**
 * The build start's Popular commanders: the most-built commanders (the /commanders hub's order), each a real link to
 * Build with it picked, so the page's HTML carries them for crawlers. A plain click picks the commander, or both of a
 * pair, in place (`onPick`), the way a `?commander=` link does.
 *
 * A player whose collection was on at their last visit ("Use my collection", remembered in this browser) sees the
 * most-built commanders they own every card of instead, once their collection's copies are in (`owned`). That is
 * decided once per page load: flipping the switch afterwards leaves the tiles as they are. With fewer than
 * `MIN_OWNED_TILES` owned, the most-built list stays.
 *
 * The hook lives with the deck tool, so the decision survives a pick, a build and a Change.
 */
export function useOwnedPopular(
  popular: BuildPopular | null,
  /** The collection's copies per card; null while they load and without a collection. */
  owned: ReadonlyMap<CardId, number> | null,
): Tile[] | null {
  // The setting as this page load found it; only ever read in the effect below, after hydration.
  const [collectionAtLoad] = useState(() => readCollectionMode() !== "off");
  const [ownedTiles, setOwnedTiles] = useState<Tile[] | null>(null);
  const decided = useRef(false);

  useEffect(() => {
    if (decided.current || owned === null || popular === null) return;
    decided.current = true;
    if (!collectionAtLoad) return;
    const keys = popular.pool.filter((key) => key.ids.every((id) => (owned.get(id) ?? 0) > 0)).slice(0, BUILD_POPULAR_TILES);
    if (keys.length < MIN_OWNED_TILES) return;
    // The default tiles' cards are here already; the rest come in one read.
    const cards = new Map(
      popular.commanders
        .flatMap(tileOf)
        .flatMap((tile) => tile.commanders)
        .map((card) => [card.id, card]),
    );
    const missing = [...new Set(keys.flatMap((key) => key.ids))].filter((id) => !cards.has(id));
    void (async () => {
      if (missing.length > 0) {
        const result = await getApis()
          .catalog.collectionCards({ cardIds: missing, setCodes: [] })
          .catch((error: unknown) => {
            reportClientError("deck.popularCommanders", error);
            return null;
          });
        // The most-built list stays when the cards can't be read.
        if (!result?.ok) {
          if (result) reportClientError("deck.popularCommanders", new Error(result.error.message), { code: result.error.code });
          return;
        }
        for (const { card } of result.data.cards) cards.set(card.id, card);
      }
      const tiles = keys.flatMap((key): Tile[] => {
        const commanders = key.ids.map((id) => cards.get(id));
        return commanders.every((card): card is CardSummary => card !== undefined)
          ? [{ slug: key.slug, commanders, deckCount: key.deckCount }]
          : [];
      });
      if (tiles.length >= MIN_OWNED_TILES) setOwnedTiles(tiles);
    })();
  }, [owned, collectionAtLoad, popular]);

  return ownedTiles;
}

/** The section: the player's own popular commanders (`useOwnedPopular`), or the most-built ones. */
export function PopularCommanders({
  popular,
  ownedTiles,
  onPick,
  className,
}: {
  popular: BuildPopular;
  ownedTiles: Tile[] | null;
  onPick: (commanders: CardSummary[]) => void;
  className?: string;
}) {
  const headingId = useId();
  const tiles = ownedTiles ?? popular.commanders.map(tileOf);
  if (tiles.length === 0) return null;
  const byHref = new Map(tiles.map((tile) => [buildCommanderHref(tile.slug) as string, tile]));
  const items = tiles.map((tile): PocketItem => ({
    card: tile.commanders[0]!,
    href: buildCommanderHref(tile.slug),
    caption: (
      <span className="flex flex-col items-start gap-0.5">
        {tile.commanders[1] && <span>with {displayName(tile.commanders[1])}</span>}
        <span className="font-mono text-muted-foreground">{formatDeckCount(tile.deckCount)}</span>
      </span>
    ),
  }));

  return (
    <Sheet aria-labelledby={headingId} className={cn("flex flex-col gap-2", className)}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 id={headingId} className={SECTION_TITLE}>
          {ownedTiles ? "Popular in your collection" : "Popular commanders"}
        </h2>
        <Link href={DISCOVER_HREF as Route} className={cn(TEXT_LINK, PHONE_HIT_AREA, "text-sm")}>
          See what your cards can build
        </Link>
      </div>
      <PocketGrid
        label={ownedTiles ? "Most built commanders you own" : "Most built commanders"}
        items={items}
        columns={CHOICE_COLUMNS}
        onFollow={(item) => {
          const tile = item.href === undefined ? undefined : byHref.get(item.href);
          if (tile) onPick(tile.commanders);
        }}
      />
      {/* The deck counts are corpus data: its sources are credited wherever it shows. */}
      <p className="text-xs text-muted-foreground">
        Decks: <SourceLinks topdeck={popular.topdeck} />
      </p>
    </Sheet>
  );
}
