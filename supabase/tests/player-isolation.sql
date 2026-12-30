-- One player never reaches another's decks, collection or profile, and nobody signed out reaches any of it.
--
-- First the rules, over the whole database. What a browser role can reach is named here, so a new table or function
-- fails until someone has decided who may read it. Then two players and a visitor, each trying.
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
create temp table expected (name text, kind text);
insert into expected select unnest(array[
    'card_global_stats', 'card_names', 'card_roles', 'card_stats', 'card_substitutes', 'card_tags', 'cards',
    'commander_band_stats', 'commander_card_scores', 'commander_card_stats', 'commander_keys', 'commander_stats',
    'corpus_identity_stats', 'formats', 'game_changer_cards', 'game_changer_categories', 'grade_globals',
    'job_stats', 'mtgjson_precons', 'partner_card_totals', 'printings', 'sets', 'share_import_sources', 'slug_redirects', 'tag_closure',
    'tag_edges', 'tags', 'token_printings']), 'public';
insert into expected select unnest(array[
    'collection_cards', 'collection_imports', 'collection_items', 'collection_tokens', 'deck_cards', 'deck_snapshots', 'decks',
    'platform_admins', 'profiles']), 'player';
select chk('a browser role reaches the named tables and no other (a player''s other rows go through functions)',
  not exists (select 1 from reach where relname not in (select name from expected)),
  (select string_agg(relname, ', ') from reach where relname not in (select name from expected)));
select chk('only the named public tables are open to everyone''s eyes',
  not exists (
    select 1 from pg_policy p join reach on reach.oid = p.polrelid
    where reach.relname not in (select name from expected where kind = 'public')
      and coalesce(pg_get_expr(p.polqual, p.polrelid), 'true') || coalesce(pg_get_expr(p.polwithcheck, p.polrelid), '')
          !~ '(user_id = \( SELECT auth\.uid\(\)|^\(id = \( SELECT auth\.uid\(\)|is_public|^is_platform_admin\(\)$)'),
  (select string_agg(p.polrelid::regclass || '.' || p.polname, ', ') from pg_policy p join reach on reach.oid = p.polrelid
   where reach.relname in (select name from expected where kind = 'player')));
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

-- These skip row-level security, so each must ask whose row it is. A new one belongs here once a test below, or one of
-- its own, has tried it as another player.
create temp table owner_rights (name text, caller text);
insert into owner_rights select unnest(array[
    'bracket_cards', 'card_functional_tags', 'card_top_commanders', 'cards_functional_tags', 'cast_swap_vote',
    'catalog_epoch', 'collection_share_status', 'deck_build_info', 'enqueue_search_card_by_card_id',
    'enqueue_search_card_by_id', 'enqueue_search_commander_by_id', 'enqueue_search_commander_card',
    'enqueue_search_commander_stats', 'enqueue_search_reindex', 'enqueue_search_tag', 'get_commander_request',
    'get_commander_request_status', 'get_public_config', 'hit_rate_limit', 'home_showcase', 'prices_checked_at',
    'rec_functional_tag_count', 'request_commander_decks', 'resolve_card_names', 'resolve_collection_rows',
    'search_cards', 'search_cards_filtered', 'serving_add_pool', 'serving_build_part', 'serving_build_pool',
    'serving_cards', 'serving_commander_profile', 'serving_deck_affinity', 'serving_deck_combos',
    'serving_grade_globals', 'serving_grade_inputs', 'serving_store_price_map', 'serving_store_prices',
    'serving_swap_candidates', 'serving_swap_matches', 'serving_swap_pools', 'serving_swap_ranks',
    'shared_collection']), 'anyone';
insert into owner_rights select unnest(array[
    'add_my_tours_seen', 'commit_collection_import', 'copy_deck', 'create_deck',
    'duplicate_deck', 'is_platform_admin', 'my_affiliate_preferred', 'my_card_availability', 'my_collection_art',
    'my_collection_entries', 'my_collection_sharing', 'my_collection_tokens', 'my_deck_budget', 'rename_deck',
    'save_collection_rows', 'save_deck', 'save_deck_original', 'set_collection_card_quantity',
    'set_collection_printing_choice', 'set_collection_sharing', 'set_deck_built', 'set_deck_visibility',
    'set_my_affiliate_preferred', 'set_my_collection_art', 'set_my_tours_on', 'start_collection_import',
    'submit_feedback_report']), 'signed in';
create temp table callable as
select distinct p.proname::text as name, case when has_function_privilege('anon', p.oid, 'execute') then 'anyone' else 'signed in' end as caller
from pg_proc p
where p.pronamespace = 'public'::regnamespace and p.prosecdef and p.proname not like 'admin\_%'
  -- Account deletion is never part of a test, so it is not judged here.
  and p.proname !~ '^delete_my_'
  and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'));
select chk('a browser role runs the named owner''s-rights functions and no other',
  not exists (select * from callable except select * from owner_rights),
  (select string_agg(name || ' (' || caller || ')', ', ') from (select * from callable except select * from owner_rights) x));
