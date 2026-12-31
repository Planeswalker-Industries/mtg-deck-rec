import {
  bracketCardsFrom,
  comboIndex,
  parseBracketRules,
  type BracketCardsRow,
  type BracketCards,
  type BracketRules,
  type ComboIndex,
  COMMANDER_COMBO_PIECES,
  TWO_CARD_COMBO_PIECES,
} from '@mtg/core/commander';
import type { Sql } from './db';

/**
 * What our deck-bracket estimator (`deckBracket`) reads besides the deck: the bracket rules, the cards they watch and
 * every collated combo by card. Loaded once per pass by the precompute tally (T114) and by the evaluations, so a band
 * means the same deck everywhere.
 */

/** The bracket rules, the cards they watch and every collated combo by card. */
export interface BracketData {
  rules: BracketRules;
  cards: BracketCards;
  combosByCard: ComboIndex;
}

/**
 * The cards `bracket_cards()` returns, read from the tables with the same SQL: for a role that may read them but not run
 * the function (the hosted read-only role).
 */
const bracketCardsInline = (sql: Sql) => sql<{ value: BracketCardsRow }[]>`
  with cfg as (
    select value from public.app_config where key = 'brackets'
  ),
  watched as (
    select 'massLandDenial'::text as kind, t::uuid as tag_id from cfg, jsonb_array_elements_text(cfg.value -> 'massLandDenialTagIds') as t
    union all
    select 'extraTurns', t::uuid from cfg, jsonb_array_elements_text(cfg.value -> 'extraTurnTagIds') as t
  ),
  live as (
    select id from public.cards where deleted_at is null and type_line not ilike '%Planeswalker%'
  ),
  tagged as (
    select distinct w.kind, ct.card_id
    from watched w
    join public.tag_closure tc on tc.ancestor_id = w.tag_id
    join public.card_tags ct on ct.tag_id = tc.descendant_id
    join live c on c.id = ct.card_id
  ),
  -- Each tag set of a win role, one row per tag.
  win_tags as (
    select r.key as role, s.ord, jsonb_array_length(s.tags) as size, t::uuid as tag_id
    from cfg,
      jsonb_each(coalesce(cfg.value -> 'winRoutes' -> 'tagIds', '{}'::jsonb)) as r,
      jsonb_array_elements(r.value) with ordinality as s(tags, ord),
      jsonb_array_elements_text(s.tags) as t
  ),
  -- A card fits a role when it carries every tag of one of its sets.
  win as (
    select distinct role, card_id from (
      select w.role, w.ord, w.size, ct.card_id
      from win_tags w
      join public.tag_closure tc on tc.ancestor_id = w.tag_id
      join public.card_tags ct on ct.tag_id = tc.descendant_id
      join live c on c.id = ct.card_id
      group by w.role, w.ord, w.size, ct.card_id
      having count(distinct w.tag_id) = w.size
    ) fits
  )
  select jsonb_build_object(
    'massLandDenial', coalesce((select jsonb_agg(card_id order by card_id) from tagged where kind = 'massLandDenial'), '[]'::jsonb),
    'extraTurns', coalesce((select jsonb_agg(card_id order by card_id) from tagged where kind = 'extraTurns'), '[]'::jsonb),
    'winRoles', coalesce(
      (select jsonb_object_agg(role, ids) from (select role, jsonb_agg(card_id order by card_id) as ids from win group by role) r),
      '{}'::jsonb),
    'gameChangerCategories', coalesce(
      (select jsonb_agg(jsonb_build_object('card_id', g.card_id, 'category_key', g.category_key) order by g.card_id)
       from public.game_changer_cards g),
      '[]'::jsonb),
    'gameChangerCategoryNames', coalesce(
      (select jsonb_agg(jsonb_build_object('key', k.key, 'name', k.name) order by k.sort) from public.game_changer_categories k),
      '[]'::jsonb),
    'everyDeck', coalesce(
      (select jsonb_agg(c.id order by e.place)
       from cfg, jsonb_array_elements_text(coalesce(cfg.value -> 'everyDeck', '[]'::jsonb)) with ordinality as e(oracle_id, place)
       join public.cards c on c.oracle_id = e.oracle_id::uuid and c.deleted_at is null),
      '[]'::jsonb)
  ) as value
`;

/**
 * The combos that can move `estimateBracket`: without a card to match by hand, and labelled above 2 (the lowest bracket
 * it gives), of two pieces (`twoCardComboFromBracket` decides those), looping extra turns, or of a card that leads decks
 * and two more (`commanderComboFromBracket`). A fifth of them all. By the rules the estimates will use, never a second
 * read of them: an admin may save new ones in between.
 */
const canMoveAnEstimate = (sql: Sql, rules: BracketRules) => sql`
  where cardinality(template_names) = 0
    and (min_bracket > 2 or cardinality(card_ids) = ${TWO_CARD_COMBO_PIECES} or (results || contextual_results) && ${rules.extraTurnLoopResults}::text[]
      or (cardinality(card_ids) = ${COMMANDER_COMBO_PIECES} and cardinality(results) > 0 and not notable_setup
          and card_ids && (select array_agg(commander_1) || array_agg(commander_2) filter (where commander_2 is not null) from public.commander_keys)))
`;

/**
 * `estimatesOnly` leaves out the combos no bracket estimate can turn on, for the passes that only estimate brackets:
 * whoever reads the combos themselves (the evaluations' builds) needs them all.
 */
export async function loadBracketData(
  sql: Sql,
  { inlineCards = false, estimatesOnly = false }: { inlineCards?: boolean; estimatesOnly?: boolean } = {},
): Promise<BracketData> {
  const [rulesRow] = await sql<{ value: unknown }[]>`select value from public.app_config where key = 'brackets'`;
  const rules = parseBracketRules(rulesRow?.value);
  const [[cardsRow], combos] = await Promise.all([
    inlineCards ? bracketCardsInline(sql) : sql<{ value: BracketCardsRow }[]>`select public.bracket_cards() as value`,
    sql<
      {
        variant_id: string;
        card_ids: number[];
        commander_card_ids: number[];
        template_names: string[];
        results: string[];
        contextual_results: string[];
        min_bracket: number;
        notable_setup: boolean;
      }[]
    >`
      select variant_id, card_ids, commander_card_ids, template_names, results, contextual_results, min_bracket, notable_setup
      from corpus.spellbook_combos
      ${estimatesOnly ? canMoveAnEstimate(sql, rules) : sql``}
    `,
  ]);
  const combosByCard = comboIndex(
    combos.map((c) => ({
      variantId: c.variant_id,
      pieces: c.card_ids,
      commanderPieces: c.commander_card_ids,
      minBracket: c.min_bracket,
      results: c.results,
      contextualResults: c.contextual_results,
      templateNames: c.template_names,
      notableSetup: c.notable_setup,
    })),
  );
  return {
    rules,
    cards: bracketCardsFrom(cardsRow?.value ?? {}),
    combosByCard,
  };
}
