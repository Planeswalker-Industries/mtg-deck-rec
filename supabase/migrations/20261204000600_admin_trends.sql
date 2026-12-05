-- The admin home's trends: the site's numbers day by day, so a stat says whether it is climbing or stalling and not
-- only where it stands. One call returns every series for the last p_days UTC days (today included), and a funnel
-- over the same window.
--
-- Errors are counted as new error tickets (first seen that day), not events: a ticket keeps only its newest events
-- (app_config.error_tickets.eventsPerTicket), so an event count would undercount exactly the noisiest days.
--
-- The funnel's three steps are counted separately, not followed per visitor: journeys are hourly totals with nobody
-- attached, so "took a suggestion" is distinct visitors (voter keys) and "saved" is decks created.
--
-- One jsonb value, so PostgREST's row cap can't truncate it.

create function public.admin_daily_trends(p_days integer default 30, p_mode text default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  -- 90 days: the longest window the screens offer, and a bound on the walk over rec_events.
  c_max_days constant integer := 90;
  c_modes constant text[] := array['add', 'cut', 'swap', 'build'];
  v_days integer := least(greatest(coalesce(p_days, 30), 1), c_max_days);
  v_today date := (now() at time zone 'utc')::date;
  v_first date := v_today - (v_days - 1);
  v_start timestamptz := v_first::timestamp at time zone 'utc';
  -- Every mode named, so rec_events_mode_created serves the walk as one range per mode.
  v_modes text[] := case when p_mode = any (c_modes) then array[p_mode] else c_modes end;
  v_series jsonb;
  v_takers bigint;
begin
  perform public.require_platform_admin();

  with days as (
    select d::date as day from generate_series(v_first, v_today, interval '1 day') as g(d)
  ),
  signups as (
    select (u.created_at at time zone 'utc')::date as day, count(*) as n
    from auth.users u
    where u.created_at >= v_start and u.deleted_at is null
    group by 1
  ),
  journeys as (
    select (j.hour at time zone 'utc')::date as day, sum(j.starts) as n
    from public.journey_starts_hourly j
    where j.hour >= v_start
    group by 1
  ),
  recs as (
    select (e.created_at at time zone 'utc')::date as day,
           count(*) filter (where e.kind = 'shown') as shown,
           count(*) filter (where e.kind = 'accepted') as accepted,
           count(*) filter (where e.kind = 'declined') as declined
    from public.rec_events e
    where e.mode = any (v_modes) and e.created_at >= v_start
    group by 1
  ),
  saves as (
    select (d.created_at at time zone 'utc')::date as day, count(*) as n
    from public.decks d
    where d.created_at >= v_start
    group by 1
  ),
  errors as (
    select (t.first_seen_at at time zone 'utc')::date as day, count(*) as n
    from public.error_tickets t
    where t.first_seen_at >= v_start
    group by 1
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'day', days.day,
           'signups', coalesce(signups.n, 0),
           'journeys', coalesce(journeys.n, 0),
           'listsShown', coalesce(recs.shown, 0),
           'accepted', coalesce(recs.accepted, 0),
           'declined', coalesce(recs.declined, 0),
           'decksSaved', coalesce(saves.n, 0),
           'newErrors', coalesce(errors.n, 0)
         ) order by days.day), '[]'::jsonb)
    into v_series
  from days
  left join signups using (day)
  left join journeys using (day)
  left join recs using (day)
  left join saves using (day)
  left join errors using (day);

  select count(distinct e.voter_key)
    into v_takers
  from public.rec_events e
  where e.mode = any (v_modes) and e.kind = 'accepted' and e.created_at >= v_start;

  return jsonb_build_object(
    'days', v_days,
    'series', v_series,
    'funnel', jsonb_build_object(
      'journeys', coalesce((select sum((x->>'journeys')::bigint) from jsonb_array_elements(v_series) x), 0),
      'takers', v_takers,
      'saves', coalesce((select sum((x->>'decksSaved')::bigint) from jsonb_array_elements(v_series) x), 0)
    )
  );
end;
$$;

revoke all on function public.admin_daily_trends(integer, text) from public, anon;
grant execute on function public.admin_daily_trends(integer, text) to authenticated, service_role;
