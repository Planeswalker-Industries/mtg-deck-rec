-- The admin dashboard's reads and writes added on 2026-12-04: each refuses a signed-in player who is not an admin, and
-- answers the admin with what the screens show. Runs in a transaction and rolls back, so it leaves nothing behind.
\set ON_ERROR_STOP on
begin;

create temp table t (name text, ok boolean, detail text);
grant all on t to authenticated, anon;
create or replace function chk(p_name text, p_ok boolean, p_detail text default '') returns void
language sql as $$ insert into t values (p_name, coalesce(p_ok, false), p_detail); $$;

-- Runs a statement as the non-admin and records whether it was refused with insufficient_privilege.
create or replace function refused(p_name text, p_sql text) returns void
language plpgsql as $$
begin
  execute p_sql;
  insert into t values (p_name, false, 'no error raised');
exception when others then
  insert into t values (p_name, sqlstate = '42501', sqlstate || ' ' || sqlerrm);
end $$;

insert into auth.users (id, instance_id, aud, role, email, encrypted_password, created_at, updated_at)
values
  ('aaaaaaaa-0000-4000-8000-0000000000d1', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'dash-admin@test.invalid', '', now(), now()),
  ('bbbbbbbb-0000-4000-8000-0000000000d1', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'dash-player@test.invalid', '', now(), now());
insert into public.platform_admins (user_id, note) values ('aaaaaaaa-0000-4000-8000-0000000000d1', 'test admin');

-- === Latest sync run of each job ===
insert into public.sync_runs (job, status, worker_id, started_at, heartbeat_at, finished_at)
values
  ('oracle_tags', 'succeeded', 'test', now() - interval '2 days', now() - interval '2 days', now() - interval '2 days'),
  ('oracle_tags', 'failed', 'test', now() - interval '1 hour', now() - interval '1 hour', now() - interval '1 hour'),
  ('scryfall_catalog', 'succeeded', 'test', now() - interval '3 hours', now() - interval '3 hours', now() - interval '3 hours');

set local role authenticated;
set local request.jwt.claims = '{"sub":"bbbbbbbb-0000-4000-8000-0000000000d1"}';
select refused('non-admin cannot read the latest runs', 'select * from public.admin_latest_sync_runs()');

set local request.jwt.claims = '{"sub":"aaaaaaaa-0000-4000-8000-0000000000d1"}';
select chk('one row per job that has run',
  (select count(*) = count(distinct job) from public.admin_latest_sync_runs()));
select chk('the newest run of a job wins',
  (select status = 'failed' from public.admin_latest_sync_runs() where job = 'oracle_tags'));
select chk('every job with a run is there',
  (select count(*) >= 2 from public.admin_latest_sync_runs() where job in ('oracle_tags', 'scryfall_catalog')));

reset role;

-- === Users list: counts on the page, and sorts by them ===
insert into public.decks (id, user_id, name, is_public, card_count)
values
  ('dddddddd-0000-4000-8000-0000000000d1', 'bbbbbbbb-0000-4000-8000-0000000000d1', 'Deck one', false, 1),
  ('dddddddd-0000-4000-8000-0000000000d2', 'bbbbbbbb-0000-4000-8000-0000000000d1', 'Deck two', false, 1);
update public.profiles set cards_judged = 7 where id = 'bbbbbbbb-0000-4000-8000-0000000000d1';

set local role authenticated;
set local request.jwt.claims = '{"sub":"aaaaaaaa-0000-4000-8000-0000000000d1"}';
select chk('a page counts its own rows'' decks',
  (select deck_count = 2 from public.admin_list_users(p_search => 'dash-player@test.invalid')));
select chk('sorting by decks puts the player with the most first',
  (select bool_and(deck_count >= coalesce(prev, deck_count)) from (
     select deck_count, lag(deck_count) over (order by ord desc) as prev
     from public.admin_list_users(p_sort => 'deck_count', p_ascending => false, p_limit => 200) with ordinality as x(id, email, display_name, is_admin, admin_note, admin_since, created_at, last_seen_at, email_confirmed_at, banned_until, deck_count, private_deck_count, collection_count, copies_owned, collection_shared, last_import_at, journey_count, journeys_pasted, journeys_built, cards_judged, error_count, total_count, ord)
   ) s));
select chk('the total counts every match, not the page',
  (select bool_and(total_count >= 2) from public.admin_list_users(p_search => 'dash-', p_limit => 1))
  and (select count(*) = 1 from public.admin_list_users(p_search => 'dash-', p_limit => 1)));
select chk('the list shows the cards a player judged',
  (select cards_judged = 7 from public.admin_list_users(p_search => 'dash-player@test.invalid')));
