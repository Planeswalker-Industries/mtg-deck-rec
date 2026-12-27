-- Build's read (POST /api/recs/build) in parts, so its waits on the disk overlap. serving_build_pool runs the pool, the
-- pairs, the combos and the grade's inputs one after another in one query: for a commander nobody has read lately that
-- is 3 to 4 s, past the 3 s a visitor's query may take. Here the pool is read first, then everything that depends on its
-- cards at the same moment, each a short query of its own.
--
-- serving_build_part gives serving_build_pool's keys, a part at a time:
--   pool   pool: the add pool for one ownership (p_owned, or everyone's), without `part`: the caller knows which it asked for
--   pairs  own, global: the pairs among p_card_ids
--   combos combos, missing: the combos p_card_ids and the commanders make or nearly make
--   cards  cards, basics, tapped, mayTap: the cards' weights, the basic lands, and how the lands enter
-- p_card_ids is the pools' cards and the deck's. The grade's inputs come from serving_grade_inputs, as they are.
-- serving_build_pool stays for the app while this isn't there.
--
-- Rollback: drop function public.serving_build_part(text, integer[], integer[], integer[], boolean, text[], integer[], integer);
-- the app goes back to serving_build_pool.

create function public.serving_build_part(
  p_part text,
  p_commander_ids integer[],
  p_card_ids integer[] default '{}',
  p_exclude integer[] default '{}',
  p_allow_game_changers boolean default true,
  p_basic_names text[] default '{}',
  p_owned integer[] default null,
  p_limit integer default 400
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_limits jsonb := (select value from public.app_config where key = 'serving_limits');
  -- A collection's pool and everyone's, each up to two pools (the commanders' or their partners', and the colours'), then the deck.
  v_ids integer[] := (coalesce(p_card_ids, '{}'::integer[]))[1:4 * (v_limits ->> 'poolCards')::integer + (v_limits ->> 'deckCards')::integer];
begin
  case p_part
  when 'pool' then
    return (
      select jsonb_build_object(
        'pool', coalesce(jsonb_agg(jsonb_build_object('pool', p.pool, 'position', p."position", 'card', p.card)), '[]'::jsonb))
      from public.serving_add_pool(
        p_commander_ids,
        p_exclude,
        p_allow_game_changers,
        -- A collection is at most app_config.collections.maxEntries cards.
        p_owned[1:(select (value ->> 'maxEntries')::integer from public.app_config where key = 'collections')],
        least(coalesce(p_limit, (v_limits ->> 'poolCards')::integer), (v_limits ->> 'poolCards')::integer),
        'adds') p
    );

  when 'pairs' then
    return (
      with target as materialized (
        select m.ids[1] as c1, coalesce(m.ids[2], 0) as c2
        from (select array_agg(distinct x order by x) as ids from unnest(p_commander_ids) as x) m
      )
      select jsonb_build_object(
        'own', coalesce((
          select jsonb_agg(jsonb_build_array(p.card_a, p.card_b, p.lift))
          from public.commander_card_pairs p, target t
          where p.commander_1 = t.c1 and p.commander_2 = t.c2 and p.card_a = any (v_ids) and p.card_b = any (v_ids)
        ), '[]'::jsonb),
        'global', coalesce((
          select jsonb_agg(jsonb_build_array(p.card_a, p.card_b, p.lift))
          from public.card_pairs p
          where p.card_a = any (v_ids) and p.card_b = any (v_ids)
        ), '[]'::jsonb))
    );

  when 'combos' then
    return (
      with combos as materialized (
        select * from public.serving_deck_combos(v_ids, p_commander_ids, p_exclude, p_allow_game_changers, true)
      )
      select jsonb_build_object(
        'combos', coalesce((select jsonb_agg(to_jsonb(c) - 'card') from combos c), '[]'::jsonb),
        -- Each missing card once: many combos share one.
        'missing', coalesce(
          (select jsonb_agg(m.card) from (select distinct on (c.missing) c.card from combos c where c.missing is not null order by c.missing) m),
          '[]'::jsonb))
    );

  when 'cards' then
    return (
      with ids as materialized (
        select distinct x as card_id from unnest(v_ids) as x
      ),
      target as materialized (
        select (select k.id from public.commander_keys k
                 where k.commander_1 = m.ids[1] and coalesce(k.commander_2, 0) = coalesce(m.ids[2], 0)) as key_id
        from (select array_agg(distinct x order by x) as ids from unnest(p_commander_ids) as x) m
      ),
      weights as (
        select i.card_id, coalesce(s.inclusion_shrunk, g.rate, 0)::real as rate, coalesce(s.decks_with, 0) as key_decks
        from ids i
        cross join target t
        left join public.commander_card_stats s on s.commander_key_id = t.key_id and s.card_id = i.card_id
        left join public.card_global_stats g on g.card_id = i.card_id
      ),
      -- How each land enters: Tagger's tags for lands that always enter tapped and lands that may enter untapped, their
      -- ids in app_config.land_entry. A land tagged both enters untapped on a condition, so it counts as the latter.
      land_tags as materialized (
        select (value ->> 'tappedTagId')::uuid as tapped, (value ->> 'conditionalTagId')::uuid as conditional
        from public.app_config where key = 'land_entry'
      ),
      entry as materialized (
        select t.card_id, bool_or(k.ancestor_id = g.conditional) as conditional
        from land_tags g
        join public.card_tags t on t.card_id = any (v_ids)
        join public.tag_closure k on k.descendant_id = t.tag_id and k.ancestor_id in (g.tapped, g.conditional)
        group by t.card_id
      )
      select jsonb_build_object(
        'cards', coalesce((select jsonb_agg(jsonb_build_array(card_id, rate, key_decks)) from weights), '[]'::jsonb),
        'basics', coalesce((
          select jsonb_agg(to_jsonb(r))
          from public.serving_cards(p_commander_ids, array(
            -- By slug (unique, indexed): a basic land's slug is its name in lower case.
            select c.id from public.cards c
            where c.slug = any (array(select lower(n) from unnest(p_basic_names) as n)) and c.is_basic_land and c.deleted_at is null
          )) r
        ), '[]'::jsonb),
        'tapped', coalesce((select jsonb_agg(card_id order by card_id) from entry where not conditional), '[]'::jsonb),
        'mayTap', coalesce((select jsonb_agg(card_id order by card_id) from entry where conditional), '[]'::jsonb))
    );

  else
    raise exception 'Unknown build part: %', p_part using errcode = '22023';
  end case;
end
$$;

revoke all on function public.serving_build_part(text, integer[], integer[], integer[], boolean, text[], integer[], integer) from public;
grant execute on function public.serving_build_part(text, integer[], integer[], integer[], boolean, text[], integer[], integer)
  to anon, authenticated, service_role;
