-- One JSON document of what docs/data/budgets.json judges. It only reads. Statistics are totals since `since`, which the checker turns into rates.
with st as (select s.*, r.rolname from extensions.pg_stat_statements s join pg_roles r on r.oid=s.userid),
win as (select stats_reset, extract(epoch from now()-stats_reset)/3600 h from extensions.pg_stat_statements_info),
rpc as (select (regexp_match(query,'"public"\."(\w+)"\('))[1] fn, sum(calls) calls, sum(total_exec_time) ms, sum(shared_blks_hit+shared_blks_read) buf from st where query ~ 'pgrst_source' group by 1)
select jsonb_pretty(jsonb_build_object(
 'taken_at', now(), 'since', (select stats_reset from win), 'window_h', round((select h from win)::numeric,1),
 'db_bytes', pg_database_size(current_database()),
 'exec_s', (select jsonb_object_agg(rolname, s) from (select rolname, round(sum(total_exec_time)/1000) s from st group by 1 having sum(total_exec_time)>1000) x),
 'read_gb', (select round(sum(shared_blks_read)*8/1048576.0,1) from st), 'temp_gb', (select round(sum(temp_blks_written)*8/1048576.0,1) from st),
 'wal_gb', (select round(wal_bytes/1e9,2) from pg_stat_wal),
 'rpc', (select jsonb_object_agg(fn, jsonb_build_object('calls',calls,'mean_ms',round((ms/calls)::numeric,1),'exec_s',round(ms/1000),'buffers_per_call',round(buf/calls))) from rpc where fn is not null and ms>2000),
 'tables', (select jsonb_object_agg(schemaname||'.'||relname, jsonb_build_object('bytes',pg_total_relation_size(relid),'rows',n_live_tup,'ins',n_tup_ins,'upd',n_tup_upd,'hot',n_tup_hot_upd,'del',n_tup_del)) from pg_stat_user_tables where pg_total_relation_size(relid)>20e6 or n_tup_ins+n_tup_upd+n_tup_del>20000 or relname in ('decks','sync_runs')),
 'edhrec_rows_sent', (select coalesce(sum(rows),0) from st where query ~ 'from corpus.edhrec_commanders e\s+join corpus.edhrec_commander_cards'),
 'stats_job', (select jsonb_build_object('passes',count(*),'s_per_batch',round(avg(extract(epoch from finished_at-started_at)/ceil((metrics->>'commanders')::numeric/50))),'rows_written',sum(rows_changed)) from public.sync_runs where job='precompute_commanders' and status='succeeded' and started_at>now()-interval '24 hours'),
 'scores_partial', (select jsonb_build_object('passes',count(*),'derived_scored',sum((metrics->>'derivedPairs')::int),'written',sum((metrics->>'rowsWritten')::bigint)) from public.sync_runs where job='precompute_scores' and status='succeeded' and (metrics->>'full')::int=0 and started_at>now()-interval '24 hours'),
 'derived_pairs', (select count(*) from public.commander_sets where derived),
 'last_success_h', (select jsonb_object_agg(job, h) from (select job::text, round(extract(epoch from now()-max(finished_at))/3600,1) h from public.sync_runs where status in ('succeeded','skipped_unchanged') group by 1) x)
));
