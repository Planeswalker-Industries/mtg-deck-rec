-- TopDeck.gg as a deck source (T113). TopDeck's competitive EDH tournaments, read through its API with the owner's
-- written permission, feed the corpus as more decks for the top bracket; the standings are kept for a later win-rate
-- study and never shown. Nothing here changes a recommendation: `app_config.corpus.countTopdeckDecks` starts false, so
-- the stats and the precompute worker leave TopDeck decks out until the evaluation turns them on.
--
-- * topdeck.tournaments and topdeck.decks: the raw layer, as `sync:topdeck` fetched it. One row per tournament entry,
--   the deck on the entry, with its standing and record. No player names or ids are requested or kept.
-- * topdeck.unresolved_entries: entries whose hosted list names a card the catalog can't place. Their stored deck is
--   kept, and the sync reads their tournaments again after the next catalog update.
-- * crawl.decks gains a TopDeck branch, so the collator reads it like every other deck source.
-- * corpus.decks.declared_bracket: the bracket a deck's author or player declared, from any source, to check our
--   estimator against. It never scores: brackets in scoring are only our own rulings (owner 2026-10-05, reaffirmed
--   2026-12-02), and TopDeck's bracket 5 is one of those, a rule on the source, not a stored value.
-- * app_config.topdeck: the fetch settings; app_config.corpus.countTopdeckDecks: the switch, false; sync_job
--   'topdeck_entries' for its runs.

-- The fetch's runs, in sync_runs like every other source's.
alter type public.sync_job add value if not exists 'topdeck_entries';

create schema topdeck;
comment on schema topdeck is 'TopDeck.gg tournament entries as its API returned them (T113). Private: aggregates only, never shown to visitors.';

grant usage on schema topdeck to service_role;
alter default privileges in schema topdeck grant select, insert, update, delete on tables to service_role;

create table topdeck.tournaments (
  tid          text primary key,
  format       text not null,
  started_at   timestamptz not null,
  swiss_rounds smallint check (swiss_rounds >= 0),
  top_cut      smallint check (top_cut >= 0),
  players      integer not null check (players >= 0),
  fetched_at   timestamptz not null default now()
);

comment on table topdeck.tournaments is
  'TopDeck tournaments sync:topdeck read: only what the corpus and a later win-rate study need (no names, places or players).';
comment on column topdeck.tournaments.players is 'Entries in the standings, with or without a decklist.';
comment on column topdeck.tournaments.fetched_at is 'When the row last changed.';

-- sync:topdeck reads and prunes a window of start dates at a time.
create index tournaments_started_at on topdeck.tournaments (started_at);

-- The same columns as every raw deck table, so crawl.decks and the collator read it alike, then the entry's result.
create table topdeck.decks (like archidekt.decks including all);
alter table topdeck.decks
  add column tid      text not null references topdeck.tournaments (tid) on delete cascade,
  add column standing smallint not null check (standing >= 1),
  add column wins     smallint not null check (wins >= 0),
  add column draws    smallint not null check (draws >= 0),
  add column losses   smallint not null check (losses >= 0),
  add constraint decks_tid_standing_key unique (tid, standing);

comment on table topdeck.decks is
  'One TopDeck tournament entry with a full decklist, in oracle ids, and its result. Removed with its tournament, or when TopDeck stops returning it within the re-fetched window (a player''s deletion).';
comment on column topdeck.decks.source_deck_id is '<tid>:<standing>: TopDeck gives entries no id of their own that we keep.';
comment on column topdeck.decks.declared_bracket is 'Always null: TopDeck decks declare none. Our ruling for them (bracket 5) is a rule on the source.';
comment on column topdeck.decks.listed_updated_at is 'The tournament''s start: a tournament list is as of the event.';
comment on column topdeck.decks.last_updated_at is 'The tournament''s start, so the deck counts from the event''s month.';
comment on column topdeck.decks.standing is 'Final standing, 1 first, in the order TopDeck lists the standings.';

create index decks_tid on topdeck.decks (tid);

