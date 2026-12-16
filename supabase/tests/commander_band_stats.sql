-- Deck stats targets per bracket (T143, 20261216000100_commander_band_stats.sql): anon and authenticated read a key's
-- band rows and can't write them, the band check refuses anything but the four groups and an empty group, and the rows
-- go with their commander key. Runs in a transaction and rolls back, so it leaves nothing behind. Needs any catalog.
\set ON_ERROR_STOP on
begin;

create temp table t (name text, ok boolean, detail text);
grant all on t to authenticated, anon, service_role;
create or replace function chk(p_name text, p_ok boolean, p_detail text default '') returns void
language sql as $$ insert into t values (p_name, coalesce(p_ok, false), p_detail); $$;
grant execute on function chk(text, boolean, text) to anon, authenticated, service_role;

-- === grants and RLS ===
select chk('RLS is on', (select relrowsecurity from pg_class where oid = 'public.commander_band_stats'::regclass));
select chk('anon and authenticated may select',
  has_table_privilege('anon', 'public.commander_band_stats', 'select')
  and has_table_privilege('authenticated', 'public.commander_band_stats', 'select'));
select chk('anon and authenticated may not write',
  not (has_table_privilege('anon', 'public.commander_band_stats', 'insert')
       or has_table_privilege('anon', 'public.commander_band_stats', 'update')
       or has_table_privilege('anon', 'public.commander_band_stats', 'delete')
       or has_table_privilege('authenticated', 'public.commander_band_stats', 'insert')
       or has_table_privilege('authenticated', 'public.commander_band_stats', 'update')
       or has_table_privilege('authenticated', 'public.commander_band_stats', 'delete')));
select chk('every column has a comment',
  (select bool_and(col_description('public.commander_band_stats'::regclass, attnum) is not null)
     from pg_attribute where attrelid = 'public.commander_band_stats'::regclass and attnum > 0 and not attisdropped));

-- === fixtures: a fresh key over two catalog cards ===
select min(id) as c1, max(id) as c2 from (select id from public.cards order by id limit 2) x \gset
delete from public.commander_keys where commander_1 = :c1 and commander_2 = :c2;
insert into public.commander_keys (commander_1, commander_2, color_identity, slug) values (:c1, :c2, 0, 'band-stats-test-pair')
returning id as key_id \gset

insert into public.commander_band_stats (commander_key_id, band, deck_count, role_profile, curve_profile, type_profile, land_count, basic_land_count)
values (:key_id, 'low', 12, '{"r": 9.5}', '{"2": 11}', '{"creature": 25}', 37.5, 14),
       (:key_id, 'cedh', 40, '{"r": 14}', '{"1": 18}', '{"instant": 12}', 29, 3);

-- === anon reads ===
set local role anon;
select chk('anon reads a key''s band rows',
  (select count(*) = 2 and bool_or(band = 'cedh' and land_count = 29)
     from public.commander_band_stats where commander_key_id = :key_id));
reset role;

-- === anon can't write (the grant refuses before RLS) ===
set local role anon;
do $$ begin
  update public.commander_band_stats set deck_count = 1;
  perform chk('anon update refused', false, 'update ran');
exception when insufficient_privilege then
  perform chk('anon update refused', true);
end $$;
reset role;

-- === the band check and an empty group ===
select set_config('t.key', :'key_id', true);
do $$ begin
  insert into public.commander_band_stats (commander_key_id, band, deck_count, land_count, basic_land_count)
  values (current_setting('t.key')::int, 'b5', 1, 0, 0);
  perform chk('band outside the four groups refused', false);
exception when check_violation then
  perform chk('band outside the four groups refused', true);
end $$;
do $$ begin
  insert into public.commander_band_stats (commander_key_id, band, deck_count, land_count, basic_land_count)
  values (current_setting('t.key')::int, 'mid', 0, 0, 0);
  perform chk('a group without decks refused', false);
exception when check_violation then
  perform chk('a group without decks refused', true);
end $$;

-- === cascade ===
delete from public.commander_keys where id = :key_id;
select chk('a deleted key''s band rows go', (select count(*) = 0 from public.commander_band_stats where commander_key_id = :key_id));

select name, case when ok then 'PASS' else 'FAIL' end as result, detail from t order by ctid;
select count(*) filter (where not ok) as failures, count(*) as total from t;
do $$ begin
  if exists (select 1 from t where not ok) then raise exception 'commander_band_stats: a check failed'; end if;
end $$;

rollback;
