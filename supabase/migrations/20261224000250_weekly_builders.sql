-- The admin home's weekly count of returning deck builders, worked out from what is already kept: no new table, column or
-- tracking, so weeks before this migration are counted too. rec_events was emptied by 20261219000300 (on hosted from
-- 2026-12-21), so earlier weeks count saved decks alone and read low.
--
-- Rollback: drop function public.admin_weekly_builders(integer). Deploy the app without the panel first.

-- Accounts that worked on a deck in each of the last p_weeks UTC weeks (Monday first, the running one included), and how
-- many of them were returning: they had worked on one on an earlier day, in that week or before it. Totals only, no
-- account named. Working on a deck is taking a suggested card (rec_events, 'accepted') or saving a new deck
-- (decks.created_at). Visits, sign-ins, renames and imports don't count. Undercounted: hand edits to a saved deck (only
-- its latest change is dated), decks since deleted, and anyone signed out. Admins' own accounts are left out.
-- Purging old rec_events would move accounts' first days later, and so lower the returning counts.
create function public.admin_weekly_builders(p_weeks integer default 12)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  -- A year: the longest view that still says something about today's site.
  c_max_weeks constant integer := 52;
  v_weeks integer := least(greatest(coalesce(p_weeks, 12), 1), c_max_weeks);
  v_this_week date := date_trunc('week', now() at time zone 'utc')::date;
  v_result jsonb;
begin
  perform public.require_platform_admin();

  with acts as (
    select e.user_id, (e.created_at at time zone 'utc')::date as day
      from public.rec_events e
     where e.user_id is not null and e.kind = 'accepted'
    union
    select d.user_id, (d.created_at at time zone 'utc')::date
      from public.decks d
  ),
  players as (
    select a.user_id, a.day, min(a.day) over (partition by a.user_id) as first_day
      from acts a
     where not exists (select 1 from public.platform_admins p where p.user_id = a.user_id)
  ),
  weeks as (
    select v_this_week - 7 * g as week from generate_series(0, v_weeks - 1) as g
  )
  select jsonb_agg(jsonb_build_object('week', c.week, 'builders', c.builders, 'returning', c.came_back) order by c.week)
    into v_result
    from (
      select w.week,
             count(distinct p.user_id) as builders,
             count(distinct p.user_id) filter (where p.day > p.first_day) as came_back
        from weeks w
        left join players p on p.day >= w.week and p.day < w.week + 7
       group by w.week
    ) c;

  return v_result;
end;
$$;

revoke all on function public.admin_weekly_builders(integer) from public, anon;
grant execute on function public.admin_weekly_builders(integer) to authenticated, service_role;
