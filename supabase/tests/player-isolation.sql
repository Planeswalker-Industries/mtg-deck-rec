-- One player never reaches another's decks, collection or profile, and nobody signed out reaches any of it.
--
-- First the rules, over the whole database, so that a new table or function is covered the day it is added. Then two
-- players and a visitor, each trying: what a policy says and what it does are both checked.
-- Runs in a transaction and rolls back.
\set ON_ERROR_STOP on
begin;

create temp table t (name text, ok boolean, detail text);
grant all on t to authenticated, anon;
create or replace function chk(p_name text, p_ok boolean, p_detail text default '') returns void
language sql as $$ insert into t values (p_name, coalesce(p_ok, false), p_detail); $$;

-- === the rules ===
create temp table reach as
select c.oid, c.relname, c.relkind, c.relrowsecurity, c.reloptions
from pg_class c
where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p', 'v', 'm', 'f')
  and exists (
    select 1 from unnest(array['anon', 'authenticated']) r (role)
    where has_any_column_privilege(r.role, c.oid, 'select, insert, update') or has_table_privilege(r.role, c.oid, 'delete, truncate'));

select chk('some tables are within a browser''s reach', (select count(*) > 10 from reach));
select chk('every table a browser role can reach has row-level security',
  not exists (select 1 from reach where relkind in ('r', 'p') and not relrowsecurity),
  (select string_agg(relname, ', ') from reach where relkind in ('r', 'p') and not relrowsecurity));
select chk('every view a browser role can reach runs with the caller''s rights',
  not exists (select 1 from reach where relkind = 'v' and not coalesce(reloptions && array['security_invoker=true', 'security_invoker=on'], false)),
  (select string_agg(relname, ', ') from reach where relkind = 'v'));
select chk('no materialized view or foreign table is within reach: neither can have policies',
  not exists (select 1 from reach where relkind in ('m', 'f')));

-- A player's row: one that names its user, a profile, or a part of a deck.
create temp table loose_policies as
    select p.polrelid::regclass || '.' || p.polname as name from pg_policy p join reach on reach.oid = p.polrelid
    where (reach.relname = 'profiles' or exists (
             select 1 from pg_attribute a where a.attrelid = reach.oid and a.attname in ('user_id', 'deck_id') and not a.attisdropped))
      and coalesce(pg_get_expr(p.polqual, p.polrelid), '') || coalesce(pg_get_expr(p.polwithcheck, p.polrelid), '')
          !~ '(auth\.uid\(\)|is_public|is_platform_admin\(\))';
select chk('every policy on a player''s rows asks who is reading, or whether the deck is public',
  not exists (select 1 from loose_policies), (select string_agg(name, ', ') from loose_policies));
select chk('a browser role never writes a deck, a deck''s cards or a collection past the functions',
  not exists (
    select 1 from unnest(array['anon', 'authenticated']) r (role),
      unnest(array['decks', 'deck_cards', 'deck_snapshots', 'collection_items', 'collection_tokens', 'collection_imports']) x (name)
    where has_any_column_privilege(r.role, 'public.' || x.name, 'insert, update')));

select chk('no schema but the known ones opens to a browser role',
  not exists (
    select 1 from pg_namespace n, unnest(array['anon', 'authenticated']) r (role)
    where has_schema_privilege(r.role, n.oid, 'usage') and n.nspname !~ '^(pg_|information_schema$)'
      -- Supabase's own, closed table by table; ours is only `public`.
      and n.nspname not in ('public', 'auth', 'extensions', 'graphql', 'graphql_public', 'net', 'realtime', 'storage', 'supabase_functions')),
  (select string_agg(n.nspname, ', ') from pg_namespace n where has_schema_privilege('anon', n.oid, 'usage')));
select chk('every function that runs with its owner''s rights pins its search path',
  not exists (
    select 1 from pg_proc p
    where p.pronamespace = 'public'::regnamespace and p.prosecdef and coalesce(p.proconfig::text, '') not like '%search\_path%'));
select chk('every admin function a player can call asks for an admin itself',
  not exists (
    select 1 from pg_proc p
    where p.pronamespace = 'public'::regnamespace and p.proname like 'admin\_%' and has_function_privilege('authenticated', p.oid, 'execute')
      and p.prosrc !~ '(require_platform_admin|is_platform_admin)'),
  (select string_agg(p.proname, ', ') from pg_proc p
   where p.pronamespace = 'public'::regnamespace and p.proname like 'admin\_%' and has_function_privilege('authenticated', p.oid, 'execute')
     and p.prosrc !~ '(require_platform_admin|is_platform_admin)'));
select chk('no admin function answers a visitor who is signed out',
  not exists (
    select 1 from pg_proc p
    where p.pronamespace = 'public'::regnamespace and p.proname like 'admin\_%' and has_function_privilege('anon', p.oid, 'execute')));

