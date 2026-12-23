import type { CommanderKeyRef, CorpusConfidence } from "@mtg/core/contract";
import { BRACKET_BANDS, type BracketBand } from "@mtg/core/commander";
import {
  pageEvidence,
  parseBracketCounts,
  parseCorpusSettings,
  pickCorpusSources,
  sourcesBandCounts,
  sourcesConfidence,
  sourcesGroups,
  sumBracketBands,
  type BracketBandCounts,
  type CardPlayRates,
  type CorpusKey,
  type CorpusSettings,
  type CorpusSource,
  type GroupProfile,
  type KeyGroupStats,
  type Profile,
  type ProfilePrior,
} from "@mtg/core/scoring";
import { cachedConfig } from "./config-cache";
import { loadScoringConfig } from "./scoring-config";
import type { PublicClient } from "./supabase";

type DeckMonths = Record<string, number>;

/** A Commander deck has one commander or a partner pair, so more ids than this is not a deck we can key a page by. */
const MAX_COMMANDERS = 2;

export interface CommanderCorpus {
  /** False until the corpus has been aggregated; then no card gets a corpus signal. */
  available: boolean;
  settings: CorpusSettings;
  /** The deck's own commander key, when that commander (or pair) has corpus decks. */
  keyId: number | null;
  /**
   * A commander key exists for exactly these commanders, decks or not. The precompute worker scores every such key and
   * every commander on its own; a pair without one is combined from its partners' totals (serving.ts).
   */
  exactKey: boolean;
  slug: string | null;
  /** Keys whose decks count for this deck, with their weights: see `pickCorpusSources`. */
  sources: CorpusSource[];
  sourceKeyIds: number[];
  /** Decks with exactly these commanders. */
  ownDeckCount: number;
  /** Other decks led by one of these commanders, borrowed at `settings.partnerPoolWeight` each. */
  borrowedDeckCount: number;
  /** Own decks plus borrowed decks at their weight: what confidence and the commander share are judged on. */
  effectiveDeckCount: number;
  /** Average cards per deck in each tracked role (by role tag id), across those decks at their weights. */
  roleProfile: Record<string, number>;
  /** Average nonland cards per deck at each mana value bucket, the same way (T062). */
  curveProfile: Profile;
  /** EDHREC's role and curve profile for exactly these commanders, when they have a page (T062). */
  prior: ProfilePrior | null;
  /** Lands per deck, basics included, the same way; null when no source deck says (T062, read by builds). */
  landCount: number | null;
  /** Basic lands per deck, the same way. */
  basicLandCount: number | null;
  /** The source keys' decks per bracket band [low, mid, high, cedh] at their weights (T114, T139); null while any is unfilled. */
  bandDeckCounts: BracketBandCounts | null;
  /** Corpus decks per bracket band over every colour identity; null while any identity is unfilled. */
  globalBandDeckCounts: BracketBandCounts | null;
  /** Corpus decks per bracket band of each colour identity, indexed by identity bitmask (T139); null when unread. */
  identityBandDeckCounts: (BracketBandCounts | null)[] | null;
  /**
   * The source keys' decks per bracket group, weighted as the profiles above (T143); set only when the band rows were
   * read (`scoring.corpus.bandTargets` on). Targets and Build's aims read them; ranking never does.
   */
  groups?: Partial<Record<BracketBand, GroupProfile>>;
  confidence: CorpusConfidence;
}

/** A card's play rates under the deck's commanders (`@mtg/core` `CardPlayRates`). */
export type CardCorpus = CardPlayRates;

function parseNumberRecord(value: unknown): DeckMonths {
  if (typeof value !== "object" || value === null) return {};
  return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, number] => typeof entry[1] === "number"));
}

/** The deck counts and confidence a CommanderKeyRef reports for this corpus. */
export function commanderKeyCounts(
  corpus: CommanderCorpus | null,
): Pick<CommanderKeyRef, "deckCount" | "borrowedDeckCount" | "confidence"> {
  if (!corpus) return { deckCount: 0, confidence: "none" };
  return {
    deckCount: corpus.ownDeckCount,
    ...(corpus.borrowedDeckCount > 0 ? { borrowedDeckCount: corpus.borrowedDeckCount } : {}),
    confidence: corpus.confidence,
  };
}

/** The corpus settings and whether any stats exist yet: read per server instance at most once a minute. */
export interface CorpusConfig {
  settings: CorpusSettings;
  /** False until the corpus has been aggregated. */
  available: boolean;
}

