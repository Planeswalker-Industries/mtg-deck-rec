-- Buy presses, as counts and nothing else: how many browser sessions followed a store link on each UTC day, by the
-- part of the site the link sat on, the store, and whether someone was signed in. No user, visitor key, deck,
-- commander, card or timestamp is stored. The browser sends each placement and store once per session
-- (POST /api/buy-presses, behind the visitor's rate limit), so these are sessions, not presses or purchases.
-- Rows are kept indefinitely: at most 54 a day.
--
-- Rollback: drop function public.admin_buy_counts(integer); drop function public.record_buy_press(text, text, boolean);
-- drop table public.buy_counts. An app from this migration on sends presses; without the function they are dropped.

create table public.buy_counts (
  day date not null,
  -- The lists are @mtg/core's BUY_PLACEMENTS and AFFILIATE_STORES (the buy-placements and buy-stores mirrors in
  -- scripts/check-rules.mjs). A placement is the word on the link's affiliate report (Impact's subId1).
  placement text not null check (placement in ('builtPage', 'finish', 'finishUpgrades', 'deckStats', 'saveDialog', 'savedDeck', 'cardPage', 'cardPageGrid', 'commanderPage')),
  store text not null check (store in ('tcgplayer', 'manapool', 'cardkingdom')),
  signed_in boolean not null,
  sessions integer not null default 0 check (sessions >= 0),
  primary key (day, placement, store, signed_in)
);

-- Written by record_buy_press and read by admin_buy_counts only.
alter table public.buy_counts enable row level security;
revoke all on public.buy_counts from anon, authenticated;

-- Counts one session following a store link, today (UTC). The server calls it with the service role after the visitor's
-- rate limit, which is all that holds down a visitor who sends counts by hand. It is told whether someone is signed
-- in, never who.
create function public.record_buy_press(p_placement text, p_store text, p_signed_in boolean)
returns void
language sql
security definer
set search_path = ''
as $$
  -- An unknown placement or store and a missing flag are refused by the table's own constraints.
  insert into public.buy_counts as b (day, placement, store, signed_in, sessions)
  values ((now() at time zone 'utc')::date, p_placement, p_store, p_signed_in, 1)
  on conflict (day, placement, store, signed_in) do update set sessions = b.sessions + 1;
$$;

revoke execute on function public.record_buy_press(text, text, boolean) from public, anon, authenticated;
grant execute on function public.record_buy_press(text, text, boolean) to service_role;

-- The admin home's "Buy presses": the daily counts over the last p_days UTC days (today included). One jsonb value, so
-- PostgREST's row cap can't truncate it.
create function public.admin_buy_counts(p_days integer default 30)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  -- 90 days: the longest window the screens offer, as admin_step_counts.
  c_max_days constant integer := 90;
  v_days integer := least(greatest(coalesce(p_days, 30), 1), c_max_days);
  v_first date := (now() at time zone 'utc')::date - (v_days - 1);
  v_rows jsonb;
begin
  perform public.require_platform_admin();

  select coalesce(jsonb_agg(jsonb_build_object(
           'day', b.day,
           'placement', b.placement,
           'store', b.store,
           'signedIn', b.signed_in,
           'sessions', b.sessions
         ) order by b.day, b.placement, b.store, b.signed_in), '[]'::jsonb)
    into v_rows
    from public.buy_counts b
   where b.day >= v_first;

  return jsonb_build_object('days', v_days, 'rows', v_rows);
end;
$$;

revoke all on function public.admin_buy_counts(integer) from public, anon;
grant execute on function public.admin_buy_counts(integer) to authenticated, service_role;
