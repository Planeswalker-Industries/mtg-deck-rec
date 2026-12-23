-- Tokens and emblems in a player's collection (owner, 2026-12-23).
--
-- They live in two tables of their own, not in cards and printings: everything that reads cards (decks, search, name
-- matching, recommendations, collection totals) must never see a token, and with separate tables it can't.
--
-- 1. token_printings: the catalog, filled by sync:printings. Every token keeps its exact printing and that printing's
--    images. No prices: a token is worth nothing in any total.
-- 2. collection_tokens: the copies a player owns, written only by commit_collection_import.
-- 3. resolve_collection_rows matches a row to a token by Scryfall id, TCGplayer id, or set and number, after the same
--    kind of card match, and never by name. Until sync:printings has filled the catalog it answers as before.

create table public.token_printings (
  id uuid primary key, -- the Scryfall card id
  name text not null,
  type_line text not null,
  set_code text not null, -- upper case, as printings
  collector_number text not null,
  finishes text[] not null,
  tcgplayer_id integer, -- for matching only, never a link
  images jsonb not null, -- CardImages: front, and back for a two-faced token
  content_hash bytea not null,
  deleted_at timestamptz
);
create index token_printings_set_cn on public.token_printings (set_code, collector_number) where deleted_at is null;
create index token_printings_tcgplayer on public.token_printings (tcgplayer_id) where tcgplayer_id is not null;

alter table public.token_printings enable row level security;
create policy public_read on public.token_printings for select to anon, authenticated using (true);
revoke all on public.token_printings from anon, authenticated;
grant select on public.token_printings to anon, authenticated;
grant all on public.token_printings to service_role;

create table public.collection_tokens (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  token_printing_id uuid not null references public.token_printings (id),
  finish text not null check (finish in ('nonfoil', 'foil', 'etched')),
  condition text not null check (char_length(condition) between 1 and 32),
  lang text not null check (char_length(lang) between 1 and 8),
  quantity integer not null check (quantity between 1 and 100000),
  updated_at timestamptz not null default now(),
  unique (user_id, token_printing_id, finish, condition, lang)
);

alter table public.collection_tokens enable row level security;
create policy own_collection_tokens_read on public.collection_tokens for select to authenticated
  using (user_id = (select auth.uid()));
create policy own_collection_tokens_delete on public.collection_tokens for delete to authenticated
  using (user_id = (select auth.uid()));
revoke all on public.collection_tokens from anon, authenticated;
grant select, delete on public.collection_tokens to authenticated;
grant all on public.collection_tokens to service_role;

-- A staged row is a card or a token. No foreign key, as card_id has none here: the commit joins the catalog.
alter table public.collection_import_rows
  alter column card_id drop not null,
  add column token_printing_id uuid,
  add constraint collection_import_rows_one_target check (num_nonnulls(card_id, token_printing_id) = 1);

