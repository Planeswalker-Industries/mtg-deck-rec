-- Exercises the Tournament (cEDH) switch on saved decks (T141): saved, kept, read back and copied.
-- Runs in a transaction and rolls back, so it leaves nothing behind. Any failed check raises at the end.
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

select chk('the column is off by default',
  (select column_default = 'false' and is_nullable = 'NO' from information_schema.columns
   where table_schema = 'public' and table_name = 'decks' and column_name = 'competitive'));

-- === user A, the owner ===
set local role authenticated;
set local request.jwt.claims = '{"sub":"11111111-1111-1111-1111-111111111111"}';

select public.save_deck(null, 'Older Deck', '[]'::jsonb, 5::smallint) as deck_old \gset
select chk('a deck saved without the switch reads as off', not (select competitive from public.decks where id = :'deck_old'));

select public.save_deck(null, 'Tournament Deck', '[]'::jsonb, 5::smallint, null, null, true) as deck_a \gset
select chk('save_deck stores the switch', (select competitive from public.decks where id = :'deck_a'));

select public.save_deck(:'deck_a', 'Tournament Deck', '[]'::jsonb, null, null, null, null);
select chk('a null switch keeps the stored one', (select competitive from public.decks where id = :'deck_a'));

select public.save_deck(:'deck_a', 'Tournament Deck', '[]'::jsonb, 4::smallint);
select chk('a lower bracket keeps the switch, for a later return to 5',
  (select competitive and bracket = 4 from public.decks where id = :'deck_a'));

select public.save_deck(:'deck_a', 'Tournament Deck', '[]'::jsonb, 5::smallint, null, null, false);
select chk('save_deck turns the switch off', not (select competitive from public.decks where id = :'deck_a'));

select public.save_deck(:'deck_a', 'Tournament Deck', '[]'::jsonb, null, null, null, true);
select public.duplicate_deck(:'deck_a', null) as deck_dup \gset
select chk('duplicate_deck carries the switch', (select competitive and bracket = 5 from public.decks where id = :'deck_dup'));

-- === user B copies the public deck ===
set local request.jwt.claims = '{"sub":"22222222-2222-2222-2222-222222222222"}';
select id as deck_copy from public.copy_deck(:'deck_a') \gset
select chk('copy_deck carries the switch', (select competitive and bracket = 5 from public.decks where id = :'deck_copy'));
select chk('another player reads the switch on a public deck', (select competitive from public.decks where id = :'deck_a'));

-- === anon ===
reset role;
create temp table ids as select :'deck_a'::uuid as a;
grant select on ids to anon;
set local role anon;
set local request.jwt.claims = '{}';
select chk('anon reads the switch on a public deck', (select competitive from public.decks where id = (select a from ids)));
do $$ begin
  perform public.save_deck(null, 'Anon', '[]'::jsonb, 5::smallint, null, null, true);
  insert into t values ('anon cannot call save_deck', false, 'no error raised');
exception when insufficient_privilege then
  insert into t values ('anon cannot call save_deck', true, sqlerrm);
end $$;

reset role;
select chk('only the new save_deck signature exists',
  (select count(*) = 1 from pg_proc where proname = 'save_deck' and pronamespace = 'public'::regnamespace));

select name, case when ok then 'PASS' else 'FAIL' end as result, detail from t order by ctid;
do $$ begin
  if exists (select 1 from t where not ok) then
    raise exception 'deck-competitive: % check(s) failed', (select count(*) from t where not ok);
  end if;
end $$;

rollback;
