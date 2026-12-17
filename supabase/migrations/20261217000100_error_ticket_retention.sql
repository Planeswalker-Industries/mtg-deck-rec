-- Error-ticket retention (T124; owner decision 2026-12-16): a resolved ticket is deleted
-- app_config.error_tickets.resolvedKeepDays (90) days after it was resolved. Nothing deleted a ticket before.
--
-- The prune runs inside log_error_event, at the moment it opens a new ticket, the way record_rec_latency drops aged
-- rows when it writes a new hour (20261204000800_service_health.sql): no cron, no route, and a few deletes a day over a
-- table of hundreds of rows, so no index. With no new failures nothing is pruned, and nothing grows either.
--
-- A pruned ticket's events go with it (error_events.ticket_id is `on delete cascade`), and a later ticket's
-- `recurrence_of` pointing at it becomes null (`on delete set null`). A failure back after its old ticket was pruned
-- counts as a new kind for the maxOpenTickets overflow check; accepted. The audit_log row of the resolve stays. Open
-- tickets (resolved_at null, including one an admin reopened) are never pruned.
--
-- Same signature, so the grants survive `create or replace`; they are repeated anyway. Otherwise identical to
-- 20261125000100_error_tickets.sql.
--
-- Rollback: re-run log_error_event from 20261125000100_error_tickets.sql and
-- `update public.app_config set value = value - 'resolvedKeepDays' where key = 'error_tickets'`.

-- Ninety days: long enough to see a fix hold across a few releases and to find the ticket a regression points back to.
update public.app_config
set value = value || '{"resolvedKeepDays": 90}'::jsonb, updated_at = now()
where key = 'error_tickets' and not value ? 'resolvedKeepDays';

-- Records one failure: adds it to the open ticket for its fingerprint, or opens one (and then deletes the tickets
-- resolved more than resolvedKeepDays ago). Returns the ticket's id.
-- The service role only: the app has validated and capped every field, and set p_user_id from the verified session.
create or replace function public.log_error_event(
  p_fingerprint text,
  p_level text,
  p_source text,
  p_area text,
  p_message text,
  p_code text default null,
  p_page_path text default null,
  p_user_id uuid default null,
  p_detail jsonb default '{}'::jsonb,
  -- Repeats the app counted without writing each (it writes a warning at most once a minute per server instance).
  p_skipped integer default 0
)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  -- Used when app_config sets none.
  default_events_per_ticket constant integer := 25;
  default_max_open_tickets constant integer := 500;
  -- Used when app_config sets none: the owner's pick (2026-12-16).
  default_resolved_keep_days constant integer := 90;
  -- The ticket that new kinds of failure join once maxOpenTickets are open. Two kinds opening at the same moment can
  -- both slip past the count, which only means a ticket or two over the limit.
  overflow_fingerprint constant text := encode(sha256(convert_to('error-log overflow', 'UTF8')), 'hex');
  config jsonb := coalesce((select value from public.app_config where key = 'error_tickets'), '{}'::jsonb);
  events_kept integer := greatest(coalesce((config ->> 'eventsPerTicket')::integer, default_events_per_ticket), 1);
  max_open integer := greatest(coalesce((config ->> 'maxOpenTickets')::integer, default_max_open_tickets), 1);
  resolved_keep_days integer := greatest(coalesce((config ->> 'resolvedKeepDays')::integer, default_resolved_keep_days), 1);
  v_fingerprint text := p_fingerprint;
  v_area text := p_area;
  v_code text := nullif(p_code, '');
  v_page text := nullif(p_page_path, '');
  v_ticket bigint;
  v_cutoff bigint;
  v_skipped integer := greatest(coalesce(p_skipped, 0), 0);
begin
  if p_page_path is not null and (char_length(p_page_path) not between 1 and 500 or p_page_path not like '/%') then
    v_page := null;
  end if;
  -- A user id that matches no account (deleted since) is dropped rather than failing the log.
  if p_user_id is not null and not exists (select 1 from auth.users u where u.id = p_user_id) then
    p_user_id := null;
  end if;

  -- Serialises logging per fingerprint, so two repeats can't both open a ticket.
  perform pg_advisory_xact_lock(hashtextextended('error_ticket:' || v_fingerprint, 0));

  select t.id into v_ticket from public.error_tickets t where t.fingerprint = v_fingerprint and t.resolved_at is null;

  if v_ticket is null
     and (select count(*) from public.error_tickets t where t.resolved_at is null) >= max_open
     -- A failure back after its ticket was resolved still gets its own: a regression is what the list is for.
     and not exists (select 1 from public.error_tickets t where t.fingerprint = v_fingerprint) then
    -- Too many kinds of failure open: this one joins the overflow ticket, keeping its own area and code in the event.
    p_detail := coalesce(p_detail, '{}'::jsonb) || jsonb_build_object('overflowFrom', jsonb_build_object('area', v_area, 'code', v_code));
    v_fingerprint := overflow_fingerprint;
    v_area := 'error-log.overflow';
    v_code := null;
    perform pg_advisory_xact_lock(hashtextextended('error_ticket:' || v_fingerprint, 0));
    select t.id into v_ticket from public.error_tickets t where t.fingerprint = v_fingerprint and t.resolved_at is null;
  end if;

  if v_ticket is null then
    insert into public.error_tickets (fingerprint, level, source, area, code, message, page_path, occurrences, recurrence_of)
    values (
      v_fingerprint, p_level, p_source, v_area, v_code, p_message, v_page, 1 + v_skipped,
      (select t.id from public.error_tickets t where t.fingerprint = v_fingerprint order by t.id desc limit 1)
    )
    returning id into v_ticket;

    -- A new ticket is the moment to drop resolved ones past the keep window: their events cascade, and a recurrence_of
    -- pointing at one (this new ticket's included) becomes null. The ticket just opened is unresolved, so it stays.
    delete from public.error_tickets t
    where t.resolved_at < now() - make_interval(days => resolved_keep_days);
  else
    update public.error_tickets t
    set occurrences = t.occurrences + 1 + v_skipped,
        last_seen_at = now(),
        message = p_message,
        page_path = coalesce(v_page, t.page_path),
        -- A warning that also fails outright reads as an error from then on.
        level = case when p_level = 'error' then 'error' else t.level end
    where t.id = v_ticket;
  end if;

  insert into public.error_events (ticket_id, user_id, page_path, message, detail)
  values (v_ticket, p_user_id, v_page, p_message, coalesce(p_detail, '{}'::jsonb));

  -- Keep the newest events only: delete just the ones past the limit.
  select e.id into v_cutoff
  from public.error_events e
  where e.ticket_id = v_ticket
  order by e.id desc
  offset events_kept
  limit 1;
  if v_cutoff is not null then
    delete from public.error_events e where e.ticket_id = v_ticket and e.id <= v_cutoff;
  end if;

  return v_ticket;
end;
$$;

revoke execute on function public.log_error_event(text, text, text, text, text, text, text, uuid, jsonb, integer) from public, anon, authenticated;
grant execute on function public.log_error_event(text, text, text, text, text, text, text, uuid, jsonb, integer) to service_role;
