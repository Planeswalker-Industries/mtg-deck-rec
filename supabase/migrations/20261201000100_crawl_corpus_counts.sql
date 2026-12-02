-- Crawl counts kept at write time (T112). Three calls through PostgREST counted every row of a source's raw deck
-- table, which no index answers: crawl_seed_commanders (held_decks for every commander), crawl_state (deckCount) and
-- admin_crawl_overview (Decks). On hosted that count passed PostgREST's 8 s statement timeout and failed a crawl run.
--
-- crawl_upsert_decks is the only writer of the raw deck tables and nothing deletes from them, so it now keeps both
-- counts as it writes: crawl.state.deck_count gains the rows it inserts, and crawl.queue.held_decks is recounted
-- (through the GIN index on commanders) for every commander of the decks it wrote, before and after. A recount rather
-- than an increment, so a count that ever went wrong corrects itself on the commander's next write. The readers read
-- the stored counts.
--
-- Safe to run twice: the column is added if missing, the functions are replaced, and the backfill writes only counts
-- that differ.

alter table crawl.state add column if not exists deck_count bigint not null default 0;

comment on column crawl.state.deck_count is
  'Decks the source''s raw table holds. Kept by crawl_upsert_decks (the only writer; nothing deletes decks), so no reader counts the table.';

comment on column crawl.queue.held_decks is
  'Decks the source''s raw table holds that this commander leads (partners both count). Kept exact by crawl_upsert_decks, which recounts it for the commanders of every deck it writes; crawl_seed_commanders counts it for the rows it inserts. Commanders under the target are served before those at it.';

-- === the writer ===

