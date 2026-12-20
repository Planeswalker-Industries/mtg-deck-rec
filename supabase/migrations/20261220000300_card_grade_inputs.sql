-- T131: the card grade's inputs, served to Build. A v5 learned row (app_config.learned_ranker_build, set by a release
-- file, never here) scores each card on its jobs, its price and its fit to the commander. The precompute worker
-- (`precompute-grade.ts`, after the nightly baseline) writes everything below from the corpus and the catalog, only
-- where it changed; a request reads it through serving_grade_inputs, in the build pool's round (p_grade) or beside the
-- tournament extras' second read. Nothing here is player data: it is all recomputed by the precompute.
--
-- Rollback: Build stops asking for the grade when app_config.scoring's build.grade flags are off (the release's
-- rollback file). Re-create serving_build_pool from 20261215000100_land_entry.sql with its old signature, then drop
-- serving_grade_inputs, serving_grade_globals, job_stats, grade_globals and the columns below in a later drop
-- migration.

alter type public.sync_job add value if not exists 'precompute_grade';

-- A card's jobs (functional tags held by THEME_TAG_MIN_CARDS to THEME_TAG_MAX_CARDS legal spells, most specific only),
-- how many of them share no job above them, and the creature types its text names (each type tested alone). Null until
-- the precompute's first pass; sync:printings' upsert never writes them.
alter table public.card_stats
  add column if not exists job_tag_ids uuid[],
  add column if not exists separate_jobs smallint,
  add column if not exists named_types text[];

-- Functional tags only: the grade's own inverse frequency (ln of tagged cards over the tag's), the tag's share of
-- nonland slots over every counted deck, and the tag's place in the arrays below. `idf` (0..1) is the substitutes' and
-- the search index's, and stays as it is. An ordinal is never reused: a tag that leaves keeps it, its stats null.
alter table public.tags
  add column if not exists grade_idf double precision,
  add column if not exists grade_corpus_share double precision,
  add column if not exists grade_ordinal smallint unique;

-- Per job and commander colour identity: the play-weighted median mana value of the job's cards those colours allow,
-- and their colour-baseline play per mana value (index 1 = mana value 0). A (job, identity) with no such card has no row.
create table if not exists public.job_stats (
  tag_id     uuid not null references public.tags (id) on delete cascade,
  identity   smallint not null check (identity between 0 and 31),
  median_mv  double precision not null,
  play_by_mv double precision[] not null,
  primary key (tag_id, identity)
);

-- One row ('inputs'): each creature type's inverse frequency over creature cards, in the order the pattern tries them,
-- and the minDecks the precompute gated the baselines with.
create table if not exists public.grade_globals (
  key   text primary key,
  value jsonb not null
);

-- Per commander set, for every row: its own decks' nonland slots and slots per tag (by tags.grade_ordinal, index 1 =
-- ordinal 0; counts are whole numbers, so real is exact), and its nearest commander keys with their similarity. Those
-- keys' own rows hold their profiles: a request sums them at their similarity for the tags its cards hold, which keeps
-- the summed profiles (doubles that barely compress, about 9 KB a row) out of storage.
alter table public.commander_sets
  add column if not exists tag_slots double precision,
  add column if not exists tag_counts real[],
  add column if not exists similar_key_ids integer[],
  add column if not exists similar_weights double precision[];

alter table public.job_stats enable row level security;
alter table public.grade_globals enable row level security;
create policy public_read on public.job_stats for select to anon, authenticated using (true);
create policy public_read on public.grade_globals for select to anon, authenticated using (true);
grant select on public.job_stats, public.grade_globals to anon, authenticated;
grant all on public.job_stats, public.grade_globals to service_role;

-- What the request caches per server instance: the tags' grade stats by ordinal, the creature types and the state of
-- the precompute that wrote them (its stamp tells a cache from an older pass apart).
create or replace function public.serving_grade_globals()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'state', (select version from public.precompute_state where part = 'grade'),
    'globals', (select value from public.grade_globals where key = 'inputs'),
    'tags', coalesce(
      (select jsonb_agg(jsonb_build_array(t.grade_ordinal, t.grade_idf, t.grade_corpus_share) order by t.grade_ordinal)
       from public.tags t where t.grade_ordinal is not null and t.grade_idf is not null),
      '[]'::jsonb)
  )
