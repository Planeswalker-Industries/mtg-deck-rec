-- Rollback: drop function public.create_deck(uuid, boolean, text, jsonb, smallint, jsonb, jsonb, boolean); the app then
-- saves new decks through save_deck by itself.
--
-- create_deck makes a deck with the id the player's browser gave it, so sending the same save twice (Buy pressed twice, a
-- retry after a lost answer) makes one deck. save_deck can't do this for an id it doesn't find: an editor left open on a
-- deleted deck would bring it back. It stays as it is and does all the storing here.

-- Both the id and the visibility must be given: a caller that forgets the second must not publish a private deck.
create function public.create_deck(
  p_deck_id uuid,
  p_is_public boolean,
  p_name text default null,
  p_cards jsonb default '[]'::jsonb,
  p_bracket smallint default null,
  p_stat_choices jsonb default null,
  p_budget jsonb default null,
  p_competitive boolean default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  max_decks integer := coalesce((select (value ->> 'maxDecks')::integer from public.app_config where key = 'decks'), 100);
begin
  if uid is null then
    raise exception 'NOT_SIGNED_IN';
  end if;

  -- Two calls at once: the second waits here for the first, then finds its row. The name is only a stand-in until
  -- save_deck sets the real one below; nobody sees the row before this function has finished.
  insert into public.decks (id, user_id, name, is_public) values (p_deck_id, uid, 'New deck', p_is_public)
  on conflict (id) do nothing;

  if found then
    -- Counted with the new row in it, and only when there is one: saving a deck again is never refused for the limit.
    if (select count(*) from public.decks d where d.user_id = uid) > max_decks then
      raise exception 'TOO_MANY_DECKS';
    end if;
  elsif not p_is_public
    and exists (select 1 from public.decks d where d.id = p_deck_id and d.user_id = uid and d.is_public)
  then
    -- A repeat may hide the deck, by the usual rule (a deck others copied stays public), and never publishes it.
    perform public.set_deck_visibility(p_deck_id, false);
  end if;

  -- Another player's id is DECK_NOT_FOUND here, as any save to it is.
  return public.save_deck(p_deck_id, p_name, p_cards, p_bracket, p_stat_choices, p_budget, p_competitive);
end;
$$;

comment on function public.create_deck(uuid, boolean, text, jsonb, smallint, jsonb, jsonb, boolean) is
  'Makes the caller''s deck with this id, or saves over it when it is already theirs. Private from its first moment when '
  'asked; a repeat can hide it, never publish it.';

revoke all on function public.create_deck(uuid, boolean, text, jsonb, smallint, jsonb, jsonb, boolean) from public, anon;
grant execute on function public.create_deck(uuid, boolean, text, jsonb, smallint, jsonb, jsonb, boolean)
  to authenticated, service_role;
