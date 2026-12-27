-- Rollback: make crawl_next_commanders and crawl_state again from the files named above each, then drop
-- crawl.commander_state.
--
-- A commander's place in the crawl queue has a name. The rules were spread over crawl_next_commanders' filter, groups and
-- sort, with crawl_state repeating a part; crawl.commander_state holds them now, with the settings they read. Which
-- commanders are handed out, their order and the counts are the same as before.

-- Where each commander of a source's queue stands:
--   partial        the run's time ran out mid-visit: first in line
--   never_visited  no complete visit yet
--   under_target   visited, and we hold fewer than targetDecks of its decks
--   resting        we hold enough decks, or its last visit failed: last in line, stalest first
--   not_found      the source listed no decks for it; out of line until its retry (notFoundRetryDays after the last
--                  visit), when it stands in line by the decks we hold
--   given_up       not found for notFoundGiveUpDays: never handed out again
-- waits: its list ran out before the target (exhausted), and its wait for new decks isn't over; only a deck lookup skips
-- this wait. last_try: not found again now, its next retry would land past the give-up.
create function crawl.commander_state(p_source text)
returns table (commander_card_id integer, state text, waits boolean, last_try boolean)
language sql
stable
set search_path = ''
as $$
  -- The numbers here serve a source whose app_config row sets none. A month between retries keeps a missing commander to
  -- a dozen list requests a year; ten months is long enough for a new card's decks to appear under a name Archidekt
  -- indexes late. A week between visits to an exhausted commander catches its new decks without spending a run's visits
  -- on it every day; spreading the wait over a further week gives each day's run about a seventh of them.
  with settings as (
    select coalesce((c.config->>'targetDecks')::int, 60) as target_decks,
           make_interval(days => coalesce((c.config->>'notFoundRetryDays')::int, 30)) as retry,
           make_interval(days => coalesce((c.config->>'notFoundGiveUpDays')::int, 300)) as give_up,
           make_interval(days => coalesce((c.config->>'exhaustedRetryDays')::int, 7)) as exhausted_retry,
           -- At least 1, so the modulo below never divides by zero; 1 means no spread.
           greatest(coalesce((c.config->>'exhaustedRetrySpreadDays')::int, 7), 1) as exhausted_spread
      from (select (select a.value from public.app_config a where a.key = p_source) as config) c
  )
  select q.commander_card_id,
         case
           when q.outcome = 'not_found' and coalesce(q.not_found_since, q.last_visited_at) <= now() - s.give_up
             then 'given_up'
           when q.outcome = 'not_found' and (q.last_visited_at < now() - s.retry) is not true then 'not_found'
           when q.outcome = 'partial' then 'partial'
           when q.outcome = 'failed' then 'resting'
           when q.last_visited_at is null then 'never_visited'
           when q.held_decks < s.target_decks then 'under_target'
           else 'resting'
         end,
         coalesce(q.outcome = 'exhausted'
                    and q.last_visited_at > now() - s.exhausted_retry
                                                  - make_interval(days => q.commander_card_id % s.exhausted_spread),
                  false),
         coalesce(q.not_found_since, now()) + s.give_up <= now() + s.retry
    from crawl.queue q
   cross join settings s
   where q.source = p_source;
$$;

revoke all on function crawl.commander_state(text) from public, anon, authenticated;
grant execute on function crawl.commander_state(text) to service_role;

-- As in 20261127000300_crawl_skip_malformed.sql, but crawl.commander_state says where each commander stands. Requested
-- commanders come first, then the states in the order of v_line.
create or replace function public.crawl_next_commanders(p_source text, p_run_id bigint, p_limit int)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  -- The states handed out, first in line first. not_found and given_up are not in line, whoever asks.
  v_line constant text[] := array['partial', 'never_visited', 'under_target', 'resting'];