select chk('sorting by cards judged puts the player with the most first',
  (select bool_and(cards_judged <= coalesce(prev, cards_judged)) from (
     select cards_judged, lag(cards_judged) over (order by ord) as prev
     from public.admin_list_users(p_sort => 'cards_judged', p_ascending => false, p_limit => 200) with ordinality as x(id, email, display_name, is_admin, admin_note, admin_since, created_at, last_seen_at, email_confirmed_at, banned_until, deck_count, private_deck_count, collection_count, copies_owned, collection_shared, last_import_at, journey_count, journeys_pasted, journeys_built, cards_judged, error_count, total_count, ord)
   ) s)
  and (select email from public.admin_list_users(p_search => 'dash-', p_sort => 'cards_judged', p_ascending => false, p_limit => 1))
      = 'dash-player@test.invalid');
select chk('paging by email returns the next row, not the same one',
  (select email from public.admin_list_users(p_search => 'dash-', p_sort => 'email', p_ascending => true, p_limit => 1))
  <> (select email from public.admin_list_users(p_search => 'dash-', p_sort => 'email', p_ascending => true, p_offset => 1, p_limit => 1)));

reset role;

-- === Users list: last seen is the latest of sign-in, session activity and the account's own saves ===
update auth.users set last_sign_in_at = now() - interval '30 days' where id = 'bbbbbbbb-0000-4000-8000-0000000000d1';
update public.decks set updated_at = now() - interval '10 days' where user_id = 'bbbbbbbb-0000-4000-8000-0000000000d1';
insert into auth.sessions (id, user_id, created_at, updated_at, refreshed_at)
values (gen_random_uuid(), 'bbbbbbbb-0000-4000-8000-0000000000d1', now() - interval '30 days', now() - interval '2 hours',
        (now() - interval '2 hours') at time zone 'utc');

set local role authenticated;
set local request.jwt.claims = '{"sub":"aaaaaaaa-0000-4000-8000-0000000000d1"}';
select chk('last seen follows the session refresh, not the old sign-in',
  (select last_seen_at between now() - interval '2 hours 1 minute' and now() - interval '1 hour 59 minutes'
   from public.admin_list_users(p_search => 'dash-player@test.invalid')));
select chk('sorting by last seen puts the most recent first',
  (select bool_and(last_seen_at <= coalesce(prev, last_seen_at)) from (
     select last_seen_at, lag(last_seen_at) over (order by ord) as prev
     from public.admin_list_users(p_sort => 'last_seen_at', p_ascending => false, p_limit => 200) with ordinality as x(id, email, display_name, is_admin, admin_note, admin_since, created_at, last_seen_at, email_confirmed_at, banned_until, deck_count, private_deck_count, collection_count, copies_owned, collection_shared, last_import_at, journey_count, journeys_pasted, journeys_built, cards_judged, error_count, total_count, ord)
     where last_seen_at is not null
   ) s));
select refused('no API role calls the last-seen helper directly',
  $q$select public.account_last_seen_at('bbbbbbbb-0000-4000-8000-0000000000d1', null, null)$q$);

reset role;

-- === Alerts: each thing alerts once, the digest once a day, and no API role reaches them ===
update public.app_config set value = value || '{"enabled": true, "digestHourUtc": 0}'::jsonb where key = 'admin_alerts';
delete from public.admin_alerts_sent;
insert into public.sync_runs (job, status, worker_id, started_at, heartbeat_at, finished_at, error)
values ('precompute_roles', 'failed', 'test', now() - interval '5 minutes', now() - interval '5 minutes', now(), 'boom');
insert into public.sync_runs (job, status, worker_id, started_at, heartbeat_at)
values ('precompute_combos', 'running', 'test', now() - interval '3 hours', now() - interval '2 hours');
insert into public.feedback_reports (user_id, message, page_path) values ('bbbbbbbb-0000-4000-8000-0000000000d1', 'help', '/decks');

create temp table first_alerts as select * from public.admin_alerts_collect();
select chk('a failed run alerts', exists (select 1 from first_alerts where kind = 'sync_run' and detail->>'error' = 'boom'));
select chk('a run with no heartbeat alerts as stuck', exists (select 1 from first_alerts where kind = 'sync_stuck'));
select chk('a new report alerts, without its sender',
  exists (select 1 from first_alerts where kind = 'feedback_report' and detail->>'message' = 'help' and not (detail ? 'userId')));
select chk('a second collection alerts nothing again', (select count(*) = 0 from public.admin_alerts_collect()));
select chk('the digest is claimed once a day', public.admin_alerts_claim_digest() and not public.admin_alerts_claim_digest());
select chk('the digest counts the open report', ((public.admin_alerts_digest())->>'openReports')::int >= 1);
update public.app_config set value = value || '{"enabled": false}'::jsonb where key = 'admin_alerts';
insert into public.feedback_reports (user_id, message, page_path) values ('bbbbbbbb-0000-4000-8000-0000000000d1', 'again', '/decks');
select chk('switched off, nothing is collected', (select count(*) = 0 from public.admin_alerts_collect()));

set local role authenticated;
set local request.jwt.claims = '{"sub":"aaaaaaaa-0000-4000-8000-0000000000d1"}';
select refused('even an admin cannot collect alerts through the API', 'select * from public.admin_alerts_collect()');
select refused('nor read the recipients', 'select * from public.admin_alerts_recipients()');
reset role;

