-- Copies of other players' decks, the builders count and the copy family (T110, migration 20261130000200). A's decks
-- are copied by B and C: the count rises once per other player and never for the owner, a copy can be made built,
-- Public locks while another player's copy exists, a copy carries its source's cards and original, deleting a source
-- leaves "cloned from a deleted deck", and availability frees the copy family (even once its root is deleted) and keeps
-- unrelated built decks.
-- Runs in a transaction and rolls back, so it leaves nothing behind.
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

-- Runs p_sql and records that it succeeded.
create or replace function must_pass(p_name text, p_sql text) returns void
language plpgsql as $$
begin
  execute p_sql;
  insert into t values (p_name, true, '');
exception when others then
  insert into t values (p_name, false, sqlerrm);
end;
$$;
grant execute on function must_pass(text, text) to authenticated, anon;

-- Ids of the built decks in an availability value, sorted.
create or replace function built_ids(p_avail jsonb) returns uuid[]
language sql immutable as $$
  select coalesce(array_agg((x ->> 'id')::uuid order by (x ->> 'id')::uuid), '{}') from jsonb_array_elements(p_avail -> 'built') x
$$;
grant execute on function built_ids(jsonb) to authenticated;

-- The same ids, sorted the same way, for comparing.
create or replace function sorted(p_ids uuid[]) returns uuid[]
language sql immutable as $$ select coalesce(array_agg(x order by x), '{}') from unnest(p_ids) x $$;
grant execute on function sorted(uuid[]) to authenticated;

insert into auth.users (id, instance_id, aud, role, email, encrypted_password, created_at, updated_at)
values
  ('11111111-1111-1111-1111-111111111111', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'a@test.invalid', '', now(), now()),
  ('22222222-2222-2222-2222-222222222222', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'b@test.invalid', '', now(), now()),
  ('33333333-3333-3333-3333-333333333333', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'c@test.invalid', '', now(), now());

select
  (select id from public.cards where slug = 'liesa-forgotten-archangel' and deleted_at is null) as cmd,
  (select slug from public.cards where slug = 'liesa-forgotten-archangel' and deleted_at is null) as cmd_slug,
  (select id from public.cards where slug = 'sol-ring' and deleted_at is null) as c1,
  (select id from public.cards where slug = 'arcane-signet' and deleted_at is null) as c2
\gset
select chk('fixtures resolve', :cmd is not null and :c1 is not null and :c2 is not null);
select jsonb_build_array(
  jsonb_build_object('cardId', :cmd, 'quantity', 1, 'section', 'commander'),
  jsonb_build_object('cardId', :c1, 'quantity', 1, 'section', 'main'),
  jsonb_build_object('cardId', :c2, 'quantity', 1, 'section', 'main')
)::text as cards
\gset

-- === A's decks ===
set local role authenticated;
set local request.jwt.claims = '{"sub":"11111111-1111-1111-1111-111111111111"}';
-- P: copied by B and C. Saved with stat choices and a budget, which a copy leaves behind.
select public.save_deck(null, 'Popular', :'cards'::jsonb, 3::smallint, '{"curve": "ignore"}'::jsonb,
                        '{"cardCapUsd": 5}'::jsonb) as deck_p \gset
select public.save_deck(null, 'Lock By Copy', :'cards'::jsonb, null) as deck_k \gset
select public.save_deck(null, 'Own Copies Only', :'cards'::jsonb, null) as deck_o \gset
select public.save_deck(null, 'Root', :'cards'::jsonb, null) as deck_r \gset
select public.save_deck(null, 'Source Of C', :'cards'::jsonb, null) as deck_s \gset
select public.save_deck(null, 'Private', :'cards'::jsonb, null) as deck_x \gset
select public.set_deck_visibility(:'deck_x', false);
select public.set_deck_built(:'deck_p', true);

reset role;
create temp table stamp as select id, updated_at from public.decks where id = :'deck_p';
grant all on stamp to authenticated;