begin
  insert into crawl.queue (source, commander_card_id)
  select distinct p_source, r.commander_card_id
    from public.commander_requests r
   where r.status in ('queued', 'checking', 'collecting')
  on conflict (source, commander_card_id) do nothing;

  return (
    select coalesce(jsonb_agg(jsonb_build_object(
             'cardId', q.commander_card_id,
             'oracleId', q.oracle_id,
             'name', q.name,
             'queryName', coalesce(q.query_name, ''),
             'heldDecks', q.held_decks,
             'visited', q.last_visited_at is not null,
             'requested', q.requested,
             -- The last visit failed: failing again says something about this commander, not about the source.
             'failedBefore', q.outcome is not distinct from 'failed',
             'notFoundSince', q.not_found_since,
             'notFoundLastTry', q.last_try
           ) order by q.requested desc, q.place, q.stale_at, q.edhrec_deck_count desc, q.last_visited_at nulls first,
                      q.commander_card_id),
           '[]'::jsonb)
      from (
        select g.*
          from (
            select t.commander_card_id, k.oracle_id, k.name, t.query_name, t.last_visited_at, t.edhrec_deck_count,
                   t.held_decks, t.not_found_since, t.outcome, s.last_try, a.requested,
                   array_position(v_line, s.state) as place,
                   -- Staleness orders only the resting; the others go most played first. A failed commander is stale
                   -- from its failed visit (crawl_finish_commander sets updated_at), not from its last full one.
                   case when s.state = 'resting'
                        then case when t.outcome = 'failed' then t.updated_at else t.last_visited_at end
                   end as stale_at
              from crawl.commander_state(p_source) s
              join crawl.queue t on t.source = p_source and t.commander_card_id = s.commander_card_id
              join public.cards k on k.id = t.commander_card_id
              cross join lateral (
                select exists (
                  select 1 from public.commander_requests r
                   where r.commander_card_id = t.commander_card_id and r.status in ('queued', 'checking', 'collecting')
                ) as requested
              ) a
             where s.state = any (v_line)
               and t.last_run_id is distinct from p_run_id
               and (a.requested
                    or (k.can_be_commander and k.legal_commander = 'legal' and k.deleted_at is null and not s.waits))
          ) g
         order by g.requested desc, g.place, g.stale_at, g.edhrec_deck_count desc, g.last_visited_at nulls first,
                  g.commander_card_id
         limit p_limit
      ) q
  );
end;
$$;

revoke all on function public.crawl_next_commanders(text, bigint, int) from public, anon, authenticated;
grant execute on function public.crawl_next_commanders(text, bigint, int) to service_role;

-- As in 20261201000100_crawl_corpus_counts.sql, but one read of the queue makes the three counts, and
-- crawl.commander_state says who is not in line. commandersNotFound counts last visits that found no decks of the
-- commander's own, whatever its place now: one whose retry is due still counts.
create or replace function public.crawl_state(p_source text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row crawl.state;
  v_queued bigint;
  v_visited bigint;
  v_not_found bigint;
begin
  insert into crawl.state (source) values (p_source) on conflict (source) do nothing;
  select * into v_row from crawl.state where source = p_source;
  select count(*) filter (where q.last_visited_at is null and s.state not in ('not_found', 'given_up')),
         count(q.last_visited_at),
         count(*) filter (where q.outcome in ('not_found', 'no_led_decks'))
    into v_queued, v_visited, v_not_found
    from crawl.commander_state(p_source) s
    join crawl.queue q on q.source = p_source and q.commander_card_id = s.commander_card_id;
  return jsonb_build_object(
    'disabled', v_row.disabled,
    'disabledReason', coalesce(v_row.disabled_reason, ''),
    'runningRunId', coalesce(v_row.running_run_id, 0),
    'clientId', coalesce(v_row.client_id, ''),
    'claimedAt', v_row.claimed_at,
    'lastDeckId', coalesce(v_row.last_deck_id, ''),
    'probeOk', v_row.probe_ok_at is not null,
    'deckCount', v_row.deck_count,
    'commandersQueued', v_queued,
    'commandersVisited', v_visited,
    'commandersNotFound', v_not_found
  );
end;
$$;

revoke all on function public.crawl_state(text) from public, anon, authenticated;
grant execute on function public.crawl_state(text) to service_role;