$$;

revoke all on function public.serving_grade_globals() from public;
grant execute on function public.serving_grade_globals() to anon, authenticated, service_role;

-- A Build request's grade inputs for its commanders and cards (`grade-served.ts` in @mtg/core reads them).
--   cards: [id, mana value, colour identity, type line, keywords, cheapest usd, jobs (tag ordinals), separate jobs,
--           named types, functional tag ordinals (parents included), baseline decks with, baseline eligible decks,
--           decks with the card for each similar key, in the set's order]
--   commanders: [id, type line, oracle text of every face (lower case), tag ordinals]
--   jobs: [tag ordinal, median mana value, [[mana value, play], ...]] for the commanders' identity and the cards'
--         jobs, play only at the mana values of the cards doing the job
--   set: the commander set's nonland slots, its similar keys' slots summed at their similarity, the similar keys
--        ([key id, weight, decks, identity], nearest first) and, for each tag ordinal the cards hold, [ordinal, the
--        set's slots with it, the similar keys' slots with it summed at their similarity]; null without a profile
create or replace function public.serving_grade_inputs(p_commander_ids integer[], p_card_ids integer[])
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with limits as materialized (
    -- The build pool's two pools, the deck's cards and the combos' missing pieces (one per combo, and
    -- serving_deck_combos returns at most its default 600 combos), at most.
    select 2 * (value ->> 'poolCards')::integer + (value ->> 'deckCards')::integer + 600 as card_limit
    from public.app_config where key = 'serving_limits'
  ),
  -- A deck has one commander or two: any more ids are not read.
  commanders as materialized (
    select coalesce(array_agg(x order by x), '{}'::integer[]) as ids
    from (select distinct x from unnest(coalesce(p_commander_ids, '{}'::integer[])) as x order by x limit 2) d
  ),
  target as materialized (
    select m.ids[1] as c1, coalesce(m.ids[2], 0) as c2,
           (select coalesce(bit_or(c.color_identity), 0)::integer from public.cards c where c.id = any (m.ids)) as identity
    from commanders m
  ),
  asked as materialized (
    select coalesce(array_agg(distinct x), '{}'::integer[]) as ids
    from limits l, unnest((coalesce(p_card_ids, '{}'::integer[]))[1:l.card_limit]) as x
  ),
  -- Functional tags with their parents, as grade ordinals, for the cards and the commanders.
  tagged as (
    select x.card_id, array_agg(distinct t.grade_ordinal order by t.grade_ordinal) as ordinals
    from (
      select ct.card_id, tc.ancestor_id as tag_id
      from public.card_tags ct
      join public.tag_closure tc on tc.descendant_id = ct.tag_id
      where ct.card_id = any ((select ids from asked) || (select ids from commanders))
      union all
      select ct.card_id, ct.tag_id
      from public.card_tags ct
      where ct.card_id = any ((select ids from asked) || (select ids from commanders))
    ) x
    join public.tags t on t.id = x.tag_id and t.grade_ordinal is not null and t.grade_idf is not null
    group by x.card_id
  ),
  cards as materialized (
    select c.id, c.mana_value, c.color_identity, c.type_line, coalesce(c.keywords, '{}'::text[]) as keywords,
           s.cheapest_usd::double precision as usd, coalesce(s.job_tag_ids, '{}'::uuid[]) as job_ids,
           coalesce((select array_agg(t.grade_ordinal order by t.grade_ordinal)
                     from unnest(s.job_tag_ids) as j (id) join public.tags t on t.id = j.id), '{}'::smallint[]) as jobs,
           coalesce(s.separate_jobs, 0) as separate_jobs, coalesce(s.named_types, '{}'::text[]) as named_types,
           coalesce(tg.ordinals, '{}'::smallint[]) as ordinals, g.decks_with, g.eligible_decks
    from asked a
    cross join lateral unnest(a.ids) as i (card_id)
    join public.cards c on c.id = i.card_id and c.deleted_at is null
    left join public.card_stats s on s.card_id = c.id
    left join public.card_global_stats g on g.card_id = c.id
    left join tagged tg on tg.card_id = c.id
  ),
  commander_rows as (
    select c.id, c.type_line,
           lower(concat_ws(' ', c.oracle_text, (
             select string_agg(f ->> 'oracle_text', ' ')
             from jsonb_array_elements(case when jsonb_typeof(c.card_faces) = 'array' then c.card_faces else '[]'::jsonb end) f
           ))) as text,
           coalesce(tg.ordinals, '{}'::smallint[]) as ordinals
    from commanders m
    join public.cards c on c.id = any (m.ids)
    left join tagged tg on tg.card_id = c.id
  ),
  card_jobs as materialized (
    select distinct j.id as tag_id, c.mana_value::integer as mv
    from cards c cross join unnest(c.job_ids) as j (id)
    where c.mana_value = floor(c.mana_value)
  ),
  jobs as (
    select t.grade_ordinal, j.median_mv,
           coalesce(jsonb_agg(jsonb_build_array(cj.mv, j.play_by_mv[cj.mv + 1]) order by cj.mv)
                      filter (where j.play_by_mv[cj.mv + 1] is not null), '[]'::jsonb) as play
    from target tg
    join card_jobs cj on true
    join public.job_stats j on j.identity = tg.identity and j.tag_id = cj.tag_id
    join public.tags t on t.id = j.tag_id
    group by t.grade_ordinal, j.median_mv
  ),
  cset as materialized (
    select s.tag_slots, s.tag_counts, s.similar_key_ids, s.similar_weights
    from target t
    join public.commander_sets s on s.commander_1 = t.c1 and s.commander_2 = t.c2
    where s.tag_counts is not null
  ),
  nearest as materialized (
    select k.ord, k.key_id, k.weight, ck.color_identity, st.deck_count, ck.commander_1, coalesce(ck.commander_2, 0) as commander_2
    from cset s
    cross join lateral unnest(s.similar_key_ids, s.similar_weights) with ordinality as k (key_id, weight, ord)
    join public.commander_keys ck on ck.id = k.key_id
    join public.commander_stats st on st.commander_key_id = k.key_id
  ),
  -- The similar keys' own profiles, nearest first: the sums below add them in that order, as the fit did.
  near_profiles as materialized (
    select n.ord, n.weight, p.tag_slots, p.tag_counts
    from nearest n
    join public.commander_sets p on p.commander_1 = n.commander_1 and p.commander_2 = n.commander_2
    where p.tag_counts is not null
  ),
  used as materialized (
    select distinct o from cards, unnest(ordinals) as o
  ),
  -- Each profile's arrays read once: the set's own count and the similar keys' summed count for each tag in use.
  own_counts as (
    select u.o, x.n
    from cset s
    cross join lateral unnest(s.tag_counts) with ordinality as x (n, i)
    join used u on u.o + 1 = x.i
  ),
  near_counts as (
    select u.o, sum(p.weight * x.n order by p.ord) as n
    from near_profiles p
    cross join lateral unnest(p.tag_counts) with ordinality as x (n, i)
    join used u on u.o + 1 = x.i
    group by u.o
  ),
  -- Per key on the primary key, `offset 0` keeping the planner from hashing commander_card_stats whole.
  similar_cards as materialized (
    select s.ord, x.card_id, x.decks_with
    from nearest s
    cross join asked a
    cross join lateral (
      select cc.card_id, cc.decks_with
      from public.commander_card_stats cc
      where cc.commander_key_id = s.key_id and cc.card_id = any (a.ids)
      offset 0
    ) x
  ),
  -- Each card's decks under every similar key, nearest first, 0 where the key never ran it.
  similar_rows as (
    select c.id as card_id, array_agg(coalesce(sc.decks_with, 0) order by n.ord) as decks_with
    from cards c
    cross join nearest n
    left join similar_cards sc on sc.ord = n.ord and sc.card_id = c.id
    group by c.id
  )
  select jsonb_build_object(
    'state', (select version from public.precompute_state where part = 'grade'),
    'identity', (select identity from target),
    'cards', coalesce((select jsonb_agg(jsonb_build_array(
        c.id, c.mana_value, c.color_identity, c.type_line, c.keywords, c.usd, c.jobs, c.separate_jobs, c.named_types, c.ordinals,
        c.decks_with, c.eligible_decks, coalesce(r.decks_with, '{}'::integer[])))
      from cards c left join similar_rows r on r.card_id = c.id), '[]'::jsonb),
    'commanders', coalesce((select jsonb_agg(jsonb_build_array(id, type_line, text, ordinals) order by id) from commander_rows), '[]'::jsonb),
    'jobs', coalesce((select jsonb_agg(jsonb_build_array(grade_ordinal, median_mv, play)) from jobs), '[]'::jsonb),
    'set', (select jsonb_build_object(
        'tagSlots', s.tag_slots,
        'similarTagSlots', coalesce((select sum(p.weight * p.tag_slots order by p.ord) from near_profiles p), 0),
        'similar', coalesce((select jsonb_agg(jsonb_build_array(key_id, weight, deck_count, color_identity) order by ord) from nearest), '[]'::jsonb),
        'tags', coalesce((select jsonb_agg(jsonb_build_array(u.o, coalesce(o.n, 0), coalesce(n.n, 0)) order by u.o)
          from used u left join own_counts o on o.o = u.o left join near_counts n on n.o = u.o), '[]'::jsonb))
      from cset s)
  )
