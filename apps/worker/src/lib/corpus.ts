import { corpusCommanders, type CorpusCommanderFacts, type CorpusExclusion } from '@mtg/core/commander';
import type { Bracket, CardId } from '@mtg/core/contract';
import { isFrontLand, parseCorpusSettings, statCardType, type CorpusSettings, type StatCardType } from '@mtg/core/scoring';
import type { ReservedSql, Sql } from './db';

/** Shared by the corpus jobs, so every job counts the same decks. */

export const IDENTITIES = 32;
/** TopDeck.gg's tournament decks in corpus.decks (T113). */
export const TOPDECK_SOURCE = 'topdeck';
/** A TopDeck deck's bracket, by source rather than estimate: tournament play is bracket 5 (owner decision 2026-12-02). */
export const TOPDECK_BRACKET: Bracket = 5;
/** Decks read from corpus.decks per round trip. */
const CORPUS_CURSOR_ROWS = 1000;

/** app_config.corpus: the scoring settings, plus how many cards that left the catalog a counted deck may hold. */
export interface CorpusConfig extends CorpusSettings {
  maxUnresolvedCards: number;
  /** Whether the stats count TopDeck's tournament decks (T113); off until the evaluation passes them. */
  countTopdeckDecks: boolean;
}

/** The deck sources the stats leave out under this config: what every production reader of corpus.decks skips. */
export const uncountedSources = (config: Pick<CorpusConfig, 'countTopdeckDecks'>): string[] =>
  config.countTopdeckDecks ? [] : [TOPDECK_SOURCE];

/** `uncountedSources` for a job that needs nothing else from app_config.corpus. */
export async function loadUncountedSources(sql: Sql): Promise<string[]> {
  const [row] = await sql<{ count_topdeck: boolean | null }[]>`
    select (value->'countTopdeckDecks')::boolean as count_topdeck from public.app_config where key = 'corpus'
  `;
  return uncountedSources({ countTopdeckDecks: row?.count_topdeck === true });
}

export interface CatalogCard {
  id: number;
  name: string;
  colorIdentity: number;
  canBeCommander: boolean;
  legal: boolean;
  isBasicLand: boolean;
  slug: string;
  partnerKind: string | null;
  partnerQualifier: string | null;
  /** 'YYYY-MM' of the card's release, or null when unknown. */
  releaseMonth: string | null;
  manaValue: number;
  /** The front face is a land (`isFrontLand`). */
  isLand: boolean;
  /** The type Deck stats counts the card as (`statCardType`), null for lands and uncounted types (T071). */
  statType: StatCardType | null;
  /** On the Game Changers list, which the bracket estimate counts. */
  gameChanger: boolean;
}

/**
 * One deck as the collated corpus.decks holds it: resolved to our card ids by the collator (T054), with basics out of
 * the card list.
 */
export interface CorpusDeck {
  source: string;
  /** The source's own deck id; unique within a source. */
  sourceDeckId: string;
  /** Commander card ids, ascending. */
  commanderIds: number[];
  /** Card ids of the rest of the deck, distinct, basics excluded. */
  cardIds: number[];
  /** 'YYYY-MM' the deck was last updated. */
  month: string;
  /** Over commanders and cards (hex): the same deck posted on two sites has the same hash. */
  contentHash: string;
  /** Basic land copies, which `cardIds` leaves out. */
  basicLands: number;
  /**
   * The bracket the deck's author or player declared, null when none (`loadCorpusDecks` reads it; other readers leave it
   * out): a yardstick for our estimate, never a score.
   */
  declaredBracket?: number | null;
  /**
   * A player's saved deck: the cards of `cardIds` the app placed (Build, Fix Now, Fix's batch Apply, a copied deck),
   * which card counts leave out (`countedCardIds`); null or absent when none.
   */
  appPlacedIds?: readonly number[] | null;
}

/**
 * The cards a deck counts toward play rates: its cards without the ones the app placed, as `corpus.counted_card_ids`
 * gives them to the SQL readers. Deck-level facts (the bracket estimate, the content hash) read `cardIds` whole.
 */
export function countedCardIds(deck: { cardIds: Iterable<number>; appPlacedIds?: readonly number[] | null }): readonly number[] {
  const placed = deck.appPlacedIds;
  // No marks (nearly every deck): the deck's own list, not a copy, since the evaluation runs this over the whole corpus.
  if (!placed?.length) return Array.isArray(deck.cardIds) ? (deck.cardIds as readonly number[]) : [...deck.cardIds];
  const skip = new Set(placed);
  return [...deck.cardIds].filter((id) => !skip.has(id));
}

/** A deck holds a card the app placed: Deck stats' shapes (roles, curve, types, lands) leave the whole deck out. */
export const hasAppPlaced = (deck: { appPlacedIds?: readonly number[] | null }): boolean => (deck.appPlacedIds?.length ?? 0) > 0;

