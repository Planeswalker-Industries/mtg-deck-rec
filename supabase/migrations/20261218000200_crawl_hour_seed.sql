-- The daily crawl starts at 8 UTC, 3 AM EST (owner, 2026-11-23): the 6-hour run ends before the working day, when
-- merges redeploy the crawl host. Hosted moved to 8 by hand; 20261005000700_vps_worker.sql still seeds 10, so a database
-- built from the migrations crawled two hours later. Only the old seed changes: an hour someone chose is left alone.
-- Mirrors DEFAULT_WORKER_SCHEDULE.crawlHourUtc (packages/core/src/worker/index.ts).
update public.app_config
   set value = jsonb_set(value, '{crawlHourUtc}', '8'::jsonb),
       updated_at = now()
 where key = 'worker'
   and value -> 'crawlHourUtc' = '10'::jsonb;
