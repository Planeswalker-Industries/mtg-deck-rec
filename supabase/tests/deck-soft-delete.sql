-- Soft delete and ownerless decks (T110, migration 20261130000100): an owner's delete hides a deck from everyone, a
-- stranger can't delete it, a deleted deck frees its slot under the cap, and orphan_shared_decks keeps a deck another
-- player copied while leaving an unshared one owned. Never calls delete_my_account: orphan_shared_decks is tested on
-- its own. Runs in a transaction and rolls back, so it leaves nothing behind.
\set ON_ERROR_STOP on
begin;

create temp table t (name text, ok boolean, detail text);
grant all on t to authenticated, anon;
create or replace function chk(p_name text, p_ok boolean, p_detail text default '') returns void
language sql as $$ insert into t values (p_name, coalesce(p_ok, false), p_detail); $$;

-- Runs p_sql as whoever the session is now and records whether it failed with p_error.
create or replace function must_fail(p_name text, p_sql text, p_error text) returns void
language plpgsql as $$
begin
  execute p_sql;
  insert into t values (p_name, false, 'no error raised');
exception when others then
  insert into t values (p_name, sqlerrm like '%' || p_error || '%', sqlerrm);
end;
$$;
grant execute on function must_fail(text, text, text) to authenticated, anon;

insert into auth.users (id, instance_id, aud, role, email, encrypted_password, created_at, updated_at)
values
  ('11111111-1111-1111-1111-111111111111', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'a@test.invalid', '', now(), now()),
  ('22222222-2222-2222-2222-222222222222', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'b@test.invalid', '', now(), now());

select
  (select id from public.cards where slug = 'liesa-forgotten-archangel' and deleted_at is null) as cmd,
  (select id from public.cards where slug = 'sol-ring' and deleted_at is null) as c1
\gset
select chk('fixtures resolve', :cmd is not null and :c1 is not null);
select jsonb_build_array(
  jsonb_build_object('cardId', :cmd, 'quantity', 1, 'section', 'commander'),
  jsonb_build_object('cardId', :c1, 'quantity', 1, 'section', 'main')
)::text as cards
\gset

-- === A saves three decks: one to delete, one B copies, one nobody else touches ===
set local role authenticated;
set local request.jwt.claims = '{"sub":"11111111-1111-1111-1111-111111111111"}';
select public.save_deck(null, 'To Delete', :'cards'::jsonb, null) as deck_del \gset
select public.save_deck(null, 'Copied By B', :'cards'::jsonb, null) as deck_shared \gset
select public.save_deck(null, 'Unshared', :'cards'::jsonb, null) as deck_solo \gset
select public.save_deck_original(:'deck_del', :'cards'::jsonb);

reset role;
create temp table stamp as select updated_at from public.decks where id = :'deck_del';
grant all on stamp to authenticated;
set local role authenticated;

-- === Owner delete ===
select public.delete_deck(:'deck_del');
select chk('owner can no longer read the deleted deck', (select count(*) = 0 from public.decks where id = :'deck_del'));
select chk('owner can no longer read its cards', (select count(*) = 0 from public.deck_cards where deck_id = :'deck_del'));
select chk('owner can no longer read its original', (select count(*) = 0 from public.deck_snapshots where deck_id = :'deck_del'));
select chk('owner''s own list leaves it out',
  (select count(*) = 2 from public.decks where user_id = '11111111-1111-1111-1111-111111111111'));
select must_fail('deleting it again reports it missing', format('select public.delete_deck(%L)', :'deck_del'), 'DECK_NOT_FOUND');
select must_fail('saving over a deleted deck reports it missing',
  format('select public.save_deck(%L, %L, %L::jsonb, null)', :'deck_del', 'Back', :'cards'), 'DECK_NOT_FOUND');
select must_fail('duplicating a deleted deck reports it missing',
  format('select public.duplicate_deck(%L)', :'deck_del'), 'DECK_NOT_FOUND');
select must_fail('a direct delete is refused', format('delete from public.decks where id = %L', :'deck_shared'), 'permission denied');

reset role;
select chk('the row stays, marked deleted', (select deleted_at is not null from public.decks where id = :'deck_del'));
select chk('its cards stay', (select count(*) = 2 from public.deck_cards where deck_id = :'deck_del'));
select chk('delete leaves updated_at alone',
  (select d.updated_at = s.updated_at from public.decks d, stamp s where d.id = :'deck_del'));

set local role anon;
select chk('anon can''t read the deleted public deck', (select count(*) = 0 from public.decks where id = :'deck_del'));
select chk('anon can''t read its cards', (select count(*) = 0 from public.deck_cards where deck_id = :'deck_del'));
select chk('anon still reads a live public deck', (select count(*) = 1 from public.decks where id = :'deck_shared'));
select must_fail('anon can''t call delete_deck', format('select public.delete_deck(%L)', :'deck_shared'), 'permission denied');

