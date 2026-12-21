-- Play rates count a player's saved deck only through the cards its owner chose (T135; approved by the owner on
-- 2026-12-19).
--
-- 1. corpus.decks.app_placed_card_ids: a `user` deck's main cards the app placed (public.deck_cards.app_placed,
--    20261219000100), sorted, null when there are none; null for every other source (checked). The collator writes
--    it, and a change to it alone rewrites the row, which queues the deck's commanders (corpus.mark_commanders_dirty).
--    card_ids stays the whole deck: the bracket estimate, the content hash and the corpus rule read every card.
-- 2. corpus.counted_card_ids(card_ids, app_placed_card_ids): the cards a deck counts toward play rates, card_ids
--    without the marked ones, in card_ids' order. The SQL readers that count cards (card pairs, commander pairs, EASE)
--    read a deck through it; the worker's TypeScript tally subtracts the same ids (`countedCardIds` in
--    apps/worker/src/lib/corpus.ts).
--
-- Rollback: drop the function, then the column (its check goes with it).

alter table corpus.decks
  add column app_placed_card_ids integer[],
  add constraint decks_app_placed_user_only check (source = 'user' or app_placed_card_ids is null);

comment on column corpus.decks.app_placed_card_ids is
  'A player''s deck: the main cards the app placed (deck_cards.app_placed), sorted; null when none, and for every '
  'other source. Card counts leave them out (corpus.counted_card_ids); deck-level facts read card_ids whole.';

create function corpus.counted_card_ids(card_ids integer[], app_placed_card_ids integer[])
returns integer[]
language sql
immutable
parallel safe
set search_path = ''
as $$
  select case
    when app_placed_card_ids is null then card_ids
    else coalesce(
      (select array_agg(u.id order by u.ord)
       from unnest(card_ids) with ordinality as u (id, ord)
       where u.id <> all (app_placed_card_ids)),
      '{}'::integer[])
  end
$$;

comment on function corpus.counted_card_ids(integer[], integer[]) is
  'The cards a corpus deck counts toward play rates: card_ids without app_placed_card_ids, in card_ids'' order.';

-- As corpus.decks: the worker's roles only; no API role reads the corpus schema.
revoke all on function corpus.counted_card_ids(integer[], integer[]) from public, anon, authenticated;
grant execute on function corpus.counted_card_ids(integer[], integer[]) to service_role;
