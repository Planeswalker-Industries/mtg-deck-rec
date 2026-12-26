-- Commanders a collection suits: serving_collection_commanders and serving_commander_matches. Needs the local catalog and
-- corpus. Runs in a transaction and rolls back, so it leaves nothing behind.
\set ON_ERROR_STOP on
begin;

create temp table t (name text, ok boolean, detail text);
grant all on t to service_role;
create or replace function chk(p_name text, p_ok boolean, p_detail text default '') returns void
language sql as $$ insert into t values (p_name, coalesce(p_ok, false), p_detail); $$;

-- The lists hold what the rows do.
select chk('every commander''s list is its rows', not exists (
  select 1 from (select l.commander_key_id, u.* from public.commander_card_lists l
                 cross join lateral unnest(l.card_ids, l.decks_with, l.eligible_decks) as u(card_id, decks_with, eligible_decks)) n
  full join public.commander_card_stats o using (commander_key_id, card_id)
  where n.card_id is null or o.card_id is null or (n.decks_with, n.eligible_decks) is distinct from (o.decks_with, o.eligible_decks)));
select chk('synergy worked out when read is within the worker''s tolerance of the stored one', not exists (
  select 1 from public.commander_card_stats s join public.card_global_stats g on g.card_id = s.card_id
  join public.commander_stats cs on cs.commander_key_id = s.commander_key_id
  cross join (select (value ->> 'shrinkAlpha')::float8 as alpha from public.app_config where key = 'corpus') a
  where abs(s.synergy - ((s.decks_with + a.alpha * g.rate) / (coalesce(s.eligible_decks, cs.deck_count) + a.alpha) - g.rate)) >= 0.001));
select chk('no visitor reads the lists', not has_table_privilege('anon', 'public.commander_card_lists', 'select')
  and not has_table_privilege('authenticated', 'public.commander_card_lists', 'select'));

-- A collection: the most-built single commander and pair, and the 40 cards the single one's decks play most.
select k.id as single_key, k.commander_1 as single from public.commander_keys k join public.commander_stats s on s.commander_key_id = k.id
where k.commander_2 is null order by s.deck_count desc, k.id limit 1 \gset
select k.id as pair_key, k.commander_1 as p1, k.commander_2 as p2 from public.commander_keys k join public.commander_stats s on s.commander_key_id = k.id
where k.commander_2 is not null order by s.deck_count desc, k.id limit 1 \gset
create temp table owned as
  select card_id from (select card_id from public.commander_card_stats where commander_key_id = :single_key order by decks_with desc, card_id limit 40) x
  union values (:single), (:p1), (:p2);
grant select on owned to service_role;
select array_agg(card_id) as ids from owned \gset

set local role service_role;
select public.serving_collection_commanders(:'ids'::integer[]) as v \gset
reset role;
create temp table fits as select (f ->> 0)::int as key, (f ->> 4)::int as decks, f -> 5 as bands from jsonb_array_elements(:'v'::jsonb -> 'fits') f;

select chk('the owned commander and the owned pair are read', (select count(*) from fits where key in (:single_key, :pair_key)) = 2);
select chk('the count is the commanders read', public.serving_collection_commander_count(:'ids'::integer[]) = (select count(*) from fits)
  and public.serving_collection_commander_count('{}') = 0 and public.serving_collection_commander_count(null) = 0);
select chk('every commander read is owned, both of a pair', not exists (
  select 1 from fits f join public.commander_keys k on k.id = f.key
  where k.commander_1 not in (select card_id from owned) or (k.commander_2 is not null and k.commander_2 not in (select card_id from owned))));
select chk('none is under the minimum deck count', not exists (
  select 1 from fits where decks < (select (value -> 'discover' ->> 'minDecks')::int from public.app_config where key = 'scoring')));

-- The sums, counted again the plain way.
create temp table plain as
  select sum(greatest(y.synergy, 0)) as signature, sum(greatest(y.synergy, 0)) filter (where s.card_id in (select card_id from owned)) as owned_signature,
         sum(s.decks_with) as plays, sum(s.decks_with) filter (where s.card_id in (select card_id from owned)) as owned_plays
  from public.commander_card_stats s join public.cards c on c.id = s.card_id join public.card_global_stats g on g.card_id = c.id
  join public.commander_stats cs on cs.commander_key_id = s.commander_key_id
  cross join (select (value ->> 'shrinkAlpha')::float8 as alpha from public.app_config where key = 'corpus') a
  cross join lateral (select (s.decks_with + a.alpha * g.rate) / (coalesce(s.eligible_decks, cs.deck_count) + a.alpha) - g.rate as synergy) y
  where s.commander_key_id = :single_key and s.card_id <> :single and c.deleted_at is null and c.legal_commander = 'legal'
    and public.card_category(c.type_line) <> 'land';