-- As in 20261005000200_data_layers.sql, plus the two counts. The write statement reads the stored commanders of the
-- incoming decks (a CTE sees the table as it was before the statement); the recount runs as a second statement,
-- because a read inside the write statement cannot see that statement's own insert.
create or replace function public.crawl_upsert_decks(p_source text, p_rows jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result jsonb;
  v_inserted bigint;
  v_commanders uuid[];
begin
  -- crawl.state's check constraint names the crawl's sources, so this also keeps the table name below to one of them.
  if not exists (select 1 from crawl.state s where s.source = p_source)
     or to_regclass(format('%I.decks', p_source)) is null then
    raise exception 'no raw deck table for source %', p_source;
  end if;

  execute format($sql$
    with incoming as (
      select
        row_value->>'source_deck_id' as source_deck_id,
        array(select jsonb_array_elements_text(row_value->'commanders')) as commanders,
        coalesce(row_value->'cards', '{}'::jsonb) as cards,
        (row_value->>'deck_size')::int as deck_size,
        nullif(row_value->>'declared_bracket', '')::smallint as declared_bracket,
        row_value->>'content_hash' as content_hash,
        (row_value->>'listed_updated_at')::timestamptz as listed_updated_at,
        (row_value->>'last_updated_at')::timestamptz as last_updated_at
      from jsonb_array_elements($1) as row_value
    ),
    checked as (
      select i.*,
             array(select s.id
                     from (select unnest(i.commanders) union all select jsonb_object_keys(i.cards)) as s (id)
                    where not pg_input_is_valid(s.id, 'uuid')) as malformed
        from incoming i
    ),
    -- What the table held for these decks before this statement: tells an insert from an update, and gives an
    -- update's old commanders, whose counts drop when a deck changes commander.
    stored as (
      select d.source_deck_id, d.commanders
        from %1$I.decks d
       where d.source_deck_id in (select c.source_deck_id from checked c where cardinality(c.malformed) = 0)
    ),
    written as (
      insert into %1$I.decks as d (source_deck_id, commanders, card_oracle_ids, quantities, deck_size,
                                   declared_bracket, content_hash, listed_updated_at, last_updated_at)
      select c.source_deck_id,
             array(select x::uuid from unnest(c.commanders) as x order by x::uuid),
             coalesce((select array_agg(e.key::uuid order by e.key::uuid) from jsonb_each(c.cards) as e), '{}'),
             coalesce((select array_agg((e.value #>> '{}')::smallint order by e.key::uuid) from jsonb_each(c.cards) as e),
                      '{}'),
             c.deck_size, c.declared_bracket, c.content_hash, c.listed_updated_at, c.last_updated_at
        from checked c
       where cardinality(c.malformed) = 0
      on conflict (source_deck_id) do update set
        commanders = excluded.commanders,
        card_oracle_ids = excluded.card_oracle_ids,
        quantities = excluded.quantities,
        deck_size = excluded.deck_size,
        declared_bracket = excluded.declared_bracket,
        content_hash = excluded.content_hash,
        listed_updated_at = excluded.listed_updated_at,
        last_updated_at = excluded.last_updated_at,
        fetched_at = now()
      where d.content_hash is distinct from excluded.content_hash
         or d.listed_updated_at is distinct from excluded.listed_updated_at
      returning d.source_deck_id, d.commanders
    )
    select
      jsonb_build_object(
        'written', (select count(*) from written),
        'unresolved', coalesce(
          (select jsonb_agg(jsonb_build_object('deckId', c.source_deck_id, 'missing', to_jsonb(c.malformed)))
             from checked c where cardinality(c.malformed) > 0),
          '[]'::jsonb)),
      (select count(*) from written w where not exists (select 1 from stored s where s.source_deck_id = w.source_deck_id)),
      array(select distinct u.oracle_id
              from (select unnest(w.commanders) from written w
                    union all
                    select unnest(s.commanders) from stored s join written w on w.source_deck_id = s.source_deck_id)
                   as u (oracle_id))
  $sql$, p_source) using p_rows into v_result, v_inserted, v_commanders;

  if v_inserted > 0 then
    update crawl.state s set deck_count = s.deck_count + v_inserted where s.source = p_source;
  end if;

  -- Any queue row of these commanders, a deleted card's included (the queue keys on card id, the decks on oracle id).
  if cardinality(v_commanders) > 0 then
    execute format($sql$
      update crawl.queue q
         set held_decks = n.held_decks, updated_at = now()
        from (select k.id as card_id,
                     (select count(*)::int from %I.decks d where d.commanders @> array[k.oracle_id]) as held_decks
                from public.cards k
               where k.oracle_id = any($2)) as n
       where q.source = $1
         and q.commander_card_id = n.card_id
         and q.held_decks is distinct from n.held_decks
    $sql$, p_source) using p_source, v_commanders;
  end if;

  return v_result;
end;
$$;

-- === the readers ===

-- As in 20261127000200_crawl_queue_order.sql, but held decks are counted only for the queue rows it inserts (a card
-- that has just become a legal commander may already lead held decks); crawl_upsert_decks keeps every other row's
-- count. Replacing it also clears any per-function setting a database carries on it (only search_path is set here).
create or replace function public.crawl_seed_commanders(p_source text)
returns int
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_changed int;
begin
  -- As in crawl_upsert_decks: keeps the table name below to one of the crawl's sources.
  if not exists (select 1 from crawl.state s where s.source = p_source)
     or to_regclass(format('%I.decks', p_source)) is null then
    raise exception 'no raw deck table for source %', p_source;
  end if;

  execute format($sql$
    with edhrec as (
      select c.card_id, sum(e.deck_count)::int as edhrec_deck_count
        from corpus.edhrec_commanders e
        cross join lateral (values (e.commander_1), (e.commander_2)) as c (card_id)
       where c.card_id is not null
       group by c.card_id
    ),
    seeds as (
      select k.id as card_id, k.oracle_id, coalesce(e.edhrec_deck_count, 0) as edhrec_deck_count
        from public.cards k
        left join edhrec e on e.card_id = k.id
       where k.can_be_commander and k.legal_commander = 'legal' and k.deleted_at is null
    )
    insert into crawl.queue as t (source, commander_card_id, edhrec_deck_count, held_decks)
    select $1, s.card_id, s.edhrec_deck_count,
           case when q.commander_card_id is null
                then (select count(*)::int from %I.decks d where d.commanders @> array[s.oracle_id])
                else 0 end
      from seeds s
      left join crawl.queue q on q.source = $1 and q.commander_card_id = s.card_id
     where q.commander_card_id is null
        or q.edhrec_deck_count is distinct from s.edhrec_deck_count
    -- An existing row keeps its held_decks: the 0 above only fills the insert's column.
    on conflict (source, commander_card_id) do update
      set edhrec_deck_count = excluded.edhrec_deck_count, updated_at = now()
      where t.edhrec_deck_count is distinct from excluded.edhrec_deck_count
  $sql$, p_source) using p_source;
  get diagnostics v_changed = row_count;
  return v_changed;
end;
$$;

-- As in 20261005000200_data_layers.sql, with deckCount read from crawl.state.
create or replace function public.crawl_state(p_source text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row crawl.state;
begin
  insert into crawl.state (source) values (p_source) on conflict (source) do nothing;
  select * into v_row from crawl.state where source = p_source;
  return jsonb_build_object(
    'disabled', v_row.disabled,
    'disabledReason', coalesce(v_row.disabled_reason, ''),
    'runningRunId', coalesce(v_row.running_run_id, 0),
    'clientId', coalesce(v_row.client_id, ''),
    'claimedAt', v_row.claimed_at,
    'lastDeckId', coalesce(v_row.last_deck_id, ''),
    'probeOk', v_row.probe_ok_at is not null,
    'deckCount', v_row.deck_count,
    'commandersQueued', (select count(*) from crawl.queue
                          where source = p_source and last_visited_at is null
                            and outcome is distinct from 'not_found'),
    'commandersVisited', (select count(*) from crawl.queue
                           where source = p_source and last_visited_at is not null),
    'commandersNotFound', (select count(*) from crawl.queue
                            where source = p_source and outcome in ('not_found', 'no_led_decks'))
  );
end;
$$;

-- As in 20261127000300_crawl_skip_malformed.sql, with decks read from crawl.state. The newest fetched_at stays a
-- max(), which the decks_fetched_at index answers. Same return type, so create or replace suffices.
create or replace function public.admin_crawl_overview()
returns table (
  source text,
  decks bigint,
  last_fetched_at timestamptz,
  disabled boolean,
  disabled_reason text,
  probe_ok_at timestamptz,
  running_run_id bigint,
  claimed_at timestamptz,
  last_run_id bigint,
  last_run_state text,
  last_run_started_at timestamptz,
  last_run_finished_at timestamptz,
  last_run_decks_written integer,
  last_run_error text,
  last_run_progress_at timestamptz,
  last_run_commanders_visited integer,
  last_run_throttles integer,
  last_run_skipped_malformed integer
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
    s.source,
    s.deck_count as decks,
    d.newest,
    s.disabled,
    s.disabled_reason,
    s.probe_ok_at,
    s.running_run_id,
    s.claimed_at,
    r.id, r.state, r.started_at, r.finished_at, r.decks_written, r.error,
    r.progress_at, r.commanders_visited, r.throttles, r.skipped_malformed
  from crawl.state s
  -- Every inner reference is aliased: the RETURNS TABLE column names (source, decks, ...) are in scope as plpgsql
  -- variables inside the body, so a bare column of the same name is ambiguous and the function will not run.
  left join lateral (
    select max(dd.fetched_at) as newest
    from crawl.decks dd where dd.source = s.source
  ) d on true
  left join lateral (
    select cr.id, cr.state, cr.started_at, cr.finished_at, cr.decks_written, cr.error,
           cr.progress_at, cr.commanders_visited, cr.throttles, cr.skipped_malformed
    from crawl.runs cr where cr.source = s.source order by cr.id desc limit 1
  ) r on true
  order by s.source;
end;
$$;

-- === backfill ===

-- Both counts once, as the migration role (outside PostgREST's timeout), writing only the ones that differ. Each
-- source with a raw table gets its count; queue rows for commanders that lead no deck get 0.
do $$
declare
  v_source text;
begin
  for v_source in select s.source from crawl.state s loop
    if to_regclass(format('%I.decks', v_source)) is null then
      continue;
    end if;

    execute format($sql$
      update crawl.state s
         set deck_count = n.deck_count
        from (select count(*) as deck_count from %I.decks) as n
       where s.source = $1
         and s.deck_count is distinct from n.deck_count
    $sql$, v_source) using v_source;

    execute format($sql$
      update crawl.queue q
         set held_decks = n.held_decks, updated_at = now()
        from (select k.id as card_id, coalesce(h.held_decks, 0) as held_decks
                from public.cards k
                left join (select c.oracle_id, count(*)::int as held_decks
                             from %I.decks d
                             cross join lateral unnest(d.commanders) as c (oracle_id)
                            group by c.oracle_id) as h on h.oracle_id = k.oracle_id
               where k.id in (select q2.commander_card_id from crawl.queue q2 where q2.source = $1)) as n
       where q.source = $1
         and q.commander_card_id = n.card_id
         and q.held_decks is distinct from n.held_decks
    $sql$, v_source) using v_source;
  end loop;
end;
$$;

-- === grants ===

revoke all on function public.crawl_upsert_decks(text, jsonb) from public, anon, authenticated;
grant execute on function public.crawl_upsert_decks(text, jsonb) to service_role;
revoke all on function public.crawl_seed_commanders(text) from public, anon, authenticated;
grant execute on function public.crawl_seed_commanders(text) to service_role;
revoke all on function public.crawl_state(text) from public, anon, authenticated;
grant execute on function public.crawl_state(text) to service_role;
revoke all on function public.admin_crawl_overview() from public, anon;
grant execute on function public.admin_crawl_overview() to authenticated, service_role;
