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
-- The failed run starts now, so it is newer than any a sync wrote here in the last hour.
insert into public.sync_runs (job, status, worker_id, started_at, heartbeat_at, finished_at)
values
  ('oracle_tags', 'succeeded', 'test', now() - interval '2 days', now() - interval '2 days', now() - interval '2 days'),
  ('oracle_tags', 'failed', 'test', now(), now(), now()),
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
-- The limits' ids are docs/data/budgets.json's, which apps/web/admin.test.mjs reads them by.
delete from public.sync_runs where job in ('precompute_scores', 'precompute_commanders');
insert into public.sync_runs (job, status, worker_id, started_at, finished_at, metrics) values
  ('precompute_scores', 'succeeded', 'test', now() - interval '41 hours', now() - interval '40 hours', '{"full": 1}'),
  ('precompute_scores', 'succeeded', 'test', now() - interval '3 hours', now() - interval '2 hours', '{"full": 0}'),
  ('precompute_commanders', 'succeeded', 'test', now() - interval '80 seconds', now(), '{"commanders": 60}');
delete from corpus.dirty_commanders;
insert into corpus.dirty_commanders (commander_1, commander_2, queued_at) values (1, 0, now() - interval '5 hours'), (2, 0, now());
create temp table limits as select key, value from jsonb_each(public.admin_alerts_digest() -> 'limits');
select chk('the digest measures every limit one look can tell', (select array_agg(key order by key) from limits) = array[
  'catalog-age-h', 'db-size-gb', 'dirty-queue-age-h', 'edhrec-age-h', 'full-scores-age-h', 'prices-age-h',
  'removals-age-h', 'scores-age-h', 'stats-batch-seconds']);
select chk('a partial pass is no full rescore', (select value from limits where key = 'full-scores-age-h') = '40.0'
  and (select value from limits where key = 'scores-age-h') = '2.0');
select chk('the queue is as old as its first commander', (select value from limits where key = 'dirty-queue-age-h') = '5.0');
select chk('stats are timed for 50 commanders', (select value from limits where key = 'stats-batch-seconds') = '40');
delete from public.sync_runs where job = 'precompute_commanders';
select chk('no stats pass is no time, not a quick one', public.admin_alerts_digest() -> 'limits' -> 'stats-batch-seconds' = 'null');
update public.app_config set value = value || '{"enabled": false}'::jsonb where key = 'admin_alerts';
insert into public.feedback_reports (user_id, message, page_path) values ('bbbbbbbb-0000-4000-8000-0000000000d1', 'again', '/decks');
select chk('switched off, nothing is collected', (select count(*) = 0 from public.admin_alerts_collect()));

-- === Late alerts: a daily crawl that didn't start, a daily card sync that didn't run ===
-- As crawlLateSince and dailySyncLate decide it (packages/core/src/worker/worker.test.ts has the same cases). Earlier runs
-- move back a year, so the newest are this test's, and what the collections above sent for them is forgotten.
update public.app_config set value = value || '{"enabled": true}'::jsonb where key = 'admin_alerts';
delete from public.admin_alerts_sent where kind in ('crawl_late', 'sync_late');
update crawl.runs set started_at = started_at - interval '1 year' where source = 'archidekt';
-- A database that never crawled has no earlier run to be late after.
insert into crawl.runs (source, state, started_at) values ('archidekt', 'succeeded', now() - interval '1 year');
update public.sync_runs set started_at = started_at - interval '1 year'
 where job in ('scryfall_catalog', 'scryfall_printings', 'oracle_tags', 'spellbook_combos');

-- The crawl's newest run starts at p_last and its hour is p_hour; returns the refs that alert, then forgets them and the run.
create function crawl_alerts(p_hour int, p_last timestamptz, p_error text default null) returns text[] language plpgsql as $$
declare v_id bigint; v_refs text[];
begin
  update public.app_config set value = value || jsonb_build_object('crawlHourUtc', p_hour) where key = 'worker';
  insert into crawl.runs (source, state, started_at, error)
  values ('archidekt', case when p_error is null then 'succeeded' else 'failed' end, p_last, p_error) returning id into v_id;
  select coalesce(array_agg(a.ref), '{}') into v_refs from public.admin_alerts_collect() a where a.kind = 'crawl_late';
  delete from public.admin_alerts_sent where kind = 'crawl_late';
  delete from crawl.runs where id = v_id;
  return v_refs;
