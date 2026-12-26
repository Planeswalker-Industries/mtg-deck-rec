-- The admin area's reads of players' data, widened (owner, 2026-12-25): every tracked figure of an account in the
-- accounts list, private decks beside public ones, a whole collection rather than only a search of it, and the crawls'
-- recent runs. Functions only: no table and no row changes.
--
-- Unchanged: each one refuses anybody but a platform admin, and a look at a player's private data writes an audit row
-- (as /privacy says). How many feedback reports an account sent is left out on purpose: reports are anonymous to admins,
-- and a count would name the sender.
--
-- The return columns and arguments change, which Postgres takes only as a drop and a create. The app that is live while
-- this runs keeps working: it reads columns by name, and the new arguments have defaults. The one exception is its
-- "More decks" on the public decks screen, for the minutes until the new app is up.

-- ---------------------------------------------------------------------------
-- Accounts
-- ---------------------------------------------------------------------------
drop function if exists public.admin_list_users(uuid, text, boolean, text, boolean, integer, integer, boolean);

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
  last_seen_at timestamptz,
  email_confirmed_at timestamptz,
  banned_until timestamptz,
  deck_count integer,
  private_deck_count integer,
  collection_count integer,
  copies_owned bigint,
  collection_shared boolean,
  last_import_at timestamptz,
  journey_count integer,
  journeys_pasted integer,
  journeys_built integer,
  cards_judged integer,
  -- Error events kept with the account signed in: a floor, since old events are dropped.
  error_count integer,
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
  -- The search as a LIKE pattern, its wildcards taken literally.
  v_like text := '%' || replace(replace(replace(v_search, '\', '\\'), '%', '\%'), '_', '\_') || '%';
begin
  perform public.require_platform_admin();

  return query
  with errors as (
    -- One pass over the kept events (error_events has no index by account), rather than one per account.
    select e.user_id, count(*)::integer as events
    from public.error_events e
    where e.user_id is not null
    group by e.user_id
  ),
  base as (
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
      coalesce(j.paste, 0)::integer as journeys_pasted,
      coalesce(j.build, 0)::integer as journeys_built,
      coalesce(p.cards_judged, 0) as cards_judged,
      j.last_started_at as last_journey_at,
      coalesce(s.is_shared, false) as collection_shared,
      coalesce(er.events, 0) as error_count
    from auth.users u
    left join public.profiles p on p.id = u.id
    left join public.platform_admins a on a.user_id = u.id
    left join public.account_journey_starts j on j.user_id = u.id
    left join public.collection_shares s on s.user_id = u.id
    left join errors er on er.user_id = u.id
    where u.deleted_at is null
      and (p_user_id is null or u.id = p_user_id)
      and (not coalesce(p_admins_only, false) or a.user_id is not null)
      and (not coalesce(p_banned_only, false) or u.banned_until > now())
      and (
        v_search is null
        or u.email::text ilike v_like
        or coalesce(p.display_name, '') ilike v_like
        or u.id::text = v_search
      )
  ),
  keyed as (
    select
      base.*,
      count(*) over () as total_count,
      case p_sort when 'email' then lower(base.email) when 'display_name' then lower(coalesce(base.display_name, '')) end as sort_text,
      -- A CASE only runs the branch it takes, so what is counted per account is counted for every account only under
      -- its own sort.
      case p_sort
        when 'last_seen_at' then public.account_last_seen_at(base.id, base.last_sign_in_at, base.last_journey_at)
        when 'admin_since' then base.admin_since
        when 'created_at' then base.created_at
        when 'email_confirmed_at' then base.email_confirmed_at
        when 'last_import_at' then (select max(i.committed_at) from public.collection_imports i where i.user_id = base.id)
      end as sort_time,
      case p_sort
        when 'deck_count' then (select count(*) from public.decks d where d.user_id = base.id)
        when 'private_deck_count' then (select count(*) from public.decks d where d.user_id = base.id and not d.is_public)
        when 'collection_count' then (select count(*) from public.collection_items c where c.user_id = base.id)
        when 'copies_owned' then (select coalesce(sum(c.quantity), 0) from public.collection_items c where c.user_id = base.id)
        when 'collection_shared' then base.collection_shared::integer
        when 'journey_count' then base.journeys_pasted + base.journeys_built
        when 'journeys_pasted' then base.journeys_pasted
        when 'journeys_built' then base.journeys_built
        when 'cards_judged' then base.cards_judged
        when 'error_count' then base.error_count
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
    paged.created_at,
    public.account_last_seen_at(paged.id, paged.last_sign_in_at, paged.last_journey_at) as last_seen_at,
    paged.email_confirmed_at, paged.banned_until,
    -- The page's own rows: one probe by account each, at most v_limit of them.
    d.decks, d.private_decks, c.entries, c.copies,
    paged.collection_shared,
    (select max(i.committed_at) from public.collection_imports i where i.user_id = paged.id) as last_import_at,
    paged.journeys_pasted + paged.journeys_built as journey_count,
    paged.journeys_pasted, paged.journeys_built, paged.cards_judged, paged.error_count, paged.total_count
  from paged
  cross join lateral (
    select count(*)::integer as decks, (count(*) filter (where not dd.is_public))::integer as private_decks
    from public.decks dd where dd.user_id = paged.id
  ) d
  cross join lateral (
    select count(*)::integer as entries, coalesce(sum(ci.quantity), 0)::bigint as copies
    from public.collection_items ci where ci.user_id = paged.id
  ) c
  order by paged.place;
end;
$$;

revoke all on function public.admin_list_users(uuid, text, boolean, text, boolean, integer, integer, boolean) from public, anon;
grant execute on function public.admin_list_users(uuid, text, boolean, text, boolean, integer, integer, boolean) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Decks: public by default, private or both when asked. A page that can hold private decks is an audited look.
-- ---------------------------------------------------------------------------
drop function if exists public.admin_list_decks(text, timestamptz, uuid, integer);
drop function if exists public.admin_list_decks(text, text, text, boolean, integer, integer);

create function public.admin_list_decks(
  p_search text default null,
  p_visibility text default 'public',
  p_sort text default 'updated_at',
  p_ascending boolean default false,
  p_offset integer default 0,
  p_limit integer default 25
)
returns table (
  id uuid,
  code text,
  name text,
  user_id uuid,
  owner_email text,
  owner_name text,
  commander_1 integer,
  commander_2 integer,
  card_count integer,
  bracket integer,
  is_public boolean,
  is_built boolean,
  created_at timestamptz,
  updated_at timestamptz,
  total_count bigint
)
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_actor uuid := public.require_platform_admin();
  v_limit integer := least(greatest(coalesce(p_limit, 25), 1), 200);
  v_offset integer := greatest(coalesce(p_offset, 0), 0);
  v_search text := nullif(trim(coalesce(p_search, '')), '');
  -- The search as a LIKE pattern, its wildcards taken literally.
  v_like text := '%' || replace(replace(replace(v_search, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  -- Whose private decks this page showed.
  v_owners uuid[] := '{}';
begin
  if p_visibility is null or p_visibility not in ('public', 'private', 'all') then
    raise exception 'A deck list is public, private or all.' using errcode = '22023';
  end if;

  for id, code, name, user_id, owner_email, owner_name, commander_1, commander_2, card_count, bracket, is_public, is_built,
      created_at, updated_at, total_count in
  select
    d.id, d.code, d.name, d.user_id, u.email::text, p.display_name,
    d.commander_1, d.commander_2, d.card_count, d.bracket::integer, d.is_public, d.is_built, d.created_at, d.updated_at,
    count(*) over () as total_count
  from public.decks d
  join auth.users u on u.id = d.user_id
  left join public.profiles p on p.id = d.user_id
  where (p_visibility = 'all' or d.is_public = (p_visibility = 'public'))
    and (
      v_search is null
      or d.name ilike v_like
      or d.code = v_search
      or d.id::text = v_search
      or u.email ilike v_like
    )
  order by
    case when p_ascending then case p_sort when 'name' then lower(d.name) when 'owner_email' then lower(u.email::text) end end asc nulls last,
    case when not p_ascending then case p_sort when 'name' then lower(d.name) when 'owner_email' then lower(u.email::text) end end desc nulls last,
    case when p_ascending then case p_sort when 'card_count' then d.card_count when 'bracket' then d.bracket::integer when 'is_built' then d.is_built::integer end end asc nulls last,
    case when not p_ascending then case p_sort when 'card_count' then d.card_count when 'bracket' then d.bracket::integer when 'is_built' then d.is_built::integer end end desc nulls last,
    case when p_ascending then case p_sort when 'created_at' then d.created_at when 'updated_at' then d.updated_at end end asc nulls last,
    case when not p_ascending then case p_sort when 'created_at' then d.created_at when 'updated_at' then d.updated_at end end desc nulls last,
    d.updated_at desc,
    d.id desc
  offset v_offset
  limit v_limit
  loop
    if not is_public and user_id <> all (v_owners) then
      v_owners := v_owners || user_id;
    end if;
    return next;
  end loop;

  -- /privacy: a look at a private deck records which admin, which account and when. The search is recorded by its
  -- length, never its text, as a collection search is.
  if p_visibility <> 'public' then
    insert into public.audit_log (actor, action, payload)
    values (v_actor, 'admin.view_private_decks',
            jsonb_build_object('visibility', p_visibility, 'search_chars', char_length(coalesce(v_search, '')),
                               'offset', v_offset, 'user_ids', to_jsonb(v_owners)));
  end if;
  -- And one row per account whose private decks it showed: the audit log is searched by `user_id`, so without these the
  -- look would not be found by the account it was at.
  insert into public.audit_log (actor, action, payload)
  select v_actor, 'admin.view_user_private_decks', jsonb_build_object('user_id', o.owner)
  from unnest(v_owners) as o(owner);
end;
$$;

revoke all on function public.admin_list_decks(text, text, text, boolean, integer, integer) from public, anon;
grant execute on function public.admin_list_decks(text, text, text, boolean, integer, integer) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- One account's collection: every entry when there is no search, each with its price at its finish
-- ---------------------------------------------------------------------------
drop function if exists public.admin_user_collection_items(uuid, text, integer, integer);
drop function if exists public.admin_user_collection_items(uuid, text, integer, integer, text, boolean);

create function public.admin_user_collection_items(
  p_user_id uuid,
  p_search text default '',
  p_offset integer default 0,
  p_limit integer default 50,
  p_sort text default 'name',
  p_ascending boolean default true
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  -- 50: a page of results on a phone; the screen pages through the rest.
  c_max_page constant integer := 50;
  v_actor uuid := public.require_platform_admin();
  v_search text := coalesce(btrim(p_search), '');
  v_pattern text := '%' || replace(replace(replace(lower(v_search), '\', '\\'), '%', '\%'), '_', '\_') || '%';
  v_offset integer := greatest(coalesce(p_offset, 0), 0);
  v_limit integer := least(greatest(coalesce(p_limit, c_max_page), 1), c_max_page);
  v_result jsonb;
begin
  with matches as (
    select
      ci.id, c.id as card_id, c.name as card_name, c.slug, p.set_code, p.collector_number,
      ci.finish, ci.condition, ci.lang, ci.quantity,
      case ci.finish when 'foil' then p.usd_foil when 'etched' then p.usd_etched else p.usd end as price,
      ci.updated_at
    from public.collection_items ci
    join public.cards c on c.id = ci.card_id
    left join public.printings p on p.id = ci.printing_id
    where ci.user_id = p_user_id
      and (v_search = '' or c.name_normalized like v_pattern)
  ),
  page as (
    select m.*, row_number() over (
      order by
        case when p_ascending then case p_sort when 'quantity' then m.quantity when 'price' then m.price when 'value' then m.price * m.quantity end end asc nulls last,
        case when not p_ascending then case p_sort when 'quantity' then m.quantity when 'price' then m.price when 'value' then m.price * m.quantity end end desc nulls last,
        case when p_ascending and p_sort = 'updated' then m.updated_at end asc nulls last,
        case when not p_ascending and p_sort = 'updated' then m.updated_at end desc nulls last,
        case when p_ascending and p_sort = 'set' then m.set_code end asc nulls last,
        case when not p_ascending and p_sort = 'set' then m.set_code end desc nulls last,
        case when not p_ascending and p_sort = 'name' then m.card_name end desc,
        m.card_name, m.set_code nulls first, m.collector_number, m.id
    ) as place
    from matches m
    order by place
    offset v_offset
    limit v_limit
  )
  select jsonb_build_object(
           'total', (select count(*) from matches),
           'rows', coalesce(
             (select jsonb_agg(
                       jsonb_build_object(
                         'cardId', pg.card_id,
                         'cardName', pg.card_name,
                         'slug', pg.slug,
                         'setCode', pg.set_code,
                         'collectorNumber', pg.collector_number,
                         'finish', pg.finish,
                         'condition', pg.condition,
                         'lang', pg.lang,
                         'quantity', pg.quantity,
                         'priceUsd', pg.price,
                         'updatedAt', pg.updated_at)
                       order by pg.place)
              from page pg),
             '[]'::jsonb))
    into v_result;

  -- The search's length, never its text: the row records that a look happened, not what the admin looked for.
  insert into public.audit_log (actor, action, payload)
  values (v_actor, 'admin.search_user_collection',
          jsonb_build_object('user_id', p_user_id, 'search_chars', char_length(v_search), 'offset', v_offset));

  return v_result;
end;
$$;

revoke all on function public.admin_user_collection_items(uuid, text, integer, integer, text, boolean) from public, anon;
grant execute on function public.admin_user_collection_items(uuid, text, integer, integer, text, boolean) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- The deck crawls' recent runs, for the worker's timeline: crawls record in crawl.runs, not in sync_runs
-- ---------------------------------------------------------------------------
create or replace function public.admin_crawl_runs(p_days integer default 7)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  -- 30: the timeline's longest window.
  c_max_days constant integer := 30;
  -- 200: a crawl resumes a few times a day at most, so a month fits.
  c_max_runs constant integer := 200;
  v_since timestamptz := now() - make_interval(days => least(greatest(coalesce(p_days, 7), 1), c_max_days));
begin
  perform public.require_platform_admin();

  return (
    select coalesce(jsonb_agg(row_to_json(x)::jsonb order by x."startedAt" desc), '[]'::jsonb)
    from (
      select r.id, r.source, r.state, r.started_at as "startedAt", r.finished_at as "finishedAt",
             r.decks_written as "decksWritten", r.commanders_visited as "commandersVisited", r.error
      from crawl.runs r
      where coalesce(r.finished_at, r.progress_at, r.started_at) >= v_since
      order by r.started_at desc
      limit c_max_runs
    ) x
  );
end;
$$;

revoke all on function public.admin_crawl_runs(integer) from public, anon;
grant execute on function public.admin_crawl_runs(integer) to authenticated, service_role;
