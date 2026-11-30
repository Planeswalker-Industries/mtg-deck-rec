-- Built marks, the builders count, copies and the copy family (T110, migration 20261130000200). A's decks are marked and
-- copied by B and C: the count rises once per other player and never for the owner, Public locks while others depend
-- on a deck, a copy carries its source's cards and original, availability frees the copy family and keeps unrelated
-- built decks, and a marked deck its owner deleted stays readable to its marker only. Never calls delete_my_account.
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

-- Ids of the built decks in an availability value.
create or replace function built_ids(p_avail jsonb) returns uuid[]
language sql immutable as $$
  select coalesce(array_agg((x ->> 'id')::uuid order by x ->> 'id'), '{}') from jsonb_array_elements(p_avail -> 'built') x
$$;
grant execute on function built_ids(jsonb) to authenticated;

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
-- P: marked and copied by B and C. Saved with stat choices and a budget, which a copy leaves behind.
select public.save_deck(null, 'Popular', :'cards'::jsonb, 3::smallint, '{"curve": "ignore"}'::jsonb,
                        '{"cardCapUsd": 5}'::jsonb) as deck_p \gset
select public.save_deck(null, 'Lock By Mark', :'cards'::jsonb, null) as deck_q \gset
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

-- === The count: once per other player, never for the owner ===
set local role authenticated;
set local request.jwt.claims = '{"sub":"22222222-2222-2222-2222-222222222222"}';
select public.set_deck_built(:'deck_p', true);
select public.set_deck_built(:'deck_p', false);
select public.set_deck_built(:'deck_p', true);
select public.set_deck_built(:'deck_p', false);
select public.set_deck_built(:'deck_p', true);
select chk('B''s mark is a row of their own', (select count(*) = 1 from public.deck_built_marks where deck_id = :'deck_p'));
select chk('B reads P as built', (public.deck_build_info(:'deck_p') ->> 'viewerBuilt')::boolean);
select must_fail('B can''t mark a private deck', format('select public.set_deck_built(%L, true)', :'deck_x'), 'DECK_NOT_FOUND');
select must_fail('B can''t copy a private deck', format('select public.copy_deck(%L)', :'deck_x'), 'DECK_NOT_FOUND');

reset role;
select chk('toggling five times counts B once', (select built_count = 1 from public.decks where id = :'deck_p'));
select chk('marks and the count leave updated_at alone',
  (select d.updated_at = s.updated_at from public.decks d join stamp s on s.id = d.id));
select chk('B''s mark leaves A''s own Built switch alone', (select is_built from public.decks where id = :'deck_p'));

set local role authenticated;
set local request.jwt.claims = '{"sub":"11111111-1111-1111-1111-111111111111"}';
select public.set_deck_built(:'deck_p', false);
select public.set_deck_built(:'deck_p', true);
select must_fail('the owner can''t copy their own deck', format('select public.copy_deck(%L)', :'deck_p'), 'DECK_NOT_FOUND');
select public.duplicate_deck(:'deck_p') as dup_p \gset
reset role;
select chk('the owner''s toggles and duplicates never count', (select built_count = 1 from public.decks where id = :'deck_p'));
select chk('duplicate_deck records copied_from', (select copied_from = :'deck_p'::uuid from public.decks where id = :'dup_p'));
select chk('the owner never becomes a builder',
  (select count(*) = 0 from public.deck_builders where user_id = '11111111-1111-1111-1111-111111111111'));

-- === copy_deck ===
set local role authenticated;
set local request.jwt.claims = '{"sub":"22222222-2222-2222-2222-222222222222"}';
select id as copy_bp, code as copy_bp_code from public.copy_deck(:'deck_p') \gset
select chk('copy_deck returns the new deck''s code',
  (select code = :'copy_bp_code' and user_id = '22222222-2222-2222-2222-222222222222' from public.decks where id = :'copy_bp'));
select chk('the copy is public, named as a copy and points at its source',
  (select is_public and name = 'Popular (copy)' and copied_from = :'deck_p'::uuid and bracket = 3 and card_count = 3
     from public.decks where id = :'copy_bp'));
select chk('the copy holds the source''s cards',
  (select count(*) = 3 from public.deck_cards where deck_id = :'copy_bp'));
select chk('the copy keeps the source''s cards as its original',
  (select jsonb_array_length(cards) = 3 from public.deck_snapshots where deck_id = :'copy_bp' and kind = 'original'));
