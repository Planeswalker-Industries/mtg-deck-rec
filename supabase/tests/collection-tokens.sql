-- Tokens and emblems in a collection: matched by Scryfall id, TCGplayer id or set and number and never by name, saved
-- beside the cards, and read by nothing that counts cards. Local catalog required. Every fixture rolls back.
\set ON_ERROR_STOP on
begin;
create temp table assertions (name text);
create function pg_temp.chk(label text, ok boolean) returns void language plpgsql as $$
begin
  if ok is distinct from true then raise exception 'FAIL: %', label; end if;
  insert into assertions values (label);
end $$;
grant all on assertions to authenticated, anon;

-- A set that holds tokens only, and ids no real printing has.
create temp table fx as
select gen_random_uuid() as owner, gen_random_uuid() as other,
  gen_random_uuid() as named_token, gen_random_uuid() as two_faced, gen_random_uuid() as dropped, gen_random_uuid() as clash,
  'TZZT'::text as token_set, 2147483001 as token_tcg, 2147483002 as dropped_tcg,
  c.id as card, c.name as card_name, c.name_normalized as card_norm, p.id as printing, p.set_code, p.collector_number, p.tcgplayer_id
from public.cards c join public.printings p on p.card_id = c.id
where c.name = 'Sol Ring' and c.deleted_at is null and p.deleted_at is null and p.tcgplayer_id is not null
order by p.id limit 1;
grant select on fx to authenticated, anon;

select pg_temp.chk('catalog fixtures', count(*) = 1 and not exists (select 1 from public.printings p, fx where p.set_code = fx.token_set)) from fx;

insert into public.token_printings (id, name, type_line, set_code, collector_number, finishes, tcgplayer_id, images, content_hash, deleted_at)
select x.id, x.name, x.type_line, x.set_code, x.cn, x.finishes, x.tcg, x.images, '\x00', x.deleted_at
from fx cross join lateral (values
  -- Named like a real card, as a token copy is.
  (fx.named_token, fx.card_name, 'Token Artifact', fx.token_set, '1', array['nonfoil', 'foil'], fx.token_tcg,
   '{"front": {"small": "s", "normal": "n", "large": "l", "artCrop": "a"}, "back": null}'::jsonb, null::timestamptz),
  (fx.two_faced, 'Soldier // Treasure', 'Token Creature // Token Artifact', fx.token_set, '2', array['foil'], null,
   '{"front": {"small": "s", "normal": "n", "large": "l", "artCrop": "a"}, "back": {"small": "S", "normal": "N", "large": "L", "artCrop": "A"}}'::jsonb, null),
  (fx.dropped, 'Dropped', 'Token Creature', fx.token_set, '3', array['nonfoil'], fx.dropped_tcg, '{"front": {}, "back": null}'::jsonb, now()),
  -- Shares a card printing's set, number and TCGplayer id: the card must win.
  (fx.clash, 'Clash', 'Token Creature', fx.set_code, fx.collector_number, array['nonfoil'], fx.tcgplayer_id, '{"front": {}, "back": null}'::jsonb, null)
) as x (id, name, type_line, set_code, cn, finishes, tcg, images, deleted_at);

insert into auth.users (id, aud, role, email, encrypted_password, created_at, updated_at)
select u, 'authenticated', 'authenticated', u::text || '@test.invalid', '', now(), now() from fx cross join lateral (values (owner), (other)) v (u);

-- === matching ===
create temp table matched as
select r.* from fx cross join lateral public.resolve_collection_rows(jsonb_build_array(
  jsonb_build_object('rowNo', 1, 'scryfallId', named_token, 'setCode', set_code, 'collectorNumber', collector_number, 'nameNormalized', card_norm),
  jsonb_build_object('rowNo', 2, 'tcgplayerId', token_tcg, 'nameNormalized', card_norm),
  jsonb_build_object('rowNo', 3, 'setCode', lower(token_set), 'collectorNumber', '2', 'lang', 'fr'),
  jsonb_build_object('rowNo', 4, 'setCode', token_set, 'collectorNumber', '999', 'nameNormalized', card_norm),
  jsonb_build_object('rowNo', 5, 'nameNormalized', 'treasure'),
  jsonb_build_object('rowNo', 6, 'nameNormalized', 'soldier // treasure'),
  jsonb_build_object('rowNo', 7, 'scryfallId', dropped, 'tcgplayerId', dropped_tcg, 'setCode', token_set, 'collectorNumber', '3'),
  jsonb_build_object('rowNo', 11, 'nameNormalized', card_norm),
  jsonb_build_object('rowNo', 12, 'scryfallId', printing),
  jsonb_build_object('rowNo', 13, 'tcgplayerId', tcgplayer_id),
  jsonb_build_object('rowNo', 14, 'setCode', set_code, 'collectorNumber', collector_number),
  jsonb_build_object('rowNo', 15, 'setCode', set_code, 'collectorNumber', collector_number, 'lang', 'en'),
  -- The set holds the clashing token and cards, so its rows still match by name; so does a set nobody knows.
  jsonb_build_object('rowNo', 16, 'setCode', set_code, 'collectorNumber', 'none', 'nameNormalized', card_norm),
  jsonb_build_object('rowNo', 17, 'setCode', 'ZZZZZ', 'collectorNumber', '1', 'nameNormalized', card_norm)
)) r;