-- A token match has no card_id: printing_id holds the token's id and `via` starts with token_.
create or replace function public.resolve_collection_rows(p_rows jsonb)
returns table (row_no integer, card_id integer, printing_id uuid, lang text, finishes text[], via text, set_code text)
language sql
stable
security definer
set search_path = ''
as $$
  with input as (
    select
      r."rowNo" as row_no,
      case when r."scryfallId" ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then r."scryfallId"::uuid end as scryfall_id,
      r."tcgplayerId" as tcgplayer_id,
      upper(nullif(trim(r."setCode"), '')) as set_code,
      nullif(trim(r."collectorNumber"), '') as collector_number,
      lower(nullif(trim(r."lang"), '')) as lang,
      nullif(r."nameNormalized", '') as name_normalized
    from jsonb_to_recordset(p_rows) as r(
      "rowNo" integer, "scryfallId" text, "tcgplayerId" integer, "setCode" text, "collectorNumber" text, "lang" text, "nameNormalized" text
    )
  ),

  -- 1. Scryfall id. One printing or none, so no tie to break.
  by_scryfall_id as (
    select i.row_no, p.card_id, p.id as printing_id, p.lang, p.finishes, p.set_code
    from input i
    join public.printings p on p.id = i.scryfall_id and p.deleted_at is null
    where i.scryfall_id is not null
  ),
  -- A token's id counts before set and number: an app may file a token under the main set's code.
  token_by_scryfall_id as (
    select i.row_no, t.id as printing_id, coalesce(i.lang, 'en') as lang, t.finishes, t.set_code
    from input i
    join public.token_printings t on t.id = i.scryfall_id and t.deleted_at is null
    where i.scryfall_id is not null and not exists (select 1 from by_scryfall_id m where m.row_no = i.row_no)
  ),
  after_scryfall_id as (
    select i.* from input i
    where not exists (select 1 from by_scryfall_id m where m.row_no = i.row_no)
      and not exists (select 1 from token_by_scryfall_id m where m.row_no = i.row_no)
  ),

  -- 2. TCGplayer id, either the normal or the etched one. English wins when both languages carry the id.
  by_tcgplayer_id as (
    select distinct on (i.row_no) i.row_no, p.card_id, p.id as printing_id, p.lang, p.finishes, p.set_code
    from after_scryfall_id i
    join public.printings p
      on (p.tcgplayer_id = i.tcgplayer_id or p.tcgplayer_etched_id = i.tcgplayer_id) and p.deleted_at is null
    where i.tcgplayer_id is not null
    order by i.row_no, (p.lang = 'en') desc, p.id
  ),
  token_by_tcgplayer_id as (
    select distinct on (i.row_no) i.row_no, t.id as printing_id, coalesce(i.lang, 'en') as lang, t.finishes, t.set_code
    from after_scryfall_id i
    join public.token_printings t on t.tcgplayer_id = i.tcgplayer_id and t.deleted_at is null
    where i.tcgplayer_id is not null and not exists (select 1 from by_tcgplayer_id m where m.row_no = i.row_no)
    order by i.row_no, t.id
  ),
  after_tcgplayer_id as (
    select i.* from after_scryfall_id i
    where not exists (select 1 from by_tcgplayer_id m where m.row_no = i.row_no)
      and not exists (select 1 from token_by_tcgplayer_id m where m.row_no = i.row_no)
  ),

  -- 3. Set, collector number and the language the row named. `distinct on` only breaks a tie between printings that
  -- agree on all three, which the catalog does not have; it keeps one row per input row either way.
  by_set_cn_lang as (
    select distinct on (i.row_no) i.row_no, p.card_id, p.id as printing_id, p.lang, p.finishes, p.set_code
    from after_tcgplayer_id i
    join public.printings p
      on p.set_code = i.set_code and p.collector_number = i.collector_number and p.lang = i.lang and p.deleted_at is null
    where i.set_code is not null and i.collector_number is not null and i.lang is not null
    order by i.row_no, p.id
  ),
  after_set_cn_lang as (
    select i.* from after_tcgplayer_id i
    where not exists (select 1 from by_set_cn_lang m where m.row_no = i.row_no)
  ),

  -- 4. Set and collector number alone, the row's own language first, then English. Printings are English only
  -- since 20260921000200, so the language returned is the row's when it named one.
  by_set_cn as (
    select distinct on (i.row_no) i.row_no, p.card_id, p.id as printing_id, coalesce(i.lang, p.lang) as lang, p.finishes, p.set_code
    from after_set_cn_lang i
    join public.printings p
      on p.set_code = i.set_code and p.collector_number = i.collector_number and p.deleted_at is null
    where i.set_code is not null and i.collector_number is not null
    order by i.row_no, (p.lang = i.lang) desc nulls last, (p.lang = 'en') desc, p.id
  ),
  token_by_set_cn as (
    select distinct on (i.row_no) i.row_no, t.id as printing_id, coalesce(i.lang, 'en') as lang, t.finishes, t.set_code
    from after_set_cn_lang i
    join public.token_printings t on t.set_code = i.set_code and t.collector_number = i.collector_number and t.deleted_at is null
    where i.set_code is not null and i.collector_number is not null
      and not exists (select 1 from by_set_cn m where m.row_no = i.row_no)
    order by i.row_no, t.id
  ),
  -- A row whose set holds tokens and no card is a token we don't have: its name must not match a card's.
  after_set_cn as (
    select i.* from after_set_cn_lang i
    where not exists (select 1 from by_set_cn m where m.row_no = i.row_no)
      and not exists (select 1 from token_by_set_cn m where m.row_no = i.row_no)
      and (
        not exists (select 1 from public.token_printings t where t.set_code = i.set_code and t.deleted_at is null)
        or exists (select 1 from public.printings p where p.set_code = i.set_code and p.deleted_at is null)
      )
  ),

  -- 5. The name alone, cards only: a token's name often equals a card's. Only the rows nothing else matched are looked up, which also keeps the trigram fallback
  -- inside `resolve_card_names` off names that were already resolved to an exact printing.
  names as (
    select n.input, n.card_id
    from public.resolve_card_names(array(select distinct i.name_normalized from after_set_cn i where i.name_normalized is not null)) n
    where n.rank = 1 and (n.via <> 'fuzzy' or n.score >= 0.99)
  ),
  by_name as (
    select distinct on (i.row_no) i.row_no, n.card_id, null::uuid as printing_id, i.lang, null::text[] as finishes, null::text as set_code
    from after_set_cn i
    join names n on n.input = i.name_normalized
    order by i.row_no, n.card_id
  )

  select row_no, card_id, printing_id, lang, finishes, 'scryfall_id'::text as via, set_code from by_scryfall_id
  union all
  select row_no, card_id, printing_id, lang, finishes, 'tcgplayer_id', set_code from by_tcgplayer_id
  union all
  select row_no, card_id, printing_id, lang, finishes, 'set_cn_lang', set_code from by_set_cn_lang
  union all
  select row_no, card_id, printing_id, lang, finishes, 'set_cn', set_code from by_set_cn
  union all
  select row_no, card_id, printing_id, lang, finishes, 'name_only', set_code from by_name
  union all
  select row_no, null::integer, printing_id, lang, finishes, 'token_scryfall_id', set_code from token_by_scryfall_id
  union all
  select row_no, null::integer, printing_id, lang, finishes, 'token_tcgplayer_id', set_code from token_by_tcgplayer_id
  union all
  select row_no, null::integer, printing_id, lang, finishes, 'token_set_cn', set_code from token_by_set_cn
