-- Deck Assemble (T110), part 1: where a copy came from.
--
-- decks.copied_from: the deck a copy was made from, for a copy's Changelog link, the Public lock and the builders count
-- (20261130000200). duplicate_deck writes it for the owner's own copies; copy_deck (20261130000200) for another
-- player's. Deleting the source sets it null and leaves the copy whole.
-- decks.copied_from_player: the copy was made from another player's deck. It stays true once the source is deleted, so
-- the Changelog can say the deck was cloned from a deleted one.
-- decks.family_id: the deck a line of copies started from, null on that deck itself (its family is its own id). Every
-- copy, and every copy of a copy, carries it, so the copy family the collection's availability ignores survives the
-- delete of any deck in it. It's a label, not a reference: once that deck is deleted it points at nothing.

alter table public.decks add column copied_from uuid references public.decks (id) on delete set null;
alter table public.decks add column copied_from_player boolean not null default false;
alter table public.decks add column family_id uuid;

comment on column public.decks.copied_from is
  'The deck this one was copied from (copy_deck, duplicate_deck). Null for an original, or once that deck is deleted.';
comment on column public.decks.copied_from_player is
  'Copied from another player''s deck (copy_deck). Stays true after the source is deleted.';
comment on column public.decks.family_id is
  'The deck this line of copies started from; null on that deck. Kept after any deck in the line is deleted.';

-- The Public lock looks copies up by their source.
create index decks_copied_from on public.decks (copied_from) where copied_from is not null;

-- Identical to 20261115000200_deck_budgets.sql apart from copied_from and family_id. The owner's own copy joins the
-- copy family, so a duplicate of a built deck doesn't treat that deck's cards as taken; it neither counts as a build
-- nor locks Public.
create or replace function public.duplicate_deck(p_deck_id uuid, p_name text default null)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  config jsonb := coalesce((select value from public.app_config where key = 'decks'), '{}'::jsonb);
  max_decks integer := coalesce((config ->> 'maxDecks')::integer, 100);
  max_name integer := coalesce((config ->> 'maxNameChars')::integer, 80);
  source public.decks;
  new_id uuid;
begin
  if uid is null then
    raise exception 'NOT_SIGNED_IN';
  end if;
  select * into source from public.decks d where d.id = p_deck_id and d.user_id = uid;
  if source.id is null then
    raise exception 'DECK_NOT_FOUND';
  end if;
  if (select count(*) from public.decks d where d.user_id = uid) >= max_decks then
    raise exception 'TOO_MANY_DECKS';
  end if;

  insert into public.decks (user_id, name, is_public, commander_1, commander_2, color_identity, card_count, bracket, include_in_corpus, stat_choices, copied_from, family_id)
  values (
    uid,
    coalesce(public.clean_deck_name(p_name, max_name), public.clean_deck_name(left(source.name, max_name - 7) || ' (copy)', max_name)),
    source.is_public, source.commander_1, source.commander_2, source.color_identity, source.card_count, source.bracket, source.include_in_corpus,
    source.stat_choices, source.id, coalesce(source.family_id, source.id)
  )
  returning id into new_id;

  insert into public.deck_cards (deck_id, card_id, section, quantity)
  select new_id, dc.card_id, dc.section, dc.quantity from public.deck_cards dc where dc.deck_id = p_deck_id;

  -- The source is the caller's own deck (checked above), so its budget comes along.
  insert into public.deck_budgets (deck_id, card_cap_usd, spend_usd)
  select new_id, b.card_cap_usd, b.spend_usd from public.deck_budgets b where b.deck_id = p_deck_id;

  return new_id;
end;
$$;

revoke all on function public.duplicate_deck(uuid, text) from public, anon;
grant execute on function public.duplicate_deck(uuid, text) to authenticated;