-- === two players ===
insert into auth.users (id, instance_id, aud, role, email, encrypted_password, created_at, updated_at)
values
  ('aaaaaaaa-0000-4000-8000-000000000071', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'iso-a@test.invalid', '', now(), now()),
  ('bbbbbbbb-0000-4000-8000-000000000072', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'iso-b@test.invalid', '', now(), now());
create temp table card as select min(id) as id from public.cards where deleted_at is null;
insert into public.decks (id, user_id, name, is_public)
values
  ('aaaaaaaa-0000-4000-8000-0000000000d1', 'aaaaaaaa-0000-4000-8000-000000000071', 'A private', false),
  ('bbbbbbbb-0000-4000-8000-0000000000d1', 'bbbbbbbb-0000-4000-8000-000000000072', 'B private', false),
  ('bbbbbbbb-0000-4000-8000-0000000000d2', 'bbbbbbbb-0000-4000-8000-000000000072', 'B public', true);
insert into public.deck_cards (deck_id, card_id, section, quantity) select d.id, card.id, 'main', 1 from public.decks d, card where d.id::text ~ '^(a|b)\1{7}-0000-4000';
insert into public.collection_items (user_id, card_id, finish, condition, lang, quantity)
select u.id, card.id, 'nonfoil', 'NM', 'en', 1 from auth.users u, card where u.email like 'iso-%@test.invalid';
insert into public.collection_imports (user_id, source_app, mode) select id, 'text', 'merge' from auth.users where email like 'iso-%@test.invalid';
select chk('both players hold rows to look for',
  (select count(*) = 3 from public.decks where name in ('A private', 'B private', 'B public'))
  and (select count(distinct user_id) >= 2 from public.collection_items) and (select count(distinct user_id) >= 2 from public.collection_imports)
  and (select count(*) = 2 from public.profiles where id::text ~ '-0000-4000-8000-00000000007[12]$'));

-- What the reader sees of B, whoever the reader is.
create function pg_temp.sees(p_what text) returns bigint language plpgsql as $$
declare n bigint;
begin
  execute case p_what
    when 'private deck' then $q$select count(*) from public.decks where id = 'bbbbbbbb-0000-4000-8000-0000000000d1'$q$
    when 'private deck''s cards' then $q$select count(*) from public.deck_cards where deck_id = 'bbbbbbbb-0000-4000-8000-0000000000d1'$q$
    when 'public deck' then $q$select count(*) from public.decks where id = 'bbbbbbbb-0000-4000-8000-0000000000d2'$q$
    when 'collection' then $q$select count(*) from public.collection_items where user_id = 'bbbbbbbb-0000-4000-8000-000000000072'$q$
    when 'imports' then $q$select count(*) from public.collection_imports where user_id = 'bbbbbbbb-0000-4000-8000-000000000072'$q$
    when 'profile' then $q$select count(*) from public.profiles where id = 'bbbbbbbb-0000-4000-8000-000000000072'$q$
  end into n;
  return n;
exception when insufficient_privilege then
  return 0;
end $$;

set local role anon;
set local request.jwt.claims = '{}';
select chk('signed out, nobody sees a player''s ' || w, pg_temp.sees(w) = 0)
from unnest(array['private deck', 'private deck''s cards', 'collection', 'imports', 'profile']) w;
select chk('signed out, a public deck is there to read', pg_temp.sees('public deck') = 1);
reset role;

set local role authenticated;
set local request.jwt.claims = '{"sub":"aaaaaaaa-0000-4000-8000-000000000071","role":"authenticated"}';
select chk('a player never sees another''s ' || w, pg_temp.sees(w) = 0)
from unnest(array['private deck', 'private deck''s cards', 'collection', 'imports', 'profile']) w;
select chk('a player sees another''s public deck', pg_temp.sees('public deck') = 1);
select chk('a player sees their own private deck and collection',
  (select count(*) = 1 from public.decks where name = 'A private') and (select count(*) = 1 from public.collection_items));
select chk('the collection''s view adds up only the reader''s own cards', (select coalesce(sum(quantity), 0) = 1 from public.collection_cards));

-- The app clears a collection and deletes a deck with a plain delete, and leans on the policies alone.
delete from public.collection_items where id > 0;
delete from public.decks where id is not null;
update public.profiles set display_name = 'Taken over' where id is not null;
reset role;
select chk('clearing a collection empties the player''s own and no other',
  not exists (select 1 from public.collection_items where user_id = 'aaaaaaaa-0000-4000-8000-000000000071')
  and exists (select 1 from public.collection_items where user_id = 'bbbbbbbb-0000-4000-8000-000000000072'));
select chk('deleting every deck in reach deletes the player''s own and no other',
  not exists (select 1 from public.decks where name = 'A private') and (select count(*) = 2 from public.decks where name in ('B private', 'B public')));
select chk('a profile write reaches the player''s own and no other',
  (select display_name is distinct from 'Taken over' from public.profiles where id = 'bbbbbbbb-0000-4000-8000-000000000072'));

select name, case when ok then 'PASS' else 'FAIL' end as result, detail from t order by ctid;
rollback;
