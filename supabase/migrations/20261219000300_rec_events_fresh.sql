-- The event log starts fresh (T135; approved by the owner on 2026-12-19).
--
-- Build's acceptance logged one `accepted` row per card it placed, so the log mixed the app's picks with the player's
-- choices. From now on Build logs only the list it showed, and the log keeps the player's own decisions.
--
-- In order, in one transaction:
-- 1. Backfill: a saved deck's main cards that its owner accepted from a build for the same commanders, logged no later
--    than the deck's last update, are marked app-placed (deck_cards.app_placed, 20261219000100). Only false flags are
--    written. decks.updated_at is left alone: it dates the deck's month for play rates. So the collator won't see these
--    marks by itself: the release runs `cli:hosted collate --force --only user` once after this migration.
-- 2. Every rec_events row is deleted. A copy of hosted's rows was taken first, read-only, and its restore tested
--    (kept outside the repo).
-- 3. record_rec_event drops a decision for a build (a tab opened before the release could still send one) and counts a
--    signed-in player's newly inserted decision in profiles.cards_judged.
-- 4. admin_daily_trends counts decisions for add, cut and swap only, so Builds report lists shown and no accept rate.
-- 5. admin_list_users returns cards_judged and sorts by it.
--
-- record_rec_event and admin_daily_trends are re-created with the same signatures, so their grants stay.
-- admin_list_users gains a column, so it is dropped and re-created and its grants re-applied.
--
-- Rollback: restore the rows from the backup; re-run record_rec_event from 20261007000100_review_fixes.sql,
-- admin_daily_trends from 20261204000600_admin_trends.sql and admin_list_users from
-- 20261207000300_admin_users_last_seen.sql (drop it first); then drop profiles.cards_judged. The backfilled marks stay
-- (they are true).

-- 1. Backfill, before the rows it reads are deleted.
with build_marks as (
  select distinct dc.deck_id, dc.card_id
  from public.decks d
  join public.deck_cards dc on dc.deck_id = d.id and dc.section = 'main' and not dc.app_placed
  join public.rec_events e
    on e.mode = 'build'
   and e.kind = 'accepted'
   and e.user_id = d.user_id
   and e.card_ids[1] = dc.card_id
   and e.created_at <= d.updated_at
   and (select array_agg(c order by c) from unnest(e.commander_ids) c)
       = (select array_agg(c order by c) from unnest(array[d.commander_1, d.commander_2]) c where c is not null)
)
update public.deck_cards dc
set app_placed = true
from build_marks m
where dc.deck_id = m.deck_id and dc.card_id = m.card_id and dc.section = 'main';

-- 2. The log starts from zero.
delete from public.rec_events;

-- 3. The count of cards a signed-in player judged.
alter table public.profiles add column cards_judged integer not null default 0 check (cards_judged >= 0);

comment on column public.profiles.cards_judged is
  'Cards this player took or passed on, one per decision record_rec_event inserts (a repeat or a changed decision is '
  'not counted again). Builds log no decisions. Written only by record_rec_event; admins read it in the user list.';

-- authenticated held update on every column (20260915000500_least_privilege_grants.sql): narrow it back to the two
-- the profile screen writes, so a player can't set their own count.
revoke update on public.profiles from authenticated;
grant update (display_name, updated_at) on public.profiles to authenticated;

