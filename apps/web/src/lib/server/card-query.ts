import type { CardId, CardSearchHit, CardSearchPage, CardSearchPageInput, PricedStore } from "@mtg/core/contract";
import { CURVE_TOP_MANA_VALUE } from "@mtg/core/journey";
import { normalizeName } from "@mtg/core/parse";
import { SEARCH_PAGE_SIZE } from "@mtg/core/schemas";
import { cardRowFromDocument, colorsToMask, parseSearch, type SearchNode } from "@mtg/core/search";
import { fetchCardsById, toCardSummary } from "./cards";
import { searchCards, searchPartners, type SearchSource } from "./card-search";
import type { Json } from "./database.types";
import { logError } from "./error-log";
import { fromIndex, getSearchIndex } from "./search-index";
import { MISSING_FUNCTION } from "./steps";
import type { PublicClient } from "./supabase";

/**
 * A search that may hold codes (`parseSearch`), a page at a time. Codes are answered by Postgres alone
 * (search_cards_query), since the index matches whole words and can't read them the same way; a name goes the way
 * `searchCards` sends it, index first. Only codes read prices (`usd:` and the price sorts), at the store named.
 */

/** A page search as the route hands it over: a collection already turned into its card ids. */
export type CardPageQuery = Omit<CardSearchPageInput, "ownedOnly"> & { ownedCardIds?: readonly number[] | undefined };

export interface CardPageResult {
  page: CardSearchPage;
  source: SearchSource;
}

/** A name shorter than this is not a name search: the filters alone decide. */
const MIN_NAME_CHARS = 2;
/** Postgres stopped the statement (the public key's 3 s limit): the search was too broad for the moment. */
const STATEMENT_TIMEOUT = "57014";

export class SearchTimeoutError extends Error {}

function failed(what: string, error: { message: string; code?: string }): Error {
  const message = `${what} failed: ${error.message}`;
  return error.code === STATEMENT_TIMEOUT ? new SearchTimeoutError(message) : new Error(message);
}

export async function searchPage(db: PublicClient, input: CardPageQuery): Promise<CardPageResult> {
  const parsed = parseSearch(input.q);
  return parsed.kind === "name" ? namePage(db, input) : codePage(db, input, parsed.tree);
}

/** Every card a code search finds; null for a text with no code in it. */
export async function searchCardIds(db: PublicClient, q: string, store?: PricedStore): Promise<CardId[] | null> {
  const parsed = parseSearch(q, { allCards: true });
  if (parsed.kind === "name") return null;
  return parsed.tree ? idsMatching(db, parsed.tree, store) : [];
}

/**
 * Sends a search with its store, and once more without it where the database has no function that takes one (a preview
 * ahead of the migration): the search answers at TCGplayer's prices, with a warning, rather than not at all.
 */
async function atStore<R extends { error: { code?: string; message: string } | null }>(
  store: PricedStore | undefined,
  send: (priced: { p_store?: PricedStore }) => PromiseLike<R>,
): Promise<R> {
  if (!store) return send({});
  const answer = await send({ p_store: store });
  if (answer.error?.code !== MISSING_FUNCTION) return answer;
  logError({ area: "api.cards.searchPrices", error: answer.error, level: "warning", context: { store } });
  return send({});
}

async function idsMatching(db: PublicClient, tree: SearchNode, store: PricedStore | undefined): Promise<CardId[]> {
  const { data, error } = await atStore(store, (priced) => db.rpc("search_card_ids", { p_tree: tree as unknown as Json, ...priced }));
  if (error) throw failed("Card search by code", error);
  return (data ?? []) as CardId[];
}

