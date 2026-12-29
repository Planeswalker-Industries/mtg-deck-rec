-- What a collation wrote, kept in the row it writes in the same transaction as its rows.
--
-- The scores read EDHREC's pages as a prior. Pages or listings that went missing would be scored as real changes and
-- written over good rows, so a scores pass compares what corpus holds with what its collation wrote, and writes nothing
-- when they differ or when there is no record (apps/worker/src/lib/serving.ts, edhrecGap). The next collation then writes
-- the pages again.
--
-- A crawled deck gone from its raw table leaves corpus.decks through a check that reads every deck. removals_checked_at
-- bounds how long that waits: a day, whatever the catalog does (apps/worker/src/jobs/collate.ts).

alter table corpus.collate_state
  add column pages integer,
  add column listings integer,
  add column removals_checked_at timestamptz,
  add constraint collate_state_counts_together check ((pages is null) = (listings is null));

comment on column corpus.collate_state.pages is
  'EDHREC only: the pages its collation wrote, set in the transaction that wrote them. Null means unverified: nothing is scored until the pages are collated again.';
comment on column corpus.collate_state.listings is 'EDHREC only: the card rows those pages list, as pages.';
comment on column corpus.collate_state.removals_checked_at is
  'Deck sources: when decks gone from the raw table were last looked for. Null means never.';

-- Since when a commander has waited: a commander queued again keeps its first time, so the oldest is the queue's age.
alter table corpus.dirty_commanders add column queued_at timestamptz not null default now();
comment on column corpus.dirty_commanders.queued_at is 'When the commander was queued, kept when it is queued again before its scores are written.';

-- The collation standing now is taken as whole only on proof: the run that wrote it recorded the same counts the tables
-- hold. Anything else stays null, and the worker's next collation writes the pages again.
update corpus.collate_state s
set pages = r.pages, listings = r.listings
from (
  select (metrics ->> 'edhrec.commanders')::integer as pages, (metrics ->> 'edhrec.cardRows')::integer as listings, started_at, finished_at
  from public.sync_runs
  where job = 'corpus_collate' and metrics ? 'edhrec.commanders' and metrics ? 'edhrec.cardRows'
) r
where s.source = 'edhrec'
  and s.collated_at between r.started_at and r.finished_at
  and r.pages = (select count(*) from corpus.edhrec_commanders)
  and r.listings = (select count(*) from corpus.edhrec_commander_cards);
