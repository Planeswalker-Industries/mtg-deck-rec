-- How players get from a collection to a saved deck, as counts and nothing else: how many browser sessions reached
-- each step on each UTC day, split by whether someone was signed in and whether the build's commander was picked from
-- Discover. No user, visitor key, commander, card or timestamp is stored. The browser sends each step once per session
-- (POST /api/steps, behind the visitor's rate limit), so the counts are not one cohort followed through the steps.
-- Rows are kept indefinitely: at most 32 a day.
--
-- Rollback: drop function public.admin_step_counts(integer); drop function public.record_step(text, boolean, boolean);
-- drop table public.step_counts. The app before this migration sends no counts, so deploy it first.

create table public.step_counts (
  day date not null,
  -- The list is @mtg/core's PLAYER_STEPS (the player-steps mirror in scripts/check-rules.mjs).
  step text not null check (step in ('discover_opened', 'import_started', 'import_succeeded', 'matches_viewed', 'commander_selected', 'build_finished', 'deck_saved', 'collection_returned')),
  signed_in boolean not null,
  from_discovery boolean not null,
  sessions integer not null default 0 check (sessions >= 0),
  primary key (day, step, signed_in, from_discovery)
);

-- Written by record_step and read by admin_step_counts only.
alter table public.step_counts enable row level security;
revoke all on public.step_counts from anon, authenticated;

-- Counts one session reaching a step, today (UTC). The server calls it with the service role after the visitor's rate
-- limit; nobody else can, so a visitor can't run the numbers up from the browser. It is told whether someone is signed
-- in, never who.
create function public.record_step(p_step text, p_signed_in boolean, p_from_discovery boolean)
returns void
language sql
security definer
set search_path = ''
as $$
  -- An unknown step and a missing flag are refused by the table's own constraints.
  insert into public.step_counts as s (day, step, signed_in, from_discovery, sessions)
  values ((now() at time zone 'utc')::date, p_step, p_signed_in, p_from_discovery, 1)
  on conflict (day, step, signed_in, from_discovery) do update set sessions = s.sessions + 1;
$$;

revoke execute on function public.record_step(text, boolean, boolean) from public, anon, authenticated;
grant execute on function public.record_step(text, boolean, boolean) to service_role;

-- The admin home's "Collection to deck" panel: the daily counts over the last p_days UTC days (today included), and
-- return figures over the last 90, whatever p_days is (a 30-day return needs accounts at least 30 days old). One jsonb
-- value, so PostgREST's row cap can't truncate it.
--
-- Signed out: browser collections used on a later day (collection_returned) beside imports (import_succeeded). Both are
-- session counts, not one cohort, and a browser keeps a collection 7 days, so there is no 30-day figure.
--
-- Signed in: accounts by their first committed collection import (collection_imports), their first saved deck
-- (decks.created_at), and those with both, dated by the later of the two so that the wait between them isn't counted
-- as coming back. An account counts after 7 (30) days when that date is at least that old and inside the window, and
-- returned when it was last seen (account_last_seen_at) at least that long after it. Not counted: cards added by hand
-- with no import, and a deck since deleted.
create function public.admin_step_counts(p_days integer default 30)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  -- 90 days: the longest window the screens offer, as admin_daily_trends.
  c_max_days constant integer := 90;
  v_days integer := least(greatest(coalesce(p_days, 30), 1), c_max_days);
  v_today date := (now() at time zone 'utc')::date;
  v_first date := v_today - (v_days - 1);
  v_return_first date := v_today - (c_max_days - 1);
  v_return_start timestamptz := v_return_first::timestamp at time zone 'utc';
  v_dates jsonb;
  v_rows jsonb;
  v_signed_out jsonb;
  v_signed_in jsonb;
begin
  perform public.require_platform_admin();

  select jsonb_agg(d::date order by d)
    into v_dates
    from generate_series(v_first, v_today, interval '1 day') as g(d);

  select coalesce(jsonb_agg(jsonb_build_object(
           'day', s.day,
           'step', s.step,
           'signedIn', s.signed_in,
           'fromDiscovery', s.from_discovery,
           'sessions', s.sessions
         ) order by s.day, s.step, s.signed_in, s.from_discovery), '[]'::jsonb)
    into v_rows
    from public.step_counts s
   where s.day >= v_first;

  select jsonb_build_object(
           'imported', coalesce(sum(s.sessions) filter (where s.step = 'import_succeeded'), 0),
           'returned', coalesce(sum(s.sessions) filter (where s.step = 'collection_returned'), 0)
         )
    into v_signed_out
    from public.step_counts s
   where s.day >= v_return_first and not s.signed_in;

  -- One probe of collection_imports_user and decks_user per account; last seen only for those inside the window.
  with accounts as materialized (
    select i.imported_at, k.saved_at,
           public.account_last_seen_at(u.id, u.last_sign_in_at, j.last_started_at) as last_seen_at
    from auth.users u
    left join public.account_journey_starts j on j.user_id = u.id
    cross join lateral (
      select min(c.committed_at) as imported_at
      from public.collection_imports c
      where c.user_id = u.id and c.status = 'committed'
    ) i
    cross join lateral (select min(d.created_at) as saved_at from public.decks d where d.user_id = u.id) k
    where u.deleted_at is null and (i.imported_at >= v_return_start or k.saved_at >= v_return_start)
  ),
  anchors as (
    select g.kind, g.anchor, a.last_seen_at
    from accounts a
    cross join lateral (values
      ('imported', a.imported_at),
      ('saved', a.saved_at),
      ('both', case when a.imported_at is not null and a.saved_at is not null then greatest(a.imported_at, a.saved_at) end)
    ) as g(kind, anchor)
    where g.anchor >= v_return_start
  ),
  figures as (
    select w.after_days, k.kind, k.position,
           count(a.anchor) as cohort,
           count(a.anchor) filter (where a.last_seen_at >= a.anchor + make_interval(days => w.after_days)) as returned
    from (values (7), (30)) as w(after_days)
    cross join (values ('imported', 1), ('saved', 2), ('both', 3)) as k(kind, position)
    left join anchors a on a.kind = k.kind and a.anchor <= now() - make_interval(days => w.after_days)
    group by w.after_days, k.kind, k.position
  )
  select jsonb_agg(jsonb_build_object(
           'afterDays', f.after_days, 'group', f.kind, 'cohort', f.cohort, 'returned', f.returned
         ) order by f.after_days, f.position)
    into v_signed_in
    from figures f;

  return jsonb_build_object(
    'days', v_days,
    'dates', v_dates,
    'rows', v_rows,
    'returns', jsonb_build_object(
      'windowDays', c_max_days,
      'signedOut', v_signed_out,
      'signedIn', v_signed_in
    )
  );
end;
$$;

revoke all on function public.admin_step_counts(integer) from public, anon;
grant execute on function public.admin_step_counts(integer) to authenticated, service_role;
