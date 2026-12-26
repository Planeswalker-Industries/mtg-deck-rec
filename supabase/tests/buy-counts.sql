-- Buy counts (20261226000200_buy_counts.sql): the table holds a day, a placement, a store, a flag and a count and
-- nothing else; only the server's service role counts a press; only an admin reads them; and the read is clamped to 90
-- days. Runs in a transaction and rolls back.
\set ON_ERROR_STOP on
begin;

create temp table t (name text, ok boolean, detail text);
grant all on t to authenticated, anon, service_role;
create or replace function chk(p_name text, p_ok boolean, p_detail text default '') returns void
language sql as $$ insert into t values (p_name, coalesce(p_ok, false), p_detail); $$;

-- === what the table may hold ===
select chk('the table has its five columns and no other',
  (select array_agg(column_name::text order by ordinal_position) from information_schema.columns
    where table_schema = 'public' and table_name = 'buy_counts')
  = array['day', 'placement', 'store', 'signed_in', 'sessions']);
select chk('the primary key is the first four',
  (select array_agg(a.attname::text order by array_position(i.indkey::smallint[], a.attnum))
     from pg_index i join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any (i.indkey)
    where i.indrelid = 'public.buy_counts'::regclass and i.indisprimary)
  = array['day', 'placement', 'store', 'signed_in']);
select chk('row level security is on, with no policy',
  (select relrowsecurity from pg_class where oid = 'public.buy_counts'::regclass)
  and not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'buy_counts'));
select chk('the API roles have no privilege on the table',
  not has_table_privilege('anon', 'public.buy_counts', 'select, insert, update, delete')
  and not has_table_privilege('authenticated', 'public.buy_counts', 'select, insert, update, delete'));
select chk('only the service role counts a press',
  has_function_privilege('service_role', 'public.record_buy_press(text, text, boolean)', 'execute')
  and not has_function_privilege('anon', 'public.record_buy_press(text, text, boolean)', 'execute')
  and not has_function_privilege('authenticated', 'public.record_buy_press(text, text, boolean)', 'execute'));
select chk('the read is for signed-in callers, who must be admins',
  has_function_privilege('authenticated', 'public.admin_buy_counts(integer)', 'execute')
  and not has_function_privilege('anon', 'public.admin_buy_counts(integer)', 'execute'));

insert into auth.users (id, instance_id, aud, role, email, encrypted_password, created_at, updated_at)
values
  ('aaaaaaaa-0000-4000-8000-0000000000b1', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'buys-admin@test.invalid', '', now(), now()),
  ('bbbbbbbb-0000-4000-8000-0000000000b1', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'buys-player@test.invalid', '', now(), now());
insert into public.platform_admins (user_id, note) values ('aaaaaaaa-0000-4000-8000-0000000000b1', 'test admin');
-- The counts below are this test's own.
delete from public.buy_counts;

set local role authenticated;
set local request.jwt.claims = '{"sub":"bbbbbbbb-0000-4000-8000-0000000000b1"}';
do $$ begin
  perform public.admin_buy_counts();
  insert into t values ('non-admin cannot read the counts', false, 'no error raised');
exception when others then
  insert into t values ('non-admin cannot read the counts', sqlstate = '42501', sqlstate || ' ' || sqlerrm);
end $$;

-- === counting, as the server does ===
set local role service_role;
select from public.record_buy_press('cardPage', 'tcgplayer', false);
select from public.record_buy_press('cardPage', 'tcgplayer', false);
select from public.record_buy_press('cardPage', 'tcgplayer', true);
select from public.record_buy_press('cardPage', 'manapool', false);
do $$ begin
  perform public.record_buy_press('somewhere', 'tcgplayer', false);
  insert into t values ('an unknown placement is refused', false, 'no error raised');
exception when others then
  insert into t values ('an unknown placement is refused', sqlstate = '23514', sqlstate || ' ' || sqlerrm);
end $$;
do $$ begin
  perform public.record_buy_press('cardPage', 'ebay', false);
  insert into t values ('an unknown store is refused', false, 'no error raised');
exception when others then
  insert into t values ('an unknown store is refused', sqlstate = '23514', sqlstate || ' ' || sqlerrm);
end $$;
do $$ begin
  perform public.record_buy_press('cardPage', 'tcgplayer', null);
  insert into t values ('a missing flag is refused', false, 'no error raised');
exception when others then
  insert into t values ('a missing flag is refused', sqlstate = '23502', sqlstate || ' ' || sqlerrm);
end $$;

reset role;
select chk('two presses of the same day, placement, store and flag share a row',
  (select count(*) from public.buy_counts) = 3
  and (select sessions from public.buy_counts where store = 'tcgplayer' and not signed_in) = 2
  and (select bool_and(day = (now() at time zone 'utc')::date) from public.buy_counts));

-- === the read ===
insert into public.buy_counts (day, placement, store, signed_in, sessions)
select (now() at time zone 'utc')::date - ago, 'finish', 'cardkingdom', false, 1
from (values (29), (30), (89), (90)) as v(ago);

set local role authenticated;
set local request.jwt.claims = '{"sub":"aaaaaaaa-0000-4000-8000-0000000000b1"}';
select public.admin_buy_counts() as month \gset
select public.admin_buy_counts(1000) as longest \gset
select public.admin_buy_counts(0) as shortest \gset
reset role;

select chk('the read is clamped to 1 to 90 days, 30 unasked',
  (:'month'::jsonb)->>'days' = '30' and (:'longest'::jsonb)->>'days' = '90' and (:'shortest'::jsonb)->>'days' = '1');
select chk('the rows are the window''s',
  jsonb_array_length((:'month'::jsonb)->'rows') = 4 and jsonb_array_length((:'longest'::jsonb)->'rows') = 6
  and jsonb_array_length((:'shortest'::jsonb)->'rows') = 3, :'month');
select chk('a row has its five keys',
  (select bool_and((select array_agg(k order by k) from jsonb_object_keys(r) k) = array['day', 'placement', 'sessions', 'signedIn', 'store'])
     from jsonb_array_elements((:'month'::jsonb)->'rows') r), :'month');

select name, case when ok then 'PASS' else 'FAIL' end as result, detail from t order by ctid;
select count(*) filter (where not ok) as failures, count(*) as total from t;

rollback;