end $$;
-- The four jobs last started this long ago (null: never); returns the sync's alerts and forgets the runs, and the alerts
-- unless p_keep.
create function sync_alerts(p_catalog interval, p_printings interval, p_tags interval, p_spellbook interval, p_keep boolean default false)
returns table (ref text, title text, detail jsonb, happened_at timestamptz) language plpgsql as $$
#variable_conflict use_column
begin
  insert into public.sync_runs (job, status, worker_id, started_at, finished_at)
  select j.job::public.sync_job, 'succeeded', 'test-daily', now() - j.gone, now()
  from (values ('scryfall_catalog', p_catalog), ('scryfall_printings', p_printings), ('oracle_tags', p_tags),
               ('spellbook_combos', p_spellbook)) j (job, gone)
  where j.gone is not null;
  return query select a.ref, a.title, a.detail, a.happened_at from public.admin_alerts_collect() a where a.kind = 'sync_late';
  delete from public.admin_alerts_sent where kind = 'sync_late' and not p_keep;
  delete from public.sync_runs where worker_id = 'test-daily';
end $$;

-- The hours are picked so the checks hold at any time of day: a crawl hour of 23 is never an hour past today, and 0 is
-- from 01:00 on. `slot` is the newest day whose 00:00 crawl is over an hour past.
select case when extract(hour from now() at time zone 'utc') >= 1 then today else today - 1 end as slot, today
  from (select (now() at time zone 'utc')::date as today) d \gset
update public.app_config set value = value || '{"crawlSources": ["archidekt"]}'::jsonb where key = 'worker';
update crawl.state set disabled = false, running_run_id = null, claimed_at = null where source = 'archidekt';

select chk('a crawl with no run since its slot''s day began is late, keyed by the day',
  crawl_alerts(0, :'slot'::date::timestamp at time zone 'utc' - interval '1 minute') = array['archidekt:' || :'slot']);
select chk('a run that day is the day''s, before the hour by hand or failed',
  crawl_alerts(23, now()) = '{}' and crawl_alerts(0, now(), 'cancelled') = '{}');
select chk('before today''s hour, a yesterday that had its run says nothing, whatever came of it',
  crawl_alerts(23, (:'today'::date - 1)::timestamp at time zone 'utc' + interval '1 hour', 'cancelled') = '{}');
select chk('before today''s hour, a missed yesterday is still late, as yesterday''s',
  crawl_alerts(23, (:'today'::date - 1)::timestamp at time zone 'utc' - interval '1 hour')
    = array['archidekt:' || to_char(:'today'::date - 1, 'YYYY-MM-DD')]);
select chk('a run refused as already running is no run',
  crawl_alerts(0, now(), 'already running') = array['archidekt:' || :'slot']);
update crawl.state set running_run_id = 1, claimed_at = now() - interval '9 minutes' where source = 'archidekt';
select chk('a crawl under way is not late', crawl_alerts(0, now() - interval '3 days') = '{}');
update crawl.state set claimed_at = now() - interval '11 minutes' where source = 'archidekt';
select chk('a dead crawler''s claim hides nothing', crawl_alerts(0, now() - interval '3 days') = array['archidekt:' || :'slot']);
update crawl.state set running_run_id = null, claimed_at = null where source = 'archidekt';
-- Switched back on after three days off: only a slot since then can be missed. Without the switch-on both are late (above).
delete from public.audit_log where action = 'admin.source_enable';
insert into public.audit_log (action, payload, created_at)
values ('admin.source_enable', '{"source": "topdeck"}', now()),
       ('admin.source_enable', '{"source": "archidekt"}', :'slot'::date::timestamp at time zone 'utc' + interval '1 minute');
select chk('a crawl switched on after its slot didn''t miss it', crawl_alerts(0, now() - interval '3 days') = '{}');
update public.audit_log set created_at = :'slot'::date::timestamp at time zone 'utc' - interval '1 minute'
 where action = 'admin.source_enable' and payload->>'source' = 'archidekt';
select chk('one switched on before its slot did, and another source''s switch-on says nothing about it',
  crawl_alerts(0, now() - interval '3 days') = array['archidekt:' || :'slot']);
