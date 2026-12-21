-- Store prices and the player's store (20261220000400_store_prices.sql): a signed-in player sets and reads only their
-- own affiliate_preferred; signed out, nobody can; an unknown store is refused. Anyone reads a cart's store prices
-- through serving_store_prices, never the table itself, and each store's as-of is its last successful sync's; each
-- price carries its product page, which must be on that store's own site. Runs in a transaction and rolls back.
\set ON_ERROR_STOP on
begin;

create temp table t (name text, ok boolean, detail text);
grant all on t to authenticated, anon;
create or replace function chk(p_name text, p_ok boolean, p_detail text default '') returns void
language sql as $$ insert into t values (p_name, coalesce(p_ok, false), p_detail); $$;

insert into auth.users (id, instance_id, aud, role, email, encrypted_password, created_at, updated_at)
values
  ('eeeeeeee-0000-4000-8000-000000000021', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'store-a@test.invalid', '', now(), now()),
  ('eeeeeeee-0000-4000-8000-000000000022', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'store-b@test.invalid', '', now(), now());

-- Start from no store data, whatever the database has synced (all rolled back at the end).
delete from public.store_prices;
delete from public.sync_runs where job in ('manapool_prices', 'cardkingdom_prices');

-- Two cards with prices at Card Kingdom, one of them at Mana Pool too.
create temp table c as select id from public.cards order by id limit 3;
grant select on c to anon;
insert into public.store_prices (store, card_id, usd, url)
select 'cardkingdom', id, 1.25, 'https://www.cardkingdom.com/mtg/test/card-' || id from c where id < (select max(id) from c);
insert into public.store_prices (store, card_id, usd)
select 'manapool', id, 0.99 from c where id = (select min(id) from c);
insert into public.sync_runs (job, status, source_updated_at, worker_id, finished_at)
values ('cardkingdom_prices', 'succeeded', '2026-12-20T10:00:00Z', 'test', now()),
       ('cardkingdom_prices', 'failed', '2026-12-20T11:00:00Z', 'test', now());

-- === signed out ===
set local role anon;
do $$
begin
  perform public.set_my_affiliate_preferred('cardkingdom');
  perform chk('signed out, nobody sets a store', false, 'it answered');
exception when insufficient_privilege then
  perform chk('signed out, nobody sets a store', true, sqlerrm);
end $$;
do $$
begin
  perform count(*) from public.store_prices;
  perform chk('signed out, the price table stays closed', false, 'it answered');
exception when insufficient_privilege then
  perform chk('signed out, the price table stays closed', true, sqlerrm);
end $$;
select chk('anyone reads a cart''s prices',
  (select jsonb_array_length(s -> 'prices')
     from jsonb_array_elements(public.serving_store_prices((select array_agg(id) from c)) -> 'stores') s
    where s ->> 'store' = 'cardkingdom') = 2);
select chk('a store lacking a card leaves it out',
  (select jsonb_array_length(s -> 'prices')
     from jsonb_array_elements(public.serving_store_prices((select array_agg(id) from c)) -> 'stores') s
    where s ->> 'store' = 'manapool') = 1);
select chk('the as-of is the last successful sync''s',
  (select (s ->> 'asOf')::timestamptz
     from jsonb_array_elements(public.serving_store_prices((select array_agg(id) from c)) -> 'stores') s
    where s ->> 'store' = 'cardkingdom') = '2026-12-20T10:00:00Z'::timestamptz);
select chk('each price carries its product page',
  (select bool_and(p ->> 'url' = 'https://www.cardkingdom.com/mtg/test/card-' || (p ->> 'cardId'))
     from jsonb_array_elements(public.serving_store_prices((select array_agg(id) from c)) -> 'stores') s,
          jsonb_array_elements(s -> 'prices') p
    where s ->> 'store' = 'cardkingdom'));
select chk('a price without a page serves a null one',
  (select p -> 'url'
     from jsonb_array_elements(public.serving_store_prices((select array_agg(id) from c)) -> 'stores') s,
          jsonb_array_elements(s -> 'prices') p
    where s ->> 'store' = 'manapool') = 'null'::jsonb);
select chk('a store never synced has no as-of',
  (select s -> 'asOf'
     from jsonb_array_elements(public.serving_store_prices((select array_agg(id) from c)) -> 'stores') s
    where s ->> 'store' = 'manapool') = 'null'::jsonb);
reset role;

-- === a signed-in player ===
set local role authenticated;
set local request.jwt.claims = '{"sub":"eeeeeeee-0000-4000-8000-000000000021"}';
select chk('no store until they pick one', public.my_affiliate_preferred() is null);
select public.set_my_affiliate_preferred('manapool');
select chk('their pick is remembered', public.my_affiliate_preferred() = 'manapool');
do $$
begin
  perform public.set_my_affiliate_preferred('ebay');
  perform chk('an unknown store is refused', false, 'it answered');
exception when check_violation then
  perform chk('an unknown store is refused', true, sqlerrm);
end $$;
select chk('a refused pick keeps the last one', public.my_affiliate_preferred() = 'manapool');
reset role;

-- === another player ===
set local role authenticated;
set local request.jwt.claims = '{"sub":"eeeeeeee-0000-4000-8000-000000000022"}';
select chk('another player has their own (none)', public.my_affiliate_preferred() is null);
select public.set_my_affiliate_preferred('cardkingdom');
reset role;
-- The one card Mana Pool prices, asked for only past a deck's worth of other ids: it must not be read.
select chk('a deck''s worth of ids is read, no more',
  (select jsonb_array_length(s -> 'prices')
     from jsonb_array_elements(public.serving_store_prices(
            array_fill((select max(id) from c), array[(select (value ->> 'deckCards')::integer from public.app_config where key = 'serving_limits')])
            || (select min(id) from c)
          ) -> 'stores') s
    where s ->> 'store' = 'manapool') = 0);
do $$
begin
  update public.store_prices set url = 'https://www.cardkingdom.com/mtg/x' where store = 'manapool';
  perform chk('a page on another store''s site is refused', false, 'it was written');
exception when check_violation then
  perform chk('a page on another store''s site is refused', true, sqlerrm);
end $$;
select chk('one player''s pick leaves another''s alone',
  (select affiliate_preferred from public.profiles where id = 'eeeeeeee-0000-4000-8000-000000000021') = 'manapool');

select name, case when ok then 'PASS' else 'FAIL' end as result, detail from t order by ctid;
select count(*) filter (where not ok) as failures, count(*) as total from t;

rollback;