create or replace function public.record_rec_event(
  p_visitor_key text,
  p_batch_id uuid,
  p_kind text,
  p_mode text,
  p_card_ids integer[],
  p_position smallint default null,
  p_target_card_id integer default null,
  p_commander_ids integer[] default '{}',
  p_bracket smallint default null,
  p_collection text default 'none',
  p_components jsonb default null,
  p_user_id uuid default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  voter text;
  inserted boolean;
begin
  if p_user_id is not null then
    voter := 'u:' || p_user_id::text;
  elsif coalesce(p_visitor_key, '') <> '' and length(p_visitor_key) <= 128 then
    voter := 'v:' || p_visitor_key;
  else
    raise exception 'VOTER_REQUIRED';
  end if;

  if p_batch_id is null
     or p_kind is null or p_kind not in ('shown', 'accepted', 'declined')
     or p_mode is null or p_mode not in ('add', 'cut', 'swap', 'build')
     or coalesce(p_collection, '') not in ('none', 'only', 'first')
     or cardinality(coalesce(p_card_ids, '{}')) not between 1 and 120
     or array_position(p_card_ids, null) is not null
     or array_position(coalesce(p_commander_ids, '{}'), null) is not null
     or (p_kind <> 'shown' and (cardinality(p_card_ids) <> 1 or p_position is null or p_position not between 0 and 119))
     or (p_kind = 'shown' and p_position is not null)
     or cardinality(coalesce(p_commander_ids, '{}')) > 2
     or (p_bracket is not null and p_bracket not between 1 and 5)
     or (p_components is not null and (jsonb_typeof(p_components) <> 'object' or length(p_components::text) > 500)) then
    raise exception 'INVALID_EVENT';
  end if;

  if p_kind = 'shown' then
    insert into public.rec_events (voter_key, user_id, batch_id, kind, mode, card_ids, target_card_id, commander_ids, bracket, collection)
    values (voter, p_user_id, p_batch_id, 'shown', p_mode, p_card_ids, p_target_card_id, coalesce(p_commander_ids, '{}'), p_bracket, p_collection)
    on conflict (voter_key, batch_id) where kind = 'shown' do nothing;
    return;
  end if;

  -- A build's cards are the app's picks, not the player's choices: Build logs only the list it showed.
  if p_mode = 'build' then
    return;
  end if;

  insert into public.rec_events as e (
    voter_key, user_id, batch_id, kind, mode, card_ids, position, target_card_id, commander_ids, bracket, collection, components
  )
  values (
    voter, p_user_id, p_batch_id, p_kind, p_mode, p_card_ids, p_position, p_target_card_id,
    coalesce(p_commander_ids, '{}'), p_bracket, p_collection, p_components
  )
  on conflict (voter_key, batch_id, (card_ids[1])) where kind <> 'shown' do update set
    kind = excluded.kind,
    position = excluded.position,
    components = excluded.components,
    created_at = now()
  where e.kind is distinct from excluded.kind
  -- xmax is 0 on a freshly inserted row and set on an updated one; a repeat returns no row at all.
  returning (e.xmax = 0) into inserted;

  if inserted and p_user_id is not null then
    update public.profiles set cards_judged = cards_judged + 1 where id = p_user_id;
  end if;
end;
$$;

-- 4. Decisions per day for the lists a player decides card by card.
create or replace function public.admin_daily_trends(p_days integer default 30, p_mode text default null)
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
  -- Builds log the list shown and no decision on its cards (T135).
  c_decided_modes constant text[] := array['add', 'cut', 'swap'];
  v_days integer := least(greatest(coalesce(p_days, 30), 1), c_max_days);
  v_today date := (now() at time zone 'utc')::date;
  v_first date := v_today - (v_days - 1);
  v_start timestamptz := v_first::timestamp at time zone 'utc';
  -- Every mode named, so rec_events_mode_created serves the walk as one range per mode.
  v_modes text[] := case when p_mode = any (c_modes) then array[p_mode] else c_modes end;
  v_decided text[] := array(select m from unnest(v_modes) m where m = any (c_decided_modes));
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
           count(*) filter (where e.kind = 'accepted' and e.mode = any (v_decided)) as accepted,
           count(*) filter (where e.kind = 'declined' and e.mode = any (v_decided)) as declined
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
  where e.mode = any (v_decided) and e.kind = 'accepted' and e.created_at >= v_start;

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

-- 5. The admin user list, as 20261207000300_admin_users_last_seen.sql made it, plus cards_judged.
drop function public.admin_list_users(uuid, text, boolean, text, boolean, integer, integer, boolean);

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
  collection_count integer,
  journey_count integer,
  cards_judged integer,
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
      coalesce(j.paste + j.build, 0) as journey_count,
      coalesce(p.cards_judged, 0) as cards_judged,
      j.last_started_at as last_journey_at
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
      -- A CASE only runs the branch it takes, so last seen runs for every account only under its own sort.
      case p_sort
        when 'last_seen_at' then public.account_last_seen_at(base.id, base.last_sign_in_at, base.last_journey_at)
        when 'admin_since' then base.admin_since
        when 'created_at' then base.created_at
      end as sort_time,
      case p_sort
        when 'deck_count' then (select count(*)::integer from public.decks d where d.user_id = base.id)
        when 'collection_count' then (select count(*)::integer from public.collection_items c where c.user_id = base.id)
        when 'journey_count' then base.journey_count
        when 'cards_judged' then base.cards_judged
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
    -- The page's own rows: one probe of decks_user / collection_items_entry each, at most v_limit of them.
    (select count(*)::integer from public.decks d where d.user_id = paged.id) as deck_count,
    (select count(*)::integer from public.collection_items c where c.user_id = paged.id) as collection_count,
    paged.journey_count, paged.cards_judged, paged.total_count
  from paged
  order by paged.place;
end;
$$;

revoke execute on function public.admin_list_users(uuid, text, boolean, text, boolean, integer, integer, boolean) from public, anon;
grant execute on function public.admin_list_users(uuid, text, boolean, text, boolean, integer, integer, boolean) to authenticated, service_role;