-- === Audit log: families, accounts as actor or target, and keyset paging ===
-- Rows of our own, distinguishable from anything the seed or earlier checks wrote by their payload marker.
insert into public.audit_log (actor, action, payload)
values
  ('aaaaaaaa-0000-4000-8000-0000000000d1', 'admin.view_user_decks', '{"user_id": "bbbbbbbb-0000-4000-8000-0000000000d1", "t": "audit"}'),
  ('aaaaaaaa-0000-4000-8000-0000000000d1', 'admin.view_deck', '{"user_id": "bbbbbbbb-0000-4000-8000-0000000000d1", "t": "audit"}'),
  ('aaaaaaaa-0000-4000-8000-0000000000d1', 'admin.tag_disable', '{"t": "audit"}'),
  ('aaaaaaaa-0000-4000-8000-0000000000d1', 'admin.tagx', '{"t": "audit"}'),
  ('bbbbbbbb-0000-4000-8000-0000000000d1', 'account.delete_self', '{"t": "audit"}'),
  (null, 'crawl.disabled', '{"t": "audit"}');

set local role authenticated;
set local request.jwt.claims = '{"sub":"bbbbbbbb-0000-4000-8000-0000000000d1"}';
select refused('non-admin cannot read the audit log', 'select * from public.admin_list_audit_log()');

set local request.jwt.claims = '{"sub":"aaaaaaaa-0000-4000-8000-0000000000d1"}';
select chk('a dot family matches every action in it',
  (select count(*) = 3 from public.admin_list_audit_log(p_action => 'admin.', p_limit => 200) where payload->>'t' = 'audit'
     and action in ('admin.view_user_decks', 'admin.view_deck', 'admin.tag_disable')));
select chk('an underscore family matches by prefix',
  (select array_agg(action order by action) = array['admin.view_deck', 'admin.view_user_decks']
   from public.admin_list_audit_log(p_action => 'admin.view_', p_limit => 200) where payload->>'t' = 'audit'));
select chk('the underscore in a family is not a wildcard',
  (select array_agg(action) = array['admin.tag_disable']
   from public.admin_list_audit_log(p_action => 'admin.tag_', p_limit => 200) where payload->>'t' = 'audit'));
select chk('one action matches only itself',
  (select bool_and(action = 'admin.view_deck') from public.admin_list_audit_log(p_action => 'admin.view_deck', p_limit => 200)));
select chk('an account matches as the actor',
  exists (select 1 from public.admin_list_audit_log(p_user_id => 'bbbbbbbb-0000-4000-8000-0000000000d1', p_limit => 200)
          where action = 'account.delete_self' and payload->>'t' = 'audit'));
select chk('an account matches as the one acted on, with its address',
  (select count(*) = 2 and bool_and(target_email = 'dash-player@test.invalid')
   from public.admin_list_audit_log(p_user_id => 'bbbbbbbb-0000-4000-8000-0000000000d1', p_limit => 200)
   where action like 'admin.view%' and payload->>'t' = 'audit'));
select chk('an account filter leaves out rows that do not name it',
  not exists (select 1 from public.admin_list_audit_log(p_user_id => 'bbbbbbbb-0000-4000-8000-0000000000d1', p_limit => 200)
              where action in ('admin.tag_disable', 'crawl.disabled')));
-- Walk the whole log two rows at a time: every row once, in order, none skipped.
create temp table audit_walk (n integer, id bigint);
grant all on audit_walk to authenticated;
do $$
declare
  v_before bigint := null;
  v_n integer := 0;
  v_got integer;
begin
  loop
    v_n := v_n + 1;
    insert into audit_walk select v_n, id from public.admin_list_audit_log(p_before_id => v_before, p_limit => 2);
    get diagnostics v_got = row_count;
    exit when v_got < 2;
    select min(id) into v_before from audit_walk where n = v_n;
  end loop;
end $$;
reset role;
select chk('paging repeats no row', (select count(*) = count(distinct id) from audit_walk));
select chk('paging skips no row', (select count(*) from audit_walk) = (select count(*) from public.audit_log));
select chk('paging is newest first', (select bool_and(id < prev) from (select id, lag(id) over (order by n, id desc) as prev from audit_walk) s where prev is not null));

-- === Public decks: listed, hidden and renamed by an admin only, each audited ===
insert into public.decks (id, user_id, name, is_public, card_count, updated_at)
values
  ('dddddddd-0000-4000-8000-0000000000e1', 'bbbbbbbb-0000-4000-8000-0000000000d1', 'Mod 100% Rude', true, 1, now() - interval '1 minute'),
  ('dddddddd-0000-4000-8000-0000000000e2', 'bbbbbbbb-0000-4000-8000-0000000000d1', 'Mod Fine', true, 1, now() - interval '2 minutes'),
  ('dddddddd-0000-4000-8000-0000000000e3', 'bbbbbbbb-0000-4000-8000-0000000000d1', 'Mod Fine', true, 1, now() - interval '2 minutes'),
  ('dddddddd-0000-4000-8000-0000000000e4', 'bbbbbbbb-0000-4000-8000-0000000000d1', 'Mod Private', false, 1, now());
