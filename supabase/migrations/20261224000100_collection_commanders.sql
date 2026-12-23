-- Which of the commanders a player owns their collection suits (the Discover page). Three read functions, no tables and
-- no writes. They return facts, counts and sums; the chance a collection has of holding a card, the score, the floor and
-- the order are @mtg/core/scoring's (discover.ts).
--
-- They run for service_role alone, unlike the other serving_* functions: one request may read every commander a player
-- owns, so the server calls them behind the visitor's request budget and nobody can call them around it.
--
-- `synergy` is ours (commander_card_stats: the commander's shrunk play rate less the rate over every deck that could play
-- the card), never EDHREC's. Lands are left out: every deck runs them, and basics are free.
--
-- Rollback: drop the three functions, then take `discover` out of app_config.scoring and app_config.rate_limits, and
-- `discoverParts` and `matchCommanders` out of app_config.serving_limits.

-- floor and minShare: what `cli eval:discover` gives for a match that beats 90% of commanders set against real collections.
update public.app_config
   set value = jsonb_set(value, '{discover}', '{"floor": 3.15, "minShare": 0.3, "minDecks": 50}'::jsonb),
       updated_at = now()
 where key = 'scoring' and value -> 'discover' is null;

-- discoverParts: most parts a request may split its commanders into. matchCommanders: most commanders one details read takes.
update public.app_config
   set value = value || '{"discoverParts": 8, "matchCommanders": 24}'::jsonb,
       updated_at = now()
 where key = 'serving_limits' and not value ?& array['discoverParts', 'matchCommanders'];

-- Its own request budget: one request reads every owned commander's cards, many times what another recommendation costs.
update public.app_config
   set value = jsonb_set(value, '{discover}', '{"limit": 12, "windowSeconds": 60}'::jsonb),
       updated_at = now()
 where key = 'rate_limits' and value -> 'discover' is null;

-- How many commanders serving_collection_commanders would read for a collection: the caller sizes its parts by it.
create function public.serving_collection_commander_count(p_owned integer[])
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  with owned as materialized (
    select distinct x as card_id
    from unnest((coalesce(p_owned, '{}'::integer[]))[1:(select (value ->> 'maxEntries')::integer from public.app_config where key = 'collections')]) as x
  )
  select count(*)::integer
  from public.commander_keys k
  join owned a on a.card_id = k.commander_1
  left join owned b on b.card_id = k.commander_2
  join public.commander_stats s on s.commander_key_id = k.id
  where s.deck_count >= (select (value -> 'discover' ->> 'minDecks')::integer from public.app_config where key = 'scoring')
    and (k.commander_2 is null or b.card_id is not null)
$$;

revoke all on function public.serving_collection_commander_count(integer[]) from public, anon, authenticated;
grant execute on function public.serving_collection_commander_count(integer[]) to service_role;

-- The owned commanders (both, for a pair) with at least scoring.discover.minDecks decks, and what the collection holds of
-- each one's cards. A large collection owns thousands, more than one statement should read, so the
-- caller asks for them in p_parts parts at once; part p_part holds the keys whose id leaves that remainder.
--
-- Nonland cards are cut into 10 bands by how widely they are played, each band holding a tenth of all plays, so band 9 is
-- a few dozen staples and band 0 the thousands of cards hardly anyone plays.
--   pool: [colour identity, band, cards, owned], over every nonland card legal in Commander
--   fits: [key, commander, second commander, colour identity, decks, bands], where bands is [band, signature weight,
--         owned signature weight, sum of squares of the weights, plays, owned plays] and the signature is the cards with
--         synergy above 0, weighted by it. The commanders' own cards are left out.
create function public.serving_collection_commanders(p_owned integer[], p_part integer default 0, p_parts integer default 1)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with settings as materialized (
    select (select (value ->> 'maxEntries')::integer from public.app_config where key = 'collections') as max_owned,
           (select (value -> 'discover' ->> 'minDecks')::integer from public.app_config where key = 'scoring') as min_decks,
           (select least(greatest(coalesce(p_parts, 1), 1), (value ->> 'discoverParts')::integer)
              from public.app_config where key = 'serving_limits') as parts
  ),
  owned as materialized (
    select distinct x as card_id from settings s, unnest((coalesce(p_owned, '{}'::integer[]))[1:s.max_owned]) as x
  ),
  spells as materialized (
    select c.id as card_id, c.color_identity, o.card_id is not null as owned,
           least(9, floor(10 * (sum(g.decks_with) over (order by g.decks_with, c.id))::double precision
                             / nullif(sum(g.decks_with) over (), 0))::integer) as band
    from public.cards c
    join public.card_global_stats g on g.card_id = c.id
    left join owned o on o.card_id = c.id
    -- The front face's types, as public.card_category reads them: calling it for every card takes 200 ms.
    where c.deleted_at is null and c.legal_commander = 'legal' and split_part(c.type_line, ' // ', 1) not like '%Land%'
  ),
  keys as materialized (
    select k.id, k.commander_1, k.commander_2, k.color_identity, s.deck_count
    from settings x
    cross join public.commander_keys k
    join owned a on a.card_id = k.commander_1
    left join owned b on b.card_id = k.commander_2
    join public.commander_stats s on s.commander_key_id = k.id
    where s.deck_count >= x.min_decks
      and (k.commander_2 is null or b.card_id is not null)
      and k.id % x.parts = coalesce(p_part, 0)
  ),
  bands as (
    select k.id, c.band,
           sum(greatest(s.synergy, 0)) as signature,
           coalesce(sum(greatest(s.synergy, 0)) filter (where c.owned), 0) as owned_signature,
           sum(greatest(s.synergy, 0) * greatest(s.synergy, 0)) as squares,
           sum(s.decks_with) as plays,
           coalesce(sum(s.decks_with) filter (where c.owned), 0) as owned_plays
    from keys k
    join public.commander_card_stats s on s.commander_key_id = k.id
    join spells c on c.card_id = s.card_id
    where s.card_id <> k.commander_1 and s.card_id is distinct from k.commander_2
    group by k.id, c.band
  )
  select jsonb_build_object(
    'pool', coalesce(
      (select jsonb_agg(jsonb_build_array(p.color_identity, p.band, p.cards, p.owned))
       from (select color_identity, band, count(*) as cards, count(*) filter (where owned) as owned from spells group by 1, 2) p),
      '[]'::jsonb),
    'fits', coalesce(
      (select jsonb_agg(jsonb_build_array(k.id, k.commander_1, k.commander_2, k.color_identity, k.deck_count, b.bands) order by k.id)
       from keys k
       join (select id, jsonb_agg(jsonb_build_array(band, signature, owned_signature, squares, plays, owned_plays) order by band) as bands
             from bands group by id) b on b.id = k.id),
      '[]'::jsonb)
  )
