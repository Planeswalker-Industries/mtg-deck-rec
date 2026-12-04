-- Search index and recommendation health, for the admin area.
--
-- The search index: the worker records, after each drain or rebuild, what it wrote and how many documents each
-- collection holds (only the worker holds the search API's admin key, which lists collections). The admin read sets
-- those beside the catalog's own counts, the queue still waiting, and the warning tickets the app opens each time it
-- falls back from the index to Postgres (`searchIndex.*`), so a stale or broken index shows without a shell.
--
-- Recommendation latency: each POST /api/recs/* records its time after the response, into an hourly histogram per
-- route. A histogram rather than one row per request: the writes are one counter each, the table stays small (pruned
-- past 35 days) and a percentile is read from at most a few hundred rows. A percentile reads as "at most" the upper
-- bound of the bucket it falls in.

-- === Search index status (one row, written by the worker) ===

create table public.search_index_status (
  id boolean primary key default true check (id),
  checked_at timestamptz not null default now(),
  -- { "<collection>": { "target": "<versioned collection>", "documents": <n> } } for each alias the app reads.
  collections jsonb not null default '{}'::jsonb check (jsonb_typeof(collections) = 'object'),
  last_drain_at timestamptz,
  last_drain_job text check (last_drain_job is null or char_length(last_drain_job) between 1 and 60),
  last_drain_written integer check (last_drain_written >= 0),
  last_drain_removed integer check (last_drain_removed >= 0),
  last_rebuild_at timestamptz
);

alter table public.search_index_status enable row level security;
revoke all on public.search_index_status from anon, authenticated;
grant all on public.search_index_status to service_role;

-- === Recommendation latency (hourly histogram) ===

create table public.rec_latency_hourly (
  hour timestamptz not null,
  -- The route's last path segment: add, cut, swap, build, fix, upgrades.
  route text not null check (route ~ '^[a-z]{1,20}$'),
  -- The bucket's upper bound in milliseconds; the last bucket holds everything slower.
  le_ms integer not null check (le_ms > 0),
  requests integer not null default 0 check (requests >= 0),
  failures integer not null default 0 check (failures >= 0),
  primary key (hour, route, le_ms)
);

alter table public.rec_latency_hourly enable row level security;
revoke all on public.rec_latency_hourly from anon, authenticated;
grant all on public.rec_latency_hourly to service_role;

-- The histogram's buckets, in milliseconds. The last stands for "slower than the one before it".
create function public.rec_latency_buckets()
returns integer[]
language sql
immutable
set search_path = ''
as $$
  select array[100, 200, 300, 500, 750, 1000, 1500, 2000, 3000, 5000, 10000, 2147483647];
$$;

-- Counts one recommendation request. The server calls it with the service role after the response; nobody else can.
create function public.record_rec_latency(p_route text, p_ms integer, p_ok boolean default true)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  -- 35 days: the longest window the admin area reads (30 days) and a few days' margin.
  c_keep constant interval := interval '35 days';
  v_hour timestamptz := date_trunc('hour', now());
  v_le integer := (select min(b) from unnest(public.rec_latency_buckets()) b where b >= greatest(coalesce(p_ms, 0), 0));
  v_new boolean;
begin
  if p_route is null or p_route !~ '^[a-z]{1,20}$' then
    return;
  end if;

  insert into public.rec_latency_hourly as h (hour, route, le_ms, requests, failures)
  values (v_hour, p_route, v_le, 1, case when coalesce(p_ok, true) then 0 else 1 end)
  on conflict (hour, route, le_ms) do update
    set requests = h.requests + 1, failures = h.failures + excluded.failures
  returning (xmax = 0) into v_new;

  -- A row new this hour is the moment to drop what has aged out: at most once per hour per bucket, by primary key.
  if v_new then
    delete from public.rec_latency_hourly h where h.hour < v_hour - c_keep;
  end if;
end;
$$;

revoke all on function public.record_rec_latency(text, integer, boolean) from public, anon, authenticated;
grant execute on function public.record_rec_latency(text, integer, boolean) to service_role;

-- === The admin read ===

-- One jsonb value: the index's status beside the catalog, the queue, the fallbacks, and each route's latency over the
-- last p_hours (at most 30 days).
create function public.admin_service_health(p_hours integer default 24)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  -- 720 hours: the 30 days rec_latency_hourly keeps with margin.
  c_max_hours constant integer := 720;
  v_hours integer := least(greatest(coalesce(p_hours, 24), 1), c_max_hours);
  v_since timestamptz := now() - make_interval(hours => v_hours);
  v_index jsonb;
  v_latency jsonb;
begin
  perform public.require_platform_admin();

  select jsonb_build_object(
           'checkedAt', s.checked_at,
           'collections', s.collections,
           'lastDrainAt', s.last_drain_at,
           'lastDrainJob', s.last_drain_job,
           'lastDrainWritten', s.last_drain_written,
           'lastDrainRemoved', s.last_drain_removed,
           'lastRebuildAt', s.last_rebuild_at
         )
    into v_index
    from public.search_index_status s;

  -- Percentiles from the cumulative histogram: the first bucket whose running total reaches the share.
  with per_route as (
    select h.route, h.le_ms, sum(h.requests) as n, sum(h.failures) as failed
    from public.rec_latency_hourly h
    where h.hour >= date_trunc('hour', v_since)
    group by h.route, h.le_ms
  ),
  running as (
    select p.*, sum(p.n) over (partition by p.route order by p.le_ms) as cum, sum(p.n) over (partition by p.route) as total
    from per_route p
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'route', r.route,
           'requests', r.total,
           'failures', r.failed,
           'p50Ms', r.p50,
           'p95Ms', r.p95
         ) order by r.route), '[]'::jsonb)
    into v_latency
  from (
    select x.route, max(x.total) as total, sum(x.failed) as failed,
           min(x.le_ms) filter (where x.cum >= 0.5 * x.total) as p50,
           min(x.le_ms) filter (where x.cum >= 0.95 * x.total) as p95
    from running x
    group by x.route
  ) r;

  return jsonb_build_object(
    'hours', v_hours,
    'index', v_index,
    'catalog', jsonb_build_object(
      'cards', (select count(*) from public.cards c where c.deleted_at is null),
      'tags', (select count(*) from public.tags t where t.deleted_at is null),
      'commanders', (select count(*) from public.commander_keys)
    ),
    'queue', (select jsonb_build_object('pending', count(*), 'oldest', min(q.enqueued_at)) from public.search_index_queue q),
    -- Each fall back from the index opens or adds to a warning ticket in its area, so the open ones are the count.
    'fallbacks', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'ticketId', t.id, 'area', t.area, 'occurrences', t.occurrences, 'lastSeenAt', t.last_seen_at
             ) order by t.last_seen_at desc), '[]'::jsonb)
      from public.error_tickets t
      where t.area like 'searchIndex.%' and t.resolved_at is null
    ),
    'latencyBucketsMs', to_jsonb(public.rec_latency_buckets()),
    'latency', v_latency
  );
end;
$$;

revoke all on function public.admin_service_health(integer) from public, anon;
grant execute on function public.admin_service_health(integer) to authenticated, service_role;