delete from public.audit_log where action = 'admin.source_enable';
update public.app_config set value = value || '{"crawlSources": []}'::jsonb where key = 'worker';
select chk('a source left out of the schedule is not late', crawl_alerts(0, now() - interval '3 days') = '{}');
update public.app_config set value = value - 'crawlSources' where key = 'worker';
select chk('with no sources set, the default one is watched', cardinality(crawl_alerts(0, now() - interval '3 days')) = 1);
update crawl.state set disabled = true where source = 'archidekt';
select chk('a switched-off source is not late', crawl_alerts(0, now() - interval '3 days') = '{}');
update crawl.state set disabled = false where source = 'archidekt';
-- Runs of a year ago are still runs, so "never" takes a source without any.
update crawl.runs set source = 'moxfield' where source = 'archidekt';
select chk('a source that never crawled is not late',
  not exists (select 1 from public.admin_alerts_collect() a where a.kind = 'crawl_late'));

select chk('the card sync says nothing in an ordinary 33 hours, nor just short of 42',
  not exists (select 1 from sync_alerts('33 hours 3 minutes', '33 hours 2 minutes', '33 hours 1 minute', '33 hours'))
  and not exists (select 1 from sync_alerts('42 hours 3 minutes', '42 hours 2 minutes', '42 hours 1 minute', '41 hours 59 minutes')));
create temp table sync_missed as select * from sync_alerts('42 hours 3 minutes', '42 hours 2 minutes', '42 hours 1 minute', '42 hours');
select chk('42 hours after its last job the sync is one alert, keyed by the day after that start',
  (select count(*) = 1 and bool_and(ref = 'all:' || to_char((now() - interval '42 hours') at time zone 'utc' + interval '1 day', 'YYYY-MM-DD')
     and title = 'Daily card sync hasn''t run for 42 hours' and happened_at = now() - interval '42 hours' and detail->>'message' is null)
   from sync_missed), (select string_agg(ref || ' ' || title, '; ') from sync_missed));
select chk('its key holds for 24 hours, then moves to the next day',
  (select ref from sync_alerts('66 hours', '66 hours', '66 hours', '65 hours 59 minutes'))
    = 'all:' || to_char((now() - interval '65 hours 59 minutes') at time zone 'utc' + interval '1 day', 'YYYY-MM-DD')
  and (select ref from sync_alerts('66 hours', '66 hours', '66 hours', '66 hours'))
    = 'all:' || to_char((now() - interval '66 hours') at time zone 'utc' + interval '2 days', 'YYYY-MM-DD'));
select chk('jobs its last run left out are named',
  (select title = 'Part of the daily card sync hasn''t run for 44 hours' and detail->>'message' = 'scryfall_printings, oracle_tags'
          and ref = 'part:' || to_char((now() - interval '44 hours') at time zone 'utc' + interval '1 day', 'YYYY-MM-DD')
   from sync_alerts('20 hours', '44 hours 1 minute', '44 hours', '20 hours')));
-- Two jobs left out for 66 hours, then the other two stop as well: both are late for the same day.
create temp table sync_part as select * from sync_alerts('41 hours 59 minutes', '66 hours', '66 hours', '41 hours 59 minutes', true);
create temp table sync_whole as select * from sync_alerts('42 hours', '66 hours', '66 hours', '42 hours', true);
select chk('the whole sync stopping still emails on a day a part of it already has, once',
  (select p.ref like 'part:%' and w.ref like 'all:%' and split_part(p.ref, ':', 2) = split_part(w.ref, ':', 2)
          and w.title = 'Daily card sync hasn''t run for 42 hours'
   from sync_part p cross join sync_whole w)
  and not exists (select 1 from sync_alerts('42 hours', '66 hours', '66 hours', '42 hours')));
select chk('a run under way is given its two hours to reach them',
  not exists (select 1 from sync_alerts('1 hour 59 minutes', '48 hours', '48 hours', '48 hours'))
  and exists (select 1 from sync_alerts('2 hours', '48 hours', '48 hours', '48 hours')));

delete from public.sync_runs where job = 'spellbook_combos';
select chk('a job that never ran is left out, and the sync is whole without it',
  not exists (select 1 from sync_alerts('1 day', '1 day', '1 day', null))
  and (select title like 'Daily card sync hasn''t%' from sync_alerts('43 hours', '43 hours', '43 hours', null)));
-- Kept this time: the same day's second pass.
insert into public.sync_runs (job, status, worker_id, started_at, finished_at)
select j::public.sync_job, 'succeeded', 'test', now() - interval '43 hours', now()
from unnest(array['scryfall_catalog', 'scryfall_printings', 'oracle_tags']) j;
update crawl.runs set source = 'archidekt' where source = 'moxfield';
update public.app_config set value = value || '{"crawlHourUtc": 0}'::jsonb where key = 'worker';
create temp table late_first as select * from public.admin_alerts_collect();
select chk('each is emailed once for its missed day',
  (select array_agg(kind order by kind) = array['crawl_late', 'sync_late'] from late_first where kind like '%\_late')
  and not exists (select 1 from public.admin_alerts_collect()));
