import type { CommanderCardFacts, CompanionCardFacts } from "@mtg/core/commander";
import { isCompanionCard, maskToIdentity } from "@mtg/core/commander";
import type { CardId, CardImages, CardSummary, Finish, OracleId, PartnerKind, PriceEstimate } from "@mtg/core/contract";
import type { RankCard } from "@mtg/core/scoring";
import { manaLetters } from "@mtg/core/journey";
import { CARD_ROW_DOCUMENT_FIELDS, cardRowFromDocument } from "@mtg/core/search";
import { fromIndex } from "./search-index";
import type { PublicClient } from "./supabase";

/** Columns needed to build a CardSummary and run Commander rules. */
export const CARD_COLUMNS =
  "id, oracle_id, name, slug, mana_value, mana_cost, type_line, color_identity, images, game_changer, released_at, reference_price_usd, reference_price_finish, prices_as_of, legal_commander, can_be_commander, partner_kind, partner_qualifier, copy_limit, is_basic_land, artist, keywords, produced_mana, fetchable_mana, fetchable_basic_only, layout" as const;

export interface CardRow {
  id: number;
  oracle_id: string;
  name: string;
  slug: string;
  mana_value: number;
  /** Null until the catalog sync has filled the column. */
  mana_cost: string | null;
  type_line: string;
  color_identity: number;
  images: unknown;
  game_changer: boolean;
  released_at: string | null;
  reference_price_usd: number | null;
  reference_price_finish: string | null;
  prices_as_of: string | null;
  legal_commander: string;
  can_be_commander: boolean;
  partner_kind: string | null;
  partner_qualifier: string | null;
  copy_limit: number | null;
  is_basic_land: boolean;
  /**
   * Artist of the printing the images come from. Deliberately not in CardSummary: the contract is frozen,
   * and only Server Components need it, to credit art shown as a page backdrop.
   */
  artist: string | null;
  keywords: string[] | null;
  produced_mana: string[] | null;
  /** Colours of the lands it can put onto the battlefield (fetch lands, land ramp); null when none. */
  fetchable_mana: string[] | null;
  fetchable_basic_only: boolean;
  /** Scryfall layout; null from a search index document written before it carried one. */
  layout: string | null;
}

/** The partner kinds the catalog sync writes (`partnerOf` in the worker); anything else is left off a CardSummary. */
const PARTNER_KINDS: ReadonlySet<string> = new Set<PartnerKind>([
  "partner",
  "partner_with",
  "partner_qualified",
  "friends_forever",
  "choose_background",
  "background",
  "doctor",
  "doctors_companion",
]);
const isPartnerKind = (kind: string | null): kind is PartnerKind => kind !== null && PARTNER_KINDS.has(kind);

const toFinish = (finish: string | null): Finish => (finish === "foil" || finish === "etched" ? finish : "nonfoil");

/** The mana fields CardSummary carries only when they say something (T046). */
function manaFields(row: CardRow): Pick<CardSummary, "producedMana" | "findsMana" | "findsBasicOnly"> {
  const producedMana = manaLetters(row.produced_mana ?? []);
  const findsMana = manaLetters(row.fetchable_mana ?? []);
  return {
    ...(producedMana ? { producedMana } : {}),
    ...(findsMana ? { findsMana } : {}),
    ...(findsMana && row.fetchable_basic_only ? { findsBasicOnly: true } : {}),
  };
}

export function toCardSummary(row: CardRow): CardSummary {
  return {
    id: row.id as CardId,
    oracleId: row.oracle_id as OracleId,
    name: row.name,
    slug: row.slug,
    manaValue: row.mana_value,
    manaCost: row.mana_cost ?? "",
    typeLine: row.type_line,
    colorIdentity: maskToIdentity(row.color_identity),
    images: row.images as CardImages | null,
    gameChanger: row.game_changer,
    keywords: row.keywords ?? [],
    ...manaFields(row),
    ...(row.layout ? { layout: row.layout } : {}),
    ...(row.artist ? { artist: row.artist } : {}),
    ...(isPartnerKind(row.partner_kind) ? { partner: row.partner_kind } : {}),
    ...(isCompanionCard(row.keywords ?? []) ? { companion: true as const } : {}),
    price: priceOf(row),
  };
}