/**
 * Why the aggregate skips a collated deck: the corpus rule's commander half, or what changed in the catalog since the
 * deck was collated (a card dropped, a commander banned).
 */
export const EXCLUSIONS = [
  'commander_count',
  'unresolved_commander',
  'commander_not_legal',
  'no_eligible_commander',
  'invalid_partner_pair',
  'outside_identity',
  'unresolved_cards',
  'duplicate_across_sources',
] as const satisfies readonly (CorpusExclusion | 'duplicate_across_sources')[];
export type Exclusion = (typeof EXCLUSIONS)[number];

export interface ResolvedDeck {
  /** Commander card ids, ascending, joined with ':'. */
  key: string;
  /** Sorted by card id. */
  commanders: CatalogCard[];
  identity: number;
  /** 'YYYY-MM' the deck was last updated. */
  month: string;
  /** Non-basic cards in the 99, as catalog card ids. */
  cardIds: Set<number>;
}

export { decksSinceRelease, shrunkInclusion } from '@mtg/core/scoring';

/** app_config.corpus, required: a missing or malformed value stops the job rather than falling back to numbers in code. */
export async function loadCorpusConfig(sql: Sql): Promise<CorpusConfig> {
  const [row] = await sql<{ value: unknown }[]>`select value from public.app_config where key = 'corpus'`;
  const settings = parseCorpusSettings(row?.value);
  const maxUnresolved = (row?.value as Record<string, unknown> | undefined)?.maxUnresolvedCards;
  if (typeof maxUnresolved !== 'number' || !Number.isInteger(maxUnresolved) || maxUnresolved < 0) {
    throw new Error('app_config.corpus.maxUnresolvedCards is missing or malformed');
  }
  // Only an explicit true counts TopDeck: a missing switch (a worker ahead of its migration) leaves the stats as before.
  const countTopdeckDecks = (row?.value as Record<string, unknown> | undefined)?.countTopdeckDecks === true;
  return { ...settings, maxUnresolvedCards: maxUnresolved, countTopdeckDecks };
}

/** Live catalog cards by card id. */
export async function loadCatalog(sql: Sql): Promise<Map<number, CatalogCard>> {
  const rows = await sql<
    {
      id: number;
      name: string;
      color_identity: number;
      can_be_commander: boolean;
      legal_commander: string;
      is_basic_land: boolean;
      slug: string;
      partner_kind: string | null;
      partner_qualifier: string | null;
      release_month: string | null;
      mana_value: number;
      type_line: string;
      game_changer: boolean;
    }[]
  >`
    -- First printing, not cards.released_at: Oracle Cards dates a card by its representative (often latest) printing.
    select c.id, c.name, c.color_identity, c.can_be_commander, c.legal_commander, c.is_basic_land, c.slug,
           c.partner_kind, c.partner_qualifier, to_char(coalesce(st.first_printed_at, c.released_at), 'YYYY-MM') as release_month,
           c.mana_value::double precision as mana_value, c.type_line, c.game_changer
    from public.cards c
    left join public.card_stats st on st.card_id = c.id
    where c.deleted_at is null
  `;
  const catalog = new Map<number, CatalogCard>();
  for (const r of rows) {
    catalog.set(r.id, {
      id: r.id,
      name: r.name,
      colorIdentity: r.color_identity,
      canBeCommander: r.can_be_commander,
      legal: r.legal_commander === 'legal',
      isBasicLand: r.is_basic_land,
      slug: r.slug,
      partnerKind: r.partner_kind,
      partnerQualifier: r.partner_qualifier,
      releaseMonth: r.release_month,
      manaValue: r.mana_value,
      isLand: isFrontLand(r.type_line),
      statType: statCardType(r.type_line),
      gameChanger: r.game_changer,
    });
  }
  if (catalog.size === 0) throw new Error('The card catalog is empty. Run sync:catalog first.');
  return catalog;
}

/**
 * Which tracked roles (deck_role_targets) each card fills, through the tag hierarchy and skipping disabled tags.
 * The same rule as card_roles, which the precompute worker writes and the app reads (`precompute-tables.ts`).
 */