$$;

create or replace function public.save_collection_rows(p_import_id bigint, p_rows jsonb)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  max_rows integer := coalesce((select (value ->> 'maxImportRows')::integer from public.app_config where key = 'collections'), 50000);
  batch_size integer := jsonb_array_length(p_rows);
  import_rows integer;
  staged integer;
begin
  if uid is null then
    raise exception 'NOT_SIGNED_IN';
  end if;
  if batch_size > 2000 then
    raise exception 'COLLECTION_TOO_LARGE';
  end if;

  -- Also locks the import, so its batches and its commit run one at a time.
  update public.collection_imports i
  set rows_total = i.rows_total + batch_size
  where i.id = p_import_id and i.user_id = uid and i.status = 'open'
  returning i.rows_total into import_rows;
  if import_rows is null then
    raise exception 'IMPORT_NOT_OPEN';
  end if;
  if import_rows > max_rows then
    raise exception 'COLLECTION_TOO_LARGE';
  end if;

  insert into public.collection_import_rows (import_id, card_id, token_printing_id, printing_id, finish, condition, lang, quantity)
  select
    p_import_id,
    r."cardId",
    r."tokenPrintingId",
    r."printingId",
    coalesce(nullif(r.finish, ''), 'nonfoil'),
    coalesce(nullif(trim(r.condition), ''), 'NM'),
    lower(coalesce(nullif(trim(r.lang), ''), 'en')),
    least(r.quantity, 100000)
  from jsonb_to_recordset(p_rows) as r("cardId" integer, "tokenPrintingId" uuid, "printingId" uuid, finish text, condition text, lang text, quantity integer)
  where num_nonnulls(r."cardId", r."tokenPrintingId") = 1 and r.quantity > 0;
  get diagnostics staged = row_count;
  return staged;