$$;

revoke all on function public.serving_grade_inputs(integer[], integer[]) from public;
grant execute on function public.serving_grade_inputs(integer[], integer[]) to anon, authenticated, service_role;

-- serving_build_pool gains p_grade (last): with it, the round also returns `grade`, serving_grade_inputs over the pools',
-- the deck's and the missing combo pieces' cards. A new signature, so the old function goes and the grants are restated. A client omits p_grade
-- when it is off, so it works against the old function too.
drop function if exists public.serving_build_pool(integer[], integer[], integer[], boolean, text[], integer[], integer);

create or replace function public.serving_build_pool(
  p_commander_ids integer[],
  p_card_ids integer[],
  p_exclude integer[],
  p_allow_game_changers boolean,
  p_basic_names text[],
  p_owned integer[] default null,
  p_limit integer default 400,
  p_grade boolean default false
)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with limits as materialized (
    select (value ->> 'poolCards')::integer as pool_cards, (value ->> 'deckCards')::integer as deck_cards
    from public.app_config where key = 'serving_limits'
  ),
  asked as materialized (
    select least(coalesce(p_limit, l.pool_cards), l.pool_cards) as pool_limit,
           (coalesce(p_card_ids, '{}'::integer[]))[1:l.deck_cards] as card_ids,
           -- A collection is at most app_config.collections.maxEntries cards.
           case when p_owned is null then null
                else p_owned[1:(select (value ->> 'maxEntries')::integer from public.app_config where key = 'collections')]
           end as owned
    from limits l
  ),
  commanders as (
    select coalesce(array_agg(distinct x order by x), '{}'::integer[]) as ids
    from unnest(coalesce(p_commander_ids, '{}'::integer[])) as x
  ),
  target as materialized (
    select m.ids[1] as c1,
           coalesce(m.ids[2], 0) as c2,
           (select k.id from public.commander_keys k
             where k.commander_1 = m.ids[1] and coalesce(k.commander_2, 0) = coalesce(m.ids[2], 0)) as key_id
    from commanders m
  ),
  pool as materialized (
    select 'own'::text as part, p.pool, p."position", p.card
    from asked a, public.serving_add_pool(p_commander_ids, p_exclude, p_allow_game_changers, a.owned, a.pool_limit, 'adds') p
    union all
    select 'open'::text, p.pool, p."position", p.card
    from asked a, public.serving_add_pool(p_commander_ids, p_exclude, p_allow_game_changers, null, a.pool_limit, 'adds') p
    where a.owned is not null
  ),
  ids as materialized (
    select (p.card).card_id as card_id from pool p where (p.card).card_id is not null
    union
    select x from asked a, unnest(a.card_ids) as x
  ),
  -- The ids as one array, so the pair tables are probed by index instead of hashed whole.
  id_list as materialized (
    select coalesce(array_agg(card_id), '{}'::integer[]) as v from ids
  ),
  own as (
    select p.card_a, p.card_b, p.lift
    from public.commander_card_pairs p, target t, id_list i
    where p.commander_1 = t.c1 and p.commander_2 = t.c2 and p.card_a = any (i.v) and p.card_b = any (i.v)
  ),
  glob as (
    select p.card_a, p.card_b, p.lift
    from public.card_pairs p, id_list i
    where p.card_a = any (i.v) and p.card_b = any (i.v)
  ),
  weights as (
    select i.card_id, coalesce(s.inclusion_shrunk, g.rate, 0)::real as rate, coalesce(s.decks_with, 0) as key_decks
    from ids i
    cross join target t
    left join public.commander_card_stats s on s.commander_key_id = t.key_id and s.card_id = i.card_id
    left join public.card_global_stats g on g.card_id = i.card_id
  ),
  basics as (
    -- By slug (unique, indexed): a basic land's slug is its name in lower case.
    select c.id from public.cards c
    where c.slug = any (array(select lower(n) from unnest(coalesce(p_basic_names, '{}'::text[])) as n))
      and c.is_basic_land and c.deleted_at is null
  ),
  -- How each land enters (T144): Tagger's tags for lands that always enter tapped and lands that may enter untapped,
  -- their ids in app_config.land_entry. A land tagged both enters untapped on a condition, so it counts as the latter.
  land_tags as materialized (
    select (value ->> 'tappedTagId')::uuid as tapped, (value ->> 'conditionalTagId')::uuid as conditional
    from public.app_config where key = 'land_entry'
  ),
  entry as (
    select t.card_id, bool_or(k.ancestor_id = g.conditional) as conditional
    from id_list i
    cross join land_tags g
    join public.card_tags t on t.card_id = any (i.v)
    join public.tag_closure k on k.descendant_id = t.tag_id and k.ancestor_id in (g.tapped, g.conditional)
    group by t.card_id
  ),
  combos as materialized (
    select * from public.serving_deck_combos((select v from id_list), p_commander_ids, p_exclude, p_allow_game_changers, true)
  )
  select jsonb_build_object(
    'pool', coalesce((select jsonb_agg(jsonb_build_object('part', part, 'pool', pool, 'position', "position", 'card', card)) from pool), '[]'::jsonb),
    'own', coalesce((select jsonb_agg(jsonb_build_array(card_a, card_b, lift)) from own), '[]'::jsonb),
    'global', coalesce((select jsonb_agg(jsonb_build_array(card_a, card_b, lift)) from glob), '[]'::jsonb),
    'cards', coalesce((select jsonb_agg(jsonb_build_array(card_id, rate, key_decks)) from weights), '[]'::jsonb),
    -- Each missing card once: many combos share one.
    'combos', coalesce((select jsonb_agg(to_jsonb(c) - 'card') from combos c), '[]'::jsonb),
    'missing', coalesce(
      (select jsonb_agg(m.card) from (select distinct on (c.missing) c.card from combos c where c.missing is not null order by c.missing) m),
      '[]'::jsonb),
    'basics', coalesce(
      (select jsonb_agg(to_jsonb(r)) from public.serving_cards(p_commander_ids, array(select id from basics)) r),
      '[]'::jsonb),
    'tapped', coalesce((select jsonb_agg(card_id order by card_id) from entry where not conditional), '[]'::jsonb),
    'mayTap', coalesce((select jsonb_agg(card_id order by card_id) from entry where conditional), '[]'::jsonb)
  ) || case when p_grade
         -- The pools' and the deck's cards, and the combos' missing pieces, which Build may add too.
         then jsonb_build_object('grade', public.serving_grade_inputs(
           p_commander_ids,
           (select v from id_list) || array(select distinct c.missing from combos c where c.missing is not null)))
         else '{}'::jsonb
       end
$$;

revoke all on function public.serving_build_pool(integer[], integer[], integer[], boolean, text[], integer[], integer, boolean) from public;
grant execute on function public.serving_build_pool(integer[], integer[], integer[], boolean, text[], integer[], integer, boolean)
  to anon, authenticated, service_role;
