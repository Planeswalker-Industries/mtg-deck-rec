-- Store prices for the Buy dropdown (owner approved 2026-12-20). Spell Chasm links to three stores: TCGplayer, whose
-- prices are Scryfall's estimates on public.printings, and Mana Pool and Card Kingdom, whose published price lists the
-- worker reads every hour (`sync:store-prices`).
--
--  * profiles.affiliate_preferred: the store a signed-in player last picked in the Buy dropdown. Null until they pick
--    one; then the dropdown opens on it. Set through set_my_affiliate_preferred, read through my_affiliate_preferred.
--  * store_prices: per card, the lowest price of an in-stock, non-foil English printing at Mana Pool or Card Kingdom,
--    and that printing's product page there (T156: a single card's Buy links to it). Written only by the worker, rows
--    that change only; a card out of stock has no row.
--  * serving_store_prices: those prices for the cards in a cart, with each store's as-of time (its last successful
--    sync's own date), so the app can total a cart per store and see which cards a store lacks.
--
-- Nothing here changes which cards are suggested or how they rank: these prices only total a cart.

alter type public.sync_job add value if not exists 'manapool_prices';
alter type public.sync_job add value if not exists 'cardkingdom_prices';

-- ---------------------------------------------------------------------------
-- The player's store
-- ---------------------------------------------------------------------------

alter table public.profiles
  add column affiliate_preferred text
  check (affiliate_preferred in ('tcgplayer', 'manapool', 'cardkingdom'));

comment on column public.profiles.affiliate_preferred is
  'The store the player last picked in the Buy dropdown (tcgplayer, manapool, cardkingdom); null until they pick one.';

-- The signed-in player's store, or null when they haven't picked one (or are signed out).
create function public.my_affiliate_preferred()
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select p.affiliate_preferred from public.profiles p where p.id = (select auth.uid())
$$;

revoke execute on function public.my_affiliate_preferred() from public, anon;
grant execute on function public.my_affiliate_preferred() to authenticated, service_role;

-- Remembers the store the signed-in player picked; writes only when it changes.
create function public.set_my_affiliate_preferred(p_store text)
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
  if p_store is null or p_store not in ('tcgplayer', 'manapool', 'cardkingdom') then
    raise exception 'UNKNOWN_STORE' using errcode = '23514';
  end if;
  update public.profiles
     set affiliate_preferred = p_store, updated_at = now()
   where id = uid
     and affiliate_preferred is distinct from p_store;
end;
$$;

revoke execute on function public.set_my_affiliate_preferred(text) from public, anon;
grant execute on function public.set_my_affiliate_preferred(text) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Prices
-- ---------------------------------------------------------------------------

create table public.store_prices (
  store text not null check (store in ('manapool', 'cardkingdom')),
  card_id integer not null references public.cards (id) on delete cascade,
  usd numeric(10, 2) not null check (usd >= 0),
  -- The cheapest printing's page on the store's own site, as the worker checked it; null when the list gave none.
  url text,
  primary key (store, card_id),
  check (url is null
         or (store = 'manapool' and url like 'https://manapool.com/%')
         or (store = 'cardkingdom' and url like 'https://www.cardkingdom.com/%'))
);

comment on table public.store_prices is
  'Per card, the lowest price of an in-stock non-foil English printing at each store, with that printing''s product page; written only by sync:store-prices.';

alter table public.store_prices enable row level security;
revoke all on public.store_prices from public, anon, authenticated;
grant all on public.store_prices to service_role;

-- The prices of these cards at each store, read once per cart:
--   {"stores": [{"store": "cardkingdom", "asOf": "…", "prices": [{"cardId": 1, "usd": 0.35, "url": "https://…"}, …]}, …]}
-- Every store is listed, with asOf null and no prices before its first sync. A card a store lacks has no entry.
-- Only a deck's worth of ids is read (`app_config.serving_limits.deckCards`), whatever a caller sends. The job names
-- are cast when the function runs, not here: the enum values are added in this same transaction.
create function public.serving_store_prices(p_card_ids integer[])
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with asked as (
    select (p_card_ids)[1:(select (value ->> 'deckCards')::integer from public.app_config where key = 'serving_limits')] as ids
  )
  select jsonb_build_object('stores', jsonb_agg(
    jsonb_build_object(
      'store', s.store,
      'asOf', (select max(r.source_updated_at)
                 from public.sync_runs r
                where r.job = s.job::public.sync_job and r.status = 'succeeded'),
      'prices', coalesce((select jsonb_agg(jsonb_build_object('cardId', sp.card_id, 'usd', sp.usd, 'url', sp.url) order by sp.card_id)
                            from public.store_prices sp
                           where sp.store = s.store
                             and sp.card_id = any((select a.ids from asked a)::integer[])), '[]'::jsonb)
    ) order by s.store))
  from (values ('cardkingdom', 'cardkingdom_prices'), ('manapool', 'manapool_prices')) as s (store, job)
$$;

revoke execute on function public.serving_store_prices(integer[]) from public;
grant execute on function public.serving_store_prices(integer[]) to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- The worker's schedule, and the stores' switches
-- ---------------------------------------------------------------------------

-- A store that refuses us (401 or 403) is switched off: the worker sets `<store>.disabledReason` here and fetches
-- nothing from it until a person clears the reason (CLAUDE.md, fetching public data). Both stores start on.
insert into public.app_config (key, value) values ('store_prices', '{}'::jsonb) on conflict (key) do nothing;

-- Hourly: Card Kingdom asks that its list be downloaded at most once an hour, and Mana Pool's export is usually under
-- an hour old. A value already set wins over the default.
update public.app_config
   set value = jsonb_build_object('storePricesEveryMinutes', 60) || value,
       updated_at = now()
 where key = 'worker'
   and not value ? 'storePricesEveryMinutes';
