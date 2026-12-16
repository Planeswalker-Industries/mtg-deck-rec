-- Deck stats targets per bracket (T143).
--
-- commander_band_stats holds each commander key's deck shape per bracket group, beside commander_stats' overall shape:
-- low, mid and high hold the key's counted decks by our estimate (the same decks as commander_stats.bracket_counts),
-- cedh holds the key's TopDeck.gg decks, counted or not (as T139's cedh card counts). Written only by aggregate:corpus
-- and the precompute's per-commander pass (shared mergeKeyStats), diff-only; a group that loses all its decks loses its
-- row. At most four rows per key. The app reads it only with app_config.scoring.corpus.bandTargets on.

create table public.commander_band_stats (
  commander_key_id integer not null references public.commander_keys (id) on delete cascade,
  band text not null check (band in ('low', 'mid', 'high', 'cedh')),
  deck_count integer not null check (deck_count > 0),
  role_profile jsonb not null default '{}'::jsonb,
  curve_profile jsonb not null default '{}'::jsonb,
  type_profile jsonb not null default '{}'::jsonb,
  land_count real not null,
  basic_land_count real not null,
  computed_at timestamptz not null default now(),
  primary key (commander_key_id, band)
);

comment on table public.commander_band_stats is
  'Each commander key''s deck shape per bracket group (T143): low 1-2, mid 3, high 4-5 of the counted decks by our '
  'estimate, cedh of the key''s TopDeck decks. Written diff-only by aggregate:corpus and the per-commander pass.';
comment on column public.commander_band_stats.commander_key_id is 'The commander key (commander_keys.id).';
comment on column public.commander_band_stats.band is
  'The bracket group (BRACKET_BANDS): low, mid and high of the counted decks, cedh of the TopDeck decks.';
comment on column public.commander_band_stats.deck_count is 'The group''s decks; a group without decks has no row.';
comment on column public.commander_band_stats.role_profile is
  'Cards per deck in each tracked role tag (uuid), over the group''s decks, as commander_stats.role_profile.';
comment on column public.commander_band_stats.curve_profile is
  'Nonland cards per deck at each mana value (''0'' to ''7''), over the group''s decks, as commander_stats.curve_profile.';
comment on column public.commander_band_stats.type_profile is
  'Nonland cards per deck of each counted card type, over the group''s decks, as commander_stats.type_profile.';
comment on column public.commander_band_stats.land_count is 'Lands per deck in the group, basics included.';
comment on column public.commander_band_stats.basic_land_count is 'Basic lands per deck in the group.';
comment on column public.commander_band_stats.computed_at is 'When the row last changed.';

-- Public reference data, like commander_stats; writes come only from the worker's service connection.
alter table public.commander_band_stats enable row level security;
create policy public_read on public.commander_band_stats for select to anon, authenticated using (true);

revoke all on public.commander_band_stats from anon, authenticated;
grant select on public.commander_band_stats to anon, authenticated;
grant all on public.commander_band_stats to service_role;