$$;

revoke all on function public.serving_collection_commanders(integer[], integer, integer) from public, anon, authenticated;
grant execute on function public.serving_collection_commanders(integer[], integer, integer) to service_role;

-- What the page shows of the commanders it picked, for at most serving_limits.matchCommanders keys. Per key:
--   signature: [card, decks with it], the owned cards its decks play most above others, best first
--   popular: [card, decks with it], the cards its decks play most that aren't owned
--   roles: role id -> owned cards filling it that its colours allow, lands included as role_profile counts them
--   roleProfile: role id -> how many its average deck runs (commander_stats)
create function public.serving_commander_matches(p_key_ids integer[], p_owned integer[], p_signature integer default 10, p_popular integer default 10)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with settings as materialized (
    select (select (value ->> 'maxEntries')::integer from public.app_config where key = 'collections') as max_owned,
           (select (value ->> 'matchCommanders')::integer from public.app_config where key = 'serving_limits') as max_keys
  ),
  keys as materialized (
    select k.id, k.slug, k.commander_1, k.commander_2, k.color_identity, s.role_profile
    from (select distinct x from settings s, unnest((coalesce(p_key_ids, '{}'::integer[]))[1:s.max_keys]) as x) a
    join public.commander_keys k on k.id = a.x
    join public.commander_stats s on s.commander_key_id = k.id
  ),
  owned as materialized (
    select c.id as card_id, c.color_identity
    from (select distinct x from settings s, unnest((coalesce(p_owned, '{}'::integer[]))[1:s.max_owned]) as x) a
    join public.cards c on c.id = a.x
    where c.deleted_at is null and c.legal_commander = 'legal'
  ),
  played as materialized (
    select k.id, s.card_id, s.decks_with, s.synergy, o.card_id is not null as owned
    from keys k
    join public.commander_card_stats s on s.commander_key_id = k.id
    join public.cards c on c.id = s.card_id
    left join owned o on o.card_id = s.card_id
    where s.card_id <> k.commander_1 and s.card_id is distinct from k.commander_2
      and c.deleted_at is null and c.legal_commander = 'legal' and split_part(c.type_line, ' // ', 1) not like '%Land%'
  ),
  signature as (
    select id, jsonb_agg(jsonb_build_array(card_id, decks_with) order by n) as cards
    from (select *, row_number() over (partition by id order by synergy desc, card_id) as n from played where owned and synergy > 0) r
    where n <= least(greatest(coalesce(p_signature, 10), 0), 20)
    group by id
  ),
  popular as (
    select id, jsonb_agg(jsonb_build_array(card_id, decks_with) order by n) as cards
    from (select *, row_number() over (partition by id order by decks_with desc, card_id) as n from played where not owned) r
    where n <= least(greatest(coalesce(p_popular, 10), 0), 20)
    group by id
  ),
  roles as (
    select id, jsonb_object_agg(role_id, cards) as roles
    from (
      select k.id, r.role_id, count(*) as cards
      from keys k
      join owned o on (o.color_identity & ~k.color_identity) = 0 and o.card_id <> k.commander_1 and o.card_id is distinct from k.commander_2
      join public.card_roles r on r.card_id = o.card_id
      group by k.id, r.role_id
    ) c
    group by id
  )
  select coalesce(
    jsonb_object_agg(k.id, jsonb_build_object(
      'slug', k.slug,
      'signature', coalesce(s.cards, '[]'::jsonb),
      'popular', coalesce(p.cards, '[]'::jsonb),
      'roles', coalesce(r.roles, '{}'::jsonb),
      'roleProfile', k.role_profile)),
    '{}'::jsonb)
  from keys k
  left join signature s on s.id = k.id
  left join popular p on p.id = k.id
  left join roles r on r.id = k.id
$$;

revoke all on function public.serving_commander_matches(integer[], integer[], integer, integer) from public, anon, authenticated;
grant execute on function public.serving_commander_matches(integer[], integer[], integer, integer) to service_role;