create temp table summed as
  select sum((b ->> 1)::float8) as signature, sum((b ->> 2)::float8) as owned_signature, sum((b ->> 4)::bigint) as plays, sum((b ->> 5)::bigint) as owned_plays
  from fits, jsonb_array_elements(bands) b where key = :single_key;
select chk('the bands add up to the commander''s nonland cards, its own card left out',
  abs(p.signature - s.signature) < 0.01 and abs(p.owned_signature - s.owned_signature) < 0.01 and p.plays = s.plays and p.owned_plays = s.owned_plays,
  format('%s | %s', to_jsonb(p), to_jsonb(s))) from plain p, summed s;
select chk('the pool counts every owned nonland card once',
  (select sum((p ->> 3)::int) from jsonb_array_elements(:'v'::jsonb -> 'pool') p)
    = (select count(*) from owned o join public.cards c on c.id = o.card_id join public.card_global_stats g on g.card_id = c.id
       where c.deleted_at is null and c.legal_commander = 'legal' and public.card_category(c.type_line) <> 'land'));

select chk('the parts together are the whole, each commander once',
  (select jsonb_agg(f order by (f ->> 0)::int) from generate_series(0, 2) p,
          jsonb_array_elements(public.serving_collection_commanders(:'ids'::integer[], p, 3) -> 'fits') f) = :'v'::jsonb -> 'fits');
select chk('more parts than the limit still cover everything',
  (select count(*) from generate_series(0, 99) p, jsonb_array_elements(public.serving_collection_commanders(:'ids'::integer[], p, 100) -> 'fits')) = (select count(*) from fits));
select chk('an empty or missing collection has no commanders',
  jsonb_array_length(public.serving_collection_commanders('{}') -> 'fits') = 0 and jsonb_array_length(public.serving_collection_commanders(null) -> 'fits') = 0);

set local role service_role;
select public.serving_commander_matches(array[:single_key, :pair_key], :'ids'::integer[]) as m \gset
reset role;
create temp table one as select :'m'::jsonb -> (:single_key)::text as d;
select chk('a match names owned signature cards only', jsonb_array_length(d -> 'signature') > 0
  and not exists (select 1 from jsonb_array_elements(d -> 'signature') c where (c ->> 0)::int not in (select card_id from owned))) from one;
select chk('its popular cards are ones the collection lacks, most played first', jsonb_array_length(d -> 'popular') = 10
  and not exists (select 1 from jsonb_array_elements(d -> 'popular') c where (c ->> 0)::int in (select card_id from owned))
  and (select array_agg((c ->> 1)::int order by n) = array_agg((c ->> 1)::int order by (c ->> 1)::int desc) from jsonb_array_elements(d -> 'popular') with ordinality as x (c, n))) from one;
select chk('no lands and never the commander', not exists (
  select 1 from one, jsonb_array_elements((d -> 'popular') || (d -> 'signature')) c join public.cards k on k.id = (c ->> 0)::int
  where public.card_category(k.type_line) = 'land' or k.id = :single));
select chk('its popular and signature cards are legal in Commander', not exists (
  select 1 from one, jsonb_array_elements((d -> 'popular') || (d -> 'signature')) c join public.cards k on k.id = (c ->> 0)::int where k.legal_commander <> 'legal'));
select chk('role counts are cards its colours allow, lands included as role_profile counts them', not exists (
  select 1 from one, jsonb_each_text(d -> 'roles') r
  where r.value::int <> (select count(*) from public.card_roles cr join owned o on o.card_id = cr.card_id join public.cards c on c.id = cr.card_id
                         where cr.role_id = r.key::uuid and c.id <> :single and c.deleted_at is null and c.legal_commander = 'legal'
                           and (c.color_identity & ~(select color_identity from public.commander_keys where id = :single_key)) = 0)));
select chk('no more commanders than the limit are detailed',
  (select count(*) from jsonb_object_keys(public.serving_commander_matches((select array_agg(id) from (select id from public.commander_keys limit 200) x), :'ids'::integer[])))
    <= (select (value ->> 'matchCommanders')::int from public.app_config where key = 'serving_limits'));

-- A new card, before its first nightly baseline.
select (d -> 'popular' -> 0 ->> 0)::int as new_card from one \gset
delete from public.card_global_stats where card_id = :new_card;
select chk('a card with no baseline yet is still named', (public.serving_commander_matches(array[:single_key], :'ids'::integer[])
  -> (:single_key)::text -> 'popular' -> 0 ->> 0)::int = :new_card);

select name, case when ok then 'PASS' else 'FAIL' end as result, detail from t order by ctid;
select count(*) filter (where not ok) as failures, count(*) as total from t;

rollback;