select public.admin_alerts_release(array(select kind from late_first where kind like '%\_late'), array(select ref from late_first where kind like '%\_late'));
select chk('and handed back when its email reached nobody',
  (select count(*) = 2 from public.admin_alerts_collect() where kind like '%\_late'));
delete from public.sync_runs where job in ('scryfall_catalog', 'scryfall_printings', 'oracle_tags');
select chk('a database no sync ever reached says nothing',
  not exists (select 1 from public.admin_alerts_collect() where kind = 'sync_late'));
update public.app_config set value = value || '{"enabled": false}'::jsonb where key = 'admin_alerts';

set local role authenticated;
set local request.jwt.claims = '{"sub":"aaaaaaaa-0000-4000-8000-0000000000d1"}';
select refused('even an admin cannot collect alerts through the API', 'select * from public.admin_alerts_collect()');
select refused('nor read the recipients', 'select * from public.admin_alerts_recipients()');
reset role;

-- === Switching a source that refused us back on ===
-- Every source starts off, each with its own reason, and the rows hold other keys that must stay.
update crawl.state set disabled = true, disabled_reason = 'archidekt 403', disabled_at = now() - interval '9 days',
       running_run_id = 77, claimed_at = now() - interval '9 days', last_deck_id = 'kept', probe_ok_at = now() - interval '30 days'
 where source = 'archidekt';
update crawl.state set disabled = true where source = 'moxfield';
insert into public.app_config (key, value) values
  ('edhrec', '{"requestIntervalMs": 1500, "disabledReason": "edhrec 403"}'),
  ('topdeck', '{"format": "EDH", "disabledReason": "topdeck 401"}'),
  ('store_prices', '{"manapool": {"disabledReason": "manapool 403", "note": 1}, "cardkingdom": {"disabledReason": "cardkingdom 401"}, "other": true}')
on conflict (key) do update set value = excluded.value;
-- Everything the function may touch, to compare after each press.
create function source_rows() returns jsonb language sql as $$
  select (select jsonb_object_agg('config:' || c.key, c.value || jsonb_build_object('_updated', c.updated_at)) from public.app_config c)
      || (select jsonb_object_agg('crawl:' || s.source, to_jsonb(s)) from crawl.state s)
      || jsonb_build_object('audit', (select count(*) from public.audit_log), 'asks', (select count(*) from public.worker_requests))
$$;
-- Presses Switch on as the admin; returns the answer, the keys that differ after it, and the newest audit row's payload.
create function press(p_source text) returns table (answer boolean, changed text[], audited jsonb) language plpgsql as $$
declare v_before jsonb := source_rows(); v_after jsonb; v_audit bigint := (select max(id) from public.audit_log);
begin
  set local role authenticated;
  answer := public.admin_enable_source(p_source);
  reset role;
  v_after := source_rows();
  changed := array(select k from jsonb_object_keys(v_after) k where v_after->k is distinct from v_before->k order by k);
  audited := (select jsonb_agg(a.payload || jsonb_build_object('action', a.action, 'actor', a.actor)) from public.audit_log a where a.id > coalesce(v_audit, 0));
  return next;
end $$;
create function audit_of(p_source text, p_reason text) returns jsonb language sql as $$
  select jsonb_build_array(jsonb_build_object('source', p_source, 'reason', p_reason, 'action', 'admin.source_enable',
                                              'actor', 'aaaaaaaa-0000-4000-8000-0000000000d1'));
$$;
-- app_config.updated_at is now() in a transaction: move it back so a write shows.
update public.app_config set updated_at = now() - interval '1 day';

set local role anon;
set local request.jwt.claims = '{}';
select refused('signed out, no source can be switched on', $q$select public.admin_enable_source('edhrec')$q$);
set local role authenticated;
set local request.jwt.claims = '{"sub":"bbbbbbbb-0000-4000-8000-0000000000d1"}';
select refused('non-admin cannot switch a source on', $q$select public.admin_enable_source('edhrec')$q$);
set local request.jwt.claims = '{"sub":"aaaaaaaa-0000-4000-8000-0000000000d1"}';
reset role;