async function codePage(db: PublicClient, input: CardPageQuery, tree: SearchNode | null): Promise<CardPageResult> {
  const source: SearchSource = "postgres-code";
  if (!tree) return { page: { cards: [], total: 0, notes: [] }, source };

  const { offset = 0, limit = SEARCH_PAGE_SIZE } = input;

  if (input.partnerFor !== undefined) {
    // The pair rules live in TypeScript and the partners are a few hundred cards, so the two are matched here.
    const [notes, ids, partners] = await Promise.all([
      unknownValues(db, tree),
      idsMatching(db, tree, input.store),
      searchPartners(db, input.partnerFor, "", 0, Number.MAX_SAFE_INTEGER, input.ownedCardIds),
    ]);
    const wanted = new Set(ids);
    const matched = partners.filter((card) => wanted.has(card.id));
    const cards = matched.slice(offset, offset + limit).map((card): CardSearchHit => ({ card }));
    return { page: { cards, total: matched.length, notes }, source };
  }

  // Nothing but a legal card goes into a deck, whatever the search asks: the deckbuilder and the pickers say so.
  const forADeck =
    input.commanderEligible === true ||
    input.colorIdentity !== undefined ||
    (input.cardTypes?.length ?? 0) > 0 ||
    (input.manaValues?.length ?? 0) > 0;
  const args = {
    p_tree: tree as unknown as Json,
    p_limit: limit,
    p_offset: offset,
    p_mana_value_top: CURVE_TOP_MANA_VALUE,
    ...(input.sort !== undefined ? { p_sort: input.sort } : {}),
    ...(input.colorIdentity !== undefined ? { p_identity_mask: colorsToMask([...input.colorIdentity]) } : {}),
    ...(input.cardTypes?.length ? { p_card_types: input.cardTypes } : {}),
    ...(input.manaValues?.length ? { p_mana_values: input.manaValues } : {}),
    ...(input.commanderEligible ? { p_commander_only: true } : {}),
    ...(forADeck ? { p_legal_only: true } : {}),
    ...(input.ownedCardIds !== undefined ? { p_owned_ids: [...input.ownedCardIds] } : {}),
  };
  const query = atStore(input.store, (priced) => db.rpc("search_cards_query", { ...args, ...priced }));
  const [notes, { data, error }] = await Promise.all([unknownValues(db, tree), query]);
  if (error) throw failed("Card search by code", error);

  const rows = data ?? [];
  const cardRows = await fetchCardsById(
    db,
    rows.map((r) => r.card_id),
  );
  const cards = rows.flatMap((r): CardSearchHit[] => {
    const row = cardRows.get(r.card_id);
    return row ? [{ card: toCardSummary(row), ...(r.has_commander_page ? { hasCommanderPage: true as const } : {}) }] : [];
  });
  // The total travels on the rows, so a page past the end can't tell it.
  const total = rows[0]?.total ?? (offset === 0 ? 0 : null);
  return { page: { cards, total, notes }, source };
}

async function namePage(db: PublicClient, input: CardPageQuery): Promise<CardPageResult> {
  const { q, sort, offset = 0, limit = SEARCH_PAGE_SIZE, commanderEligible = false } = input;
  const name = normalizeName(q);
  const byName = sort === "name_asc" || sort === "name_desc" ? sort : undefined;
  const narrowed =
    commanderEligible ||
    input.colorIdentity !== undefined ||
    (input.cardTypes?.length ?? 0) > 0 ||
    (input.manaValues?.length ?? 0) > 0 ||
    input.ownedCardIds !== undefined ||
    input.partnerFor !== undefined ||
    name.length < MIN_NAME_CHARS;

  // The pickers' and the deckbuilder's searches, and a browse with no name: searchCards already answers them.
  if (narrowed) return viaCardSearch(db, input);

  const indexed = await fromIndex("Card search page", (index) =>
    index.searchCardsPage({ q: name, limit, offset, ...(byName ? { sort: byName } : {}) }),
  );
  if (indexed) {
    const cards = indexed.value.cards.map((doc): CardSearchHit => ({ card: toCardSummary(cardRowFromDocument(doc)) }));
    return { page: { cards, total: indexed.value.found, notes: [] }, source: "index" };
  }
  if (byName) return viaCardSearch(db, input);

  // Without the index a name has one page: search_cards takes no offset and answers 20 rows at most.
  const source: SearchSource = getSearchIndex() ? "postgres-index-failed" : "postgres-unconfigured";
  if (offset > 0) return { page: { cards: [], total: null, notes: [] }, source };
  const { data, error } = await db.rpc("search_cards", { p_query: name, p_commander_only: false, p_limit: limit });
  if (error) throw failed("Card search", error);
  const ids = (data ?? []).map((r) => r.card_id);
  const rows = await fetchCardsById(db, ids);
  const cards = ids.flatMap((id): CardSearchHit[] => {
    const row = rows.get(id);
    return row ? [{ card: toCardSummary(row) }] : [];
  });
  return { page: { cards, total: null, notes: [] }, source };
}