export function loadCorpusConfig(db: PublicClient): Promise<CorpusConfig> {
  return cachedConfig("corpus", async () => {
    const [configResult, probeResult] = await Promise.all([
      db.rpc("get_public_config", { p_key: "corpus" }),
      db.from("card_global_stats").select("card_id").limit(1),
    ]);
    if (configResult.error) throw new Error(`Loading corpus settings failed: ${configResult.error.message}`);
    if (probeResult.error) throw new Error(`Checking the corpus failed: ${probeResult.error.message}`);
    return { settings: parseCorpusSettings(configResult.data), available: probeResult.data.length > 0 };
  });
}

/**
 * Whether TopDeck.gg's tournament decks count in the corpus (`app_config.corpus.countTopdeckDecks`), so the pages that
 * show corpus numbers credit it. Read beside `parseCorpusSettings`, whose schema strips the key; anything but `true` is off.
 */
export function topdeckCounted(value: unknown): boolean {
  return typeof value === "object" && value !== null && (value as Record<string, unknown>).countTopdeckDecks === true;
}

/** The TopDeck switch from `app_config.corpus`, uncached: callers cache it (`getCorpusCredits`). */
export async function loadTopdeckCounted(db: PublicClient): Promise<boolean> {
  const { data, error } = await db.rpc("get_public_config", { p_key: "corpus" });
  if (error) throw new Error(`Loading corpus settings failed: ${error.message}`);
  return topdeckCounted(data);
}

/**
 * Each colour identity's corpus decks (corpus_identity_stats): per month, per bracket band (indexed by identity bitmask,
 * null where unfilled), and per band summed over them all.
 */
interface IdentityStats {
  months: Map<number, DeckMonths>;
  bands: (BracketBandCounts | null)[];
  globalBands: BracketBandCounts | null;
}

/** Colour identities, as bitmasks of the five colours. */
const IDENTITY_COUNT = 32;

/** corpus_identity_stats in one read, cached like the settings; the months and band readers below share it. */
function loadIdentityStats(db: PublicClient): Promise<IdentityStats> {
  return cachedConfig("corpus-identity-stats", async () => {
    const { data, error } = await db.from("corpus_identity_stats").select("color_identity, deck_months, bracket_counts");
    if (error) throw new Error(`Loading corpus deck counts failed: ${error.message}`);
    const bands: (BracketBandCounts | null)[] = Array.from({ length: IDENTITY_COUNT }, () => null);
    for (const r of data) bands[r.color_identity] = parseBracketCounts(r.bracket_counts);
    return {
      months: new Map(data.map((r) => [r.color_identity, parseNumberRecord(r.deck_months)])),
      bands,
      globalBands: data.length > 0 ? sumBracketBands(data.map((r) => parseBracketCounts(r.bracket_counts))) : null,
    };
  });
}

/** Decks per month for each colour identity, for cards no deck runs. */
export async function loadIdentityMonths(db: PublicClient): Promise<Map<number, DeckMonths>> {
  return (await loadIdentityStats(db)).months;
}

/** A commander key involving the deck's commanders, with its stats (none once its decks are gone). */
export interface CommanderKeyRow {
  id: number;
  slug: string;
  commander_1: number;
  commander_2: number | null;
  color_identity: number;
  commander_stats: {
    deck_count: number;
    deck_months: unknown;
    role_profile: unknown;
    curve_profile: unknown;
    land_count: number | null;
    basic_land_count: number | null;
    bracket_counts: unknown;
  } | null;
  /** The key's rows per bracket group (T143): present only when read with the switch on. */
  commander_band_stats?: CommanderBandRow[];
}

/** One key's decks in one bracket group (`commander_band_stats`), as read. */
export interface CommanderBandRow {
  band: string;
  deck_count: number;
  role_profile: unknown;
  curve_profile: unknown;
  type_profile: unknown;
  land_count: number | null;
  basic_land_count: number | null;
}

const KEY_COLUMNS = "id, slug, commander_1, commander_2, color_identity";
const STATS_EMBED = "commander_stats(deck_count, deck_months, role_profile, curve_profile, land_count, basic_land_count, bracket_counts)";
/**
 * The band rows ride the same read only with the switch on: a preview of develop runs against main's schema, where the
 * table may not exist yet, and its switch is off there.
 */
