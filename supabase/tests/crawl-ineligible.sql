-- The crawl's memory of the decks it turned down (20261228000200_crawl_ineligible_decks.sql): a deck is remembered with
-- its reason for ineligibleRetryDays, checking it again restarts the wait, qualifying forgets it, rows past their wait
-- are removed, and only the service role may read or write it. Runs in a transaction and rolls back, so it leaves
-- nothing behind.
\set ON_ERROR_STOP on
begin;

create temp table t (name text, ok boolean, detail text);
grant all on t to authenticated, anon, service_role;
create or replace function chk(p_name text, p_ok boolean, p_detail text default '') returns void
language sql as $$ insert into t values (p_name, coalesce(p_ok, false), p_detail); $$;
create or replace function must_fail(p_name text, p_sql text, p_like text) returns void
language plpgsql as $$
begin
  execute p_sql;
  insert into t values (p_name, false, 'did not fail');
exception when others then
  insert into t values (p_name, sqlerrm like '%' || p_like || '%', sqlerrm);
end;
$$;

insert into crawl.state (source) values ('archidekt'), ('moxfield') on conflict do nothing;

select chk('the wait is 90 days', (select value -> 'ineligibleRetryDays' = '90'::jsonb from public.app_config where key = 'archidekt'));

select public.crawl_set_ineligible('archidekt', 'test-a', 'no commander', '2026-12-01T00:00:00Z');
select public.crawl_set_ineligible('archidekt', 'test-b', 'empty deck', null);
select chk('a deck turned down is remembered with its reason',
  (select reason = 'no commander' and checked_at = now() from archidekt.ineligible_decks where source_deck_id = 'test-a'));
select chk('the crawl reads back only the decks it asks about that were turned down',
  (select (select array_agg(k order by k) from jsonb_object_keys(r) k) = array['test-a', 'test-b']
          and (r -> 'test-a' ->> 'listedUpdatedAt')::timestamptz = '2026-12-01T00:00:00Z'
          and r -> 'test-b' -> 'listedUpdatedAt' = 'null'::jsonb
     from public.crawl_ineligible_decks('archidekt', array['test-a', 'test-b', 'test-never-seen']) r));
select chk('no decks, no answer', public.crawl_ineligible_decks('archidekt', '{}') = '{}'::jsonb);

-- === the wait ===
update archidekt.ineligible_decks set checked_at = now() - interval '89 days' where source_deck_id = 'test-a';
update archidekt.ineligible_decks set checked_at = now() - interval '90 days' where source_deck_id = 'test-b';
select chk('a deck comes back after 90 days, not before',
  (select r ? 'test-a' and not r ? 'test-b' from public.crawl_ineligible_decks('archidekt', array['test-a', 'test-b']) r));
select public.crawl_set_ineligible('archidekt', 'test-a', 'not a 100-card deck', '2026-12-20T00:00:00Z');
select chk('checking a deck again keeps one row and restarts its wait',
  (select count(*) = 1 and bool_and(reason = 'not a 100-card deck' and checked_at = now()
          and listed_updated_at = '2026-12-20T00:00:00Z')
     from archidekt.ineligible_decks where source_deck_id = 'test-a'));
select chk('a row past its wait is removed',
  not exists (select 1 from archidekt.ineligible_decks where source_deck_id = 'test-b'));

select public.crawl_set_ineligible('archidekt', 'test-a', null, null);
select chk('a deck that qualifies is forgotten',
  not exists (select 1 from archidekt.ineligible_decks where source_deck_id = 'test-a'));

-- === a source without the table ===
select public.crawl_set_ineligible('moxfield', 'test-a', 'empty deck', null);
select chk('a source without the table remembers nothing',
  public.crawl_ineligible_decks('moxfield', array['test-a']) = '{}'::jsonb);
select chk('an unknown source remembers nothing',
  public.crawl_ineligible_decks('nope', array['test-a']) = '{}'::jsonb);

-- === API roles ===
set local role anon;
select must_fail('anon cannot read them', $q$select public.crawl_ineligible_decks('archidekt', '{}')$q$, 'permission denied');
select must_fail('anon cannot write them', $q$select public.crawl_set_ineligible('archidekt', 'x', 'y', null)$q$, 'permission denied');
set local role authenticated;
select must_fail('a player cannot read them', $q$select public.crawl_ineligible_decks('archidekt', '{}')$q$, 'permission denied');
select must_fail('a player cannot write them', $q$select public.crawl_set_ineligible('archidekt', 'x', 'y', null)$q$, 'permission denied');
set local role service_role;
select public.crawl_set_ineligible('archidekt', 'test-c', 'not public', null);
select chk('the crawl''s role can do both',
  public.crawl_ineligible_decks('archidekt', array['test-c']) ? 'test-c');
reset role;

select name, case when ok then 'PASS' else 'FAIL' end as result, detail from t order by ctid;
select count(*) filter (where not ok) as failures, count(*) as total from t;

rollback;
