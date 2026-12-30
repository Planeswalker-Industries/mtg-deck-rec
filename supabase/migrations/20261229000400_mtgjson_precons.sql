-- Wizards' preconstructed Commander decks, for Paste a decklist and Build from a commander (owner, 2026-12-29).
--
-- The lists come from MTGJSON's bulk deck file (MIT license), read by the worker's `sync:precons`. One row a deck, its
-- cards in arrays: a precon is always read whole and its list never changes once printed, so a row a card would only
-- cost storage. Read by everyone, written only by the worker, rows that change only.

alter type public.sync_job add value if not exists 'mtgjson_precons';

create table public.mtgjson_precons (
  -- The deck's name and set code ("we-are-the-borg-trc"): names repeat between sets, so the set is always there.
  slug text primary key check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  name text not null check (name <> ''),
  set_code text not null,
  released_on date not null,
  -- One commander, or two that share the zone. In `card_ids` too, so the arrays alone are the 100 cards.
  commander_ids integer[] not null check (cardinality(commander_ids) between 1 and 2),
  card_ids integer[] not null,
  quantities smallint[] not null,
  -- Where the list was published, as MTGJSON gives it: Wizards' own article for nearly all of them.
  source_url text check (source_url is null or source_url like 'https://%'),
  check (cardinality(card_ids) = cardinality(quantities) and cardinality(card_ids) > 0),
  check (commander_ids <@ card_ids)
);

comment on table public.mtgjson_precons is
  'Wizards'' preconstructed Commander decks from MTGJSON''s bulk deck file, one row a deck; written only by sync:precons.';

-- Newest first, for the lists players pick from.
create index mtgjson_precons_released on public.mtgjson_precons (released_on desc, slug);

alter table public.mtgjson_precons enable row level security;
revoke all on public.mtgjson_precons from public, anon, authenticated;
grant select on public.mtgjson_precons to anon, authenticated;
grant all on public.mtgjson_precons to service_role;

create policy mtgjson_precons_read on public.mtgjson_precons for select to anon, authenticated using (true);
