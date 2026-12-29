-- One snapshot of what docs/data/budgets.json judges, as a JSON document. It only reads.
--
-- `counters` are totals since `counting_since`: the tables' and the statements' start over apart (a crash clears both, an
-- admin can clear either), so each has its own. scripts/data/check-budgets.mjs takes rates from two snapshots alone.
-- Everything else is true at `taken_at`, or over the 24 hours before it, which sync_runs dates row by row.
with st as (select s.* from extensions.pg_stat_statements s),
rpc as (
  select (regexp_match(query, '"public"\."(\w+)"\('))[1] as fn, sum(calls) as calls, sum(total_exec_time) as ms,
         sum(shared_blks_hit + shared_blks_read) as buffers
  from st where query ~ 'pgrst_source' group by 1
),
last_day as (select * from public.sync_runs where status = 'succeeded' and started_at > now() - interval '24 hours')
select jsonb_pretty(jsonb_build_object(
  'version', 2,
  'taken_at', now(),
  'counting_since', jsonb_build_object(
    'tables', greatest((select stats_reset from pg_stat_database where datname = current_database()), (select stats_reset from pg_stat_wal)),
    'statements', (select stats_reset from extensions.pg_stat_statements_info)),
  'counters', jsonb_build_object(
    'tables', (select jsonb_object_agg(schemaname || '.' || relname, jsonb_build_object(
        'oid', relid::bigint, 'ins', n_tup_ins, 'upd', n_tup_upd, 'hot', n_tup_hot_upd, 'del', n_tup_del)) from pg_stat_user_tables),
    'rpc', (select jsonb_object_agg(fn, jsonb_build_object('calls', calls, 'ms', round(ms), 'buffers', buffers)) from rpc where fn is not null),
    'edhrec_rows_sent', (select coalesce(sum(rows), 0) from st where query ~* '^\s*select' and query ~ 'corpus\.edhrec_commander_cards'),
    'statements_dropped', (select dealloc from extensions.pg_stat_statements_info)),
  'db_bytes', pg_database_size(current_database()),
  'table_bytes', (select jsonb_object_agg(schemaname || '.' || relname, pg_total_relation_size(relid)) from pg_stat_user_tables where pg_total_relation_size(relid) > 20e6),
  'derived_pairs', (select count(*) from public.commander_sets where derived),
  'last_24h', jsonb_build_object(
    'stats_s_per_batch', (select round(avg(extract(epoch from finished_at - started_at) / ceil((metrics ->> 'commanders')::numeric / 50)))
                          from last_day where job = 'precompute_commanders'),
    'derived_pairs_scored', (select coalesce(sum((metrics ->> 'derivedPairs')::bigint), 0)
                             from last_day where job = 'precompute_scores' and (metrics ->> 'full')::int = 0)),
  'age_h', jsonb_build_object(
    'jobs', (select jsonb_object_agg(job, h) from (
        select job::text, round(extract(epoch from now() - max(finished_at)) / 3600, 1) as h
        from public.sync_runs where status in ('succeeded', 'skipped_unchanged') group by 1) j),
    -- Apart from the partial passes, which run all day: only a full one catches what they never touch.
    'full_scores', (select round(extract(epoch from now() - max(finished_at)) / 3600, 1) from public.sync_runs
                    where job = 'precompute_scores' and status = 'succeeded' and (metrics ->> 'full')::int = 1),
    -- Read through jsonb, so a database whose migration hasn't come yet answers null instead of failing.
    'dirty_queue', (select case when count(*) = 0 then 0
                                else round(extract(epoch from now() - min((to_jsonb(d) ->> 'queued_at')::timestamptz)) / 3600, 1) end
                    from corpus.dirty_commanders d),
    'removals_check', (select case when bool_and(to_jsonb(s) ->> 'removals_checked_at' is not null)
                                   then round(extract(epoch from now() - min((to_jsonb(s) ->> 'removals_checked_at')::timestamptz)) / 3600, 1) end
                       from corpus.collate_state s where source in ('archidekt', 'topdeck'))),
  'dirty_queue_rows', (select count(*) from corpus.dirty_commanders),
  -- 1 when EDHREC's pages aren't what their collation recorded, or it recorded nothing.
  'edhrec_unverified', (select case when not to_jsonb(s) ? 'pages' then null
                                    when (to_jsonb(s) ->> 'pages')::int = (select count(*) from corpus.edhrec_commanders)
                                     and (to_jsonb(s) ->> 'listings')::int = (select count(*) from corpus.edhrec_commander_cards) then 0 else 1 end
                        from corpus.collate_state s where source = 'edhrec')
));