select chk('every named table and function is still there, for the callers named',
  not exists (select * from owner_rights except select * from callable) and not exists (select name from expected except select relname from reach),
  (select string_agg(name, ', ') from (
     select name from (select * from owner_rights except select * from callable) f union all select name from expected where name not in (select relname from reach)) x));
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
select chk('no function about "my" things answers a visitor who is signed out',
  not exists (
    select 1 from pg_proc p
    where p.pronamespace = 'public'::regnamespace and p.proname ~ '(^|_)my_' and has_function_privilege('anon', p.oid, 'execute')));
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
insert into public.collection_shares (user_id, code, is_shared)
select id, case when email like 'iso-a%' then 'isoshareaaaa' else 'isosharebbbb' end, false from auth.users where email like 'iso-%@test.invalid';
insert into public.collection_printing_choices (user_id, card_id, printing_id, finish)
select u.id, card.id, (select p.id from public.printings p where p.card_id = card.id order by p.id limit 1), 'nonfoil'
from auth.users u, card where u.email like 'iso-%@test.invalid';
-- What the homepage lists: a full deck with a commander, the newest there is.
update public.decks set commander_1 = (select id from card), card_count = 100, created_at = now() + interval '1 day' where name = 'B private';
select chk('both players hold rows to look for',
  (select count(*) = 3 from public.decks where name in ('A private', 'B private', 'B public'))
  and (select count(*) = 3 from public.deck_cards where deck_id in (select id from public.decks where name in ('A private', 'B private', 'B public')))
  and (select count(distinct user_id) >= 2 from public.collection_items) and (select count(distinct user_id) >= 2 from public.collection_imports)
  and (select count(*) = 2 from public.collection_shares where code like 'isoshare%')
  and (select count(distinct user_id) >= 2 from public.collection_printing_choices)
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

create temp table b_code as select code from public.decks where name = 'B private';
create temp table b_import as select id from public.collection_imports where user_id = 'bbbbbbbb-0000-4000-8000-000000000072';
grant select on card, b_code, b_import to anon, authenticated;

set local role anon;
set local request.jwt.claims = '{}';
select chk('signed out, nobody sees a player''s ' || w, pg_temp.sees(w) = 0)
from unnest(array['private deck', 'private deck''s cards', 'collection', 'imports', 'profile']) w;
select chk('signed out, a public deck is there to read', pg_temp.sees('public deck') = 1);
select chk('the homepage never lists a private deck',
  not (public.home_showcase(30) -> 'latest') @> jsonb_build_array(jsonb_build_object('code', (select code from b_code))));
select chk('a collection that isn''t shared answers nobody', coalesce(public.shared_collection('isosharebbbb')::text, '') !~ 'cardId');
reset role;

set local role authenticated;
set local request.jwt.claims = '{"sub":"aaaaaaaa-0000-4000-8000-000000000071","role":"authenticated"}';
select chk('a player never sees another''s ' || w, pg_temp.sees(w) = 0)
from unnest(array['private deck', 'private deck''s cards', 'collection', 'imports', 'profile']) w;
select chk('a player sees another''s public deck', pg_temp.sees('public deck') = 1);
select chk('a player sees their own private deck and collection',
  (select count(*) = 1 from public.decks where name = 'A private') and (select count(*) = 1 from public.collection_items));
select chk('the collection''s view adds up only the reader''s own cards', (select coalesce(sum(quantity), 0) = 1 from public.collection_cards));

-- Through the functions, which skip row-level security.
select chk('a player is told their own share code, never another''s', public.my_collection_sharing() ->> 'code' = 'isoshareaaaa');
do $$ begin
  perform public.save_collection_rows((select id from b_import), jsonb_build_array(jsonb_build_object('cardId', (select id from card), 'quantity', 9)));
  perform chk('nobody adds rows to another player''s import', false, 'it answered');
exception when others then
  perform chk('nobody adds rows to another player''s import', sqlerrm = 'IMPORT_NOT_OPEN', sqlerrm);
end $$;
select public.start_collection_import('text', 'merge') from generate_series(1, 5);
select public.set_collection_printing_choice((select id from card), null, null);
select public.set_collection_card_quantity((select id from card), 0);
reset role;
select chk('starting imports closes the player''s own old ones and no other''s', exists (select 1 from public.collection_imports i join b_import using (id)));
select chk('forgetting a printing choice forgets the player''s own and no other',
  (select array_agg(user_id) = array['bbbbbbbb-0000-4000-8000-000000000072'::uuid] from public.collection_printing_choices ch, card
   where ch.card_id = card.id and ch.user_id::text ~ '-0000-4000-8000-00000000007[12]$'));
select chk('taking a card out of a collection takes it from the player''s own and no other',
  (select array_agg(user_id) = array['bbbbbbbb-0000-4000-8000-000000000072'::uuid] from public.collection_items i, card
   where i.card_id = card.id and i.user_id::text ~ '-0000-4000-8000-00000000007[12]$'));
insert into public.collection_items (user_id, card_id, finish, condition, lang, quantity)
select 'aaaaaaaa-0000-4000-8000-000000000071', id, 'nonfoil', 'NM', 'en', 1 from card;
set local role authenticated;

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
  (select display_name = 'Taken over' from public.profiles where id = 'aaaaaaaa-0000-4000-8000-000000000071')
  and (select display_name is distinct from 'Taken over' from public.profiles where id = 'bbbbbbbb-0000-4000-8000-000000000072'));

select name, case when ok then 'PASS' else 'FAIL' end as result, detail from t order by ctid;
rollback;