create temp table refusals as select source_rows() as before;
do $$
declare v_name text;
begin
  foreach v_name in array array['moxfield', 'spellbook', 'store_prices', 'worker', 'Archidekt', '', null] loop
    begin
      set local role authenticated;
      perform public.admin_enable_source(v_name);
      reset role;
      insert into t values ('switching on ' || coalesce(quote_literal(v_name), 'null') || ' is refused', false, 'no error raised');
    exception when others then
      insert into t values ('switching on ' || coalesce(quote_literal(v_name), 'null') || ' is refused', sqlstate = '23514', sqlstate || ' ' || sqlerrm);
    end;
  end loop;
end $$;
select chk('a refused name changes nothing, Moxfield''s row included', (select before = source_rows() from refusals));

create temp table pressed as
  select 1 as nth, 'archidekt' as source, p.* from press('archidekt') p;
insert into pressed select 1, 'edhrec', p.* from press('edhrec') p;
insert into pressed select 1, 'topdeck', p.* from press('topdeck') p;
insert into pressed select 1, 'manapool', p.* from press('manapool') p;
select chk('switching Mana Pool on leaves Card Kingdom off and every other key as it was',
  (select value = '{"manapool": {"note": 1}, "cardkingdom": {"disabledReason": "cardkingdom 401"}, "other": true}'
     from public.app_config where key = 'store_prices'));
insert into pressed select 1, 'cardkingdom', p.* from press('cardkingdom') p;
insert into pressed select 2, s, p.* from unnest(array['archidekt', 'edhrec', 'topdeck', 'manapool', 'cardkingdom']) s, press(s) p;
select chk('each press changes its own row and writes one audit row with the reason, and asks the worker for nothing',
  (select bool_and(answer and changed = array['audit', case when source = 'archidekt' then 'crawl:archidekt'
                                                            when source in ('manapool', 'cardkingdom') then 'config:store_prices'
                                                            else 'config:' || source end]
                   and audited = audit_of(source, source || case when source in ('topdeck', 'cardkingdom') then ' 401' else ' 403' end))
     from pressed where nth = 1),
  (select string_agg(source || ' ' || answer || ' ' || changed::text || ' ' || coalesce(audited::text, 'none'), '; ') from pressed where nth = 1));
select chk('a second press, on a source that is on, changes nothing and writes no audit row',
  (select count(*) = 5 and bool_and(not answer and changed = '{}' and audited is null) from pressed where nth = 2));
select chk('the crawl''s claim, place, probe and count stay; its reason and date go',
  (select not disabled and disabled_reason is null and disabled_at is null and running_run_id = 77
          and claimed_at = now() - interval '9 days' and last_deck_id = 'kept' and probe_ok_at = now() - interval '30 days'
     from crawl.state where source = 'archidekt'));
select chk('the rest of each settings row stays',
  (select value = '{"requestIntervalMs": 1500}' from public.app_config where key = 'edhrec')
  and (select value = '{"format": "EDH"}' from public.app_config where key = 'topdeck')
  and (select value = '{"manapool": {"note": 1}, "cardkingdom": {}, "other": true}' from public.app_config where key = 'store_prices'));
select chk('Moxfield is still off', (select disabled from crawl.state where source = 'moxfield'));
update public.app_config set value = value || '{"disabledReason": ""}' where key = 'edhrec';
delete from public.app_config where key = 'store_prices';
select chk('an empty reason, or no settings row, is a source that is on',
  (select not answer and audited is null from press('edhrec')) and (select not answer and audited is null from press('manapool')));
update crawl.state set disabled = true, disabled_reason = null where source = 'archidekt';
select chk('a crawl switched off with no reason recorded still switches on',
  (select answer and audited = audit_of('archidekt', null) from press('archidekt')));
update crawl.state set running_run_id = null, claimed_at = null where source = 'archidekt';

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

create temp table trend_errors as
  select (public.admin_daily_trends(7)->'series'->-1->>'newErrors')::int as before;
insert into public.error_tickets (fingerprint, level, source, area, message, origin)
values (encode(sha256('trend-1'), 'hex'), 'error', 'server', 'trend.players', 'theirs', 'visitor'),
       (encode(sha256('trend-2'), 'hex'), 'error', 'server', 'trend.ours', 'ours', 'own');
select chk('new errors counts players'' tickets, not our own',
  (select (public.admin_daily_trends(7)->'series'->-1->>'newErrors')::int = before + 1 from trend_errors));