export async function loadRoleCards(sql: Sql | ReservedSql): Promise<Map<number, string[]>> {
  const [config] = await sql<{ value: { roles?: { tagId?: unknown }[] } }[]>`
    select value from public.app_config where key = 'deck_role_targets'
  `;
  const roleIds = (config?.value.roles ?? []).flatMap((r) => (typeof r.tagId === 'string' ? [r.tagId] : []));
  if (roleIds.length === 0) return new Map();
  const rows = await sql<{ card_id: number; role_id: string }[]>`
    select distinct ct.card_id, tc.ancestor_id::text as role_id
    from public.card_tags ct
    join public.tags t on t.id = ct.tag_id and not t.disabled and t.deleted_at is null
    join public.tag_closure tc on tc.descendant_id = ct.tag_id
    where tc.ancestor_id = any (${roleIds}::uuid[])
  `;
  const rolesByCard = new Map<number, string[]>();
  for (const r of rows) rolesByCard.set(r.card_id, [...(rolesByCard.get(r.card_id) ?? []), r.role_id]);
  return rolesByCard;
}

/**
 * The collated decks the corpus jobs count, streamed so the whole corpus is never in memory at once. corpus.decks is
 * written only by the collator (T054); until it runs, the table is empty. `excludeSources` leaves sources out
 * (`uncountedSources` for what production counts); by default every source is read.
 */
export async function* loadCorpusDecks(
  sql: Sql | ReservedSql,
  { excludeSources = [] }: { excludeSources?: readonly string[] } = {},
): AsyncGenerator<CorpusDeck> {
  const cursor = sql<
    {
      source: string;
      source_deck_id: string;
      commander_card_ids: number[];
      card_ids: number[];
      month: string;
      content_hash: string;
      basic_lands: number;
      declared_bracket: number | null;
      app_placed_card_ids: number[] | null;
    }[]
  >`
    select source, source_deck_id, commander_card_ids, card_ids, to_char(updated_month, 'YYYY-MM') as month,
           encode(content_hash, 'hex') as content_hash, basic_lands, declared_bracket, app_placed_card_ids
    from corpus.decks
    where source <> all (${excludeSources as string[]}::text[])
    order by id
  `.cursor(CORPUS_CURSOR_ROWS);
  for await (const rows of cursor) {
    for (const r of rows) {
      yield {
        source: r.source,
        sourceDeckId: r.source_deck_id,
        commanderIds: r.commander_card_ids,
        cardIds: r.card_ids,
        month: r.month,
        contentHash: r.content_hash,
        basicLands: r.basic_lands,
        declaredBracket: r.declared_bracket,
        appPlacedIds: r.app_placed_card_ids,
      };
    }
  }
}

/** When corpus.decks last changed and how many decks it holds, leaving out `excludeSources`. */
export async function corpusVersion(sql: Sql, excludeSources: readonly string[] = []): Promise<{ updatedAt: string; decks: number }> {
  const [row] = await sql<{ updated_at: Date | null; decks: number }[]>`
    select max(collated_at) as updated_at, count(*)::int as decks from corpus.decks
    where source <> all (${excludeSources as string[]}::text[])
  `;
  return { updatedAt: (row?.updated_at ?? new Date(0)).toISOString(), decks: row?.decks ?? 0 };
}

/** The facts the corpus rule reads, from a catalog card. */
export const commanderFacts = (c: CatalogCard): CorpusCommanderFacts => ({
  id: c.id as CardId,
  name: c.name,
  colorIdentityMask: c.colorIdentity,
  legalCommander: c.legal ? 'legal' : 'not_legal',
  canBeCommander: c.canBeCommander,
  partnerKind: c.partnerKind,
  partnerQualifier: c.partnerQualifier,
});

/**
 * A collated deck counts when its commanders still pass the corpus rule (`corpusCommanders`), every card still fits
 * their colour identity, and no more than `maxUnresolvedCards` cards have left the live catalog. The collator applied
 * the whole rule when it wrote the deck, so this only catches what changed since: a card the catalog has since dropped,
 * a commander since banned.
 */
export function resolveDeck(
  deck: CorpusDeck,
  catalog: ReadonlyMap<number, CatalogCard>,
  config: CorpusConfig,
): { ok: true; deck: ResolvedDeck } | { ok: false; reason: Exclusion } {
  const checked = corpusCommanders(
    deck.commanderIds.map((id) => {
      const card = catalog.get(id);
      return card && commanderFacts(card);
    }),
  );
  if (!checked.ok) return checked;
  const commanders = checked.commanders.map((c) => catalog.get(c.id) as CatalogCard);
  const { identity } = checked;
  const cardIds = new Set<number>();
  let unresolved = 0;
  for (const id of deck.cardIds) {
    const card = catalog.get(id);
    if (!card) unresolved++;
    else if ((card.colorIdentity & ~identity) !== 0) return { ok: false, reason: 'outside_identity' };
    else if (!card.isBasicLand) cardIds.add(card.id);
  }
  if (unresolved > config.maxUnresolvedCards) return { ok: false, reason: 'unresolved_cards' };

  return {
    ok: true,
    deck: {
      key: commanders.map((c) => c.id).join(':'),
      commanders,
      identity,
      month: deck.month,
      cardIds,
    },
  };
}
