-- The TopDeck switch reaches commanders already waiting for the worker.
--
-- Whether TopDeck's decks count is decided when a commander's stats are counted. The switch queued every commander those
-- decks belong to, but left needs_stats alone on one already queued, and an EDHREC page queues its commander for its
-- scores only. The worker then rescored it from stats counted under the old rule and took it off the queue, so the
-- switch had no effect on it until its next deck arrived. It asks for the stats now, as a deck write does
-- (corpus.mark_commanders_dirty). Everything else is as in 20261202000200_admin_topdeck.sql.

create or replace function public.admin_set_topdeck_counted(p_counted boolean)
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
    on conflict (commander_1, commander_2) do update set seq = nextval('corpus.dirty_commanders_seq'), needs_stats = true;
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
