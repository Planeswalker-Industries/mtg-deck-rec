-- Two admin reads for the small additions of 2026-12-04.
--
-- The Users list gains a banned-only filter: p_banned_only, last and defaulted, so a caller that doesn't name it is
-- unchanged. Otherwise the same as 20261204000200_admin_list_users_page_counts.sql.
--
-- A feedback report lists the error tickets around it: those with an event on the report's page, or from the same
-- account, from a while before the report to a little after (a player usually reports after the failure). Events are
-- capped per ticket (app_config.error_tickets.eventsPerTicket), so a noisy ticket's older events may be gone; its
-- matching rests on the events still kept.

drop function public.admin_list_users(uuid, text, boolean, text, boolean, integer, integer);

create function public.admin_list_users(
  p_user_id uuid default null,
  p_search text default null,
  p_admins_only boolean default false,
  p_sort text default 'created_at',
  p_ascending boolean default false,
  p_offset integer default 0,
  p_limit integer default 25,
  p_banned_only boolean default false
)
returns table (
  id uuid,
  email text,
  display_name text,
  is_admin boolean,
  admin_note text,
  admin_since timestamptz,
  created_at timestamptz,
  last_sign_in_at timestamptz,
  email_confirmed_at timestamptz,
  banned_until timestamptz,
  deck_count integer,
  collection_count integer,
  journey_count integer,
  total_count bigint
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_limit integer := least(greatest(coalesce(p_limit, 25), 1), 200);
  v_offset integer := greatest(coalesce(p_offset, 0), 0);
  v_search text := nullif(btrim(coalesce(p_search, '')), '');
begin
  perform public.require_platform_admin();

  return query
  with base as (
    select
      u.id,
      u.email::text as email,
      p.display_name,
      (a.user_id is not null) as is_admin,
      a.note as admin_note,
      a.created_at as admin_since,
      u.created_at,
      u.last_sign_in_at,
      u.email_confirmed_at,
      u.banned_until,
      coalesce(j.paste + j.build, 0) as journey_count
    from auth.users u
    left join public.profiles p on p.id = u.id
    left join public.platform_admins a on a.user_id = u.id
    left join public.account_journey_starts j on j.user_id = u.id
    where u.deleted_at is null
      and (p_user_id is null or u.id = p_user_id)
      and (not coalesce(p_admins_only, false) or a.user_id is not null)
      and (not coalesce(p_banned_only, false) or u.banned_until > now())
      and (
        v_search is null
        or u.email::text ilike '%' || v_search || '%'
        or coalesce(p.display_name, '') ilike '%' || v_search || '%'
        or u.id::text = v_search
      )
  ),
  keyed as (
    select
      base.*,
      count(*) over () as total_count,
      case p_sort when 'email' then lower(base.email) when 'display_name' then lower(coalesce(base.display_name, '')) end as sort_text,
      case p_sort when 'last_sign_in_at' then base.last_sign_in_at when 'admin_since' then base.admin_since when 'created_at' then base.created_at end as sort_time,
      -- A CASE only runs the branch it takes, so these counts run for every account only under their own sort.
      case p_sort
        when 'deck_count' then (select count(*)::integer from public.decks d where d.user_id = base.id)
        when 'collection_count' then (select count(*)::integer from public.collection_items c where c.user_id = base.id)
        when 'journey_count' then base.journey_count
      end as sort_num
    from base
  ),
  paged as (
    select
      keyed.*,
      row_number() over (
        order by
          case when p_ascending then keyed.sort_text end asc nulls last,
          case when not p_ascending then keyed.sort_text end desc nulls last,
          case when p_ascending then keyed.sort_time end asc nulls last,
          case when not p_ascending then keyed.sort_time end desc nulls last,
          case when p_ascending then keyed.sort_num end asc nulls last,
          case when not p_ascending then keyed.sort_num end desc nulls last,
          keyed.created_at desc,
          keyed.id
      ) as place
    from keyed
    order by place
    offset v_offset
    limit v_limit
  )
  select
    paged.id, paged.email, paged.display_name, paged.is_admin, paged.admin_note, paged.admin_since,
    paged.created_at, paged.last_sign_in_at, paged.email_confirmed_at, paged.banned_until,
    -- The page's own rows: one probe of decks_user / collection_items_entry each, at most v_limit of them.
    (select count(*)::integer from public.decks d where d.user_id = paged.id) as deck_count,
    (select count(*)::integer from public.collection_items c where c.user_id = paged.id) as collection_count,
    paged.journey_count, paged.total_count
  from paged
  order by paged.place;
end;
$$;

revoke execute on function public.admin_list_users(uuid, text, boolean, text, boolean, integer, integer, boolean) from public, anon;
grant execute on function public.admin_list_users(uuid, text, boolean, text, boolean, integer, integer, boolean) to authenticated, service_role;

-- The error tickets around one feedback report, newest event first. One jsonb value.
create function public.admin_report_error_tickets(p_report_id bigint)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  -- A failure an hour before the report is still likely what it is about; one five minutes after is the same visit.
  c_before constant interval := interval '60 minutes';
  c_after constant interval := interval '5 minutes';
  -- More than a screen's worth would bury the likely one: the newest are the likeliest.
  c_max_tickets constant integer := 20;
  v_report public.feedback_reports;
begin
  perform public.require_platform_admin();

  select * into v_report from public.feedback_reports r where r.id = p_report_id;
  if not found then
    raise exception 'No such report.' using errcode = 'P0002';
  end if;

  return (
    select coalesce(jsonb_agg(jsonb_build_object(
             'ticketId', m.ticket_id,
             'level', t.level,
             'area', t.area,
             'code', t.code,
             'message', t.message,
             'resolved', t.resolved_at is not null,
             'events', m.events,
             'samePage', m.same_page,
             'sameAccount', m.same_account,
             'lastAt', m.last_at
           ) order by m.last_at desc), '[]'::jsonb)
    from (
      select e.ticket_id,
             count(*) as events,
             bool_or(e.page_path = v_report.page_path) as same_page,
             bool_or(e.user_id = v_report.user_id) as same_account,
             max(e.occurred_at) as last_at
      from public.error_events e
      where e.occurred_at between v_report.created_at - c_before and v_report.created_at + c_after
        and (e.page_path = v_report.page_path or e.user_id = v_report.user_id)
      group by e.ticket_id
      order by max(e.occurred_at) desc
      limit c_max_tickets
    ) m
    join public.error_tickets t on t.id = m.ticket_id
  );
end;
$$;

revoke all on function public.admin_report_error_tickets(bigint) from public, anon;
grant execute on function public.admin_report_error_tickets(bigint) to authenticated, service_role;