end;
$$;

-- The card statements are those of 20261010000100; the token block after them follows the same rules.
create or replace function public.commit_collection_import(p_import_id bigint)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  -- Most copies one entry holds, and the entry limit when app_config sets none.
  quantity_cap_copies constant integer := 100000;
  default_max_entries_count constant integer := 100000;
  uid uuid := auth.uid();
  max_entries integer := coalesce((select (value ->> 'maxEntries')::integer from public.app_config where key = 'collections'), default_max_entries_count);
  import_mode text;
begin
  if uid is null then
    raise exception 'NOT_SIGNED_IN';
  end if;
  -- Shared with hand edits, before any collection read/write. The import row
  -- update also serialises commit against staging batches and repeat commits.
  perform pg_advisory_xact_lock(hashtextextended(uid::text, 0));
  update public.collection_imports i
  set status = 'committed', committed_at = now()
  where i.id = p_import_id and i.user_id = uid and i.status = 'open'
  returning i.mode into import_mode;
  if import_mode is null then
    raise exception 'IMPORT_NOT_OPEN';
  end if;
  if import_mode = 'replace' then
    delete from public.collection_items ci
    where ci.user_id = uid and not exists (
      select 1 from public.collection_import_rows r
      join public.cards c on c.id = r.card_id
      left join public.printings p on p.id = r.printing_id and p.card_id = r.card_id
      where r.import_id = p_import_id and r.card_id = ci.card_id
        and p.id is not distinct from ci.printing_id
        and r.finish = ci.finish and r.condition = ci.condition and r.lang = ci.lang
    );
  end if;
  with normalized as materialized (
    select r.card_id, p.id as printing_id, r.finish, r.condition, r.lang,
      least(sum(r.quantity), quantity_cap_copies)::integer as quantity
    from public.collection_import_rows r
    join public.cards c on c.id = r.card_id
    left join public.printings p on p.id = r.printing_id and p.card_id = r.card_id
    where r.import_id = p_import_id
    group by r.card_id, p.id, r.finish, r.condition, r.lang
  ), changed as (
    update public.collection_items ci
    set quantity = case when import_mode = 'merge' then least(ci.quantity + n.quantity, quantity_cap_copies) else n.quantity end,
        import_id = p_import_id, updated_at = now()
    from normalized n
    where ci.user_id = uid and ci.card_id = n.card_id
      and ci.printing_id is not distinct from n.printing_id
      and ci.finish = n.finish and ci.condition = n.condition and ci.lang = n.lang
      and ci.quantity is distinct from
        case when import_mode = 'merge' then least(ci.quantity + n.quantity, quantity_cap_copies) else n.quantity end
    returning ci.id
  )
  insert into public.collection_items (user_id, card_id, printing_id, finish, condition, lang, quantity, import_id)
  select uid, n.card_id, n.printing_id, n.finish, n.condition, n.lang, n.quantity, p_import_id
  from normalized n
  where not exists (
    select 1 from public.collection_items ci
    where ci.user_id = uid and ci.card_id = n.card_id
      and ci.printing_id is not distinct from n.printing_id
      and ci.finish = n.finish and ci.condition = n.condition and ci.lang = n.lang
  );
  if (select count(*) from public.collection_items ci where ci.user_id = uid) > max_entries then
    raise exception 'COLLECTION_TOO_LARGE';
  end if;
  -- Tokens, by the same rules. The join to token_printings drops ids the catalog doesn't have.
  if import_mode = 'replace' then
    delete from public.collection_tokens ct
    where ct.user_id = uid and not exists (
      select 1 from public.collection_import_rows r
      join public.token_printings t on t.id = r.token_printing_id and t.deleted_at is null
      where r.import_id = p_import_id and r.token_printing_id = ct.token_printing_id
        and r.finish = ct.finish and r.condition = ct.condition and r.lang = ct.lang
    );
  end if;
  with normalized as materialized (
    select r.token_printing_id, r.finish, r.condition, r.lang,
      least(sum(r.quantity), quantity_cap_copies)::integer as quantity
    from public.collection_import_rows r
    join public.token_printings t on t.id = r.token_printing_id and t.deleted_at is null
    where r.import_id = p_import_id
    group by r.token_printing_id, r.finish, r.condition, r.lang
  ), changed as (
    update public.collection_tokens ct
    set quantity = case when import_mode = 'merge' then least(ct.quantity + n.quantity, quantity_cap_copies) else n.quantity end,
        updated_at = now()
    from normalized n
    where ct.user_id = uid and ct.token_printing_id = n.token_printing_id
      and ct.finish = n.finish and ct.condition = n.condition and ct.lang = n.lang
      and ct.quantity is distinct from
        case when import_mode = 'merge' then least(ct.quantity + n.quantity, quantity_cap_copies) else n.quantity end
    returning ct.id
  )
  insert into public.collection_tokens (user_id, token_printing_id, finish, condition, lang, quantity)
  select uid, n.token_printing_id, n.finish, n.condition, n.lang, n.quantity
  from normalized n
  where not exists (
    select 1 from public.collection_tokens ct
    where ct.user_id = uid and ct.token_printing_id = n.token_printing_id
      and ct.finish = n.finish and ct.condition = n.condition and ct.lang = n.lang
  );
  if (select count(*) from public.collection_tokens ct where ct.user_id = uid) > max_entries then
    raise exception 'COLLECTION_TOO_LARGE';
  end if;
  delete from public.collection_import_rows r where r.import_id = p_import_id;
  return public.my_collection_totals();