const BAND_EMBED = "commander_band_stats(band, deck_count, role_profile, curve_profile, type_profile, land_count, basic_land_count)";

/** What `readCommanderKeys` selects: today's columns, plus the band rows with the switch on. */
export const commanderKeysSelect = (bandTargets: boolean): string =>
  [KEY_COLUMNS, STATS_EMBED, ...(bandTargets ? [BAND_EMBED] : [])].join(", ");

const isBand = (band: string): band is BracketBand => (BRACKET_BANDS as readonly string[]).includes(band);

/** A key's band rows parsed for `sourcesGroups`; unknown bands are skipped. */
export function keyGroupStats(rows: readonly CommanderBandRow[]): KeyGroupStats[] {
  return rows.flatMap((r) =>
    isBand(r.band)
      ? [
          {
            band: r.band,
            deckCount: r.deck_count,
            roleProfile: parseNumberRecord(r.role_profile),
            curveProfile: parseNumberRecord(r.curve_profile),
            typeProfile: parseNumberRecord(r.type_profile),
            landCount: r.land_count,
            basicLandCount: r.basic_land_count,
          },
        ]
      : [],
  );
}

/**
 * Every key either commander leads or shares, with its stats, in one read (the stats are embedded through their key).
 * In id order, as the precompute worker reads them, so borrowed sources are summed in the same order everywhere.
 */
async function readCommanderKeys(db: PublicClient, ids: readonly number[], bandTargets: boolean): Promise<CommanderKeyRow[]> {
  if (ids.length === 0 || ids.length > MAX_COMMANDERS) return [];
  const idList = ids.join(",");
  const { data, error } = await db
    .from("commander_keys")
    .select(commanderKeysSelect(bandTargets))
    .or(`commander_1.in.(${idList}),commander_2.in.(${idList})`)
    .order("id");
  if (error) throw new Error(`Loading commander keys failed: ${error.message}`);
  return data as unknown as CommanderKeyRow[];
}

/**
 * The corpus decks that describe these commanders, from their keys: their own key, borrowing from other pairings when
 * it has too few (pickCorpusSources). Pure, so both read paths and the tests build it the same way.
 */
export function commanderCorpusFrom(
  commanderIds: readonly number[],
  keys: readonly CommanderKeyRow[],
  config: CorpusConfig,
  globalBandDeckCounts: BracketBandCounts | null = null,
  identityBandDeckCounts: (BracketBandCounts | null)[] | null = null,
): CommanderCorpus {
  const ids = [...new Set(commanderIds)].sort((a, b) => a - b);
  const { settings, available } = config;
  const exactKey = keys.some((k) => k.commander_1 === ids[0] && k.commander_2 === (ids[1] ?? null));
  const none: CommanderCorpus = {
    available,
    settings,
    keyId: null,
    exactKey,
    slug: null,
    sources: [],
    sourceKeyIds: [],
    ownDeckCount: 0,
    borrowedDeckCount: 0,
    effectiveDeckCount: 0,
    roleProfile: {},
    curveProfile: {},
    prior: null,
    landCount: null,
    basicLandCount: null,
    bandDeckCounts: null,
    globalBandDeckCounts,
    identityBandDeckCounts,
    confidence: "none",
  };
  if (!available || keys.length === 0) return none;

  const statsByKey = new Map(keys.map((k) => [k.id, k.commander_stats]));
  // Read with the switch on when any key carries its band rows (an empty list included).
  const bandsRead = keys.some((k) => k.commander_band_stats !== undefined);
  const bandsByKey = new Map(keys.map((k) => [k.id, keyGroupStats(k.commander_band_stats ?? [])]));
  const corpusKeys = keys.map((k): CorpusKey => ({
    id: k.id,
    commander1: k.commander_1,
    commander2: k.commander_2,
    identity: k.color_identity,
    deckCount: k.commander_stats?.deck_count ?? 0,
    deckMonths: parseNumberRecord(k.commander_stats?.deck_months),
  }));
  const picked = pickCorpusSources(ids, corpusKeys, settings);
  if (picked.sources.length === 0) return none;

  const weighted = (profileOf: (stats: CommanderKeyRow["commander_stats"]) => unknown) =>
    sourcesProfile(picked.sources, picked.effectiveDeckCount, (keyId) => profileOf(statsByKey.get(keyId) ?? null));
  const roleProfile = weighted((s) => s?.role_profile);
  // A per-deck count over the sources that have one, at their weights.
  const average = (valueOf: (stats: NonNullable<CommanderKeyRow["commander_stats"]>) => number | null) => {
    let total = 0;
    let decks = 0;
    for (const source of picked.sources) {
      const stats = statsByKey.get(source.id);
      const value = stats ? valueOf(stats) : null;
      if (value === null) continue;
      total += value * source.deckCount * source.weight;
      decks += source.deckCount * source.weight;
    }
    return decks > 0 ? total / decks : null;
  };
  return {
    available,
    settings,
    keyId: picked.own?.id ?? null,
    exactKey,
    slug: keys.find((k) => k.id === picked.own?.id)?.slug ?? null,
    sources: picked.sources,
    sourceKeyIds: picked.sources.map((s) => s.id),
    ownDeckCount: picked.ownDeckCount,
    borrowedDeckCount: picked.borrowedDeckCount,
    effectiveDeckCount: picked.effectiveDeckCount,
    roleProfile,
    curveProfile: weighted((s) => s?.curve_profile),
    prior: null,
    landCount: average((s) => s.land_count),
    basicLandCount: average((s) => s.basic_land_count),
    bandDeckCounts: sourcesBandCounts(picked.sources, (keyId) => parseBracketCounts(statsByKey.get(keyId)?.bracket_counts)),
    globalBandDeckCounts,
    identityBandDeckCounts,
    ...(bandsRead ? { groups: sourcesGroups(picked.sources, (keyId) => bandsByKey.get(keyId) ?? []) } : {}),
    confidence: sourcesConfidence(picked, settings),
  };
}

