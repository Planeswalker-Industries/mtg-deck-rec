-- Checks the store price reads of v64 (20261226000900): serving_store_price_map and what a code search does with a
-- store (usd: and the price sorts). Fixture cards, so it also runs on an empty database. Rolls back.
--
-- Against a database that doesn't have the migration yet, run both in one transaction that rolls back:
--   (echo "begin; set local lock_timeout = '2s';"; cat supabase/migrations/20261226000900_store_price_reads.sql \
--     supabase/tests/store-price-reads.sql) | docker exec -i supabase_db_mtg_deck_rec psql -X -U postgres -d postgres -v ON_ERROR_STOP=1 -q
\set ON_ERROR_STOP on
begin;

create temp table t (name text, ok boolean, detail text);
create or replace function pg_temp.chk(p_name text, p_ok boolean, p_detail text default '') returns void
language sql as $$ insert into t values (p_name, coalesce(p_ok, false), p_detail); $$;

-- --- Fixtures -----------------------------------------------------------------------------------------------------
-- Every fixture's name starts "zzsp", so a search can be held to them on a full catalog.
create temp table fx (key text primary key, id integer);

create or replace function pg_temp.card(p_key text, p_usd numeric) returns void
language plpgsql as $$
declare
  new_id integer;
begin
  insert into public.cards (
    oracle_id, name, name_normalized, slug, layout, mana_value, type_line, color_identity, colors, is_basic_land,
    can_be_commander, legal_commander, legalities, game_changer, is_digital_only, keywords, reference_price_usd,
    scryfall_uri, content_hash
  ) values (
    gen_random_uuid(), 'zzsp ' || p_key, 'zzsp ' || p_key, 'zzsp-' || p_key || '-' || replace(gen_random_uuid()::text, '-', ''),
    'normal', 1, 'Artifact', 0, 0, false, false, 'legal', '{}', false, false, '{}', p_usd,
    'https://example.invalid/' || p_key, sha256(p_key::bytea)
  ) returning id into new_id;
  insert into public.card_names (card_id, name_normalized, kind) values (new_id, 'zzsp ' || p_key, 'full');
  insert into fx values (p_key, new_id);
end $$;

-- TCGplayer's prices: a $2.50, b $0.10, c none.
select pg_temp.card('a', 2.50);
select pg_temp.card('b', 0.10);
select pg_temp.card('c', null);

-- Card Kingdom lists a at $9 and c at $1; Mana Pool lists b at $3.
insert into public.store_prices (store, card_id, usd)
  select v.store, fx.id, v.usd
  from (values ('cardkingdom', 'a', 9.00), ('cardkingdom', 'c', 1.00), ('manapool', 'b', 3.00)) as v(store, key, usd)
  join fx using (key);

-- --- Helpers ------------------------------------------------------------------------------------------------------
create or replace function pg_temp.name_term() returns jsonb
language sql as $$ select '{"f":"name","v":"zzsp"}'::jsonb $$;

create or replace function pg_temp.usd(p_cmp text, p_v numeric) returns jsonb
language sql as $$
  select jsonb_build_object('op', 'and', 'of', jsonb_build_array(pg_temp.name_term(), jsonb_build_object('f', 'usd', 'cmp', p_cmp, 'v', p_v)))
$$;

-- The fixtures a tree finds at a store, by key, in key order.
create or replace function pg_temp.found(p_tree jsonb, p_store text default null) returns text
language sql as $$
  select coalesce(string_agg(fx.key, ',' order by fx.key), '')
  from unnest(public.search_card_ids(p_tree, p_store)) as ids(id) join fx on fx.id = ids.id
$$;

-- A page's fixtures in the order returned.
create or replace function pg_temp.ordered(p_tree jsonb, p_sort text, p_store text default null) returns text
language sql as $$
  select string_agg(fx.key, ',' order by s.n)
  from (select card_id, row_number() over () as n from public.search_cards_query(p_tree, p_sort, p_store => p_store)) s
  join fx on fx.id = s.card_id
$$;

create or replace function pg_temp.listed(p_store text) returns text
language sql as $$
  select coalesce(string_agg(fx.key || ':' || u.cents, ',' order by fx.key), '')
  from public.serving_store_price_map(p_store) m cross join lateral unnest(m.ids, m.cents) as u(card_id, cents)
  join fx on fx.id = u.card_id