create temp table deck_before as select id, updated_at from public.decks where name like 'Mod %';
grant all on deck_before to authenticated;

set local role authenticated;
set local request.jwt.claims = '{"sub":"bbbbbbbb-0000-4000-8000-0000000000d1"}';
select refused('non-admin cannot list decks', 'select * from public.admin_list_decks()');
select refused('non-admin cannot list private decks', $q$select * from public.admin_list_decks(p_visibility => 'all')$q$);
select refused('non-admin cannot read the crawl runs', 'select public.admin_crawl_runs()');
select refused('non-admin cannot hide a deck', $q$select public.admin_hide_deck('dddddddd-0000-4000-8000-0000000000e2')$q$);
select refused('non-admin cannot rename a deck', $q$select public.admin_rename_deck('dddddddd-0000-4000-8000-0000000000e2', 'x')$q$);

set local request.jwt.claims = '{"sub":"aaaaaaaa-0000-4000-8000-0000000000d1"}';
select chk('the list holds public decks only',
  (select count(*) = 3 from public.admin_list_decks(p_search => 'Mod ', p_limit => 200)));
select chk('a search''s % is a character, not a wildcard',
  (select array_agg(name) = array['Mod 100% Rude'] from public.admin_list_decks(p_search => '100%')));
select chk('a search matches the owner''s address',
  (select count(*) >= 3 from public.admin_list_decks(p_search => 'dash-player@', p_limit => 200)));
select chk('a row names its owner',
  (select bool_and(owner_email = 'dash-player@test.invalid') from public.admin_list_decks(p_search => 'Mod ', p_limit => 200)));
select chk('paging walks equal times by id, none twice',
  (select count(distinct id) = 2 from (
     select id from public.admin_list_decks(p_search => 'Mod Fine', p_limit => 1)
     union all
     select id from public.admin_list_decks(p_search => 'Mod Fine', p_limit => 1, p_offset => 1)
   ) s));
select chk('the total counts every deck that matches, not the page',
  (select total_count = 3 from public.admin_list_decks(p_search => 'Mod ', p_limit => 1)));
select chk('a deck is found by its id, whatever its visibility',
  (select count(*) = 1 and bool_and(not is_public) from public.admin_list_decks(
     p_search => (select d.id::text from public.admin_list_decks(p_search => 'Mod ', p_visibility => 'private', p_limit => 1) d),
     p_visibility => 'all')));
select chk('private lists private decks only, and all lists both',
  (select count(*) > 0 and bool_and(not is_public) from public.admin_list_decks(p_search => 'Mod ', p_visibility => 'private', p_limit => 200))
  and (select count(*) from public.admin_list_decks(p_search => 'Mod ', p_visibility => 'all', p_limit => 200))
    = (select count(*) from public.admin_list_decks(p_search => 'Mod ', p_visibility => 'private', p_limit => 200)) + 3);
select chk('decks sort by name both ways',
  (select array_agg(lower(name) order by ord) = array_agg(lower(name) order by lower(name)) from (
     select name, row_number() over () as ord from public.admin_list_decks(p_search => 'Mod ', p_visibility => 'all', p_sort => 'name', p_ascending => true, p_limit => 200)) a)
  and (select name from public.admin_list_decks(p_search => 'Mod ', p_sort => 'name', p_ascending => true, p_limit => 1))
    <> (select name from public.admin_list_decks(p_search => 'Mod ', p_sort => 'name', p_ascending => false, p_limit => 1)));
do $$ begin
  perform public.admin_list_decks(p_visibility => 'everything');
  insert into t values ('an unknown visibility is refused', false, 'no error raised');
exception when others then
  insert into t values ('an unknown visibility is refused', sqlstate = '22023', sqlstate || ' ' || sqlerrm);
end $$;
select chk('the crawl runs come back as a list, newest first',
  (select coalesce(bool_and((x.value->>'startedAt')::timestamptz <= coalesce(prev, 'infinity')), true) from (
     select e.value, lag((e.value->>'startedAt')::timestamptz) over (order by e.ord) as prev
     from jsonb_array_elements(public.admin_crawl_runs(30)) with ordinality e(value, ord)) x));

select public.admin_hide_deck('dddddddd-0000-4000-8000-0000000000e1');
select public.admin_hide_deck('dddddddd-0000-4000-8000-0000000000e1');
select public.admin_rename_deck('dddddddd-0000-4000-8000-0000000000e2', E'  Mod Better\n  ');
select chk('a rename that changes nothing returns the name',
  public.admin_rename_deck('dddddddd-0000-4000-8000-0000000000e3', 'Mod Fine') = 'Mod Fine');
