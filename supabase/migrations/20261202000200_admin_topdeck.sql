-- The admin home's TopDeck panel (T113): what the fetch holds, and the one switch that lets TopDeck's decks reach
-- recommendations, `app_config.corpus.countTopdeckDecks`. Off, every stats job skips them; nothing else reads them.
--
-- Throwing the switch queues every commander that has TopDeck decks for the precompute worker, so the change reaches
-- their stats at the worker's next collation pass (and the scores, roles and pairs that follow it) rather than only
-- when one of their decks next changes. The nightly baseline then carries it into every card's baseline.

-- What the panel shows. Counts are over TopDeck's own tables and its slice of corpus.decks: thousands of rows.
create function public.admin_topdeck_overview()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.require_platform_admin();

  return jsonb_build_object(
    'counted', coalesce((select (value->'countTopdeckDecks')::boolean from public.app_config where key = 'corpus'), false),
    'disabledReason', (select value->>'disabledReason' from public.app_config where key = 'topdeck'),
    'tournaments', (select count(*) from topdeck.tournaments),
    'rawDecks', (select count(*) from topdeck.decks),
    'corpusDecks', (select count(*) from corpus.decks where source = 'topdeck'),
    'commanders', (select count(distinct commander_card_ids) from corpus.decks where source = 'topdeck'),
    'unresolved', (select count(*) from topdeck.unresolved_entries),
    'newestTournamentAt', (select max(started_at) from topdeck.tournaments),
    'lastRun', (
      select jsonb_build_object(
        'id', r.id, 'status', r.status::text, 'startedAt', r.started_at, 'finishedAt', r.finished_at,
        'decksWritten', coalesce((r.metrics->>'decksWritten')::bigint, 0), 'error', r.error
      )
      from public.sync_runs r
      where r.job = 'topdeck_entries'
      order by r.started_at desc
      limit 1
    )
  );
end;
$$;

revoke execute on function public.admin_topdeck_overview() from public, anon;
grant execute on function public.admin_topdeck_overview() to authenticated, service_role;

-- The switch. Writes only when it changes, queues TopDeck's commanders for the worker, and records who threw it.
create function public.admin_set_topdeck_counted(p_counted boolean)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := public.require_platform_admin();
  v_queued integer := 0;
begin
  if p_counted is null then
    raise exception 'Say whether TopDeck decks are counted.' using errcode = 'check_violation';
  end if;

  update public.app_config
     set value = jsonb_set(value, '{countTopdeckDecks}', to_jsonb(p_counted)), updated_at = now()
   where key = 'corpus'
     and (value->'countTopdeckDecks') is distinct from to_jsonb(p_counted);

  if found then
    insert into corpus.dirty_commanders (commander_1, commander_2)
    select distinct d.commander_card_ids[1], coalesce(d.commander_card_ids[2], 0)
      from corpus.decks d
     where d.source = 'topdeck'
    on conflict (commander_1, commander_2) do update set seq = nextval('corpus.dirty_commanders_seq');
    get diagnostics v_queued = row_count;

    insert into public.audit_log (actor, action, payload)
    values (
      v_actor,
      case when p_counted then 'admin.topdeck_counted' else 'admin.topdeck_uncounted' end,
      jsonb_build_object('commandersQueued', v_queued)
    );
  end if;

  return public.admin_topdeck_overview();
end;
$$;

revoke execute on function public.admin_set_topdeck_counted(boolean) from public, anon;
grant execute on function public.admin_set_topdeck_counted(boolean) to authenticated, service_role;
