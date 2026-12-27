-- Swap's request (POST /api/recs/swaps) in two reads instead of one: what ranking needs for every candidate, then the
-- cards and tag matches of the few that are shown. serving_swap_pools carries all of it for some 3,000 cards, about 6 MB
-- for 20 targets, of which ranking reads a seventh.
--
-- serving_swap_ranks: serving_swap_pools' rungs, order and numbers, with the facts of each card that ranking reads.
-- serving_swap_matches: the tag matches of the pairs it is given. The shown cards themselves come from serving_cards.
-- serving_swap_pools stays for the app while these aren't there.
--
-- Rollback: drop function public.serving_swap_ranks(integer[], integer[], integer[], boolean, integer[], integer);
-- drop function public.serving_swap_matches(integer[], integer[], smallint[]); the app goes back to serving_swap_pools.
-- Then revalidate the tag "recs": pools the app has cached still ask serving_swap_matches for what they show.

create function public.serving_swap_ranks(
  p_targets integer[],
  p_commander_ids integer[],
  p_exclude integer[],
  p_allow_game_changers boolean,
  p_owned integer[] default null,
  p_limit integer default 120
)
returns jsonb
language sql
stable
security definer
set search_path = ''
-- The planner expects a row or two of the steps below, which hold thousands, and would loop over them: hash joins only.
set enable_nestloop = off
as $$
  with asked as materialized (
    select (coalesce(p_targets, '{}'::integer[]))[1:40] as targets,
           (coalesce(p_exclude, '{}'::integer[]))[1:l.deck_cards] as exclude,
           least(coalesce(p_limit, l.pool_cards), l.pool_cards) as pool_limit
    from (
      select (value ->> 'poolCards')::integer as pool_cards, (value ->> 'deckCards')::integer as deck_cards
      from public.app_config where key = 'serving_limits'
    ) l
  ),
  targets as materialized (
    select c.id, c.mana_value, public.card_category(c.type_line) as category
    from public.cards c
    where c.id = any ((select a.targets from asked a)::integer[])
  ),
  colours as (
    select coalesce(
             (select bit_or(c.color_identity) from public.cards c where c.id = any (coalesce(p_commander_ids, '{}'::integer[])) and c.deleted_at is null),
             0
           )::smallint as mask
  ),
  pool_weights as materialized (
    select (cfg.value #>> '{weights,swap,collection_less,tag}')::double precision as tag,
           (cfg.value #>> '{weights,swap,collection_less,staple}')::double precision as staple,
           (cfg.value #>> '{weights,swap,collection_less,manaValue}')::double precision as mana_value,
           (cfg.value #>> '{swap,manaValueFalloff}')::double precision as falloff,
           (cfg.value #>> '{swap,tagSimilarityFloor}')::double precision as floor,
           (cfg.value #>> '{swap,ladderMinSuggestions}')::integer as ladder_min,
           (cfg.value #>> '{swap,slotManaValueRange}')::double precision as slot_range
    from public.app_config cfg
    where cfg.key = 'scoring'
  ),
  owned as materialized (
    select distinct unnest(
             -- A collection is at most app_config.collections.maxEntries cards.
             p_owned[1:(select (value ->> 'maxEntries')::integer from public.app_config where key = 'collections')]
           ) as id
  ),
  -- By the index, before any card is looked at: serving_swap_candidates' plan walks the whole catalog instead, one probe
  -- of this table a card.
  substitutes as materialized (
    select s.card_id as target, s.substitute_id, s.tag_similarity, s.is_functional_twin
    from public.card_substitutes s
    where s.card_id = any ((select a.targets from asked a)::integer[])
  ),
  -- The cards any target may take, each read once.
  substitute_cards as materialized (
    select c.id, c.name, c.mana_value, coalesce(st.staple_score, 0) as staple_score
    from (select distinct substitute_id as id from substitutes) d
    join public.cards c on c.id = d.id
    left join public.card_stats st on st.card_id = c.id
    cross join colours
    where c.deleted_at is null
      and c.legal_commander = 'legal'
      and not c.is_basic_land
      and (c.color_identity & ~colours.mask) = 0
      and c.id <> all ((select a.exclude from asked a)::integer[])
      and (p_allow_game_changers or not c.game_changer)
      and (p_owned is null or c.id in (select o.id from owned o))
  ),
  ranked as materialized (
    select s.target, c.id as card_id, s.tag_similarity, s.is_functional_twin, c.staple_score::real as staple_score,
           row_number() over (
             partition by s.target
             order by s.is_functional_twin desc,
                      (w.tag * s.tag_similarity
                        + w.staple * c.staple_score
                        + w.mana_value * exp(greatest(-abs(c.mana_value - coalesce(t.mana_value, c.mana_value)) / w.falloff, -700))) desc,
                      c.name
           ) as "position"
    from substitutes s
    join substitute_cards c on c.id = s.substitute_id
    join targets t on t.id = s.target
    cross join pool_weights w
  ),
  picked as materialized (
    select * from ranked where "position" <= (select a.pool_limit from asked a)
  ),
  rung1 as materialized (
    select target, card_id from ranked where tag_similarity >= (select floor from pool_weights)
  ),
  -- The targets rung 1 leaves short: only these look further down the ladder.
  short_of_tags as materialized (
    select t.* from targets t
    where (select count(*) from rung1 r where r.target = t.id) < (select ladder_min from pool_weights)
  ),
  role_ranked as (
    select shared.target, c.id as card_id, coalesce(st.staple_score, 0)::real as staple_score,
           row_number() over (
             partition by shared.target
             order by (w.staple * coalesce(st.staple_score, 0)
                        + w.mana_value * exp(greatest(-abs(c.mana_value - shared.mana_value) / w.falloff, -700))) desc,
                      c.name
           ) as "position"
    from (
      select distinct t.id as target, t.mana_value, cr.card_id
      from short_of_tags t
      join public.card_roles tr on tr.card_id = t.id
      join public.card_roles cr on cr.role_id = tr.role_id
      where p_owned is null or cr.card_id in (select o.id from owned o)
    ) shared
    join public.cards c on c.id = shared.card_id
    left join public.card_stats st on st.card_id = c.id
    cross join colours
    cross join pool_weights w
    where c.id <> shared.target
      and c.deleted_at is null
      and c.legal_commander = 'legal'
      and not c.is_basic_land
      and (c.color_identity & ~colours.mask) = 0
      and c.id <> all ((select a.exclude from asked a)::integer[])
      and (p_allow_game_changers or not c.game_changer)
      and (shared.target, c.id) not in (select r.target, r.card_id from rung1 r)
  ),
  role_picked as materialized (
    select * from role_ranked where "position" <= (select a.pool_limit from asked a)
  ),
  short_of_roles as materialized (
    select t.* from short_of_tags t
    where (select count(*) from rung1 r where r.target = t.id) + (select count(*) from role_picked r where r.target = t.id)
          < (select ladder_min from pool_weights)
  ),
  slot_ranked as (
    select t.id as target, c.id as card_id, coalesce(st.staple_score, 0)::real as staple_score,
           row_number() over (
             partition by t.id
             order by (w.staple * coalesce(st.staple_score, 0)
                        + w.mana_value * exp(greatest(-abs(c.mana_value - t.mana_value) / w.falloff, -700))) desc,
                      c.name
           ) as "position"
    from short_of_roles t
    cross join pool_weights w
    cross join colours
    -- Each branch checks the slot itself: here the index has done it, and card_category is slow to call on every row again.
    cross join lateral (
      select oc.id, oc.name, oc.mana_value, oc.color_identity, oc.game_changer
      from owned o
      join public.cards oc on oc.id = o.id
      where oc.deleted_at is null and oc.legal_commander = 'legal' and not oc.is_basic_land
        and abs(oc.mana_value - t.mana_value) <= w.slot_range
        and public.card_category(oc.type_line) = t.category
      union all
      select ac.id, ac.name, ac.mana_value, ac.color_identity, ac.game_changer
      from public.cards ac
      where p_owned is null and ac.deleted_at is null and ac.legal_commander = 'legal' and not ac.is_basic_land
        and public.card_category(ac.type_line) = t.category
        and ac.mana_value between t.mana_value - w.slot_range and t.mana_value + w.slot_range
    ) c
    left join public.card_stats st on st.card_id = c.id
    where c.id <> t.id
      and (c.color_identity & ~colours.mask) = 0
      and c.id <> all ((select a.exclude from asked a)::integer[])
      and (p_allow_game_changers or not c.game_changer)
      and (t.id, c.id) not in (select r.target, r.card_id from rung1 r)
      and (t.id, c.id) not in (select r.target, r.card_id from role_picked r)
  ),
  slot_picked as materialized (
    select * from slot_ranked where "position" <= (select a.pool_limit from asked a)
  ),
  laddered as materialized (
    select target, card_id, tag_similarity, staple_score, is_functional_twin, 1::smallint as rung, "position" from picked
    union all
    select target, card_id, 0::real, staple_score, false, 2::smallint, "position" from role_picked
    union all
    select target, card_id, 0::real, staple_score, false, 3::smallint, "position" from slot_picked
  )
  -- Best first within each rung: [card, tag similarity, staple score, twin, rung].
  select jsonb_build_object(
    'pools', coalesce((
      select jsonb_object_agg(o.target, o.rows)
      from (
        select l.target,
               jsonb_agg(
                 jsonb_build_array(l.card_id, l.tag_similarity, l.staple_score, l.is_functional_twin, l.rung)
                 order by l.rung, l."position"
               ) as rows
        from laddered l
        group by l.target
      ) o
    ), '{}'::jsonb),
    -- Every card once, the targets included: its values in the order of 'columns', which are serving_card's names.
    'columns', jsonb_build_array(
      'card_id', 'name', 'mana_value', 'mana_cost', 'type_line', 'color_identity', 'game_changer', 'keywords', 'is_basic_land',
      'reference_price_usd', 'reference_price_finish', 'prices_as_of', 'release_month', 'baseline_rate', 'baseline_decks_with', 'baseline_eligible_decks',
      'decks_with', 'commander_decks', 'partner_decks_with', 'partner_too_early', 'prior_rate', 'prior_decks', 'edhrec_floor', 'edhrec_decks',
      'own_decks_with', 'own_too_early', 'band_decks_with', 'global_band_decks_with'
    ),
    'cards', coalesce((
      select jsonb_agg(
               jsonb_build_array(
                 r.card_id, r.name, r.mana_value, r.mana_cost, r.type_line, r.color_identity, r.game_changer, r.keywords, r.is_basic_land,
                 r.reference_price_usd, r.reference_price_finish, r.prices_as_of, r.release_month, r.baseline_rate, r.baseline_decks_with, r.baseline_eligible_decks,
                 r.decks_with, r.commander_decks, r.partner_decks_with, r.partner_too_early, r.prior_rate, r.prior_decks, r.edhrec_floor, r.edhrec_decks,
                 r.own_decks_with, r.own_too_early, r.band_decks_with, r.global_band_decks_with
               )
             )
      from public.serving_cards(p_commander_ids, array(select id from targets union select card_id from laddered)) r
    ), '[]'::jsonb)
  )
$$;

revoke all on function public.serving_swap_ranks(integer[], integer[], integer[], boolean, integer[], integer) from public;
grant execute on function public.serving_swap_ranks(integer[], integer[], integer[], boolean, integer[], integer) to anon, authenticated, service_role;

-- What each target and its replacement have in common, for pairs serving_swap_ranks gave: p_targets, p_cards and p_rungs
-- are read side by side. A pair of rung 1 meets at its functional tags, one of rung 2 at its roles, one of rung 3 nowhere.
-- The rung is part of the pair: a card under the similarity floor can stand on rung 1 and on rung 2.
-- At most 1,000 pairs are read, more than twice what the app shows.
create function public.serving_swap_matches(p_targets integer[], p_cards integer[], p_rungs smallint[])
returns jsonb
language sql
stable
security definer
set search_path = ''
-- As above: the planner expects a pair or two, and its loops grow with the square of what is asked.
set enable_nestloop = off
as $$
  with asked as materialized (
    select distinct a.target, a.card_id, a.rung
    from unnest(p_targets[1:1000], p_cards[1:1000], p_rungs[1:1000]) as a (target, card_id, rung)
    where a.target is not null and a.card_id is not null
  ),
  targets as materialized (
    select distinct target as id from asked where rung = 1
  ),
  picked as materialized (
    select target, card_id from asked where rung = 1
  ),
  role_picked as materialized (
    select target, card_id from asked where rung = 2
  ),
  functional as materialized (
    select tag_id from public.functional_tags
  ),
  -- Each tag of a target with what it can meet a candidate's tag at.
  target_ancestors as materialized (
    select t.id as target, ct.tag_id as target_tag, tc.ancestor_id, tc.depth as target_depth
    from targets t
    join public.card_tags ct on ct.card_id = t.id
    join functional f on f.tag_id = ct.tag_id
    join public.tag_closure tc on tc.descendant_id = ct.tag_id and tc.depth <= 2
    join functional fa on fa.tag_id = tc.ancestor_id
  ),
  -- Each candidate's tags once, however many targets it stands for.
  candidate_ancestors as materialized (
    select ct.card_id, ct.tag_id as candidate_tag, tc.ancestor_id, tc.depth as candidate_depth
    from (select distinct card_id from picked) p
    join public.card_tags ct on ct.card_id = p.card_id
    join functional f on f.tag_id = ct.tag_id
    join public.tag_closure tc on tc.descendant_id = ct.tag_id and tc.depth <= 2
    where tc.ancestor_id in (select ancestor_id from target_ancestors)
  ),
  pairs as materialized (
    select distinct on (p.target, c.card_id, t.target_tag)
      p.target, c.card_id, t.target_tag, c.candidate_tag, t.ancestor_id,
      t.target_depth + c.candidate_depth as distance
    from picked p
    join candidate_ancestors c on c.card_id = p.card_id
    join target_ancestors t on t.target = p.target and t.ancestor_id = c.ancestor_id
    order by p.target, c.card_id, t.target_tag, t.target_depth + c.candidate_depth, t.ancestor_id, c.candidate_tag
  ),
  matched as materialized (
    select p.target, p.card_id,
           jsonb_agg(
             jsonb_build_array(p.target_tag, p.candidate_tag, case when p.distance = 0 then null else p.ancestor_id end, p.distance)
             order by p.distance, p.target_tag
           ) as matches
    from pairs p
    group by p.target, p.card_id
  ),
  role_matches as materialized (
    select p.target, p.card_id,
           jsonb_agg(
             jsonb_build_array(cr.role_id, cr.role_id, null, 0)
             order by cr.role_id
           ) as matches
    from role_picked p
    join public.card_roles cr on cr.card_id = p.card_id
    join public.card_roles tr on tr.card_id = p.target and tr.role_id = cr.role_id
    group by p.target, p.card_id
  )
  -- [target, card, rung, matches] a pair that has any, a match as [target tag, candidate tag, the tag they meet at (null:
  -- the same tag), distance].
  select jsonb_build_object(
    'matches', coalesce((
      select jsonb_agg(jsonb_build_array(m.target, m.card_id, m.rung, m.matches))
      from (select target, card_id, 1 as rung, matches from matched union all select target, card_id, 2, matches from role_matches) m
    ), '[]'::jsonb),
    -- The tags the matches name, with the slugs and labels the app shows.
    'tags', coalesce((
      select jsonb_agg(jsonb_build_object('id', t.id, 'slug', t.slug, 'label', t.label))
      from public.tags t
      where t.id in (
        select v.tag_id
        from pairs p
        cross join lateral (
          values (p.target_tag), (p.candidate_tag), (case when p.distance = 0 then null else p.ancestor_id end)
        ) as v (tag_id)
        union
        select tr.role_id from role_picked p join public.card_roles tr on tr.card_id = p.target
      )
    ), '[]'::jsonb)
  )
$$;

revoke all on function public.serving_swap_matches(integer[], integer[], smallint[]) from public;
grant execute on function public.serving_swap_matches(integer[], integer[], smallint[]) to anon, authenticated, service_role;
