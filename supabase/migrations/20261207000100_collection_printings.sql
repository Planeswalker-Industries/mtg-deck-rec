-- The collection page shows the printings a player owns (owner, 2026-12-07; contract v45).
--
-- 1. my_collection_entries() and shared_collection() also return each card's owned printings (printing, finish,
--    copies) and the printing the owner chose to show, so the page can show that printing's art and price.
-- 2. collection_printing_choices: the printing (and finish) a player chose for a card in the card zoom. Without one
--    the page shows the most valuable printing owned.
-- 3. collection_settings: the commander whose art heads the player's collection page (shared ones too).
--
-- Both tables are written only through the security-definer functions below, keyed on auth.uid().

create table public.collection_printing_choices (
  user_id uuid not null references auth.users (id) on delete cascade,
  card_id integer not null references public.cards (id),
  printing_id uuid not null references public.printings (id),
  finish text not null check (finish in ('nonfoil', 'foil', 'etched')),
  updated_at timestamptz not null default now(),
  primary key (user_id, card_id)
);
create index collection_printing_choices_printing on public.collection_printing_choices (printing_id);

alter table public.collection_printing_choices enable row level security;
-- No policies: only the functions below touch it.
revoke all on public.collection_printing_choices from anon, authenticated;
grant all on public.collection_printing_choices to service_role;

create table public.collection_settings (
  user_id uuid primary key references auth.users (id) on delete cascade,
  art_card_id integer references public.cards (id),
  art_printing_id uuid references public.printings (id),
  updated_at timestamptz not null default now()
);
create index collection_settings_art_printing on public.collection_settings (art_printing_id) where art_printing_id is not null;

alter table public.collection_settings enable row level security;
-- No policies: only the functions below touch it.
revoke all on public.collection_settings from anon, authenticated;
grant all on public.collection_settings to service_role;

-- A user's collection folded to one entry per card: {cardId, quantity, setCodes, printings, preferred}. `printings`
-- holds the copies per printing and finish (printingId null for copies matched by name alone); `preferred` the
-- printing chosen in the zoom, or null. Shared by my_collection_entries and shared_collection.
create function public.collection_entries_of(p_user_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'cardId', e.card_id,
        'quantity', e.quantity,
        'setCodes', e.set_codes,
        'printings', e.printings,
        'preferred', case when ch.printing_id is null then null
                          else jsonb_build_object('printingId', ch.printing_id, 'finish', ch.finish) end
      )
      order by e.card_id
    ),
    '[]'::jsonb
  )
  from (
    select
      by_printing.card_id,
      sum(by_printing.quantity)::integer as quantity,
      coalesce(array_agg(distinct by_printing.set_code) filter (where by_printing.set_code is not null), '{}') as set_codes,
      jsonb_agg(
        jsonb_build_object('printingId', by_printing.printing_id, 'finish', by_printing.finish, 'quantity', by_printing.quantity)
        order by by_printing.quantity desc, by_printing.printing_id, by_printing.finish
      ) as printings
    from (
      -- Condition and language are folded away: the page shows a printing and its finish.
      select ci.card_id, ci.printing_id, ci.finish, p.set_code, sum(ci.quantity)::integer as quantity
      from public.collection_items ci
      left join public.printings p on p.id = ci.printing_id
      where ci.user_id = p_user_id
      group by ci.card_id, ci.printing_id, ci.finish, p.set_code
    ) by_printing
    group by by_printing.card_id
  ) e
  left join public.collection_printing_choices ch on ch.user_id = p_user_id and ch.card_id = e.card_id
$$;

revoke execute on function public.collection_entries_of(uuid) from public, anon, authenticated;
grant execute on function public.collection_entries_of(uuid) to service_role;

-- Unchanged contract for callers (one jsonb array); each entry gains printings and preferred.
create or replace function public.my_collection_entries()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select case when (select auth.uid()) is null then '[]'::jsonb
              else public.collection_entries_of((select auth.uid())) end
$$;

