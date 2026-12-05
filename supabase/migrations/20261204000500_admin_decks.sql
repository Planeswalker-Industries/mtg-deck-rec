-- Public deck moderation. A public deck's name and cards are on the open web; until now an admin who found one that
-- should not be (an offensive name, a report about it) could only ask its owner. These let an admin list the public
-- decks, make one private and rename one, each audited.
--
-- The list holds public decks only. A private deck is seen by no one but its owner, so there is nothing to moderate,
-- and an admin who needs one opens its owner's Decks tab, which records the look.
--
-- Neither change touches updated_at: that is the owner's last edit, which their deck list sorts by. Hiding a deck
-- does not take it out of the aggregates (include_in_corpus is the owner's), as /privacy says of every private deck.

-- Pages by (updated_at, id), newest first, along decks_public.
create function public.admin_list_decks(
  p_search text default null,
  p_before_updated timestamptz default null,
  p_before_id uuid default null,
  p_limit integer default 25
)
returns table (
  id uuid,
  code text,
  name text,
  user_id uuid,
  owner_email text,
  owner_name text,
  commander_1 integer,
  commander_2 integer,
  card_count integer,
  is_built boolean,
  created_at timestamptz,
  updated_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_limit integer := least(greatest(coalesce(p_limit, 25), 1), 200);
  v_search text := nullif(trim(coalesce(p_search, '')), '');
  -- The search as a LIKE pattern, its wildcards taken literally.
  v_like text := '%' || replace(replace(replace(v_search, '\', '\\'), '%', '\%'), '_', '\_') || '%';
begin
  perform public.require_platform_admin();

  return query
  select
    d.id, d.code, d.name, d.user_id, u.email::text, p.display_name,
    d.commander_1, d.commander_2, d.card_count, d.is_built, d.created_at, d.updated_at
  from public.decks d
  join auth.users u on u.id = d.user_id
  left join public.profiles p on p.id = d.user_id
  where d.is_public
    and (p_before_updated is null or (d.updated_at, d.id) < (p_before_updated, p_before_id))
    and (
      v_search is null
      or d.name ilike v_like
      or d.code = v_search
      or u.email ilike v_like
    )
  order by d.updated_at desc, d.id desc
  limit v_limit;
end;
$$;

revoke all on function public.admin_list_decks(text, timestamptz, uuid, integer) from public, anon;
grant execute on function public.admin_list_decks(text, timestamptz, uuid, integer) to authenticated, service_role;

-- Makes a deck private. Its owner can make it public again (moderation that sticks would need a flag the owner can't
-- clear; this is the first step). A deck that is already private changes nothing and writes no row.
create function public.admin_hide_deck(p_deck_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := public.require_platform_admin();
  v_owner uuid;
  v_code text;
begin
  -- The Public lock (other players' copies) binds the owner, not moderation: an admin can hide a copied deck.
  update public.decks d set is_public = false
  where d.id = p_deck_id and d.is_public
  returning d.user_id, d.code into v_owner, v_code;

  if v_owner is null then
    if not exists (select 1 from public.decks d where d.id = p_deck_id) then
      raise exception 'No such deck.' using errcode = 'no_data_found';
    end if;
    return;
  end if;

  insert into public.audit_log (actor, action, payload)
  values (v_actor, 'admin.deck_hide', jsonb_build_object('deck_id', p_deck_id, 'user_id', v_owner, 'code', v_code));
end;
$$;

revoke all on function public.admin_hide_deck(uuid) from public, anon;
grant execute on function public.admin_hide_deck(uuid) to authenticated, service_role;

-- Renames a deck under the same rules as the owner's rename. The row keeps the old name beside the new one, so a
-- rename can be undone from the log. Returns the name as stored.
create function public.admin_rename_deck(p_deck_id uuid, p_name text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := public.require_platform_admin();
  v_max integer := coalesce((select (value ->> 'maxNameChars')::integer from public.app_config where key = 'decks'), 80);
  v_name text := public.clean_deck_name(p_name, v_max);
  v_deck public.decks;
begin
  if v_name is null then
    raise exception 'A deck needs a name.' using errcode = 'check_violation';
  end if;

  select * into v_deck from public.decks d where d.id = p_deck_id for update;
  if v_deck.id is null then
    raise exception 'No such deck.' using errcode = 'no_data_found';
  end if;
  if v_deck.name = v_name then
    return v_name;
  end if;

  update public.decks d set name = v_name where d.id = p_deck_id;

  insert into public.audit_log (actor, action, payload)
  values (
    v_actor,
    'admin.deck_rename',
    jsonb_build_object('deck_id', p_deck_id, 'user_id', v_deck.user_id, 'code', v_deck.code, 'from', v_deck.name, 'to', v_name)
  );
  return v_name;
end;
$$;

revoke all on function public.admin_rename_deck(uuid, text) from public, anon;
grant execute on function public.admin_rename_deck(uuid, text) to authenticated, service_role;
