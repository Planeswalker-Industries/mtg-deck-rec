-- The newest run of every job in one call, for the admin home's Worker section and the Sync runs screen. Before this,
-- each job was its own request through admin_list_sync_runs (twenty per page load, each counting every run of its job
-- for a total nobody read). One probe of sync_runs_job_recent (job, started_at desc) per job, and no window count.

create function public.admin_latest_sync_runs()
returns table (
  id bigint,
  job text,
  status text,
  source_uri text,
  source_updated_at timestamptz,
  worker_id text,
  started_at timestamptz,
  heartbeat_at timestamptz,
  finished_at timestamptz,
  rows_read bigint,
  rows_changed bigint,
  metrics jsonb,
  error text
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.require_platform_admin();

  return query
  select
    r.id, r.job::text, r.status::text, r.source_uri, r.source_updated_at, r.worker_id, r.started_at, r.heartbeat_at,
    r.finished_at, r.rows_read, r.rows_changed, r.metrics, r.error
  from unnest(enum_range(null::public.sync_job)) as j(job)
  cross join lateral (
    select s.*
    from public.sync_runs s
    where s.job = j.job
    order by s.started_at desc, s.id desc
    limit 1
  ) r
  order by r.job;
end;
$$;

revoke all on function public.admin_latest_sync_runs() from public, anon;
grant execute on function public.admin_latest_sync_runs() to authenticated, service_role;
