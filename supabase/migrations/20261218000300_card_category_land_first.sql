-- A land is a land (T153): public.card_category tests Land first, as cardCategory in @mtg/core/scoring now does,
-- so Urza's Saga, an artifact land and Dryad Arbor file under land wherever one group is picked (the swap ladder's slot
-- rung here; the deck page, shopping list and scoring in TypeScript). A spell with a land back face is still its spell:
-- only the front face is read. The deckbuilder's type filter (public.card_types) is unchanged and still lists both.
--
-- cards_slot_pool is built on this function, so it is dropped first and built again over the new answers. The cards
-- whose category changes are queued for the search index, which stores card_category: the next drain re-sends them.

drop index if exists public.cards_slot_pool;

-- The same signature, so its grants stay. The list is mirrored in order by CATEGORY_PRECEDENCE in
-- packages/core/src/scoring/add.ts (scripts/check-rules.mjs, mirror card-category): the first match wins in both.
create or replace function public.card_category(p_type_line text)
returns text
language sql
immutable
set search_path = ''
as $$
  select coalesce(
    (
      select t
      from unnest(array['land', 'creature', 'planeswalker', 'battle', 'instant', 'sorcery', 'artifact', 'enchantment']) with ordinality as u(t, n)
      where lower(split_part(split_part(p_type_line, ' // ', 1), '—', 1)) like '%' || t || '%'
      order by n
      limit 1
    ),
    'artifact'
  )
$$;

-- As 20261127000500_card_page_reads.sql built it: serving_swap_candidates' slot rung reads the target's category and
-- mana value range through it.
create index cards_slot_pool on public.cards (public.card_category(type_line), mana_value)
  include (id, name, color_identity, game_changer, type_line)
  where deleted_at is null and legal_commander = 'legal' and not is_basic_land;

-- Dropping the index dropped the statistics on its expression; without them the planner guesses the rung's row counts.
analyze public.cards;

-- The changed cards (a few dozen of ~35,000), through the queue's usual upsert (20260919000200_search_index_queue.sql).
-- The only change is that Land now wins, so a card moved exactly when it files as a land now and its front face also
-- carries another card type (public.card_types, legendary aside), which it filed under before.
insert into public.search_index_queue (collection, document_id)
select 'cards', c.id::text
from public.cards c
where c.deleted_at is null
  and public.card_category(c.type_line) = 'land'
  and array_remove(array_remove(public.card_types(c.type_line), 'land'), 'legendary') <> '{}'
on conflict (collection, document_id) do update set seq = nextval('public.search_index_queue_seq'), enqueued_at = now();
