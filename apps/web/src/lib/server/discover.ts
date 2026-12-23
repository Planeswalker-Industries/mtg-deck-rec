import type { CardId, CommanderMatch, DiscoverResult, PlayedCard } from "@mtg/core/contract";
import type { CollectionCopies } from "@mtg/core/collection";
import {
  averageDeckOwned,
  cardsCovered,
  rankCommanderFits,
  type CollectionFit,
  type DiscoverSettings,
  type OwnedPool,
  type RankedFit,
  type RoleTarget,
} from "@mtg/core/scoring";
import { createAuthClient } from "./auth";
import { fetchCardsById, toCardSummary } from "./cards";
import { loadTwinGroups } from "./collection-availability";
import { loadRoleTargets } from "./recs";
import { loadScoringConfig } from "./scoring-config";
import type { PublicClient } from "./supabase";

/** Commanders returned: two screens of six. Past a dozen the list is a catalog, not a suggestion. */
const MATCHES = 12;
/** Commanders the player already has decks for: a short group after the new ones. */
const BUILT_MATCHES = 6;
/** Owned cards named as the reason for a match. */
const SIGNATURE_CARDS = 5;
/** Asked for beyond those, because a twin standing in for a card is not one the player can be told they own. */
const SIGNATURE_READ = 2 * SIGNATURE_CARDS;
const POPULAR_MISSING = 10;
/**
 * Owned cards per part of the read. A part of this size takes about a quarter of a second locally; signed-out
 * statements stop at 3 seconds. The database holds the number of parts to `serving_limits.discoverParts`.
 */
const OWNED_PER_PART = 1_500;
const MAX_PARTS = 8;

/** Bands `serving_collection_commanders` cuts cards into. */
const BANDS = 10;

type BandRow = [band: number, signature: number, ownedSignature: number, squares: number, plays: number, ownedPlays: number];
type FitRow = [key: number, commander: number, second: number | null, identity: number, decks: number, bands: BandRow[]];
interface CommandersValue {
  pool: [identity: number, band: number, cards: number, owned: number][];
  fits: FitRow[];
}

interface MatchDetails {
  slug: string;
  signature: [card: number, decks: number][];
  popular: [card: number, decks: number][];
  roles: Record<string, number>;
  roleProfile: Record<string, number>;
}

/** A commander's rows by band as the ranking reads them. */
export function fitOf([keyId, first, second, identity, deckCount, bands]: FitRow): CollectionFit {
  const byBand = (at: 1 | 2 | 3) => {
    const out = new Array<number>(BANDS).fill(0);
    for (const row of bands) out[row[0]] = row[at];
    return out;
  };
  const total = (at: 4 | 5) => bands.reduce((sum, row) => sum + row[at], 0);
  return {
    keyId,
    commanders: second === null ? [first] : [first, second],
    identity,
    deckCount,
    signature: byBand(1),
    ownedSignature: byBand(2),
    signatureSquares: byBand(3),
    plays: total(4),
    ownedPlays: total(5),
  };
}

/** Roles the collection is short of against the commander's average deck, in the order the site lists roles. */
export function shortRolesOf(
  details: Pick<MatchDetails, "roles" | "roleProfile">,
  targets: readonly RoleTarget[],
): CommanderMatch["shortRoles"] {
  return targets.flatMap(({ roleId, label }) => {
    const average = Math.round(details.roleProfile[roleId] ?? 0);
    const owned = details.roles[roleId] ?? 0;
    return owned < average ? [{ roleId, label, owned, average }] : [];
  });
}

/** Every owned commander's fit, read in parts at once so that no statement runs long. */
async function readFits(db: PublicClient, covered: readonly number[]): Promise<{ fits: CollectionFit[]; pool: OwnedPool[] }> {
  const parts = Math.min(MAX_PARTS, Math.max(1, Math.ceil(covered.length / OWNED_PER_PART)));
  const results = await Promise.all(
    Array.from({ length: parts }, (_, part) =>
      db.rpc("serving_collection_commanders", { p_owned: [...covered], p_part: part, p_parts: parts }),
    ),
  );
  const values = results.map(({ data, error }) => {
    if (error) throw new Error(`Loading a collection's commanders failed: ${error.message}`);
    return data as unknown as CommandersValue;
  });
  return {
    fits: values.flatMap((value) => value.fits.map(fitOf)),
    // Every part counts the same cards.
    pool: (values[0]?.pool ?? []).map(([identity, band, cards, owned]) => ({ identity, band, cards, owned })),
  };
}

const commandersKey = (ids: readonly number[]) => [...ids].sort((a, b) => a - b).join("+");