select chk('the copy has no stat choices', (select stat_choices = '{}'::jsonb from public.decks where id = :'copy_bp'));
select chk('the copy''s copiedFrom names its source',
  (select i -> 'copiedFrom' = jsonb_build_object('code', d.code, 'slug', :'cmd_slug', 'name', 'Popular')
     from public.decks d, lateral (select public.deck_build_info(:'copy_bp') as i) x where d.id = :'deck_p'));

set local request.jwt.claims = '{"sub":"33333333-3333-3333-3333-333333333333"}';
select id as copy_cp from public.copy_deck(:'deck_p') \gset

reset role;
select chk('a copy by a player who already marked it doesn''t count again; a new player''s copy does',
  (select built_count = 2 from public.decks where id = :'deck_p'));
select chk('the copy leaves the budget behind', (select count(*) = 0 from public.deck_budgets where deck_id = :'copy_bp'));
select chk('copies leave the source''s updated_at alone',
  (select d.updated_at = s.updated_at from public.decks d join stamp s on s.id = d.id));

set local role anon;
select chk('anon reads the deck''s build info',
  (select i ->> 'builtCount' = '2' and not (i ->> 'viewerBuilt')::boolean and (i ->> 'publicLocked')::boolean
          and i -> 'copiedFrom' = 'null'::jsonb and not (i ->> 'deleted')::boolean
     from (select public.deck_build_info(:'deck_p') as i) x));
select chk('anon gets nothing for a private deck', public.deck_build_info(:'deck_x') is null);
select must_fail('anon can''t copy', format('select public.copy_deck(%L)', :'deck_p'), 'permission denied');
select must_fail('anon can''t mark', format('select public.set_deck_built(%L, true)', :'deck_p'), 'permission denied');

set local role authenticated;
set local request.jwt.claims = '{"sub":"11111111-1111-1111-1111-111111111111"}';
select chk('the owner reads their own switch and the lock',
  (select (i ->> 'viewerBuilt')::boolean and (i ->> 'publicLocked')::boolean
     from (select public.deck_build_info(:'deck_p') as i) x));

-- === The Public lock ===
select must_fail('a deck others copied and marked can''t go private',
  format('select public.set_deck_visibility(%L, false)', :'deck_p'), 'PUBLIC_LOCKED');

set local request.jwt.claims = '{"sub":"22222222-2222-2222-2222-222222222222"}';
select public.set_deck_built(:'deck_q', true);
set local request.jwt.claims = '{"sub":"11111111-1111-1111-1111-111111111111"}';
select must_fail('a mark locks Public on', format('select public.set_deck_visibility(%L, false)', :'deck_q'), 'PUBLIC_LOCKED');
select must_pass('making a locked deck public again is allowed', format('select public.set_deck_visibility(%L, true)', :'deck_q'));
set local request.jwt.claims = '{"sub":"22222222-2222-2222-2222-222222222222"}';
select public.set_deck_built(:'deck_q', false);
set local request.jwt.claims = '{"sub":"11111111-1111-1111-1111-111111111111"}';
select chk('the lock lifts when the mark goes', not (public.deck_build_info(:'deck_q') ->> 'publicLocked')::boolean);
select must_pass('with no mark and no copies the deck goes private', format('select public.set_deck_visibility(%L, false)', :'deck_q'));
reset role;
select chk('an unmark leaves the count where it was', (select built_count = 1 from public.decks where id = :'deck_q'));

set local role authenticated;
set local request.jwt.claims = '{"sub":"33333333-3333-3333-3333-333333333333"}';
select id as copy_ck from public.copy_deck(:'deck_k') \gset
set local request.jwt.claims = '{"sub":"11111111-1111-1111-1111-111111111111"}';
select must_fail('a live copy locks Public on', format('select public.set_deck_visibility(%L, false)', :'deck_k'), 'PUBLIC_LOCKED');
set local request.jwt.claims = '{"sub":"33333333-3333-3333-3333-333333333333"}';
select public.delete_deck(:'copy_ck');
set local request.jwt.claims = '{"sub":"11111111-1111-1111-1111-111111111111"}';
select must_pass('a deleted copy no longer locks it', format('select public.set_deck_visibility(%L, false)', :'deck_k'));