async function viaCardSearch(db: PublicClient, input: CardPageQuery): Promise<CardPageResult> {
  const { sort, ...rest } = input;
  const { cards, source } = await searchCards(db, {
    ...rest,
    limit: input.limit ?? SEARCH_PAGE_SIZE,
    ...(sort === "name_asc" || sort === "name_desc" ? { sort } : {}),
  });
  const withPages = input.commanderEligible
    ? await commanderPagesAmong(
        db,
        cards.map((c) => c.id),
      )
    : new Set<number>();
  const hits = cards.map((card): CardSearchHit => ({ card, ...(withPages.has(card.id) ? { hasCommanderPage: true as const } : {}) }));
  return { page: { cards: hits, total: null, notes: [] }, source };
}

/** Which of these cards lead decks of their own. */
async function commanderPagesAmong(db: PublicClient, ids: readonly number[]): Promise<Set<number>> {
  if (ids.length === 0) return new Set();
  const keys = await db
    .from("commander_keys")
    .select("id, commander_1")
    .in("commander_1", [...ids])
    .is("commander_2", null);
  if (keys.error) throw failed("Loading commander keys", keys.error);
  if (keys.data.length === 0) return new Set();
  const stats = await db
    .from("commander_stats")
    .select("commander_key_id")
    .in(
      "commander_key_id",
      keys.data.map((k) => k.id),
    )
    .gt("deck_count", 0);
  if (stats.error) throw failed("Loading commander decks", stats.error);
  const withDecks = new Set(stats.data.map((s) => s.commander_key_id));
  return new Set(keys.data.filter((k) => withDecks.has(k.id)).map((k) => k.commander_1));
}

/** The values of one kind a tree asks for, excluded ones too. */
function valuesOf(tree: SearchNode, field: "otag" | "set" | "in_set"): string[] {
  if ("op" in tree) return tree.op === "not" ? valuesOf(tree.of, field) : tree.of.flatMap((child) => valuesOf(child, field));
  return tree.f === field ? [tree.v] : [];
}

/** A tag or set nobody has finds nothing without saying why, so each one is named. */
async function unknownValues(db: PublicClient, tree: SearchNode): Promise<string[]> {
  const slugs = [...new Set(valuesOf(tree, "otag"))];
  const codes = [...new Set([...valuesOf(tree, "set"), ...valuesOf(tree, "in_set")])];
  const [tags, sets] = await Promise.all([
    slugs.length === 0 ? null : db.from("tags").select("slug").in("slug", slugs).eq("disabled", false).is("deleted_at", null),
    codes.length === 0 ? null : db.from("sets").select("code").in("code", codes),
  ]);
  if (tags?.error) throw failed("Loading tags", tags.error);
  if (sets?.error) throw failed("Loading sets", sets.error);
  const knownTags = new Set((tags?.data ?? []).map((t) => t.slug));
  const knownSets = new Set((sets?.data ?? []).map((s) => s.code));
  return [
    ...slugs.filter((slug) => !knownTags.has(slug)).map((slug) => `No tag called ${slug}.`),
    ...codes.filter((code) => !knownSets.has(code)).map((code) => `No set with the code ${code}.`),
  ];
}