/** The commanders of the signed-in player's saved decks, as `commandersKey`s; empty when nobody is signed in. */
async function savedCommanders(): Promise<Set<string>> {
  const db = await createAuthClient();
  const { data } = await db.auth.getClaims();
  const userId = data?.claims?.sub;
  if (!userId) return new Set();
  // By owner explicitly: row-level security alone would return every public deck.
  const decks = await db.from("decks").select("commander_1, commander_2").eq("user_id", userId);
  if (decks.error) throw new Error(`Loading the player's commanders failed: ${decks.error.message}`);
  return new Set(decks.data.map((d) => commandersKey([d.commander_1, d.commander_2].filter((id): id is number => id !== null))));
}

/** The commanders a page shows: the best new ones, then the best of those the player has decks for. */
export function pickMatches(ranked: readonly RankedFit[], built: ReadonlySet<string>): { fresh: RankedFit[]; built: RankedFit[] } {
  const isBuilt = (r: RankedFit) => built.has(commandersKey(r.fit.commanders));
  // The score alone decides who is listed; within the list, those that stand out come first, each part in score order.
  const grouped = (list: readonly RankedFit[]) => [...list.filter((r) => r.standsOut), ...list.filter((r) => !r.standsOut)];
  return {
    fresh: grouped(ranked.filter((r) => !isBuilt(r)).slice(0, MATCHES)),
    built: grouped(ranked.filter(isBuilt).slice(0, BUILT_MATCHES)),
  };
}

/**
 * The commanders a collection suits (`rankCommanderFits`), from the decks each one's players have built. Three rounds,
 * where the other recommendations take one: which commanders to show is only known once every owned one is ranked, and
 * their cards' rows once those are read.
 */
export async function getDiscover(db: PublicClient, collection: CollectionCopies): Promise<DiscoverResult> {
  const [twins, scoring, targets, saved] = await Promise.all([
    loadTwinGroups(db),
    loadScoringConfig(),
    loadRoleTargets(db),
    savedCommanders(),
  ]);
  if (!scoring.discover) throw new Error("app_config.scoring has no discover settings.");
  const settings: DiscoverSettings = scoring.discover;
  const covered = cardsCovered(collection.owned, twins);
  const { fits, pool } = await readFits(db, covered);
  // A twin standing in for a commander is not that commander.
  const owned = fits.filter((fit) => fit.commanders.every((id) => (collection.owned.get(id) ?? 0) > 0));
  const picked = pickMatches(rankCommanderFits(owned, pool, settings), saved);
  const shown = [...picked.fresh, ...picked.built];
  if (shown.length === 0) return { matches: [], built: [], considered: owned.length };

  const { data, error } = await db.rpc("serving_commander_matches", {
    p_key_ids: shown.map((r) => r.fit.keyId),
    p_owned: covered,
    p_signature: SIGNATURE_READ,
    p_popular: POPULAR_MISSING,
  });
  if (error) throw new Error(`Loading the matches' cards failed: ${error.message}`);
  const details = new Map(
    Object.entries((data ?? {}) as unknown as Record<string, MatchDetails>).map(([key, value]) => [Number(key), value]),
  );
  const signatureOf = (d: MatchDetails) => d.signature.filter(([id]) => (collection.owned.get(id) ?? 0) > 0).slice(0, SIGNATURE_CARDS);
  const rows = await fetchCardsById(db, [
    ...shown.flatMap((r) => r.fit.commanders),
    ...[...details.values()].flatMap((d) => [...signatureOf(d), ...d.popular].map(([id]) => id)),
  ]);
  const cards = (list: readonly [card: number, decks: number][]): PlayedCard[] =>
    list.flatMap(([id, decksWith]) => {
      const row = rows.get(id as CardId);
      return row ? [{ card: toCardSummary(row), decksWith }] : [];
    });
  const matchOf = ({ fit, standsOut }: RankedFit): CommanderMatch[] => {
    const d = details.get(fit.keyId);
    const commanders = fit.commanders.flatMap((id) => {
      const row = rows.get(id);
      return row ? [toCardSummary(row)] : [];
    });
    // A commander the catalog has since dropped has no card to show.
    if (!d || commanders.length !== fit.commanders.length) return [];
    return [
      {
        slug: d.slug,
        commanders,
        deckCount: fit.deckCount,
        standsOut,
        averageDeck: averageDeckOwned(fit),
        signature: cards(signatureOf(d)),
        popularMissing: cards(d.popular),
        shortRoles: shortRolesOf(d, targets),
      },
    ];
  };
  return { matches: picked.fresh.flatMap(matchOf), built: picked.built.flatMap(matchOf), considered: owned.length };
}
