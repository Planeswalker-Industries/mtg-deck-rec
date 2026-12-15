-- The Game Changer list at /admin/game-changers (T141). Platform admins read the list with its mismatches against
-- Scryfall's flag, and add, recategorise or remove one card at a time. Each edit writes game_changer_cards and runs
-- apply_game_changers() in the same transaction, so cards.game_changer never stands apart from the list.

-- Every category, every listed card (with who changed it last) and the cards where our list and Scryfall's flag
-- disagree, in both directions. One jsonb value, so PostgREST's row cap can't cut the list short.
create function public.admin_game_changers()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.require_platform_admin();

  return jsonb_build_object(
    'categories', coalesce(
      (select jsonb_agg(jsonb_build_object('key', k.key, 'name', k.name) order by k.sort) from public.game_changer_categories k),
      '[]'::jsonb),
    'cards', coalesce(
      (select jsonb_agg(jsonb_build_object(
          'card_id', g.card_id,
          'category_key', g.category_key,
          'source_url', g.source_url,
          'updated_at', g.updated_at,
          'updated_by_email', u.email,
          'scryfall_game_changer', c.scryfall_game_changer
        ) order by c.name)
       from public.game_changer_cards g
       join public.cards c on c.id = g.card_id
       left join auth.users u on u.id = g.updated_by),
      '[]'::jsonb),
    -- Flagged by Scryfall but not on our list (live cards only: a removed printing's flag means nothing).
    'scryfall_only', coalesce(
      (select jsonb_agg(c.id order by c.name)
       from public.cards c
       where c.scryfall_game_changer and c.deleted_at is null
         and not exists (select 1 from public.game_changer_cards g where g.card_id = c.id)),
      '[]'::jsonb)
  );
end;
$$;

revoke execute on function public.admin_game_changers() from public, anon;
grant execute on function public.admin_game_changers() to authenticated, service_role;

-- Puts one card on the list in a category, moves it to another, or (category null) takes it off; refused before the
-- first import. Records the admin as
-- updated_by and clears source_url (an admin edit is not Wizards' list), writes an audit row when something changed,
-- and applies the list to cards.game_changer. Returns whether the list changed.
create function public.admin_set_game_changer(p_card_id integer, p_category text default null)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := public.require_platform_admin();
  v_before text;
  v_changed boolean := false;
begin
  if not exists (select 1 from public.cards where id = p_card_id and deleted_at is null) then
    raise exception 'No such card.' using errcode = 'no_data_found';
  end if;
  if p_category is not null and not exists (select 1 from public.game_changer_categories where key = p_category) then
    raise exception 'No such category.' using errcode = 'check_violation';
  end if;
  -- Until Wizards' list is imported, cards.game_changer still holds Scryfall's flags, and applying a list of one card
  -- would clear every other. (A list emptied by removing its last card has cleared every flag, so adds work again.)
  if not exists (select 1 from public.game_changer_cards) and exists (select 1 from public.cards where game_changer) then
    raise exception 'Import Wizards'' list first (cli import:game-changers).' using errcode = 'check_violation';
  end if;

  select category_key into v_before from public.game_changer_cards where card_id = p_card_id for update;

  if p_category is null then
    delete from public.game_changer_cards where card_id = p_card_id;
    v_changed := found;
  else
    insert into public.game_changer_cards as g (card_id, category_key, source_url, updated_at, updated_by)
    values (p_card_id, p_category, null, now(), v_actor)
    on conflict (card_id) do update
      set category_key = excluded.category_key, source_url = null, updated_at = now(), updated_by = v_actor
      where g.category_key is distinct from excluded.category_key;
    v_changed := found;
  end if;

  if v_changed then
    insert into public.audit_log (actor, action, payload)
    values (
      v_actor,
      case when p_category is null then 'admin.game_changer_remove' else 'admin.game_changer_set' end,
      jsonb_build_object('card_id', p_card_id, 'from', v_before, 'to', p_category)
    );
    perform public.apply_game_changers();
  end if;
  return v_changed;
end;
$$;

revoke execute on function public.admin_set_game_changer(integer, text) from public, anon;
grant execute on function public.admin_set_game_changer(integer, text) to authenticated, service_role;