-- An entry still on TopDeck with a hosted list that names a card the catalog can't place (newer than the catalog, or
-- a name it holds twice). Not a removal: the entry's stored deck, if any, stays. The names are card names only.
create table topdeck.unresolved_entries (
  tid           text not null references topdeck.tournaments (tid) on delete cascade,
  standing      smallint not null check (standing >= 1),
  unknown_names text[] not null check (cardinality(unknown_names) >= 1),
  catalog_epoch bigint not null,
  seen_at       timestamptz not null default now(),
  primary key (tid, standing)
);

comment on table topdeck.unresolved_entries is
  'TopDeck entries whose list didn''t resolve, to retry: sync:topdeck reads their tournaments again once public.catalog_epoch() passes catalog_epoch.';
comment on column topdeck.unresolved_entries.catalog_epoch is 'public.catalog_epoch() at the last attempt.';

alter table topdeck.tournaments enable row level security;
alter table topdeck.decks enable row level security;
alter table topdeck.unresolved_entries enable row level security;

-- A new deck source adds its branch. The result columns stay in topdeck.decks.
create or replace view crawl.decks as
  select 'archidekt'::text as source, d.* from archidekt.decks d
  union all
  select 'moxfield'::text as source, d.* from moxfield.decks d
  union all
  select 'topdeck'::text as source, d.id, d.source_deck_id, d.commanders, d.card_oracle_ids, d.quantities, d.deck_size,
         d.declared_bracket, d.content_hash, d.listed_updated_at, d.last_updated_at, d.fetched_at
    from topdeck.decks d;

-- === corpus ===

alter table corpus.decks drop constraint decks_source_check;
alter table corpus.decks
  add constraint decks_source_check check (source in ('archidekt', 'moxfield', 'topdeck', 'user'));

alter table corpus.collate_state drop constraint collate_state_source_check;
alter table corpus.collate_state
  add constraint collate_state_source_check check (source in ('archidekt', 'moxfield', 'topdeck', 'user', 'edhrec', 'spellbook'));

alter table corpus.decks add column declared_bracket smallint check (declared_bracket between 1 and 5);

comment on column corpus.decks.declared_bracket is
  'The bracket the deck''s author (Archidekt, Moxfield) or player (a saved deck) declared; null when none did. Never scores: it checks our estimator only (owner 2026-10-05, reaffirmed 2026-12-02).';

-- The decks already collated get it here; the collator keeps it from now on. It is no input to the stats or the
-- serving tables, so these writes queue no commander for the precompute worker.
alter table corpus.decks disable trigger decks_dirty_on_update;

update corpus.decks c
   set declared_bracket = r.declared_bracket
  from archidekt.decks r
 where c.source = 'archidekt' and c.source_deck_id = r.source_deck_id
   and c.declared_bracket is distinct from r.declared_bracket;

update corpus.decks c
   set declared_bracket = r.declared_bracket
  from moxfield.decks r
 where c.source = 'moxfield' and c.source_deck_id = r.source_deck_id
   and c.declared_bracket is distinct from r.declared_bracket;

update corpus.decks c
   set declared_bracket = d.bracket
  from public.decks d
 where c.source = 'user' and c.user_deck_id = d.id
   and c.declared_bracket is distinct from d.bracket;

alter table corpus.decks enable trigger decks_dirty_on_update;

-- === settings ===

-- `sync:topdeck`: TopDeck allows 5 tournament searches a minute per key; one every 15 seconds stays well inside it.
-- A week of competitive EDH per search. From June 2025: before then TopDeck's entries are links to other sites'
-- lists, which are never fetched (checked 2026-12-02; TopDeck began hosting lists in June 2025). Each run re-reads
-- the last 90 days, so an entry TopDeck removed (a player's deletion) leaves within one run. Events under 16 players
-- are mostly test or casual pods. A block sets `disabledReason`; only a person clears it.
insert into public.app_config (key, value)
values ('topdeck', '{"format": "EDH", "participantMin": 16, "backfillFrom": "2025-06-01", "windowDays": 7, "resyncDays": 90, "requestIntervalMs": 15000}'::jsonb)
on conflict (key) do nothing;

-- Off until `eval:holdout` passes TopDeck decks: the stats and the precompute worker skip them while it is false.
update public.app_config
   set value = value || '{"countTopdeckDecks": false}'::jsonb, updated_at = now()
 where key = 'corpus' and not value ? 'countTopdeckDecks';