-- === copy_deck and the count: once per other player, never for the owner ===
set local role authenticated;
set local request.jwt.claims = '{"sub":"22222222-2222-2222-2222-222222222222"}';
select id as copy_bp, code as copy_bp_code from public.copy_deck(:'deck_p') \gset
select chk('copy_deck returns the new deck''s code',
  (select code = :'copy_bp_code' and user_id = '22222222-2222-2222-2222-222222222222' from public.decks where id = :'copy_bp'));
select chk('the copy is public, not built, named as a copy and points at its source',
  (select is_public and not is_built and name = 'Popular (copy)' and copied_from = :'deck_p'::uuid and copied_from_player
          and bracket = 3 and card_count = 3
     from public.decks where id = :'copy_bp'));
select chk('the copy holds the source''s cards', (select count(*) = 3 from public.deck_cards where deck_id = :'copy_bp'));
select chk('the copy keeps the source''s cards as its original',
  (select jsonb_array_length(cards) = 3 from public.deck_snapshots where deck_id = :'copy_bp' and kind = 'original'));
select chk('the copy has no stat choices', (select stat_choices = '{}'::jsonb from public.decks where id = :'copy_bp'));
select chk('the copy''s copiedFrom names its source',
  (select i -> 'copiedFrom' = jsonb_build_object('code', d.code, 'slug', :'cmd_slug', 'name', 'Popular')
          and not (i ->> 'clonedFromDeleted')::boolean
     from public.decks d, lateral (select public.deck_build_info(:'copy_bp') as i) x where d.id = :'deck_p'));
select id as copy_bp_built from public.copy_deck(:'deck_p', true) \gset
select chk('a built copy is built from the start', (select is_built from public.decks where id = :'copy_bp_built'));
select public.copy_deck(:'deck_p');
select public.copy_deck(:'deck_p', true);
select public.copy_deck(:'deck_p');
select chk('every BUILT! or Edit makes another copy',
  (select count(*) = 5 from public.decks where copied_from = :'deck_p' and user_id = '22222222-2222-2222-2222-222222222222'));
select must_fail('B can''t copy a private deck', format('select public.copy_deck(%L)', :'deck_x'), 'DECK_NOT_FOUND');
select must_fail('B can''t set Built on A''s deck', format('select public.set_deck_built(%L, true)', :'deck_p'), 'DECK_NOT_FOUND');

reset role;
select chk('copying five times counts B once', (select built_count = 1 from public.decks where id = :'deck_p'));
select chk('the copy leaves the budget behind', (select count(*) = 0 from public.deck_budgets where deck_id = :'copy_bp'));
select chk('copies leave the source''s updated_at alone',
  (select d.updated_at = s.updated_at from public.decks d join stamp s on s.id = d.id));
select chk('copies leave A''s own Built switch alone', (select is_built from public.decks where id = :'deck_p'));

set local role authenticated;
set local request.jwt.claims = '{"sub":"33333333-3333-3333-3333-333333333333"}';
select public.copy_deck(:'deck_p', true);
set local request.jwt.claims = '{"sub":"11111111-1111-1111-1111-111111111111"}';
select public.set_deck_built(:'deck_p', false);
select public.set_deck_built(:'deck_p', true);
select must_fail('the owner can''t copy their own deck', format('select public.copy_deck(%L)', :'deck_p'), 'DECK_NOT_FOUND');
select public.duplicate_deck(:'deck_p') as dup_p \gset
select chk('the owner''s own duplicate shows no source', public.deck_build_info(:'dup_p') -> 'copiedFrom' = 'null'::jsonb);
reset role;
select chk('a new player''s copy counts; the owner''s toggles and duplicates never do',
  (select built_count = 2 from public.decks where id = :'deck_p'));
select chk('the owner never becomes a builder',
  (select count(*) = 0 from public.deck_builders where user_id = '11111111-1111-1111-1111-111111111111'));

