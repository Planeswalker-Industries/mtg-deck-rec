-- Where a copy came from (T110, migration 20261130000100): duplicate_deck records copied_from without
-- copied_from_player, and an owner's delete is a real delete that leaves another player's copy whole (its cards,
-- copied_from null, copied_from_player still true). A copy marks
-- its main cards app-placed (T135, migration 20261219000100). Runs in a transaction and rolls back, so it leaves nothing behind.
\set ON_ERROR_STOP on
begin;

create temp table t (name text, ok boolean, detail text);
grant all on t to authenticated, anon;
create or replace function chk(p_name text, p_ok boolean, p_detail text default '') returns void
language sql as $$ insert into t values (p_name, coalesce(p_ok, false), p_detail); $$;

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

-- === A's deck and A's own duplicate of it ===
set local role authenticated;
set local request.jwt.claims = '{"sub":"11111111-1111-1111-1111-111111111111"}';
select public.save_deck(null, 'Source', :'cards'::jsonb, null) as deck_s \gset
select public.duplicate_deck(:'deck_s') as dup_s \gset
reset role;
select chk('duplicate_deck records copied_from',
  (select copied_from = :'deck_s'::uuid from public.decks where id = :'dup_s'));
select chk('a duplicate isn''t a copy of another player''s deck',
  (select not copied_from_player from public.decks where id = :'dup_s'));
select chk('an original points at nothing',
  (select copied_from is null and not copied_from_player from public.decks where id = :'deck_s'));

-- === B copies it; A deletes the source ===
set local role authenticated;
set local request.jwt.claims = '{"sub":"22222222-2222-2222-2222-222222222222"}';
select id as copy_b from public.copy_deck(:'deck_s') \gset
reset role;
-- T135: the copier chose the deck, not its cards, so play rates leave every main card out.
select chk('a copy marks every main card the app''s',
  (select bool_and(app_placed) from public.deck_cards where deck_id = :'copy_b' and section = 'main'));
select chk('but never the commander',
  (select not bool_or(app_placed) from public.deck_cards where deck_id = :'copy_b' and section = 'commander'));
select chk('the source''s cards stay unmarked',
  (select not bool_or(app_placed) from public.deck_cards where deck_id = :'deck_s'));
set local role authenticated;
set local request.jwt.claims = '{"sub":"11111111-1111-1111-1111-111111111111"}';
delete from public.decks where id = :'deck_s';
reset role;
select chk('the owner''s delete removes the row', (select count(*) = 0 from public.decks where id = :'deck_s'));
select chk('and its cards', (select count(*) = 0 from public.deck_cards where deck_id = :'deck_s'));
select chk('B''s copy stays, with its cards',
  (select count(*) = 2 from public.deck_cards where deck_id = :'copy_b'));
select chk('B''s copy no longer points at it but remembers it was another player''s',
  (select copied_from is null and copied_from_player from public.decks where id = :'copy_b'));
select chk('A''s own duplicate stays too, unlinked',
  (select copied_from is null and not copied_from_player from public.decks where id = :'dup_s'));

-- === Grants ===
select chk('duplicate_deck runs for signed-in players only',
  has_function_privilege('authenticated', 'public.duplicate_deck(uuid, text)', 'execute')
  and not has_function_privilege('anon', 'public.duplicate_deck(uuid, text)', 'execute'));
select chk('an owner still deletes directly (own_decks_delete)', has_table_privilege('authenticated', 'public.decks', 'delete'));

select name, case when ok then 'PASS' else 'FAIL' end as result, detail from t order by ctid;
select count(*) filter (where not ok) as failures, count(*) as total from t;

rollback;
