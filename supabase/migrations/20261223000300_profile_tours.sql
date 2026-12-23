-- Tutorials kept with the account (owner approved 2026-12-23), so a finished tour stays finished on every device.
--
--  * profiles.tours_seen: the ids of the tours the player finished or skipped (`apps/web/src/lib/tours.ts`). Seen means
--    seen by id: a tour whose steps or words change later does not come back. Ids of retired tours stay and do no harm.
--  * profiles.tours_on: the Tutorials switch. Null until the player sets it on their account page; until then each
--    browser keeps its own setting.
--
-- The player reads both from their own row (own_profile_read). Writes go through the two functions below, keyed on
-- auth.uid(), and touch the row only when something changes. Safe to run again.

alter table public.profiles
  add column if not exists tours_seen text[] not null default '{}'
    constraint profiles_tours_seen_check check (cardinality(tours_seen) <= 64 and array_position(tours_seen, null) is null),
  add column if not exists tours_on boolean;

comment on column public.profiles.tours_seen is
  'Ids of the tutorials the player finished or skipped, on any device. Emptied when they turn tutorials on again.';
comment on column public.profiles.tours_on is
  'The Tutorials switch: true on, false off, null until the player sets it.';

-- Adds tours to the ones the signed-in player has seen; an id already there is left alone, and no new id is no write.
create or replace function public.add_my_tours_seen(p_ids text[])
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
  if p_ids is null or cardinality(p_ids) > 64
     or exists (select 1 from unnest(p_ids) as i(id) where id is null or id !~ '^[a-z][a-z0-9-]{0,39}$') then
    raise exception 'INVALID_TOUR' using errcode = '23514';
  end if;
  update public.profiles p
     set tours_seen = p.tours_seen || array(
           select distinct i.id from unnest(p_ids) as i(id) where i.id <> all (p.tours_seen) order by i.id
         ),
         updated_at = now()
   where p.id = uid
     and not p_ids <@ p.tours_seen;
end;
$$;

revoke execute on function public.add_my_tours_seen(text[]) from public, anon;
grant execute on function public.add_my_tours_seen(text[]) to authenticated, service_role;

-- The Tutorials switch. On also empties the seen list, so every tour shows again, on every device.
create or replace function public.set_my_tours_on(p_on boolean)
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
  if p_on is null then
    raise exception 'INVALID_SWITCH' using errcode = '23514';
  end if;
  update public.profiles p
     set tours_on = p_on,
         tours_seen = case when p_on then '{}'::text[] else p.tours_seen end,
         updated_at = now()
   where p.id = uid
     and (p.tours_on is distinct from p_on or (p_on and cardinality(p.tours_seen) > 0));
end;
$$;

revoke execute on function public.set_my_tours_on(boolean) from public, anon;
grant execute on function public.set_my_tours_on(boolean) to authenticated, service_role;
