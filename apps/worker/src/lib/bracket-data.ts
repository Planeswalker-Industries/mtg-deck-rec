import { comboIndex, parseBracketRules, type BracketCards, type BracketRules, type ComboIndex } from '@mtg/core/commander';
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
const bracketCardsInline = (sql: Sql) => sql<{ value: { massLandDenial: number[]; extraTurns: number[] } }[]>`
  with cfg as (select value from public.app_config where key = 'brackets'),
  watched as (
    select 'massLandDenial'::text as kind, t::uuid as tag_id from cfg, jsonb_array_elements_text(cfg.value -> 'massLandDenialTagIds') as t
    union all
    select 'extraTurns', t::uuid from cfg, jsonb_array_elements_text(cfg.value -> 'extraTurnTagIds') as t
  ),
  tagged as (
    select distinct w.kind, ct.card_id
    from watched w
    join public.tag_closure tc on tc.ancestor_id = w.tag_id
    join public.card_tags ct on ct.tag_id = tc.descendant_id
    join public.cards c on c.id = ct.card_id
    where c.deleted_at is null and c.type_line not ilike '%Planeswalker%'
  )
  select jsonb_build_object(
    'massLandDenial', coalesce((select jsonb_agg(card_id order by card_id) from tagged where kind = 'massLandDenial'), '[]'::jsonb),
    'extraTurns', coalesce((select jsonb_agg(card_id order by card_id) from tagged where kind = 'extraTurns'), '[]'::jsonb)
  ) as value
`;

export async function loadBracketData(sql: Sql, { inlineCards = false }: { inlineCards?: boolean } = {}): Promise<BracketData> {
  const [[rulesRow], [cardsRow], combos] = await Promise.all([
    sql<{ value: unknown }[]>`select value from public.app_config where key = 'brackets'`,
    inlineCards
      ? bracketCardsInline(sql)
      : sql<{ value: { massLandDenial: number[]; extraTurns: number[] } }[]>`select public.bracket_cards() as value`,
    sql<
      {
        variant_id: string;
        card_ids: number[];
        commander_card_ids: number[];
        template_names: string[];
        results: string[];
        contextual_results: string[];
        min_bracket: number;
      }[]
    >`
      select variant_id, card_ids, commander_card_ids, template_names, results, contextual_results, min_bracket
      from corpus.spellbook_combos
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
    })),
  );
  return {
    rules: parseBracketRules(rulesRow?.value),
    cards: { massLandDenial: new Set(cardsRow?.value.massLandDenial ?? []), extraTurns: new Set(cardsRow?.value.extraTurns ?? []) },
    combosByCard,
  };
}
