-- One row a commander (or pair) with its whole card list, for the reads that take a commander's cards together: Discover
-- first. commander_card_stats keeps a row a card and repeats values that move with every new deck, so one deck rewrote
-- thousands of rows, scattered them over the disk and made a first Discover search read 6,000 to 10,000 places. Here one
-- deck rewrites one row, and a commander's cards can't be anywhere but together.
--
-- Counts only: the shrunk play rate and synergy are worked out when read, by the nightly baseline's own expression, from
-- card_global_stats.rate and app_config.corpus.shrinkAlpha. The worker copies the lists from commander_card_stats in the
-- transaction that changes it (key-stats.ts mergeCardLists), and again for every commander nightly.
--
-- Rollback: run the bodies of serving_collection_commanders and serving_commander_matches in
-- 20261224000100_collection_commanders.sql as `create or replace`, deploy a worker that doesn't write the table, then drop it.

create table public.commander_card_lists (
  commander_key_id integer primary key references public.commander_keys (id) on delete cascade,
  -- Three lists in step, by card id: the card, the commander's decks with it, and its decks since the card's release
  -- (null where commander_card_stats has none: read the deck count instead).
  card_ids integer[] not null,
  decks_with integer[] not null,
  eligible_decks integer[] not null,
  check (cardinality(card_ids) = cardinality(decks_with) and cardinality(card_ids) = cardinality(eligible_decks))
);
comment on table public.commander_card_lists is
  'Per commander or pair, one row with its whole card list: card ids, decks with each, decks since each was released. Copied from commander_card_stats by the precompute worker.';

-- Read by the serving functions below only.
alter table public.commander_card_lists enable row level security;
revoke all on public.commander_card_lists from anon, authenticated;
grant select on public.commander_card_lists to service_role;

-- Filled here, so the functions below never read an empty table. It reads every row of commander_card_stats once, which
-- may pass the 2 minutes a statement is given.
set statement_timeout = 0;
insert into public.commander_card_lists (commander_key_id, card_ids, decks_with, eligible_decks)
select commander_key_id, array_agg(card_id order by card_id), array_agg(decks_with order by card_id), array_agg(eligible_decks order by card_id)
from public.commander_card_stats
group by commander_key_id;
reset statement_timeout;
analyze public.commander_card_lists;

-- As in 20261224000100_collection_commanders.sql, whose comments hold, but over the lists: same arguments, same shape out.
create or replace function public.serving_collection_commanders(p_owned integer[], p_part integer default 0, p_parts integer default 1)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with settings as materialized (
    select (select (value ->> 'maxEntries')::integer from public.app_config where key = 'collections') as max_owned,
           (select (value ->> 'shrinkAlpha')::double precision from public.app_config where key = 'corpus') as alpha,
           (select (value -> 'discover' ->> 'minDecks')::integer from public.app_config where key = 'scoring') as min_decks,
           (select least(greatest(coalesce(p_parts, 1), 1), (value ->> 'discoverParts')::integer)
              from public.app_config where key = 'serving_limits') as parts
  ),
  owned as materialized (
    select distinct x as card_id from settings s, unnest((coalesce(p_owned, '{}'::integer[]))[1:s.max_owned]) as x
  ),
  spells as materialized (
    select c.id as card_id, c.color_identity, g.rate, o.card_id is not null as owned,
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
           sum(greatest(y.synergy, 0)) as signature,
           coalesce(sum(greatest(y.synergy, 0)) filter (where c.owned), 0) as owned_signature,
           sum(greatest(y.synergy, 0) * greatest(y.synergy, 0)) as squares,
           sum(s.decks_with) as plays,
           coalesce(sum(s.decks_with) filter (where c.owned), 0) as owned_plays
    from settings x
    cross join keys k
    join public.commander_card_lists l on l.commander_key_id = k.id
    cross join lateral unnest(l.card_ids, l.decks_with, l.eligible_decks) as s(card_id, decks_with, eligible_decks)
    join spells c on c.card_id = s.card_id
    cross join lateral (
      select ((s.decks_with + x.alpha * c.rate) / (coalesce(s.eligible_decks, k.deck_count) + x.alpha) - c.rate)::real as synergy
    ) y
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

create or replace function public.serving_commander_matches(p_key_ids integer[], p_owned integer[], p_signature integer default 10, p_popular integer default 10)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with settings as materialized (
    select (select (value ->> 'maxEntries')::integer from public.app_config where key = 'collections') as max_owned,
           (select (value ->> 'shrinkAlpha')::double precision from public.app_config where key = 'corpus') as alpha,
           (select (value ->> 'matchCommanders')::integer from public.app_config where key = 'serving_limits') as max_keys
  ),
  keys as materialized (
    select k.id, k.slug, k.commander_1, k.commander_2, k.color_identity, s.deck_count, s.role_profile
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
    select k.id, s.card_id, s.decks_with, y.synergy, o.card_id is not null as owned
    from settings x
    cross join keys k
    join public.commander_card_lists l on l.commander_key_id = k.id
    cross join lateral unnest(l.card_ids, l.decks_with, l.eligible_decks) as s(card_id, decks_with, eligible_decks)
    join public.cards c on c.id = s.card_id
    -- A card has no baseline until the night after its first deck: its rate is 0 until then, as the worker reads it.
    left join public.card_global_stats g on g.card_id = s.card_id
    cross join lateral (
      select ((s.decks_with + x.alpha * coalesce(g.rate, 0)) / (coalesce(s.eligible_decks, k.deck_count) + x.alpha) - coalesce(g.rate, 0))::real as synergy
    ) y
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