-- refused() passes only on 42501; these two expect other codes.
do $$ begin
  perform public.admin_rename_deck('dddddddd-0000-4000-8000-0000000000e2', '   ');
  insert into t values ('an empty name is refused', false, 'no error');
exception when others then insert into t values ('an empty name is refused', sqlstate = '23514', sqlstate || ' ' || sqlerrm);
end $$;
do $$ begin
  perform public.admin_hide_deck('dddddddd-0000-4000-8000-0000000000ff');
  insert into t values ('an unknown deck is not found', false, 'no error');
exception when others then insert into t values ('an unknown deck is not found', sqlstate = 'P0002', sqlstate || ' ' || sqlerrm);
end $$;
reset role;

select chk('hiding makes the deck private', not (select is_public from public.decks where id = 'dddddddd-0000-4000-8000-0000000000e1'));
select chk('hiding twice records once',
  (select count(*) = 1 from public.audit_log where action = 'admin.deck_hide' and payload->>'deck_id' = 'dddddddd-0000-4000-8000-0000000000e1'
     and payload->>'user_id' = 'bbbbbbbb-0000-4000-8000-0000000000d1' and actor = 'aaaaaaaa-0000-4000-8000-0000000000d1'));
select chk('a rename is cleaned as the owner''s would be',
  (select name = 'Mod Better' from public.decks where id = 'dddddddd-0000-4000-8000-0000000000e2'));
select chk('a rename records the old name and the new',
  exists (select 1 from public.audit_log where action = 'admin.deck_rename' and payload->>'from' = 'Mod Fine' and payload->>'to' = 'Mod Better'));
select chk('a rename that changes nothing records nothing',
  not exists (select 1 from public.audit_log where action = 'admin.deck_rename' and payload->>'deck_id' = 'dddddddd-0000-4000-8000-0000000000e3'));
select chk('moderation leaves the owner''s updated_at alone',
  (select bool_and(d.updated_at = b.updated_at) from public.decks d join deck_before b using (id)));

-- === Trends: one row per UTC day, counts on the right day, the funnel's visitors counted once ===
insert into public.rec_events (voter_key, batch_id, kind, mode, card_ids, position, collection, created_at)
values
  ('v:trend-a', gen_random_uuid(), 'accepted', 'add', array[1], 0, 'none', now() - interval '2 days'),
  ('v:trend-a', gen_random_uuid(), 'accepted', 'add', array[1], 0, 'none', now() - interval '2 days'),
  ('v:trend-b', gen_random_uuid(), 'declined', 'cut', array[1], 0, 'none', now() - interval '2 days'),
  ('v:trend-c', gen_random_uuid(), 'accepted', 'swap', array[1], 0, 'none', now() - interval '200 days'),
  -- A build's acceptance as the app logged it before T135: Builds report lists shown and no decisions.
  ('v:trend-d', gen_random_uuid(), 'accepted', 'build', array[1], 0, 'none', now() - interval '2 days');