set local role anon;
set local request.jwt.claims = '{"role":"anon"}';
select chk('anon reads the deck''s build info',
  (select i = jsonb_build_object('builtCount', 2, 'publicLocked', true, 'copiedFrom', null, 'clonedFromDeleted', false)
     from (select public.deck_build_info(:'deck_p') as i) x),
  public.deck_build_info(:'deck_p')::text);
select chk('anon gets nothing for a private deck', public.deck_build_info(:'deck_x') is null);
select must_fail('anon can''t copy', format('select public.copy_deck(%L)', :'deck_p'), 'permission denied');

-- === The Public lock ===
set local role authenticated;
set local request.jwt.claims = '{"sub":"11111111-1111-1111-1111-111111111111"}';
select must_fail('a deck others copied can''t go private',
  format('select public.set_deck_visibility(%L, false)', :'deck_p'), 'PUBLIC_LOCKED');
select must_pass('making a locked deck public again is allowed', format('select public.set_deck_visibility(%L, true)', :'deck_p'));

set local request.jwt.claims = '{"sub":"33333333-3333-3333-3333-333333333333"}';
select id as copy_ck from public.copy_deck(:'deck_k') \gset
set local request.jwt.claims = '{"sub":"11111111-1111-1111-1111-111111111111"}';
select must_fail('another player''s copy locks Public on', format('select public.set_deck_visibility(%L, false)', :'deck_k'), 'PUBLIC_LOCKED');
set local request.jwt.claims = '{"sub":"33333333-3333-3333-3333-333333333333"}';
delete from public.decks where id = :'copy_ck';
set local request.jwt.claims = '{"sub":"11111111-1111-1111-1111-111111111111"}';
select chk('the lock lifts once that copy is deleted', not (public.deck_build_info(:'deck_k') ->> 'publicLocked')::boolean);
select must_pass('then the deck goes private', format('select public.set_deck_visibility(%L, false)', :'deck_k'));
reset role;
select chk('a deleted copy leaves the count where it was', (select built_count = 1 from public.decks where id = :'deck_k'));

set local role authenticated;
set local request.jwt.claims = '{"sub":"11111111-1111-1111-1111-111111111111"}';
select public.duplicate_deck(:'deck_o') as dup_o \gset
select must_pass('the owner''s own duplicate doesn''t lock', format('select public.set_deck_visibility(%L, false)', :'deck_o'));

-- === Deleting a source ===
set local request.jwt.claims = '{"sub":"33333333-3333-3333-3333-333333333333"}';
select id as copy_cs from public.copy_deck(:'deck_s') \gset
set local request.jwt.claims = '{"sub":"11111111-1111-1111-1111-111111111111"}';
delete from public.decks where id = :'deck_s';
set local request.jwt.claims = '{"sub":"33333333-3333-3333-3333-333333333333"}';
select chk('the copy keeps its cards', (select count(*) = 3 from public.deck_cards where deck_id = :'copy_cs'));
select chk('the copy says it was cloned from a deleted deck',
  (select i -> 'copiedFrom' = 'null'::jsonb and (i ->> 'clonedFromDeleted')::boolean
     from (select public.deck_build_info(:'copy_cs') as i) x));

