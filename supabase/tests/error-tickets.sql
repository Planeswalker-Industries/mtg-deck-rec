-- Error tickets: only the service role can log a failure, repeats join their open ticket, a failure back after its
-- ticket was resolved opens a new one, events are capped, too many open kinds fold into one overflow ticket, only a
-- platform admin can list, read, count or resolve them, and resolved tickets are deleted resolvedKeepDays after
-- resolving, when a new ticket opens. Our own scripts' and previews' failures open tickets apart, which never alert or
-- count and never take in a player's. An open error of players' that surges alerts again, at most once in 24 hours. Runs in a transaction and rolls back, so it leaves nothing behind.
\set ON_ERROR_STOP on
begin;

create temp table t (name text, ok boolean, detail text);
grant all on t to authenticated, anon, service_role;
create or replace function chk(p_name text, p_ok boolean, p_detail text default '') returns void
language sql as $$ insert into t values (p_name, coalesce(p_ok, false), p_detail); $$;

-- Fingerprints are sha256 hex in the app; any 64 hex characters do here.
create or replace function fp(p_seed text) returns text
language sql immutable as $$ select encode(sha256(convert_to(p_seed, 'UTF8')), 'hex'); $$;
grant execute on function fp(text) to service_role, authenticated, anon;

insert into auth.users (id, instance_id, aud, role, email, encrypted_password, created_at, updated_at)
values
  ('eeeeeeee-0000-4000-8000-000000000011', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'error-admin@test.invalid', '', now(), now()),
  ('eeeeeeee-0000-4000-8000-000000000012', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'error-player@test.invalid', '', now(), now());

create temp table parked as select * from public.platform_admins;
delete from public.platform_admins;
insert into public.platform_admins (user_id, note) values ('eeeeeeee-0000-4000-8000-000000000011', 'error ticket test admin');

-- Tickets already in the table stay out of the counts below, and small limits make the caps quick to reach.
create temp table parked_tickets as select * from public.error_tickets;
create temp table parked_events as select * from public.error_events;
delete from public.error_tickets;
create temp table parked_config as select * from public.app_config where key = 'error_tickets';
update public.app_config set value = '{"eventsPerTicket": 3, "maxOpenTickets": 4}'::jsonb where key = 'error_tickets';

select chk('the browser report budget is in app_config',
           (select value -> 'client_error' ->> 'limit' = '20' from public.app_config where key = 'rate_limits'));

-- === nobody but the service role can log ===
set local role anon;
do $$
begin
  perform public.log_error_event(fp('a'), 'error', 'client', 'x', 'm', null, '/', null, '{}');
  perform chk('anon cannot log a failure', false, 'it answered');
exception when insufficient_privilege then
  perform chk('anon cannot log a failure', true, sqlerrm);
end;
$$;
do $$
begin
  perform public.admin_open_counts();
  perform chk('anon cannot count tickets', false, 'it answered');
exception when insufficient_privilege then
  perform chk('anon cannot count tickets', true, sqlerrm);
end;
$$;
reset role;

set local role authenticated;
set local request.jwt.claims = '{"sub":"eeeeeeee-0000-4000-8000-000000000012"}';
do $$
begin
  perform public.log_error_event(fp('a'), 'error', 'client', 'x', 'm', null, '/', null, '{}');
  perform chk('a player cannot log a failure directly', false, 'it answered');
exception when insufficient_privilege then
  perform chk('a player cannot log a failure directly', true, sqlerrm);
end;
$$;
select chk('a player gets no counts', public.admin_open_counts() is null);
do $$
begin
  perform public.admin_list_error_tickets();
  perform chk('a player cannot list tickets', false, 'it answered');
exception when insufficient_privilege then
  perform chk('a player cannot list tickets', true, sqlerrm);
end;
$$;
reset role;

-- === the app logs ===
set local role service_role;

select chk('a first failure opens a ticket',
           public.log_error_event(fp('commit'), 'error', 'server', 'collection.saveBatch',
             'Finishing the collection import failed: canceling statement due to statement timeout', 'UPSTREAM_UNAVAILABLE', '/collection',
             'eeeeeeee-0000-4000-8000-000000000012', '{"context": {"rows": 29382}}') > 0);