select pg_temp.chk('a token matches by Scryfall id, ahead of a card''s set and number and name',
  exists (select 1 from matched, fx where row_no = 1 and via = 'token_scryfall_id' and printing_id = named_token and card_id is null
    and matched.set_code = token_set and finishes = array['nonfoil', 'foil'] and lang = 'en'));
select pg_temp.chk('a token matches by TCGplayer id', exists (select 1 from matched, fx where row_no = 2 and via = 'token_tcgplayer_id' and printing_id = named_token and card_id is null));
select pg_temp.chk('a token matches by set and number, keeping the row''s language',
  exists (select 1 from matched, fx where row_no = 3 and via = 'token_set_cn' and printing_id = two_faced and card_id is null and lang = 'fr'));
select pg_temp.chk('a row naming a token-only set never matches a card by name', not exists (select 1 from matched where row_no = 4));
select pg_temp.chk('a name never matches a token', not exists (select 1 from matched where row_no in (5, 6)));
select pg_temp.chk('a dropped token matches nothing', not exists (select 1 from matched where row_no = 7));
select pg_temp.chk('card rows match as before, ahead of tokens',
  (select array_agg(via order by row_no) from matched, fx where row_no > 10 and card_id = card)
    = array['name_only', 'scryfall_id', 'tcgplayer_id', 'set_cn', 'set_cn_lang', 'name_only', 'name_only']);
select pg_temp.chk('at most one match a row', (select count(*) = count(distinct row_no) from matched));
select pg_temp.chk('a token name is no card name', not exists (select 1 from public.resolve_card_names(array['treasure']) where via <> 'fuzzy'));

-- === saving ===
create function pg_temp.import(p_mode text, p_rows jsonb) returns jsonb language plpgsql as $$
declare imp bigint := public.start_collection_import('generic_json', p_mode);
begin
  perform public.save_collection_rows(imp, p_rows);
  return public.commit_collection_import(imp);
end $$;
-- Everything that reads the caller's cards.
create function pg_temp.card_readers(p_user uuid) returns jsonb language sql as $$
  select jsonb_build_object('owned', to_jsonb(public.my_owned_card_ids()), 'availability', public.my_card_availability(gen_random_uuid()),
    'totals', public.my_collection_totals(), 'entries', public.collection_entries_of(p_user))
$$;

do $$
declare
  f record;
  cards_before jsonb;
  card_versions jsonb;
  token_versions jsonb;
  totals jsonb;
  card_rows jsonb;
  token_rows jsonb;
  old_config jsonb;
  tokens jsonb;
  imp bigint;
