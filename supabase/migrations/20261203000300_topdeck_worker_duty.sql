-- TopDeck in the worker's schedule (owner, 2026-12-02): the VPS worker runs `sync:topdeck` every
-- `app_config.worker.topdeckEveryDays` (7), and an admin can ask for one now from the admin home.
--
--  * worker_requests.duty and admin_request_worker_run accept `topdeck`; the ask is refused while TopDeck is switched
--    off, as a switched-off crawl source's is, since the worker would only skip it.
--  * admin_worker_schedule() also returns the `topdeck_entries` job's last start and success, and `topdeck.disabled`:
--    TopDeck is switched off while `app_config.topdeck.disabledReason` is set (a block sets it; only a person clears
--    it), and the home then says "Not scheduled".
--
-- Nothing here reads TopDeck's decks; whether they count in recommendations stays `app_config.corpus.countTopdeckDecks`.

-- ---------------------------------------------------------------------------
-- The interval
-- ---------------------------------------------------------------------------

-- Weekly (owner, 2026-12-02): each run re-reads `resyncDays` of TopDeck's tournaments, so a week between runs misses
-- nothing, and Run now covers an urgent event. A value already set wins over the default.
update public.app_config
   set value = jsonb_build_object('topdeckEveryDays', 7) || value,
       updated_at = now()
 where key = 'worker'
   and not value ? 'topdeckEveryDays';

-- ---------------------------------------------------------------------------
-- Run now
-- ---------------------------------------------------------------------------

alter table public.worker_requests drop constraint worker_requests_duty_check;
alter table public.worker_requests
  add constraint worker_requests_duty_check
  check (duty ~ '^(collate|baseline|scores|global_pairs|edhrec|topdeck|crawl:[a-z]+)$');

-- As 20261126000500_worker_requests_journey_starts.sql made it, with `topdeck` among the duties.
create or replace function public.admin_request_worker_run(p_duty text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := public.require_platform_admin();
  v_source text;
  v_row public.worker_requests;
begin
  if p_duty is null or p_duty !~ '^(collate|baseline|scores|global_pairs|edhrec|topdeck|crawl:[a-z]+)$' then
    raise exception 'Unknown worker duty.' using errcode = '23514';
  end if;

  if p_duty like 'crawl:%' then
    v_source := substr(p_duty, length('crawl:') + 1);
    if not exists (select 1 from crawl.state s where s.source = v_source and not s.disabled) then
      raise exception 'That crawl source is switched off or unknown.' using errcode = '23514';
    end if;
  end if;

  if p_duty = 'topdeck'
     and exists (select 1 from public.app_config c
                  where c.key = 'topdeck' and nullif(c.value->>'disabledReason', '') is not null) then
    raise exception 'TopDeck is switched off; clear app_config.topdeck.disabledReason first.' using errcode = '23514';
  end if;

  insert into public.worker_requests (duty, requested_by)
  values (p_duty, v_actor)
  on conflict (duty) where picked_at is null do nothing
  returning * into v_row;

  if v_row.id is null then
    select * into v_row from public.worker_requests r where r.duty = p_duty and r.picked_at is null;
  else
    insert into public.audit_log (actor, action, payload)
    values (v_actor, 'admin.request_worker_run', jsonb_build_object('duty', p_duty, 'request_id', v_row.id));
  end if;

  return jsonb_build_object('duty', v_row.duty, 'requestedAt', v_row.requested_at);
end;
$$;

revoke execute on function public.admin_request_worker_run(text) from public, anon;
grant execute on function public.admin_request_worker_run(text) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- The schedule the admin home shows
-- ---------------------------------------------------------------------------

-- As 20261126000500 made it, with the `topdeck_entries` job and TopDeck's switched-off state.
create or replace function public.admin_worker_schedule()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_jobs jsonb;
begin
  perform public.require_platform_admin();

  select coalesce(jsonb_object_agg(j.job, jsonb_build_object(
           'lastStartedAt', (select max(r.started_at) from public.sync_runs r where r.job = j.job::public.sync_job),
           'lastSucceededAt', (select max(r.started_at) from public.sync_runs r
                               where r.job = j.job::public.sync_job and r.status = 'succeeded')
         )), '{}'::jsonb)
    into v_jobs
    from unnest(array['corpus_collate', 'precompute_baseline', 'precompute_scores', 'precompute_global_pairs',
                      'edhrec_pages', 'topdeck_entries']) as j (job);

  return jsonb_build_object(
    'schedule', coalesce((select c.value from public.app_config c where c.key = 'worker'), '{}'::jsonb),
    'jobs', v_jobs,
    'crawls', coalesce((
      select jsonb_object_agg(s.source, jsonb_build_object(
               'disabled', s.disabled,
               'lastStartedAt', (select max(r.started_at) from crawl.runs r where r.source = s.source)
             ))
        from crawl.state s
    ), '{}'::jsonb),
    'topdeck', jsonb_build_object(
      'disabled', coalesce((select nullif(c.value->>'disabledReason', '') is not null
                              from public.app_config c where c.key = 'topdeck'), false)
    ),
    'waiting', coalesce((
      select jsonb_agg(jsonb_build_object('duty', r.duty, 'requestedAt', r.requested_at) order by r.requested_at)
        from public.worker_requests r
       where r.picked_at is null
    ), '[]'::jsonb)
  );
end;
$$;

revoke execute on function public.admin_worker_schedule() from public, anon;
grant execute on function public.admin_worker_schedule() to authenticated, service_role;