revoke execute on function public.my_collection_entries() from public, anon;
grant execute on function public.my_collection_entries() to authenticated, service_role;

-- As before, plus each entry's printings and the owner's header art ({cardId, printingId} or null).
create or replace function public.shared_collection(p_code text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'displayName', p.display_name,
    'entries', public.collection_entries_of(s.user_id),
    'art', case when cs.art_card_id is null then null
                else jsonb_build_object('cardId', cs.art_card_id, 'printingId', cs.art_printing_id) end
  )
  from public.collection_shares s
  left join public.profiles p on p.id = s.user_id
  left join public.collection_settings cs on cs.user_id = s.user_id
  where s.code = p_code and s.is_shared
$$;

revoke execute on function public.shared_collection(text) from public;
grant execute on function public.shared_collection(text) to anon, authenticated, service_role;

-- The printing the signed-in user wants shown for a card; a null printing goes back to the default. The printing must
-- be one of that card's that the user owns in that finish.
create function public.set_collection_printing_choice(p_card_id integer, p_printing_id uuid, p_finish text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then
    raise exception 'NOT_SIGNED_IN';
  end if;
  if p_printing_id is null then
    delete from public.collection_printing_choices ch where ch.user_id = uid and ch.card_id = p_card_id;
    return;
  end if;
  if not exists (
    select 1 from public.collection_items ci
    where ci.user_id = uid and ci.card_id = p_card_id and ci.printing_id = p_printing_id and ci.finish = p_finish
  ) then
    raise exception 'PRINTING_NOT_OWNED';
  end if;
  insert into public.collection_printing_choices (user_id, card_id, printing_id, finish)
  values (uid, p_card_id, p_printing_id, p_finish)
  on conflict (user_id, card_id) do update
    set printing_id = excluded.printing_id, finish = excluded.finish, updated_at = now()
    where (public.collection_printing_choices.printing_id, public.collection_printing_choices.finish)
      is distinct from (excluded.printing_id, excluded.finish);
end;
$$;

revoke execute on function public.set_collection_printing_choice(integer, uuid, text) from public, anon;
grant execute on function public.set_collection_printing_choice(integer, uuid, text) to authenticated, service_role;

-- The signed-in user's header art: {cardId, printingId} or null when they haven't picked one.
create function public.my_collection_art()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object('cardId', cs.art_card_id, 'printingId', cs.art_printing_id)
  from public.collection_settings cs
  where cs.user_id = (select auth.uid()) and cs.art_card_id is not null
$$;

revoke execute on function public.my_collection_art() from public, anon;
grant execute on function public.my_collection_art() to authenticated, service_role;

-- Picks the header art: a card the user owns, and optionally the printing of it whose art to show. A null card goes
-- back to the default (the most valuable commander owned).
create function public.set_my_collection_art(p_card_id integer, p_printing_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then
    raise exception 'NOT_SIGNED_IN';
  end if;
  if p_card_id is not null then
    if not exists (select 1 from public.collection_items ci where ci.user_id = uid and ci.card_id = p_card_id) then
      raise exception 'CARD_NOT_OWNED';
    end if;
    if p_printing_id is not null
       and not exists (select 1 from public.printings p where p.id = p_printing_id and p.card_id = p_card_id) then
      raise exception 'PRINTING_NOT_OWNED';
    end if;
  end if;
  insert into public.collection_settings (user_id, art_card_id, art_printing_id)
  values (uid, p_card_id, case when p_card_id is null then null else p_printing_id end)
  on conflict (user_id) do update
    set art_card_id = excluded.art_card_id, art_printing_id = excluded.art_printing_id, updated_at = now()
    where (public.collection_settings.art_card_id, public.collection_settings.art_printing_id)
      is distinct from (excluded.art_card_id, excluded.art_printing_id);
end;
$$;

revoke execute on function public.set_my_collection_art(integer, uuid) from public, anon;
grant execute on function public.set_my_collection_art(integer, uuid) to authenticated, service_role;