begin
  select * into f from fx;
  perform set_config('request.jwt.claims', jsonb_build_object('sub', f.owner)::text, true);
  card_rows := jsonb_build_array(
    jsonb_build_object('cardId', f.card, 'printingId', f.printing, 'quantity', 3),
    jsonb_build_object('cardId', f.card, 'quantity', 1));
  token_rows := jsonb_build_array(
    jsonb_build_object('tokenPrintingId', f.named_token, 'quantity', 2),
    jsonb_build_object('tokenPrintingId', f.named_token, 'quantity', 1),
    jsonb_build_object('tokenPrintingId', f.named_token, 'finish', 'foil', 'condition', ' LP ', 'lang', ' FR ', 'quantity', 4),
    jsonb_build_object('tokenPrintingId', f.two_faced, 'finish', 'foil', 'quantity', 5));

  perform pg_temp.import('merge', card_rows);
  cards_before := pg_temp.card_readers(f.owner);
  select jsonb_agg(jsonb_build_array(ci.ctid::text, to_jsonb(ci)) order by ci.id) into card_versions from public.collection_items ci where ci.user_id = f.owner;

  imp := public.start_collection_import('generic_json', 'merge');
  perform pg_temp.chk('a row needs exactly one of card and token', public.save_collection_rows(imp, token_rows || jsonb_build_array(
    jsonb_build_object('tokenPrintingId', f.named_token, 'cardId', f.card, 'quantity', 1),
    jsonb_build_object('quantity', 1),
    jsonb_build_object('tokenPrintingId', gen_random_uuid(), 'quantity', 1),
    jsonb_build_object('tokenPrintingId', f.dropped, 'quantity', 1))) = 6);
  totals := public.commit_collection_import(imp);
  perform pg_temp.chk('merge saves tokens, folding duplicates and dropping unknown ones',
    (select array_agg(ct.quantity order by ct.quantity) from public.collection_tokens ct where ct.user_id = f.owner) = array[3, 4, 5]);
  perform pg_temp.chk('condition and language kept', exists (select 1 from public.collection_tokens
    where user_id = f.owner and token_printing_id = f.named_token and finish = 'foil' and condition = 'LP' and lang = 'fr' and quantity = 4));
  perform pg_temp.chk('staging cleared', not exists (select 1 from public.collection_import_rows where import_id = imp));
  perform pg_temp.chk('tokens leave every card reader unchanged', pg_temp.card_readers(f.owner) = cards_before and totals = cards_before -> 'totals');
  perform pg_temp.chk('tokens leave every card row unwritten',
    (select jsonb_agg(jsonb_build_array(ci.ctid::text, to_jsonb(ci)) order by ci.id) from public.collection_items ci where ci.user_id = f.owner) = card_versions);

  tokens := public.my_collection_tokens();
  perform pg_temp.chk('one entry per token printing', jsonb_array_length(tokens) = 2);
  perform pg_temp.chk('an entry carries the printing, its images and its copies', exists (
    select 1 from jsonb_array_elements(tokens) e
    where e -> 'token' = jsonb_build_object('id', f.named_token, 'name', f.card_name, 'typeLine', 'Token Artifact', 'setCode', f.token_set,
        'collectorNumber', '1', 'images', '{"front": {"small": "s", "normal": "n", "large": "l", "artCrop": "a"}, "back": null}'::jsonb)
      and (e ->> 'quantity')::integer = 7
      and e -> 'copies' = '[{"finish": "foil", "quantity": 4}, {"finish": "nonfoil", "quantity": 3}]'::jsonb));
  perform pg_temp.chk('a two-faced token keeps its back', exists (
    select 1 from jsonb_array_elements(tokens) e where e -> 'token' ->> 'id' = f.two_faced::text and e -> 'token' -> 'images' -> 'back' ->> 'normal' = 'N'));

  select jsonb_agg(jsonb_build_array(ct.ctid::text, to_jsonb(ct)) order by ct.id) into token_versions from public.collection_tokens ct where ct.user_id = f.owner;
  perform pg_temp.import('replace', card_rows || token_rows);
  perform pg_temp.chk('an identical replace writes no token row',
    (select jsonb_agg(jsonb_build_array(ct.ctid::text, to_jsonb(ct)) order by ct.id) from public.collection_tokens ct where ct.user_id = f.owner) = token_versions);
  perform pg_temp.chk('and no card row',
    (select jsonb_agg(jsonb_build_array(ci.ctid::text, to_jsonb(ci)) order by ci.id) from public.collection_items ci where ci.user_id = f.owner) = card_versions);

  perform pg_temp.import('merge', jsonb_build_array(token_rows -> 0));
  perform pg_temp.chk('merge adds to the row it names only',
    (select array_agg(ct.quantity order by ct.quantity) from public.collection_tokens ct where ct.user_id = f.owner) = array[4, 5, 5]);
  perform pg_temp.import('merge', jsonb_build_array((token_rows -> 0) || '{"quantity": 100000}'));
  perform pg_temp.chk('copies are capped', (select max(quantity) = 100000 from public.collection_tokens where user_id = f.owner));
  perform pg_temp.import('replace', card_rows || (token_rows - 0));
  perform pg_temp.chk('replace sets the imported quantities',
    (select array_agg(ct.quantity order by ct.quantity) from public.collection_tokens ct where ct.user_id = f.owner) = array[1, 4, 5]);

  -- The entry limit holds for tokens too, and a refused import changes nothing.
  select value into old_config from public.app_config where key = 'collections';
  update public.app_config set value = jsonb_set(value, '{maxEntries}', '2') where key = 'collections';
  begin
    perform pg_temp.import('replace', card_rows || token_rows);
    raise exception 'limit unexpectedly succeeded';
  exception when raise_exception then
    perform pg_temp.chk('too many token rows are refused', sqlerrm = 'COLLECTION_TOO_LARGE');
  end;
  update public.app_config set value = old_config where key = 'collections';
  perform pg_temp.chk('a refused import leaves the tokens',
    (select array_agg(ct.quantity order by ct.quantity) from public.collection_tokens ct where ct.user_id = f.owner) = array[1, 4, 5]);

  -- Another player's replace leaves these alone, and theirs starts empty.
  perform set_config('request.jwt.claims', jsonb_build_object('sub', f.other)::text, true);
  perform pg_temp.chk('another player has no tokens', public.my_collection_tokens() = '[]'::jsonb);
  perform pg_temp.import('replace', jsonb_build_array(token_rows -> 3));
  perform pg_temp.import('replace', card_rows);
  perform pg_temp.chk('a replace without tokens removes them', not exists (select 1 from public.collection_tokens where user_id = f.other));
  perform pg_temp.chk('and only the caller''s', (select count(*) = 3 from public.collection_tokens where user_id = f.owner));
  perform set_config('request.jwt.claims', jsonb_build_object('sub', f.owner)::text, true);