insert into public.rec_events (voter_key, batch_id, kind, mode, card_ids, collection, created_at)
values ('v:trend-d', gen_random_uuid(), 'shown', 'build', array[1, 2], 'none', now() - interval '2 days');
-- What the funnel should say, counted directly (the API role can't read rec_events).
create temp table trend_expect as
  select count(distinct voter_key)::int as takers from public.rec_events
  where mode = 'add' and kind = 'accepted' and created_at >= ((now() at time zone 'utc')::date - 6)::timestamp at time zone 'utc';
grant all on trend_expect to authenticated;

set local role authenticated;
set local request.jwt.claims = '{"sub":"bbbbbbbb-0000-4000-8000-0000000000d1"}';
select refused('non-admin cannot read the trends', 'select public.admin_daily_trends()');

set local request.jwt.claims = '{"sub":"aaaaaaaa-0000-4000-8000-0000000000d1"}';
select chk('one entry per day, today last',
  (select jsonb_array_length(r->'series') = 7 and r->'series'->-1->>'day' = ((now() at time zone 'utc')::date)::text
   from (select public.admin_daily_trends(7) r) s));
select chk('the window is clamped to 90 days',
  (select jsonb_array_length(public.admin_daily_trends(1000)->'series') = 90));
select chk('decisions land on their UTC day',
  (select (x->>'accepted')::int >= 2 and (x->>'declined')::int >= 1
   from jsonb_array_elements(public.admin_daily_trends(7)->'series') x
   where x->>'day' = (((now() - interval '2 days') at time zone 'utc')::date)::text));
select chk('a mode narrows the suggestion counts',
  (select coalesce(sum((x->>'declined')::int), 0) = 0 from jsonb_array_elements(public.admin_daily_trends(7, 'add')->'series') x));
select chk('Builds report lists shown and no decisions',
  (select sum((x->>'listsShown')::int) >= 1 and sum((x->>'accepted')::int + (x->>'declined')::int) = 0
   from jsonb_array_elements(public.admin_daily_trends(7, 'build')->'series') x)
  and (public.admin_daily_trends(7, 'build')->'funnel'->>'takers')::int = 0);
select chk('a visitor who took two suggestions counts once in the funnel',
  (select (public.admin_daily_trends(7, 'add')->'funnel'->>'takers')::int = takers and takers >= 1 from trend_expect));
reset role;

-- === Error triage: filters, sort, mutes and bulk resolve ===
delete from public.admin_alerts_sent where kind = 'error_ticket';
update public.app_config set value = value || '{"enabled": true}'::jsonb where key = 'admin_alerts';
insert into public.error_tickets (fingerprint, level, source, area, code, message, occurrences)
values
  (encode(sha256('triage-1'), 'hex'), 'error', 'server', 'triage.noisy', 'X1', 'noisy one', 50),
  (encode(sha256('triage-2'), 'hex'), 'error', 'server', 'triage.noisy', 'X2', 'noisy two', 2),
  (encode(sha256('triage-3'), 'hex'), 'warning', 'client', 'triage.quiet', null, 'quiet', 7);

set local role authenticated;
set local request.jwt.claims = '{"sub":"bbbbbbbb-0000-4000-8000-0000000000d1"}';
select refused('non-admin cannot mute', $q$select public.admin_mute_errors('triage.noisy')$q$);
select refused('non-admin cannot bulk resolve', $q$select public.admin_resolve_error_tickets(array[1::bigint])$q$);
select refused('non-admin cannot list mutes', 'select * from public.admin_list_error_mutes()');

set local request.jwt.claims = '{"sub":"aaaaaaaa-0000-4000-8000-0000000000d1"}';
select chk('the level filter keeps one level',
  (select bool_and(level = 'warning') and count(*) >= 1 from public.admin_list_error_tickets(p_level => 'warning', p_limit => 200)));
select chk('the source and area filters narrow together',
  (select count(*) = 2 from public.admin_list_error_tickets(p_source => 'server', p_area => 'triage.noisy', p_limit => 200)));
select chk('sorting by occurrences puts the most first',
  (select array_agg(code order by ord) = array['X1', 'X2']
   from public.admin_list_error_tickets(p_area => 'triage.noisy', p_sort => 'occurrences') with ordinality as x(id, level, source, area, code, message, page_path, occurrences, accounts, first_seen_at, last_seen_at, recurrence_of, resolved_at, muted, total_count, ord)));
select public.admin_mute_errors('triage.noisy', 'X1');
select chk('muting it again returns the same mute',
  public.admin_mute_errors('triage.noisy', ' X1 ') = (select id from public.admin_list_error_mutes() where area = 'triage.noisy' and code = 'X1'));
select chk('a muted ticket is hidden by default',
  (select array_agg(code) = array['X2'] from public.admin_list_error_tickets(p_area => 'triage.noisy')));
select chk('and listed when asked, marked muted',
  (select bool_and(muted) and count(*) = 1 from public.admin_list_error_tickets(p_area => 'triage.noisy', p_muted => 'only')));
-- Its own statement: a stable read in the same statement would see the snapshot from before the mute.
select public.admin_mute_errors('triage.noisy');
select chk('a whole area muted covers every code',
  (select count(*) = 0 from public.admin_list_error_tickets(p_area => 'triage.noisy'))
  and (select muted from public.admin_error_areas() where area = 'triage.noisy'));
select chk('the mute list counts what each covers',
  (select open_count = 2 from public.admin_list_error_mutes() where area = 'triage.noisy' and code is null));
select chk('the badge leaves muted tickets out',
  ((public.admin_open_counts())->>'errors')::int
  = (select count(*) from public.admin_list_error_tickets(p_limit => 200)));
reset role;

select chk('a muted error does not alert',
  not exists (select 1 from public.admin_alerts_collect() c join public.error_tickets t on t.id::text = c.ref
              where c.kind = 'error_ticket' and t.area = 'triage.noisy'));
select chk('muting is audited once',
  (select count(*) = 2 from public.audit_log where action = 'admin.error_mute' and payload->>'area' = 'triage.noisy'));

set local role authenticated;
set local request.jwt.claims = '{"sub":"aaaaaaaa-0000-4000-8000-0000000000d1"}';
select public.admin_unmute_errors(id) from public.admin_list_error_mutes() where area = 'triage.noisy' and code is null;
select chk('unmuting the area brings back what only it covered',
  (select array_agg(code) = array['X2'] from public.admin_list_error_tickets(p_area => 'triage.noisy')));
select chk('a bulk resolve resolves the open ones and counts them',
  public.admin_resolve_error_tickets(array(select id from public.admin_list_error_tickets(p_area => 'triage.quiet', p_muted => 'all'))
    || array(select id from public.admin_list_error_tickets(p_area => 'triage.noisy', p_muted => 'all'))) = 3);
select chk('a second bulk resolve finds nothing open',
  public.admin_resolve_error_tickets(array(select id from public.admin_list_error_tickets(p_open_only => false, p_area => 'triage.quiet'))) = 0);
reset role;
select chk('each bulk resolve is audited per ticket',
  (select count(*) = 3 from public.audit_log
     where action = 'admin.error_ticket_resolve' and payload->>'bulk' = 'true' and actor = 'aaaaaaaa-0000-4000-8000-0000000000d1'));

-- === Service health: latency histogram, percentiles, index status ===
delete from public.rec_latency_hourly;
-- 10 add requests: 8 under 100 ms, one at 400 ms, one failure past 10 s.
select public.record_rec_latency('add', 50) from generate_series(1, 8);
select public.record_rec_latency('add', 400);
select public.record_rec_latency('add', 20000, false);
select public.record_rec_latency('Bad/route', 50);
select chk('a time lands in the first bucket that holds it',
  (select requests = 1 from public.rec_latency_hourly where route = 'add' and le_ms = 500));
select chk('repeat times count in one row',
  (select requests = 8 from public.rec_latency_hourly where route = 'add' and le_ms = 100));
select chk('a malformed route is dropped',
  (select count(*) = 0 from public.rec_latency_hourly where route <> 'add'));
insert into public.rec_latency_hourly (hour, route, le_ms, requests) values (date_trunc('hour', now()) - interval '40 days', 'cut', 100, 5);
delete from public.rec_latency_hourly where route = 'add' and le_ms = 750;
select public.record_rec_latency('add', 700);
select chk('a new row prunes what has aged past 35 days',
  (select count(*) = 0 from public.rec_latency_hourly where route = 'cut'));

set local role authenticated;
set local request.jwt.claims = '{"sub":"bbbbbbbb-0000-4000-8000-0000000000d1"}';
select refused('non-admin cannot read service health', 'select public.admin_service_health()');
select refused('a player cannot record latency', $q$select public.record_rec_latency('add', 50)$q$);

set local request.jwt.claims = '{"sub":"aaaaaaaa-0000-4000-8000-0000000000d1"}';
select chk('requests and failures are summed per route',
  (select (r->>'requests')::int = 11 and (r->>'failures')::int = 1
     from jsonb_array_elements(public.admin_service_health()->'latency') r where r->>'route' = 'add'));
select chk('the median is the bucket half the requests fall under',
  (select (r->>'p50Ms')::int = 100 from jsonb_array_elements(public.admin_service_health()->'latency') r where r->>'route' = 'add'));
select chk('the 95th percentile reaches the slowest bucket',
  (select (r->>'p95Ms')::int = 2147483647 from jsonb_array_elements(public.admin_service_health()->'latency') r where r->>'route' = 'add'));
select chk('the catalog, queue and buckets are there',
  (select h ? 'catalog' and (h->'catalog'->>'cards') is not null and (h->'queue'->>'pending') is not null
          and jsonb_array_length(h->'latencyBucketsMs') = array_length(public.rec_latency_buckets(), 1)
     from public.admin_service_health() h));
select chk('the window is clamped to 30 days', (select (public.admin_service_health(100000)->>'hours')::int = 720));
reset role;

-- === Settings: read, save, stale saves refused, audited ===
set local role authenticated;
set local request.jwt.claims = '{"sub":"bbbbbbbb-0000-4000-8000-0000000000d1"}';
select refused('non-admin cannot read settings', 'select public.admin_get_settings()');
select refused('non-admin cannot change a setting',
  $q$select public.admin_set_config('serving_limits', '{"deckCards": 250, "poolCards": 400}', '{"deckCards": 250, "poolCards": 400}')$q$);

set local request.jwt.claims = '{"sub":"aaaaaaaa-0000-4000-8000-0000000000d1"}';
select chk('the screen gets each editable setting',
  (select count(*) = 5 from jsonb_array_elements(public.admin_get_settings()) s
    where s->>'key' in ('worker', 'scoring.weights', 'rate_limits', 'serving_limits', 'admin_alerts')));
select chk('scoring is read as its weights alone',
  (select s->'value' ? 'add' and not s->'value' ? 'cuts' from jsonb_array_elements(public.admin_get_settings()) s
    where s->>'key' = 'scoring.weights'));
create temp table settings_before on commit drop as
  select s->>'key' as key, s->'value' as value from jsonb_array_elements(public.admin_get_settings()) s;
grant all on settings_before to authenticated;
select public.admin_set_config('rate_limits',
  jsonb_set((select value from settings_before where key = 'rate_limits'), '{recs,limit}', '7'),
  (select value from settings_before where key = 'rate_limits'));
select public.admin_set_config('scoring.weights',
  jsonb_set((select value from settings_before where key = 'scoring.weights'), '{add,deck}', '0.15'),
  (select value from settings_before where key = 'scoring.weights'));
do $$
begin
  perform public.admin_set_config('rate_limits',
    (select value from settings_before where key = 'rate_limits'),
    (select value from settings_before where key = 'rate_limits'));
  insert into t values ('a save over a newer value is refused', false, 'no error raised');
exception when others then
  insert into t values ('a save over a newer value is refused', sqlstate = '23514', sqlstate || ' ' || sqlerrm);
end $$;
do $$
begin
  perform public.admin_set_config('corpus', '{}', '{}');
  insert into t values ('a setting outside the list is refused', false, 'no error raised');
exception when others then
  insert into t values ('a setting outside the list is refused', sqlstate = '23514', sqlstate || ' ' || sqlerrm);
end $$;
reset role;
select chk('the value is saved',
  (select (value->'recs'->>'limit')::int = 7 from public.app_config where key = 'rate_limits'));
select chk('a part is saved in place, the rest of its row kept',
  (select (value->'weights'->'add'->>'deck')::numeric = 0.15 and value ? 'cuts' from public.app_config where key = 'scoring'));
select chk('each save is audited with the value before and after',
  (select count(*) = 2 from public.audit_log where action = 'admin.settings' and actor = 'aaaaaaaa-0000-4000-8000-0000000000d1'
     and payload ? 'from' and payload ? 'to'));
set local role authenticated;
set local request.jwt.claims = '{"sub":"aaaaaaaa-0000-4000-8000-0000000000d1"}';
select public.admin_set_config('admin_alerts', (select value from settings_before where key = 'admin_alerts'),
  (select value from settings_before where key = 'admin_alerts'));
reset role;
select chk('a save that changes nothing records nothing',
  (select count(*) = 0 from public.audit_log where action = 'admin.settings' and payload->>'key' = 'admin_alerts'
     and actor = 'aaaaaaaa-0000-4000-8000-0000000000d1'));

-- === Users: banned only; a report's nearby error tickets ===
update auth.users set banned_until = now() + interval '1 day' where id = 'bbbbbbbb-0000-4000-8000-0000000000d1';
insert into public.feedback_reports (id, user_id, message, page_path, created_at)
overriding system value
values (990001, 'bbbbbbbb-0000-4000-8000-0000000000d1', 'the page broke', '/decks/near', now() - interval '1 hour');
insert into public.error_tickets (id, fingerprint, level, source, area, code, message, page_path, occurrences, first_seen_at, last_seen_at)
overriding system value
values
  (990101, repeat('a', 64), 'error', 'server', 'report.near', 'X', 'near on the page', '/decks/near', 1, now() - interval '70 minutes', now() - interval '70 minutes'),
  (990102, repeat('b', 64), 'error', 'client', 'report.account', 'Y', 'same account elsewhere', '/other', 1, now() - interval '62 minutes', now() - interval '62 minutes'),
  (990103, repeat('c', 64), 'error', 'server', 'report.far', 'Z', 'too long before', '/decks/near', 1, now() - interval '3 hours', now() - interval '3 hours'),
  (990104, repeat('d', 64), 'error', 'server', 'report.other', 'W', 'someone else elsewhere', '/elsewhere', 1, now() - interval '61 minutes', now() - interval '61 minutes');
insert into public.error_events (ticket_id, occurred_at, user_id, page_path, message)
values
  (990101, now() - interval '70 minutes', null, '/decks/near', 'near on the page'),
  (990102, now() - interval '62 minutes', 'bbbbbbbb-0000-4000-8000-0000000000d1', '/other', 'same account elsewhere'),
  (990103, now() - interval '3 hours', null, '/decks/near', 'too long before'),
  (990104, now() - interval '61 minutes', null, '/elsewhere', 'someone else elsewhere');

set local role authenticated;
set local request.jwt.claims = '{"sub":"bbbbbbbb-0000-4000-8000-0000000000d1"}';
select refused('non-admin cannot read a report''s errors', 'select public.admin_report_error_tickets(990001)');

set local request.jwt.claims = '{"sub":"aaaaaaaa-0000-4000-8000-0000000000d1"}';
select chk('banned only lists the banned account',
  (select bool_and(banned_until > now()) and bool_or(id = 'bbbbbbbb-0000-4000-8000-0000000000d1')
     from public.admin_list_users(p_banned_only => true)));
select chk('without it the admin is listed too',
  (select count(*) = 1 from public.admin_list_users(p_search => 'dash-admin@test.invalid')));
select chk('a report finds the tickets on its page and from its sender, in its window',
  (select array_agg((x->>'ticketId')::bigint order by (x->>'ticketId')::bigint) = array[990101, 990102]::bigint[]
     from jsonb_array_elements(public.admin_report_error_tickets(990001)) x));
select chk('each says why it matched',
  (select bool_and(case (x->>'ticketId')::bigint when 990101 then (x->>'samePage')::boolean and not (x->>'sameAccount')::boolean
                                                   else (x->>'sameAccount')::boolean and not (x->>'samePage')::boolean end)
     from jsonb_array_elements(public.admin_report_error_tickets(990001)) x));
reset role;

select name, case when ok then 'PASS' else 'FAIL' end as result, detail from t order by ctid;
select count(*) filter (where not ok) as failures, count(*) as total from t;

rollback;