$$;

-- --- The store's list ---------------------------------------------------------------------------------------------
select pg_temp.chk('one row, each price in cents', pg_temp.listed('cardkingdom') = 'a:900,c:100', pg_temp.listed('cardkingdom'));
select pg_temp.chk('another store has its own', pg_temp.listed('manapool') = 'b:300', pg_temp.listed('manapool'));
select pg_temp.chk('a store that is not one has nothing',
  (select count(*) = 1 and bool_and(ids = '{}' and cents = '{}' and as_of is null) from public.serving_store_price_map('tcgplayer')));
select pg_temp.chk('as of the last successful sync',
  (select m.as_of is not distinct from
     (select max(r.source_updated_at) from public.sync_runs r where r.job = 'cardkingdom_prices' and r.status = 'succeeded')
   from public.serving_store_price_map('cardkingdom') m));

-- --- Search -------------------------------------------------------------------------------------------------------
select pg_temp.chk('usd without a store is TCGplayer''s', pg_temp.found(pg_temp.usd('<', 5)) = 'a,b', pg_temp.found(pg_temp.usd('<', 5)));
select pg_temp.chk('usd at a store, TCGplayer''s where it lacks the card',
  pg_temp.found(pg_temp.usd('<', 5), 'cardkingdom') = 'b,c', pg_temp.found(pg_temp.usd('<', 5), 'cardkingdom'));
select pg_temp.chk('usd at the other store', pg_temp.found(pg_temp.usd('>', 2.75), 'manapool') = 'b',
  pg_temp.found(pg_temp.usd('>', 2.75), 'manapool'));
select pg_temp.chk('excluding a price keeps the unpriced',
  pg_temp.found(jsonb_build_object('op', 'and', 'of', jsonb_build_array(pg_temp.name_term(),
    jsonb_build_object('op', 'not', 'of', jsonb_build_object('f', 'usd', 'cmp', '<', 'v', 5))))) = 'c');
select pg_temp.chk('a store that is not one reads as TCGplayer',
  pg_temp.found(pg_temp.usd('<', 5), 'x'' or true --') = 'a,b');
select pg_temp.chk('price order without a store', pg_temp.ordered(pg_temp.name_term(), 'price_asc') = 'b,a,c',
  pg_temp.ordered(pg_temp.name_term(), 'price_asc'));
select pg_temp.chk('price order at a store', pg_temp.ordered(pg_temp.name_term(), 'price_asc', 'cardkingdom') = 'b,c,a',
  pg_temp.ordered(pg_temp.name_term(), 'price_asc', 'cardkingdom'));
select pg_temp.chk('dearest first at a store', pg_temp.ordered(pg_temp.name_term(), 'price_desc', 'manapool') = 'b,a,c',
  pg_temp.ordered(pg_temp.name_term(), 'price_desc', 'manapool'));
select pg_temp.chk('a usd term and a page total at a store',
  (select count(*) = 2 and min(total) = 2 from public.search_cards_query(pg_temp.usd('<', 5), p_store => 'cardkingdom')));

-- --- Privileges ---------------------------------------------------------------------------------------------------
select pg_temp.chk('the list read is a stable definer function',
  (select count(*) = 1 and bool_and(p.prosecdef and p.provolatile = 's') from pg_proc p
   join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'serving_store_price_map'));
select pg_temp.chk('the searches still run as the caller, one of each',
  (select count(*) = 2 and bool_and(not p.prosecdef and p.provolatile = 's') from pg_proc p
   join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname in ('search_cards_query', 'search_card_ids')));
select pg_temp.chk('store_prices stays closed to the public key',
  not has_table_privilege('anon', 'public.store_prices', 'select')
  and not has_table_privilege('authenticated', 'public.store_prices', 'select'));

grant select on fx to anon;
grant insert, select on t to anon;
set local role anon;
select pg_temp.chk('the public key searches at a store',
  (select count(*) from public.search_cards_query(pg_temp.usd('<', 5), 'price_asc', p_store => 'cardkingdom')) = 2);
select pg_temp.chk('the public key reads a list', pg_temp.listed('cardkingdom') = 'a:900,c:100');
reset role;

select name, case when ok then 'PASS' else 'FAIL' end as result, detail from t order by ctid;
select count(*) filter (where not ok) as failures, count(*) as total from t;

rollback;