-- === A stranger can't delete ===
set local role authenticated;
set local request.jwt.claims = '{"sub":"22222222-2222-2222-2222-222222222222"}';
select must_fail('B can''t delete A''s deck', format('select public.delete_deck(%L)', :'deck_shared'), 'DECK_NOT_FOUND');
reset role;
select chk('B''s attempt changed nothing', (select deleted_at is null from public.decks where id = :'deck_shared'));

-- === The cap counts live decks only ===
-- A has two live decks and one deleted. At a cap of three, the deleted one must not hold the last slot.
update public.app_config set value = value || '{"maxDecks": 3}'::jsonb where key = 'decks';
set local role authenticated;
set local request.jwt.claims = '{"sub":"11111111-1111-1111-1111-111111111111"}';
do $$
begin
  perform public.save_deck(null, 'Third Live Deck', '[]'::jsonb, null);
  insert into t values ('a deleted deck frees its slot under the cap', true, '');
exception when others then
  insert into t values ('a deleted deck frees its slot under the cap', false, sqlerrm);
end $$;
select must_fail('the cap still holds at three live decks',
  format('select public.save_deck(null, %L, %L::jsonb, null)', 'Fourth', '[]'), 'TOO_MANY_DECKS');
reset role;

-- === Ownerless decks ===
-- B's live copy of deck_shared; B's deleted copy of deck_solo; A's own copy of deck_solo. Written directly: copy_deck
-- arrives in the next migration.
insert into public.decks (user_id, name, copied_from) values
  ('22222222-2222-2222-2222-222222222222', 'B''s copy', :'deck_shared');
insert into public.decks (user_id, name, copied_from, deleted_at) values
  ('22222222-2222-2222-2222-222222222222', 'B''s deleted copy', :'deck_solo', now());
insert into public.decks (user_id, name, copied_from) values
  ('11111111-1111-1111-1111-111111111111', 'A''s own copy', :'deck_solo');

select chk('orphan_shared_decks keeps one deck', public.orphan_shared_decks('11111111-1111-1111-1111-111111111111') = 1);
select chk('the deck B copied is now ownerless', (select user_id is null from public.decks where id = :'deck_shared'));
select chk('an unshared deck stays owned (a deleted copy and an own copy don''t count)',
  (select user_id = '11111111-1111-1111-1111-111111111111' from public.decks where id = :'deck_solo'));
select chk('A''s other decks stay owned',
  (select count(*) = 4 from public.decks where user_id = '11111111-1111-1111-1111-111111111111'));

set local role anon;
select chk('an ownerless public deck stays readable', (select count(*) = 1 from public.decks where id = :'deck_shared'));
select chk('and so do its cards', (select count(*) = 2 from public.deck_cards where deck_id = :'deck_shared'));
set local role authenticated;
set local request.jwt.claims = '{"sub":"11111111-1111-1111-1111-111111111111"}';
select must_fail('its former owner can''t delete it', format('select public.delete_deck(%L)', :'deck_shared'), 'DECK_NOT_FOUND');
reset role;

-- === Grants and the account-delete path ===
select chk('delete_deck runs for signed-in players only',
  has_function_privilege('authenticated', 'public.delete_deck(uuid)', 'execute')
  and not has_function_privilege('anon', 'public.delete_deck(uuid)', 'execute'));
select chk('orphan_shared_decks runs for no API role',
  not has_function_privilege('anon', 'public.orphan_shared_decks(uuid)', 'execute')
  and not has_function_privilege('authenticated', 'public.orphan_shared_decks(uuid)', 'execute'));
select chk('every account delete orphans shared decks first (the auth.users trigger calls it)',
  pg_get_functiondef('public.handle_deleted_user()'::regprocedure) like '%public.orphan_shared_decks(old.id)%');
select chk('authenticated can''t delete deck rows directly', not has_table_privilege('authenticated', 'public.decks', 'delete'));

-- === Admin view lists deleted decks with deletedAt ===
create temp table parked as select * from public.platform_admins;
delete from public.platform_admins;
insert into public.platform_admins (user_id, note) values ('22222222-2222-2222-2222-222222222222', 'soft delete test admin');
set local role authenticated;
set local request.jwt.claims = '{"sub":"22222222-2222-2222-2222-222222222222"}';
select public.admin_user_decks('11111111-1111-1111-1111-111111111111')::text as admin_list \gset
reset role;
select chk('admin_user_decks marks the deleted deck',
  (select (x ->> 'deletedAt') is not null from jsonb_array_elements(:'admin_list'::jsonb) x where x ->> 'id' = :'deck_del'),
  :'admin_list');
select chk('admin_user_decks leaves deletedAt null on a live deck',
  (select x -> 'deletedAt' = 'null'::jsonb from jsonb_array_elements(:'admin_list'::jsonb) x where x ->> 'id' = :'deck_solo'));

select name, case when ok then 'PASS' else 'FAIL' end as result, detail from t order by ctid;
select count(*) filter (where not ok) as failures, count(*) as total from t;

rollback;
