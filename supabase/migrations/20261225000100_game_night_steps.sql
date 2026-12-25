-- Game Night's four steps: a host deals a table of decks and saves it, a guest opens its link and picks a deck. Counted as
-- the other steps are (20261224000200_step_counts.sql): sessions per UTC day, with no player, deck or table. At most 48
-- rows a day instead of 32.
--
-- Rollback: delete from public.step_counts where step in ('game_night_dealt', 'game_night_saved', 'game_night_opened',
-- 'seat_picked'); then put back the eight-step check. An app that sends the four to the old check loses only the counts.

alter table public.step_counts drop constraint step_counts_step_check;
-- The list is @mtg/core's PLAYER_STEPS (the player-steps mirror in scripts/check-rules.mjs).
alter table public.step_counts add constraint step_counts_step_check
  check (step in ('discover_opened', 'import_started', 'import_succeeded', 'matches_viewed', 'commander_selected', 'build_finished', 'deck_saved', 'collection_returned', 'game_night_dealt', 'game_night_saved', 'game_night_opened', 'seat_picked'));
