-- T139: Spellbook's notable prerequisites, the setup a combo needs beyond its named pieces (a life total, no basic lands
-- in the library, a way to give lifelink). Raw keeps the text as published; the collated and served combos carry
-- whether there is any, so Build's win step never promises a combo that needs it.

alter table spellbook.combos add column notable_prerequisites text not null default '';
alter table corpus.spellbook_combos add column notable_setup boolean not null default false;
alter table public.spellbook_combo_details add column notable_setup boolean not null default false;

-- The served combos gain notable_setup (a new column: the return type changes, so drop and create).
drop function public.serving_deck_combos(integer[], integer[], integer[], boolean, boolean, integer);

create or replace function public.serving_deck_combos(
  p_card_ids integer[],
  p_commander_ids integer[],
  p_exclude integer[] default '{}',
  p_allow_game_changers boolean default true,
  p_near boolean default true,
  p_limit integer default 600
)
returns table (
  variant_id text,
  pieces integer[],
  min_bracket smallint,
  results text[],
  contextual_results text[],
  template_names text[],
  notable_setup boolean,
  missing integer,
  card public.serving_card
)
language sql
stable
security definer
set search_path = ''
as $$
  with deck as materialized (
    select coalesce(array_agg(distinct x), '{}'::integer[]) as ids
    from unnest(coalesce(p_card_ids, '{}'::integer[]) || coalesce(p_commander_ids, '{}'::integer[])) as x
  ),
  commanders as materialized (
    select coalesce(array_agg(distinct x), '{}'::integer[]) as ids from unnest(coalesce(p_commander_ids, '{}'::integer[])) as x
  ),
  colours as (
    select coalesce(bit_or(c.color_identity), 0)::smallint as mask
    from public.cards c, commanders m
    where c.id = any (m.ids) and c.deleted_at is null
  ),
  hits as materialized (
    select p.variant_id, p.pieces, p.commander_pieces, p.min_bracket, count(*)::integer as held
    from public.spellbook_combo_pieces p, deck d
    where p.card_id = any (d.ids)
    group by p.variant_id, p.pieces, p.commander_pieces, p.min_bracket
    having count(*) >= cardinality(p.pieces) - case when p_near then 1 else 0 end
  ),
  combos as materialized (
    select h.variant_id, h.pieces, h.min_bracket,
           case when h.held < cardinality(h.pieces)
                then (select m from unnest(h.pieces) as m, deck d where m <> all (d.ids) limit 1)
           end as missing
    from hits h, commanders cm
    where h.commander_pieces <@ cm.ids
  ),
  allowed as (
    select c.variant_id, c.pieces, c.min_bracket, c.missing,
           row_number() over (order by c.missing is not null, cardinality(c.pieces), c.variant_id) as place
    from combos c
    cross join colours
    left join public.cards card on card.id = c.missing
    where c.missing is null
       or (card.deleted_at is null
           and card.legal_commander = 'legal'
           and not card.is_basic_land
           and (card.color_identity & ~colours.mask) = 0
           and card.id <> all (coalesce(p_exclude, '{}'::integer[]))
           and (p_allow_game_changers or not card.game_changer))
  ),
  -- Every complete combo, then the one-short ones up to p_limit: the bracket rules read the complete ones.
  picked as materialized (
    select a.variant_id, a.pieces, a.min_bracket, a.missing
    from allowed a
    where a.missing is null
       or a.place <= (select count(*) from allowed c where c.missing is null) + greatest(coalesce(p_limit, 0), 0)
  )
  select p.variant_id, p.pieces, p.min_bracket, d.results, d.contextual_results, d.template_names, d.notable_setup, p.missing, r
  from picked p
  join public.spellbook_combo_details d on d.variant_id = p.variant_id
  left join public.serving_cards(p_commander_ids, array(select distinct missing from picked where missing is not null)) r
    on r.card_id = p.missing
  order by p.missing is not null, cardinality(p.pieces), p.variant_id
$$;

revoke all on function public.serving_deck_combos(integer[], integer[], integer[], boolean, boolean, integer) from public;
grant execute on function public.serving_deck_combos(integer[], integer[], integer[], boolean, boolean, integer)
  to anon, authenticated, service_role;