/** A card's TCGplayer price as its row holds it; null for a card without one. */
export const priceOf = (row: Pick<CardRow, "reference_price_usd" | "reference_price_finish" | "prices_as_of">): PriceEstimate | null =>
  row.reference_price_usd !== null && row.prices_as_of !== null
    ? { usd: Number(row.reference_price_usd), finish: toFinish(row.reference_price_finish), asOf: row.prices_as_of, source: "scryfall" }
    : null;

/** A card as the ranking in `@mtg/core/scoring` reads it. */
export function rankCardOf(row: CardRow): RankCard {
  return {
    summary: toCardSummary(row),
    colorIdentity: row.color_identity,
    legal: row.legal_commander === "legal",
    isBasicLand: row.is_basic_land,
  };
}

export function toCommanderFacts(row: CardRow): CommanderCardFacts {
  return {
    id: row.id as CardId,
    name: row.name,
    colorIdentityMask: row.color_identity,
    legalCommander: row.legal_commander as CommanderCardFacts["legalCommander"],
    canBeCommander: row.can_be_commander,
    partnerKind: row.partner_kind,
    partnerQualifier: row.partner_qualifier,
    copyLimit: row.copy_limit,
    gameChanger: row.game_changer,
  };
}

/** A card as the companion conditions read it; `oracleText` (its front face's) only where the condition needs it. */
export function toCompanionFacts(row: CardRow, oracleText?: string): CompanionCardFacts {
  return {
    id: row.id as CardId,
    typeLine: row.type_line,
    manaValue: row.mana_value,
    manaCost: row.mana_cost ?? "",
    keywords: row.keywords ?? [],
    ...(oracleText === undefined ? {} : { oracleText }),
  };
}

const PRICE_CHECK_TTL_MS = 10 * 60 * 1000;
let priceCheck: { at: string | null; loadedAt: number } | null = null;

/**
 * When prices were last checked against Scryfall (prices_checked_at()). A card's prices_as_of only moves when its price
 * changes, so this is the as-of date to show. Cached briefly per server instance; null when it can't be read.
 */
export async function pricesCheckedAt(db: PublicClient): Promise<string | null> {
  if (priceCheck && Date.now() - priceCheck.loadedAt < PRICE_CHECK_TTL_MS) return priceCheck.at;
  const { data, error } = await db.rpc("prices_checked_at");
  if (error) return priceCheck?.at ?? null;
  priceCheck = { at: data ?? null, loadedAt: Date.now() };
  return priceCheck.at;
}

/** A price is as current as the newest price check, even when it hasn't moved since. */
export function withPriceCheck<T extends Pick<CardRow, "prices_as_of">>(row: T, checkedAt: string | null): T {
  if (!checkedAt || !row.prices_as_of || Date.parse(checkedAt) <= Date.parse(row.prices_as_of)) return row;
  return { ...row, prices_as_of: checkedAt };
}

/**
 * The card rows behind a set of ids.
 *
 * This is the single hottest read in the app — a swap pool is 220 cards, an add pool 400, a commander page 500 — and
 * in Postgres every one of them is a heap visit in a 92 MB table. The search API holds the same columns as whole
 * documents and does its own chunking, so it answers in one round trip without touching the database at all. A
 * missing, slow or broken index falls through to the query this always ran.
 *
 * Both paths leave out soft-deleted cards: the drain removes their documents.
 */
export async function fetchCardsById(db: PublicClient, ids: readonly number[]): Promise<Map<number, CardRow>> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Map();

  // Started first either way: it is a separate cheap value, cached per instance, and both paths need it.
  const checkedAtPromise = pricesCheckedAt(db);
  const indexed = await fromIndex("Cards by id", (index) => index.cardsByID(unique, CARD_ROW_DOCUMENT_FIELDS));
  if (indexed) {
    const checkedAt = await checkedAtPromise;
    return new Map(indexed.value.map((doc) => [doc.card_id, withPriceCheck(cardRowFromDocument(doc), checkedAt)]));
  }

  const [{ data, error }, checkedAt] = await Promise.all([
    db.from("cards").select(CARD_COLUMNS).in("id", unique).is("deleted_at", null),
    checkedAtPromise,
  ]);
  if (error) throw new Error(`Loading cards failed: ${error.message}`);
  return new Map((data as CardRow[]).map((row) => [row.id, withPriceCheck(row, checkedAt)]));
}