/**
 * A per-deck profile over a corpus's source keys: each key's averages weighted by its decks at their weight, so own and
 * borrowed decks count as they do for play rates. `profileOf` reads a key's stored profile (jsonb, unparsed).
 */
export function sourcesProfile(
  sources: readonly CorpusSource[],
  effectiveDeckCount: number,
  profileOf: (keyId: number) => unknown,
): Record<string, number> {
  const totals: Record<string, number> = {};
  for (const source of sources) {
    for (const [key, average] of Object.entries(parseNumberRecord(profileOf(source.id)))) {
      totals[key] = (totals[key] ?? 0) + average * source.deckCount * source.weight;
    }
  }
  return Object.fromEntries(Object.entries(totals).map(([key, total]) => [key, total / Math.max(effectiveDeckCount, 1)]));
}

/** EDHREC's profiles for exactly these commanders (`serving_commander_profile`), with the decks they rest on. */
async function readCommanderProfile(
  db: PublicClient,
  ids: readonly number[],
  settings: Promise<CorpusConfig>,
): Promise<ProfilePrior | null> {
  if (ids.length === 0 || ids.length > MAX_COMMANDERS) return null;
  const { data, error } = await db.rpc("serving_commander_profile", { p_commander_ids: [...ids] });
  if (error) throw new Error(`Loading the commander's profile failed: ${error.message}`);
  const value = data as { roles?: unknown; curve?: unknown; decks?: unknown } | null;
  if (!value || typeof value.decks !== "number") return null;
  const evidence = pageEvidence({ deckCount: value.decks, floor: 0 }, (await settings).settings);
  return { roles: parseNumberRecord(value.roles), curve: parseNumberRecord(value.curve), evidence };
}

/**
 * Finds the corpus decks that describe a deck's commander (or partner pair), borrowing from other pairings when it has
 * too few. One read: the settings come from the per-instance cache.
 */
export async function loadCommanderCorpus(db: PublicClient, commanderIds: readonly number[]): Promise<CommanderCorpus> {
  const ids = [...new Set(commanderIds)].sort((a, b) => a - b);
  const config = loadCorpusConfig(db);
  const scoringConfig = loadScoringConfig();
  const [settings, keys, prior, identity] = await Promise.all([
    config,
    scoringConfig.then((scoring) => readCommanderKeys(db, ids, scoring.corpus.bandTargets === true)),
    // Role and curve targets read the profile only behind `skeleton.edhrecPrior` (T068).
    scoringConfig.then((scoring) => (scoring.skeleton.edhrecPrior ? readCommanderProfile(db, ids, config) : null)),
    loadIdentityStats(db),
  ]);
  return { ...commanderCorpusFrom(ids, keys, settings, identity.globalBands, identity.bands), prior };
}