end;
$$;

-- A user's tokens, one entry per printing: {token, quantity, copies}. Condition and language are folded away, as in
-- collection_entries_of. One jsonb value, so PostgREST's row cap can't truncate it.
create function public.collection_tokens_of(p_user_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'token', jsonb_build_object('id', t.id, 'name', t.name, 'typeLine', t.type_line, 'setCode', t.set_code,
                                    'collectorNumber', t.collector_number, 'images', t.images),
        'quantity', e.quantity,
        'copies', e.copies
      )
      order by t.name, t.set_code, t.collector_number, t.id
    ),
    '[]'::jsonb
  )
  from (
    select f.token_printing_id, sum(f.quantity)::integer as quantity,
      jsonb_agg(jsonb_build_object('finish', f.finish, 'quantity', f.quantity) order by f.quantity desc, f.finish) as copies
    from (
      select ct.token_printing_id, ct.finish, sum(ct.quantity)::integer as quantity
      from public.collection_tokens ct
      where ct.user_id = p_user_id
      group by ct.token_printing_id, ct.finish
    ) f
    group by f.token_printing_id
  ) e
  join public.token_printings t on t.id = e.token_printing_id
$$;
revoke execute on function public.collection_tokens_of(uuid) from public, anon, authenticated;
grant execute on function public.collection_tokens_of(uuid) to service_role;

create function public.my_collection_tokens()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select case when (select auth.uid()) is null then '[]'::jsonb
              else public.collection_tokens_of((select auth.uid())) end
$$;
revoke execute on function public.my_collection_tokens() from public, anon;
grant execute on function public.my_collection_tokens() to authenticated, service_role;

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
    'tokens', public.collection_tokens_of(s.user_id),
    'art', case when cs.art_card_id is null then null
                else jsonb_build_object('cardId', cs.art_card_id, 'printingId', cs.art_printing_id) end
  )
  from public.collection_shares s
  left join public.profiles p on p.id = s.user_id
  left join public.collection_settings cs on cs.user_id = s.user_id
  where s.code = p_code and s.is_shared
$$;

-- The replaced functions keep their callers; stated again so this file says who may run them.
grant execute on function public.resolve_collection_rows(jsonb) to anon, authenticated, service_role;
grant execute on function public.save_collection_rows(bigint, jsonb) to authenticated, service_role;
grant execute on function public.commit_collection_import(bigint) to authenticated, service_role;
grant execute on function public.shared_collection(text) to anon, authenticated, service_role;