select chk('a repeat joins the same ticket',
           public.log_error_event(fp('commit'), 'error', 'server', 'collection.saveBatch',
             'Finishing the collection import failed: canceling statement due to statement timeout', 'UPSTREAM_UNAVAILABLE', '/collection',
             null, '{}')
           = (select id from public.error_tickets where fingerprint = fp('commit')));
select public.log_error_event(fp('commit'), 'error', 'server', 'collection.saveBatch', 'third', 'UPSTREAM_UNAVAILABLE', '/collection', null, '{}');
select public.log_error_event(fp('commit'), 'error', 'server', 'collection.saveBatch', 'fourth', 'UPSTREAM_UNAVAILABLE', null, null, '{}');

select chk('the ticket counts every time',
           (select occurrences = 4 from public.error_tickets where fingerprint = fp('commit')));
select chk('the ticket shows the newest message', (select message = 'fourth' from public.error_tickets where fingerprint = fp('commit')));
select chk('a repeat with no page keeps the last page',
           (select page_path = '/collection' from public.error_tickets where fingerprint = fp('commit')));
select chk('only the newest events are kept',
           (select array_agg(message order by id) = array['Finishing the collection import failed: canceling statement due to statement timeout', 'third', 'fourth']
            from public.error_events where ticket_id = (select id from public.error_tickets where fingerprint = fp('commit'))));

select public.log_error_event(fp('limit'), 'warning', 'server', 'collection.rateLimit', 'Too many requests.', 'RATE_LIMITED', '/collection', null, '{}');
select public.log_error_event(fp('limit'), 'error', 'server', 'collection.rateLimit', 'Too many requests.', 'RATE_LIMITED', '/collection', null, '{}');
select chk('a warning that fails outright becomes an error', (select level = 'error' from public.error_tickets where fingerprint = fp('limit')));
select public.log_error_event(fp('limit'), 'warning', 'server', 'collection.rateLimit', 'Too many requests.', 'RATE_LIMITED', '/collection', null, '{}', 5);
select chk('repeats the app skipped still count', (select occurrences = 8 from public.error_tickets where fingerprint = fp('limit')));

select chk('an account that no longer exists is dropped, not refused',
           public.log_error_event(fp('ghost'), 'error', 'client', 'window.error', 'boom', null, '/deck',
             'eeeeeeee-0000-4000-8000-0000000000ff', '{}') > 0);
select chk('a page that is not a site path is dropped',
           public.log_error_event(fp('ghost'), 'error', 'client', 'window.error', 'boom', null, 'https://elsewhere.test/', null, '{}') > 0);
select chk('a ghost account is stored as none',
           (select bool_and(user_id is null) from public.error_events where ticket_id = (select id from public.error_tickets where fingerprint = fp('ghost'))));
do $$
begin
  perform public.log_error_event('not-a-fingerprint', 'error', 'server', 'x', 'm', null, '/', null, '{}');
  perform chk('a malformed fingerprint is refused', false, 'it answered');
exception when check_violation then
  perform chk('a malformed fingerprint is refused', true, sqlerrm);
end;
$$;