end $$;

-- === who reads what ===
create temp table codes as select public.set_collection_sharing(true) ->> 'code' as code;
grant select on codes to anon;

select pg_temp.chk('only three functions read the token tables', (
  select array_agg(p.proname::text order by p.proname::text) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname not in ('pg_catalog', 'information_schema') and n.nspname not like 'pg\_temp%'
    and p.prosrc ~ '\m(token_printings|collection_tokens)\M'
) = array['collection_tokens_of', 'commit_collection_import', 'resolve_collection_rows']);
select pg_temp.chk('collection_tokens_of runs for no API role',
  not has_function_privilege('anon', 'public.collection_tokens_of(uuid)', 'execute')
  and not has_function_privilege('authenticated', 'public.collection_tokens_of(uuid)', 'execute')
  and has_function_privilege('service_role', 'public.collection_tokens_of(uuid)', 'execute'));
select pg_temp.chk('my_collection_tokens runs signed in only',
  has_function_privilege('authenticated', 'public.my_collection_tokens()', 'execute')
  and not has_function_privilege('anon', 'public.my_collection_tokens()', 'execute'));
select pg_temp.chk('anon reads no token rows, players write none',
  not has_table_privilege('anon', 'public.collection_tokens', 'select')
  and not has_table_privilege('authenticated', 'public.collection_tokens', 'insert, update, truncate')
  and not has_table_privilege('authenticated', 'public.token_printings', 'insert, update, delete, truncate')
  and not has_table_privilege('anon', 'public.token_printings', 'insert, update, delete, truncate'));

set local role authenticated;
select pg_temp.chk('the owner reads their own rows', (select count(*) = 3 from public.collection_tokens));
select set_config('request.jwt.claims', jsonb_build_object('sub', other)::text, true) from fx;
select pg_temp.chk('another player reads none', (select count(*) = 0 from public.collection_tokens));
delete from public.collection_tokens;
select set_config('request.jwt.claims', jsonb_build_object('sub', owner)::text, true) from fx;
select pg_temp.chk('and deletes none', (select count(*) = 3 from public.collection_tokens));
delete from public.collection_tokens where token_printing_id = (select two_faced from fx);
select pg_temp.chk('the owner removes a token', jsonb_array_length(public.my_collection_tokens()) = 1);
reset role;

set local role anon;
set local request.jwt.claims = '{}';
select pg_temp.chk('a visitor sees a shared collection''s tokens',
  (public.shared_collection((select code from codes)) -> 'tokens' -> 0 -> 'token' ->> 'id')::uuid = (select named_token from fx)
  and jsonb_array_length(public.shared_collection((select code from codes)) -> 'entries') = 1);
reset role;

select count(*) as passed_assertions from assertions;
rollback;