select public.duplicate_deck(:'deck_o') as dup_o \gset
select must_pass('the owner''s own duplicate doesn''t lock', format('select public.set_deck_visibility(%L, false)', :'deck_o'));

-- === The copy family in availability (B's view) ===
-- R (A's, B marked it built) → B1 (B's copy) → B2 (B's duplicate of B1) → B4 (B's duplicate of B2); B3 is B's
-- second copy of R, a sibling of B1 through R. B2, B3 and B4 are built; U is B's own unrelated built deck.
set local request.jwt.claims = '{"sub":"22222222-2222-2222-2222-222222222222"}';
select public.set_deck_built(:'deck_r', true);
select id as b1 from public.copy_deck(:'deck_r') \gset
select public.duplicate_deck(:'b1') as b2 \gset
select public.duplicate_deck(:'b2') as b4 \gset
select id as b3 from public.copy_deck(:'deck_r') \gset
select public.save_deck(null, 'Unrelated', :'cards'::jsonb, null) as deck_u \gset
select public.set_deck_built(:'b2', true);
select public.set_deck_built(:'b3', true);
select public.set_deck_built(:'b4', true);
select public.set_deck_built(:'deck_u', true);

select chk('with no deck, every built and marked deck holds its cards',
  built_ids(public.my_card_availability()) @> array[:'deck_r', :'b2', :'b3', :'b4', :'deck_u', :'deck_p']::uuid[]
  and cardinality(built_ids(public.my_card_availability())) = 6,
  public.my_card_availability()::text);
select chk('a marked deck lists its cards', (
  select jsonb_array_length(x -> 'cards') = 3
  from jsonb_array_elements(public.my_card_availability() -> 'built') x where x ->> 'id' = :'deck_r'));
select chk('improving B1 frees its parent, child, grandchild and sibling; unrelated decks still hold',
  built_ids(public.my_card_availability(:'b1')) = (select array_agg(x order by x::text) from unnest(array[:'deck_u', :'deck_p']::uuid[]) x),
  public.my_card_availability(:'b1')::text);
select chk('improving the root frees every copy of it',
  built_ids(public.my_card_availability(:'deck_r')) = (select array_agg(x order by x::text) from unnest(array[:'deck_u', :'deck_p']::uuid[]) x));
select chk('improving an unrelated deck frees nothing else',
  cardinality(built_ids(public.my_card_availability(:'deck_u'))) = 5);

-- === A marked deck its owner deleted ===
set local request.jwt.claims = '{"sub":"11111111-1111-1111-1111-111111111111"}';
select public.delete_deck(:'deck_r');
select chk('its owner no longer reads it', (select count(*) = 0 from public.decks where id = :'deck_r'));
select chk('its owner gets no build info', public.deck_build_info(:'deck_r') is null);
select must_fail('its owner can''t mark it built', format('select public.set_deck_built(%L, false)', :'deck_r'), 'DECK_NOT_FOUND');
select must_fail('its owner can''t rename it', format('select public.rename_deck(%L, %L)', :'deck_r', 'New'), 'DECK_NOT_FOUND');
select must_fail('its owner can''t change its visibility',
  format('select public.set_deck_visibility(%L, true)', :'deck_r'), 'DECK_NOT_FOUND');

set local request.jwt.claims = '{"sub":"22222222-2222-2222-2222-222222222222"}';
select chk('its marker still reads it', (select count(*) = 1 from public.decks where id = :'deck_r'));
select chk('and its cards', (select count(*) = 3 from public.deck_cards where deck_id = :'deck_r'));
select chk('its marker sees it deleted', (public.deck_build_info(:'deck_r') ->> 'deleted')::boolean);
select chk('a copy of it still names it for its marker', public.deck_build_info(:'b1') -> 'copiedFrom' ->> 'name' = 'Root');
select chk('it still holds its cards for its marker', built_ids(public.my_card_availability()) @> array[:'deck_r']::uuid[]);
select must_pass('its marker can still copy it', format('select public.copy_deck(%L)', :'deck_r'));
select public.delete_deck(:'deck_u');
select chk('the caller''s own deleted deck holds nothing',
  not built_ids(public.my_card_availability()) @> array[:'deck_u']::uuid[]);

set local request.jwt.claims = '{"sub":"33333333-3333-3333-3333-333333333333"}';
select chk('a stranger doesn''t read it', (select count(*) = 0 from public.decks where id = :'deck_r'));
select chk('nor its cards', (select count(*) = 0 from public.deck_cards where deck_id = :'deck_r'));
select chk('a stranger gets no build info', public.deck_build_info(:'deck_r') is null);
select must_fail('a stranger can''t mark it', format('select public.set_deck_built(%L, true)', :'deck_r'), 'DECK_NOT_FOUND');
select must_fail('a stranger can''t copy it', format('select public.copy_deck(%L)', :'deck_r'), 'DECK_NOT_FOUND');
select chk('B''s marks stay private to B', (select count(*) = 0 from public.deck_built_marks));

set local role anon;
select chk('anon doesn''t read it', (select count(*) = 0 from public.decks where id = :'deck_r'));

-- C's copy of S: once A deletes S, C (no mark) no longer sees where the copy came from.
set local role authenticated;
select id as copy_cs from public.copy_deck(:'deck_s') \gset
set local request.jwt.claims = '{"sub":"11111111-1111-1111-1111-111111111111"}';
select public.delete_deck(:'deck_s');
set local request.jwt.claims = '{"sub":"33333333-3333-3333-3333-333333333333"}';
select chk('a copy hides a source its owner can''t see any more', public.deck_build_info(:'copy_cs') -> 'copiedFrom' = 'null'::jsonb);

set local request.jwt.claims = '{"sub":"22222222-2222-2222-2222-222222222222"}';
select chk('B''s marks stay readable to B', (select count(*) = 2 from public.deck_built_marks));
select must_pass('B unmarks the deleted deck', format('select public.set_deck_built(%L, false)', :'deck_r'));
select chk('then it''s gone for B too', (select count(*) = 0 from public.decks where id = :'deck_r'));
reset role;

-- === Cycles end ===
-- copied_from is only written on insert, so a cycle can't happen through the functions; forced here.
update public.decks set copied_from = :'b4' where id = :'deck_r';
set local role authenticated;
set local request.jwt.claims = '{"sub":"22222222-2222-2222-2222-222222222222"}';
select chk('the family walk ends on a cycle',
  cardinality(built_ids(public.my_card_availability(:'b1'))) = 1);
reset role;

-- === orphan_shared_decks counts marks ===
-- M has only B's mark; O has only A's own copy; X was never shared.
set local role authenticated;
set local request.jwt.claims = '{"sub":"11111111-1111-1111-1111-111111111111"}';
select public.save_deck(null, 'Marked Only', :'cards'::jsonb, null) as deck_m \gset
set local request.jwt.claims = '{"sub":"22222222-2222-2222-2222-222222222222"}';
select public.set_deck_built(:'deck_m', true);
reset role;
select public.orphan_shared_decks('11111111-1111-1111-1111-111111111111') as orphaned \gset
select chk('a deck with only a mark is kept ownerless', (select user_id is null from public.decks where id = :'deck_m'));
select chk('a copied deck is kept ownerless', (select user_id is null from public.decks where id = :'deck_p'));
select chk('a deck with only the owner''s own copy stays owned',
  (select user_id = '11111111-1111-1111-1111-111111111111' from public.decks where id = :'deck_o'));
select chk('an unshared deck stays owned',
  (select user_id = '11111111-1111-1111-1111-111111111111' from public.decks where id = :'deck_x'));

-- === Grants ===
select chk('copy_deck runs for signed-in players only',
  has_function_privilege('authenticated', 'public.copy_deck(uuid)', 'execute')
  and not has_function_privilege('anon', 'public.copy_deck(uuid)', 'execute'));
select chk('deck_build_info runs for everyone',
  has_function_privilege('anon', 'public.deck_build_info(uuid)', 'execute')
  and has_function_privilege('authenticated', 'public.deck_build_info(uuid)', 'execute'));
select chk('the builders table is closed to the API',
  not has_table_privilege('anon', 'public.deck_builders', 'select')
  and not has_table_privilege('authenticated', 'public.deck_builders', 'select'));
select chk('marks are read-only through the API',
  has_table_privilege('authenticated', 'public.deck_built_marks', 'select')
  and not has_table_privilege('authenticated', 'public.deck_built_marks', 'insert')
  and not has_table_privilege('anon', 'public.deck_built_marks', 'select'));

select name, case when ok then 'PASS' else 'FAIL' end as result, detail from t order by ctid;
select count(*) filter (where not ok) as failures, count(*) as total from t;

rollback;