-- Four kinds are open now (commit, limit, ghost and this one): the fifth kind folds into the overflow ticket.
select public.log_error_event(fp('fourth kind'), 'error', 'server', 'deck.save', 'm4', null, '/deck', null, '{}');
-- (A statement can't see the rows its own call inserted, so the log and the check are separate statements.)
create temp table fifth as select public.log_error_event(fp('fifth kind'), 'error', 'client', 'window.error', 'm5', 'X1', '/', null, '{}') as id;
select chk('past the open limit a new kind joins the overflow ticket',
           (select area = 'error-log.overflow' from public.error_tickets where id = (select id from fifth)));
select chk('the overflow event keeps where it came from',
           (select detail -> 'overflowFrom' ->> 'area' = 'window.error' from public.error_events where message = 'm5'));
select chk('a known kind still joins its own ticket past the limit',
           (with r as (select public.log_error_event(fp('commit'), 'error', 'server', 'collection.saveBatch', 'fifth', 'UPSTREAM_UNAVAILABLE', '/collection', null, '{}') as id)
            select area = 'collection.saveBatch' from public.error_tickets join r using (id)));
reset role;

-- now() stands still inside this transaction, so give the commit ticket a later sighting by hand.
update public.error_tickets set last_seen_at = now() + interval '1 minute' where fingerprint = fp('commit');

-- === the admin ===
set local role authenticated;
set local request.jwt.claims = '{"sub":"eeeeeeee-0000-4000-8000-000000000011"}';

select chk('the admin counts open tickets and reports',
           (public.admin_open_counts() ->> 'errors')::int = 5 and (public.admin_open_counts() ? 'reports'));
select chk('the list is most recently seen first',
           (select area = 'collection.saveBatch' from public.admin_list_error_tickets() limit 1));
select chk('the list counts accounts among the kept events',
           (select accounts = 0 from public.admin_list_error_tickets() where area = 'collection.saveBatch'));
select chk('the list carries its total', (select total_count = 5 from public.admin_list_error_tickets(p_limit => 1)));
select chk('a ticket returns its events newest first',
           (select array_agg(message) = array['fifth', 'fourth', 'third']
            from public.admin_error_ticket_events((select id from public.admin_list_error_tickets() where area = 'collection.saveBatch'))));

create temp table commit_ticket as select id from public.admin_list_error_tickets() where area = 'collection.saveBatch';
select public.admin_set_error_ticket_resolved((select id from commit_ticket), true);
select public.admin_set_error_ticket_resolved((select id from commit_ticket), true);
select chk('a resolved ticket leaves the count', (public.admin_open_counts() ->> 'errors')::int = 4);
select chk('the full list still shows it',
           (select resolved_at is not null from public.admin_list_error_tickets(p_open_only => false) where id = (select id from commit_ticket)));
do $$
begin
  perform public.admin_error_ticket_events(-1);
  perform chk('an unknown ticket is not found', false, 'it answered');
exception when no_data_found then
  perform chk('an unknown ticket is not found', true, sqlerrm);
end;
$$;
reset role;

select chk('resolving is logged once',
           (select count(*) = 1 from public.audit_log
            where action = 'admin.error_ticket_resolve' and actor = 'eeeeeeee-0000-4000-8000-000000000011'));

-- The failure comes back: a new ticket, pointing at the resolved one.
set local role service_role;
select public.log_error_event(fp('commit'), 'error', 'server', 'collection.saveBatch', 'again', 'UPSTREAM_UNAVAILABLE', '/collection', null, '{}');
reset role;
select chk('a failure back after resolving opens a new ticket that points at the old one',
           (select recurrence_of = (select id from commit_ticket) and occurrences = 1
            from public.error_tickets where fingerprint = fp('commit') and resolved_at is null));

set local role authenticated;
set local request.jwt.claims = '{"sub":"eeeeeeee-0000-4000-8000-000000000011"}';
do $$
begin
  perform public.admin_set_error_ticket_resolved((select id from commit_ticket), false);
  perform chk('the old ticket cannot reopen beside the new one', false, 'it answered');
exception when check_violation then
  perform chk('the old ticket cannot reopen beside the new one', true, sqlerrm);
end;
$$;
reset role;

-- === retention: resolved tickets go resolvedKeepDays after resolving, when a new ticket opens ===
select chk('the keep window is 90 days in app_config', (select value ->> 'resolvedKeepDays' = '90' from parked_config));
-- Room for new kinds, so each log below opens its own ticket rather than joining the overflow one.
update public.app_config set value = '{"eventsPerTicket": 3, "maxOpenTickets": 100}'::jsonb where key = 'error_tickets';

set local role service_role;
select public.log_error_event(fp('old resolved'), 'error', 'server', 'deck.load', 'old 1', null, '/deck', null, '{}');
select public.log_error_event(fp('old resolved'), 'error', 'server', 'deck.load', 'old 2', null, '/deck', null, '{}');
select public.log_error_event(fp('recent resolved'), 'error', 'server', 'deck.share', 'recent', null, '/deck', null, '{}');
select public.log_error_event(fp('long open'), 'warning', 'server', 'search.slow', 'slow', null, '/search', null, '{}');
reset role;
update public.error_tickets
set first_seen_at = now() - interval '120 days', resolved_at = now() - interval '91 days'
where fingerprint = fp('old resolved');
update public.error_tickets
set first_seen_at = now() - interval '100 days', resolved_at = now() - interval '89 days'
where fingerprint = fp('recent resolved');
update public.error_tickets set first_seen_at = now() - interval '200 days' where fingerprint = fp('long open');
create temp table old_ticket as select id from public.error_tickets where fingerprint = fp('old resolved');

-- A repeat joins its open ticket and opens none, so it prunes nothing.
set local role service_role;
select public.log_error_event(fp('long open'), 'warning', 'server', 'search.slow', 'slow again', null, '/search', null, '{}');
reset role;
select chk('a repeat on an open ticket prunes nothing',
           exists (select 1 from public.error_tickets where id = (select id from old_ticket)));

-- The old failure comes back: its new ticket opens, pointing at the old one, and the old one is past the window.
set local role service_role;
select public.log_error_event(fp('old resolved'), 'error', 'server', 'deck.load', 'old back', null, '/deck', null, '{}');
reset role;
select chk('a ticket resolved 91 days ago is deleted once a new ticket opens',
           not exists (select 1 from public.error_tickets where id = (select id from old_ticket)));
select chk('its events go with it',
           not exists (select 1 from public.error_events where ticket_id = (select id from old_ticket)));
select chk('a recurrence_of pointing at a pruned ticket reads null',
           (select recurrence_of is null and occurrences = 1
            from public.error_tickets where fingerprint = fp('old resolved') and resolved_at is null));
select chk('a ticket resolved 89 days ago stays',
           exists (select 1 from public.error_tickets where fingerprint = fp('recent resolved')));
select chk('a ticket open for 200 days stays',
           exists (select 1 from public.error_tickets where fingerprint = fp('long open') and resolved_at is null));
select chk('a ticket resolved today stays', exists (select 1 from public.error_tickets where id = (select id from commit_ticket)));

-- A shorter window in app_config is obeyed at the next new ticket.
update public.app_config set value = value || '{"resolvedKeepDays": 30}'::jsonb where key = 'error_tickets';
set local role service_role;
select public.log_error_event(fp('another kind'), 'error', 'client', 'window.error', 'new', null, '/', null, '{}');
reset role;
select chk('a smaller resolvedKeepDays in app_config is obeyed',
           not exists (select 1 from public.error_tickets where fingerprint = fp('recent resolved')));
select chk('a ticket resolved today outlasts the smaller window',
           exists (select 1 from public.error_tickets where id = (select id from commit_ticket)));

-- === whose failure it is: our own scripts' and previews' tickets stand apart from players' ===
delete from public.error_tickets;
delete from public.error_mutes;
delete from public.admin_alerts_sent where kind = 'error_ticket';
create temp table parked_alerts as select * from public.app_config where key = 'admin_alerts';
update public.app_config set value = value || '{"enabled": true}'::jsonb where key = 'admin_alerts';
update public.app_config set value = '{"eventsPerTicket": 3, "maxOpenTickets": 2}'::jsonb where key = 'error_tickets';

select chk('one log_error_event and one admin_list_error_tickets are left',
           (select count(*) = 2 from pg_proc where pronamespace = 'public'::regnamespace
              and proname in ('log_error_event', 'admin_list_error_tickets')));

set local role service_role;
-- The app hashes our own failure apart from a visitor's of the same kind (errorFingerprintSource).
select public.log_error_event(fp('build'), 'error', 'server', 'recs.build', 'build failed', 'UPSTREAM_UNAVAILABLE', '/build', null, '{}');
select public.log_error_event(fp('own|build'), 'error', 'server', 'recs.build', 'build failed', 'UPSTREAM_UNAVAILABLE', null, null, '{}',
                              p_origin => 'own');
select public.log_error_event(fp('own|build'), 'error', 'server', 'recs.build', 'build failed', 'UPSTREAM_UNAVAILABLE', null, null, '{}',
                              p_origin => 'own');
-- As the worker (named arguments, a null code) and the crawl (an empty code) call it.
select public.log_error_event(p_fingerprint => fp('worker'), p_level => 'warning', p_source => 'server', p_area => 'worker.search.alias',
                              p_message => 'repaired', p_code => null, p_detail => '{"name": "cards"}');
select public.log_error_event(p_fingerprint => fp('worker'), p_level => 'warning', p_source => 'server', p_area => 'worker.search.alias',
                              p_message => 'repaired again', p_code => '', p_detail => '{}');
reset role;
select chk('a visitor and our own failure of one kind make two tickets',
           (select array_agg(origin || ' ' || occurrences order by origin) = array['own 2', 'visitor 1']
            from public.error_tickets where area = 'recs.build'));
select chk('a call that names no origin is a visitor''s',
           (select origin = 'visitor' and code is null and occurrences = 2 from public.error_tickets where area = 'worker.search.alias'));

create temp table alerted as select * from public.admin_alerts_collect() where kind = 'error_ticket';
grant select on alerted to authenticated;
select chk('only the visitor''s ticket alerts',
           (select array_agg(t.origin || ' ' || t.area) = array['visitor recs.build'] from alerted a join public.error_tickets t on t.id::text = a.ref));
select chk('the digest counts visitors'' tickets only',
           (public.admin_alerts_digest() ->> 'openErrors')::int = 2 and (public.admin_alerts_digest() ->> 'openWarnings')::int = 1);

set local role authenticated;
set local request.jwt.claims = '{"sub":"eeeeeeee-0000-4000-8000-000000000011"}';
select chk('the badge counts visitors'' tickets only', (public.admin_open_counts() ->> 'errors')::int = 2);
select chk('the list shows visitors'' tickets unless asked',
           (select count(*) = 2 and bool_and(origin = 'visitor') and max(total_count) = 2 from public.admin_list_error_tickets()));
select chk('and with a null origin', (select count(*) = 2 from public.admin_list_error_tickets(p_origin => null)));
select chk('it shows ours alone', (select array_agg(origin || ' ' || area) = array['own recs.build'] from public.admin_list_error_tickets(p_origin => 'own')));
select chk('and both', (select count(*) = 3 from public.admin_list_error_tickets(p_origin => 'all')));
reset role;

-- Two kinds of a visitor's and one of ours are open, and the limit is two.
set local role service_role;
select public.log_error_event(fp('own|second'), 'error', 'server', 'recs.add', 'm', null, null, null, '{}', p_origin => 'own');
reset role;
select chk('our own kinds count toward a limit of their own',
           (select area = 'recs.add' from public.error_tickets where fingerprint = fp('own|second')));
set local role service_role;
select public.log_error_event(fp('own|third'), 'error', 'server', 'recs.cut', 'own overflow', null, null, null, '{}', p_origin => 'own');
select public.log_error_event(fp('third'), 'error', 'server', 'recs.cut', 'player overflow', null, '/deck', null, '{}');
reset role;
select chk('past the limit a player''s failure never joins our overflow ticket',
           (select array_agg(t.origin || ': ' || e.message order by t.origin) = array['own: own overflow', 'visitor: player overflow']
            from public.error_tickets t join public.error_events e on e.ticket_id = t.id where t.area = 'error-log.overflow'));

update public.app_config set value = '{"eventsPerTicket": 3, "maxOpenTickets": 100}'::jsonb where key = 'error_tickets';
set local role service_role;
select public.log_error_event(fp('own|second'), 'error', 'server', 'recs.add', 'a player after all', null, '/deck', null, '{}');
select public.log_error_event(fp('build'), 'error', 'server', 'recs.build', 'ours on theirs', 'UPSTREAM_UNAVAILABLE', null, null, '{}', p_origin => 'own');
select public.log_error_event(fp('odd'), 'error', 'server', 'deck.odd', 'm', null, null, null, '{}', p_origin => 'someone');
select public.log_error_event(fp('none'), 'error', 'server', 'deck.odd', 'm', null, null, null, '{}', p_origin => null);
reset role;
select chk('a ticket a player''s failure lands on is a player''s',
           (select origin = 'visitor' and occurrences = 2 from public.error_tickets where fingerprint = fp('own|second')));
select chk('and stays one when ours lands on it', (select origin = 'visitor' from public.error_tickets where fingerprint = fp('build')));
select chk('an unknown origin or none is a visitor''s, never refused',
           (select count(*) = 2 and bool_and(origin = 'visitor') from public.error_tickets where area = 'deck.odd'));

-- === surges: an open error of players' with surgePerHour events in the last hour alerts again, at most once in 24 hours ===
select chk('surgePerHour is seeded at 10', (select value ->> 'surgePerHour' = '10' from parked_alerts));
select chk('one admin_alerts_collect is left, for the service role alone',
           (select count(*) = 1 from pg_proc where pronamespace = 'public'::regnamespace and proname = 'admin_alerts_collect')
           and has_function_privilege('service_role', 'public.admin_alerts_collect()', 'execute')
           and not has_function_privilege('authenticated', 'public.admin_alerts_collect()', 'execute')
           and not has_function_privilege('anon', 'public.admin_alerts_collect()', 'execute'));

delete from public.error_tickets;
update public.app_config set value = '{"eventsPerTicket": 25, "maxOpenTickets": 100}'::jsonb where key = 'error_tickets';
update public.app_config set value = value || '{"enabled": true, "surgePerHour": 10}'::jsonb where key = 'admin_alerts';

-- A ticket first seen p_first ago, with p_recent events in the last hour and p_older before it.
create or replace function surge_ticket(p_area text, p_recent int, p_older int default 0, p_first interval default '3 days',
                                        p_level text default 'error', p_origin text default 'visitor', p_code text default null) returns void
language plpgsql as $$
declare v_id bigint;
begin
  insert into public.error_tickets (fingerprint, level, source, area, code, message, occurrences, origin, first_seen_at, last_seen_at)
  values (fp('surge ' || p_area), p_level, 'server', p_area, p_code, 'm ' || p_area, p_recent + p_older, p_origin, now() - p_first, now() - interval '1 minute')
  returning id into v_id;
  insert into public.error_events (ticket_id, message, occurred_at)
  select v_id, 'older', now() - interval '61 minutes' from generate_series(1, p_older);
  insert into public.error_events (ticket_id, message, occurred_at)
  select v_id, 'recent', now() - make_interval(mins => n) from generate_series(1, p_recent) n;
end;
$$;
select surge_ticket('surge.nine', 9);
select surge_ticket('surge.ten', 10, p_code => 'UPSTREAM_UNAVAILABLE');
select surge_ticket('surge.muted', 10);
select surge_ticket('surge.own', 10, p_origin => 'own');
select surge_ticket('surge.older', 9, 6);
select surge_ticket('surge.young', 10, p_first => '50 minutes');
select surge_ticket('surge.warning', 10, p_level => 'warning');
select surge_ticket('surge.resolved', 10);
update public.error_tickets set resolved_at = now() where area = 'surge.resolved';
insert into public.error_mutes (area) values ('surge.muted');

create or replace function surged() returns text[] language sql volatile as $$
  select coalesce(array_agg(c.title order by c.title), '{}') from public.admin_alerts_collect() c where c.kind = 'error_surge'; $$;

create temp table surge as select * from public.admin_alerts_collect() where kind in ('error_surge', 'error_ticket');
select chk('ten in the hour surges; nine, muted, ours, older events, a new ticket, a warning and a resolved one don''t',
           (select array_agg(title) = array['surge.ten · UPSTREAM_UNAVAILABLE: 10 times in the last hour'] from surge where kind = 'error_surge'),
           (select string_agg(title, '; ') from surge where kind = 'error_surge'));
select chk('a surge is keyed by its ticket and the UTC day, and carries its message',
           (select s.ref = t.id || ':' || to_char(now() at time zone 'utc', 'YYYY-MM-DD') and s.detail ->> 'message' = 'm surge.ten'
                   and (s.detail ->> 'lastHour')::int = 10 and s.happened_at = now() - interval '1 minute'
            from surge s join public.error_tickets t on t.area = 'surge.ten' where s.kind = 'error_surge'));
select chk('a new ticket in its first hour alerts as new', exists (select 1 from surge where kind = 'error_ticket' and title = 'New error: surge.young'));
select chk('a second pass the same day alerts nothing', surged() = '{}');

select chk('an email that reached nobody hands the surge back',
           (select public.admin_alerts_release(array_agg(kind), array_agg(ref)) = 1 from surge where kind = 'error_surge'));
select chk('and the next pass collects it again', surged() = array['surge.ten · UPSTREAM_UNAVAILABLE: 10 times in the last hour']);

-- now() stands still here, so the last email moves instead: sent p_ago, under the day before's key.
create or replace function surge_sent(p_ago interval) returns void language sql as $$
  update public.admin_alerts_sent s set sent_at = now() - p_ago,
         ref = split_part(s.ref, ':', 1) || ':' || to_char((now() - interval '1 day') at time zone 'utc', 'YYYY-MM-DD')
  where s.kind = 'error_surge'; $$;
select surge_sent('15 minutes');
select chk('emailed at 23:50, it says nothing at 00:05, which is another UTC day', surged() = '{}');
select chk('an email that reached nobody at 23:50 is handed back',
           (select public.admin_alerts_release(array_agg(kind), array_agg(ref)) = 1 from public.admin_alerts_sent where kind = 'error_surge'));
select chk('and goes out at 00:05', cardinality(surged()) = 1);
select surge_sent('23 hours');
select chk('the next day at an earlier hour it still says nothing', surged() = '{}');
select surge_sent('25 hours');
-- Another ticket's email of a minute ago, whose number starts with this one's.
insert into public.admin_alerts_sent (kind, ref, sent_at)
select 'error_surge', id || '0:' || to_char(now() at time zone 'utc', 'YYYY-MM-DD'), now() - interval '1 minute'
from public.error_tickets where area = 'surge.ten';
select chk('still surging the next day at a later hour, it alerts again, whatever another ticket sent', cardinality(surged()) = 1);

update public.app_config set value = value || '{"surgePerHour": 9}'::jsonb where key = 'admin_alerts';
select chk('the setting is obeyed', surged() = array['surge.nine: 9 times in the last hour', 'surge.older: 9 times in the last hour']);
update public.app_config set value = value - 'surgePerHour' where key = 'admin_alerts';
delete from public.admin_alerts_sent where kind = 'error_surge';
select chk('without the setting it is ten', cardinality(surged()) = 1);

-- A ticket never holds more events than it keeps, so a count that high is a floor, and a surge can't ask for more.
select surge_ticket('surge.full', 25);
select chk('a count as high as the events kept reads as at least', surged() = array['surge.full: at least 25 times in the last hour']);
update public.app_config set value = '{"eventsPerTicket": 1, "maxOpenTickets": 100}'::jsonb where key = 'error_tickets';
select surge_ticket('surge.once', 1);
select chk('a surge asks for no more events than a ticket keeps', 'surge.once: at least 1 time in the last hour' = any (surged()));
update public.app_config set value = '{"eventsPerTicket": 25, "maxOpenTickets": 100}'::jsonb where key = 'error_tickets';

-- A ticket quiet for the last hour, seen after none of the others.
select surge_ticket('surge.quiet', 0, 2);
update public.error_tickets set last_seen_at = now() - interval '61 minutes' where area = 'surge.quiet';
update public.error_tickets set last_seen_at = now() where area = 'surge.warning';
set local role authenticated;
set local request.jwt.claims = '{"sub":"eeeeeeee-0000-4000-8000-000000000011"}';
select chk('the list counts each ticket''s last hour',
           (select jsonb_object_agg(area, last_hour) @> '{"surge.nine": 9, "surge.ten": 10, "surge.older": 9, "surge.quiet": 0}'
            from public.admin_list_error_tickets()));
select chk('and none for a warning, which isn''t written each time',
           (select last_hour is null from public.admin_list_error_tickets(p_level => 'warning')));
select chk('sorted by the last hour, the busiest is first',
           (select area = 'surge.full' from public.admin_list_error_tickets(p_sort => 'last_hour') limit 1));
select chk('sorted by last seen, the newest still is',
           (select area = 'surge.warning' from public.admin_list_error_tickets() limit 1));
reset role;
delete from public.error_tickets where area not in ('surge.quiet', 'surge.warning');
set local role authenticated;
select chk('with no error this hour, that sort gives the newest ticket',
           (select array_agg(area) = array['surge.warning', 'surge.quiet'] from public.admin_list_error_tickets(p_sort => 'last_hour')));
reset role;

update public.app_config c set value = p.value from parked_alerts p where c.key = p.key;
update public.app_config c set value = p.value from parked_config p where c.key = p.key;
insert into public.platform_admins select * from parked;
insert into public.error_tickets overriding system value select * from parked_tickets;
insert into public.error_events overriding system value select * from parked_events;

select name, case when ok then 'pass' else 'FAIL' end as result, detail from t order by name;
select count(*) filter (where not ok) as failures, count(*) as total from t;

rollback;