-- === The copy family in availability (B's view) ===
-- R (A's) → B1 (B's copy) → B2 (B's duplicate of B1) → B4 (B's duplicate of B2); B3 is B's second copy of R, a sibling
-- of B1 through R. B1, B3 and B4 are built; so are U (B's own, unrelated) and B's two built copies of P.
set local request.jwt.claims = '{"sub":"22222222-2222-2222-2222-222222222222"}';
select id as b1 from public.copy_deck(:'deck_r', true) \gset
select public.duplicate_deck(:'b1') as b2 \gset
select public.set_deck_built(:'b2', false);
select public.duplicate_deck(:'b2') as b4 \gset
select public.set_deck_built(:'b4', true);
select id as b3 from public.copy_deck(:'deck_r', true) \gset
select public.save_deck(null, 'Unrelated', :'cards'::jsonb, null) as deck_u \gset
select public.set_deck_built(:'deck_u', true);
select array_agg(id order by id)::text as p_built from public.decks
  where copied_from = :'deck_p' and is_built and user_id = '22222222-2222-2222-2222-222222222222' \gset

select chk('B has two built copies of P', cardinality(:'p_built'::uuid[]) = 2);
select chk('with no deck, every built deck of B''s holds its cards',
  built_ids(public.my_card_availability()) = sorted(array[:'b1', :'b3', :'b4', :'deck_u']::uuid[] || :'p_built'::uuid[]),
  public.my_card_availability()::text);
select chk('a built deck lists its cards', (
  select jsonb_array_length(x -> 'cards') = 3
  from jsonb_array_elements(public.my_card_availability() -> 'built') x where x ->> 'id' = :'b1'));
select chk('improving B2 frees its parent, child and the sibling through its grandparent',
  built_ids(public.my_card_availability(:'b2')) = sorted(array[:'deck_u']::uuid[] || :'p_built'::uuid[]),
  public.my_card_availability(:'b2')::text);
select chk('improving B1 frees its grandchild and its sibling',
  built_ids(public.my_card_availability(:'b1')) = sorted(array[:'deck_u']::uuid[] || :'p_built'::uuid[]));
select chk('improving A''s root frees every copy of it',
  built_ids(public.my_card_availability(:'deck_r')) = sorted(array[:'deck_u']::uuid[] || :'p_built'::uuid[]));
select chk('improving an unrelated deck frees nothing else',
  cardinality(built_ids(public.my_card_availability(:'deck_u'))) = 5);
select chk('A''s own built deck never shows in B''s availability',
  not built_ids(public.my_card_availability()) @> array[:'deck_p']::uuid[]);
reset role;

-- === The family outlives a deleted deck ===
-- A deletes R: B1 and B3 lose copied_from but keep R's family, so B's copies still don't hold cards against each other.
select chk('every copy and copy of a copy carries the root''s family',
  (select bool_and(family_id = :'deck_r'::uuid) from public.decks where id in (:'b1', :'b2', :'b3', :'b4')));
select chk('the root itself has no family label', (select family_id is null from public.decks where id = :'deck_r'));
delete from public.decks where id = :'deck_r';
set local role authenticated;
set local request.jwt.claims = '{"sub":"22222222-2222-2222-2222-222222222222"}';
select chk('after the root is deleted, improving B3 still frees its sibling and their duplicates',
  built_ids(public.my_card_availability(:'b3')) = sorted(array[:'deck_u']::uuid[] || :'p_built'::uuid[]),
  public.my_card_availability(:'b3')::text);
select chk('after the root is deleted, improving B4 still frees both copies',
  built_ids(public.my_card_availability(:'b4')) = sorted(array[:'deck_u']::uuid[] || :'p_built'::uuid[]));
reset role;

-- === Grants ===
select chk('copy_deck runs for signed-in players only',
  has_function_privilege('authenticated', 'public.copy_deck(uuid, boolean)', 'execute')
  and not has_function_privilege('anon', 'public.copy_deck(uuid, boolean)', 'execute'));
select chk('deck_build_info runs for everyone',
  has_function_privilege('anon', 'public.deck_build_info(uuid)', 'execute')
  and has_function_privilege('authenticated', 'public.deck_build_info(uuid)', 'execute'));
select chk('the builders table is closed to the API',
  not has_table_privilege('anon', 'public.deck_builders', 'select')
  and not has_table_privilege('authenticated', 'public.deck_builders', 'select'));
select chk('my_card_availability stays signed-in only',
  not has_function_privilege('anon', 'public.my_card_availability(uuid)', 'execute'));

select name, case when ok then 'PASS' else 'FAIL' end as result, detail from t order by ctid;
select count(*) filter (where not ok) as failures, count(*) as total from t;

rollback;