delete from public.rec_events;
insert into public.rec_events (voter_key, batch_id, kind, mode, card_ids, position, collection, created_at)
values ('v:since', gen_random_uuid(), 'accepted', 'swap', array[1], 0, 'none', '2026-12-21 23:59:59+00'),
       ('v:since', gen_random_uuid(), 'accepted', 'add', array[1], 0, 'none', '2026-12-22 00:00:00+00');
select chk('recsSince is the UTC day of the first event, whatever the list or window',
  public.admin_daily_trends(7)->>'recsSince' = '2026-12-21' and public.admin_daily_trends(1, 'add')->>'recsSince' = '2026-12-21');
delete from public.rec_events;
select chk('and null before any event', public.admin_daily_trends(7)->'recsSince' = 'null');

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
   from public.admin_list_error_tickets(p_area => 'triage.noisy', p_sort => 'occurrences') with ordinality as x(id, level, source, area, code, message, page_path, occurrences, last_hour, accounts, first_seen_at, last_seen_at, recurrence_of, resolved_at, muted, origin, total_count, ord)));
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
insert into public.error_tickets (fingerprint, level, source, area, message, origin)
values
  (encode(sha256('dash-fallback-1'), 'hex'), 'warning', 'server', 'searchIndex.dash-visitor', 'fell back', 'visitor'),
  (encode(sha256('dash-fallback-2'), 'hex'), 'warning', 'server', 'searchIndex.dash-own', 'fell back', 'own');
-- 10 add requests: 8 under 100 ms, one at 400 ms, one failure past 10 s.
select public.record_rec_latency('add', 50) from generate_series(1, 8);
select public.record_rec_latency('add', 400);
select public.record_rec_latency('add', 20000, false);
select public.record_rec_latency('Bad/route', 50);
-- Seven build tries: four failed and were tried again, one failed for good, and two were answered (one of them wrongly marked).
select public.record_rec_latency('build', 50, false) from generate_series(1, 3);
select public.record_rec_latency('build', 50, false, true);
select public.record_rec_latency('build', 50, true, false);
select public.record_rec_latency('build', 50, true, true);
select public.record_rec_latency('build', 50, false, null);
-- Recorded before gave_up existed.
insert into public.rec_latency_hourly (hour, route, le_ms, requests, failures) values (date_trunc('hour', now()), 'swap', 100, 9, 4);
select chk('one record_rec_latency is left, for the service role alone',
  (select count(*) = 1 from pg_proc where pronamespace = 'public'::regnamespace and proname = 'record_rec_latency')
  and has_function_privilege('service_role', 'public.record_rec_latency(text, integer, boolean, boolean)', 'execute')
  and not has_function_privilege('anon', 'public.record_rec_latency(text, integer, boolean, boolean)', 'execute'));
select chk('a time lands in the first bucket that holds it',
  (select requests = 1 from public.rec_latency_hourly where route = 'add' and le_ms = 500));
select chk('repeat times count in one row',
  (select requests = 8 from public.rec_latency_hourly where route = 'add' and le_ms = 100));
select chk('a malformed route is dropped',
  (select count(*) = 0 from public.rec_latency_hourly where route not in ('add', 'build', 'swap')));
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
select chk('only a last try that failed counts as given up',
  (select (r->>'requests')::int = 7 and (r->>'failures')::int = 5 and (r->>'gaveUp')::int = 1
     from jsonb_array_elements(public.admin_service_health()->'latency') r where r->>'route' = 'build'));
select chk('a failure that names no last try is not one',
  (select (r->>'gaveUp')::int = 0 from jsonb_array_elements(public.admin_service_health()->'latency') r where r->>'route' = 'add'));
select chk('failures recorded before the count read as retried',
  (select (r->>'failures')::int = 4 and (r->>'gaveUp')::int = 0
     from jsonb_array_elements(public.admin_service_health()->'latency') r where r->>'route' = 'swap'));
select chk('the fallbacks are players'' tickets only',
  (select count(*) filter (where f->>'area' = 'searchIndex.dash-visitor') = 1 and count(*) filter (where f->>'area' = 'searchIndex.dash-own') = 0
     from jsonb_array_elements(public.admin_service_health()->'fallbacks') f));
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
select chk('the surge threshold is there to edit',
  (select s->'value'->>'surgePerHour' = '10' from jsonb_array_elements(public.admin_get_settings()) s where s->>'key' = 'admin_alerts'));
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
