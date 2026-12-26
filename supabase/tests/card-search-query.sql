-- Checks the code search (search_cards_query, search_card_ids, search_filter_sql) and above all what it does with
-- hostile input: the tree it reads can be sent by anyone holding the public key. Fixture cards, so it also runs on an
-- empty database. Rolls back.
--
-- Against a database that doesn't have the migration yet, run both in one transaction that rolls back:
--   (echo "begin; set local lock_timeout = '2s';"; cat supabase/migrations/20261226000300_card_search_codes.sql \
--     supabase/tests/card-search-query.sql) | docker exec -i supabase_db_mtg_deck_rec psql -X -U postgres -d postgres -v ON_ERROR_STOP=1 -q
\set ON_ERROR_STOP on
begin;

create temp table t (name text, ok boolean, detail text);
create or replace function pg_temp.chk(p_name text, p_ok boolean, p_detail text default '') returns void
language sql as $$ insert into t values (p_name, coalesce(p_ok, false), p_detail); $$;

-- --- Fixtures -----------------------------------------------------------------------------------------------------
-- Every fixture's name starts "zzfx", so a search can be held to them on a full catalog.
create temp table fx (key text primary key, id integer);

create or replace function pg_temp.card(
  p_key text, p_name text, p_type text, p_text text, p_identity integer, p_mv real, p_extra jsonb default '{}'
) returns void
language plpgsql as $$
declare
  new_id integer;
begin
  insert into public.cards (
    oracle_id, name, name_normalized, slug, layout, mana_value, mana_cost, type_line, oracle_text, card_faces,
    color_identity, colors, is_basic_land, can_be_commander, partner_kind, legal_commander, legalities, game_changer,
    is_digital_only, keywords, power, toughness, loyalty, produced_mana, reference_price_usd, scryfall_uri, content_hash
  ) values (
    gen_random_uuid(), p_name, lower(p_name), 'zzfx-' || p_key || '-' || replace(gen_random_uuid()::text, '-', ''),
    coalesce(p_extra ->> 'layout', 'normal'), p_mv, p_extra ->> 'mana_cost', p_type, p_text, p_extra -> 'faces',
    p_identity, coalesce((p_extra ->> 'colors')::smallint, p_identity), false,
    coalesce((p_extra ->> 'commander')::boolean, false), p_extra ->> 'partner',
    coalesce(p_extra ->> 'legal', 'legal'), '{}', coalesce((p_extra ->> 'gc')::boolean, false), false,
    coalesce((select array_agg(k.word) from jsonb_array_elements_text(p_extra -> 'keywords') as k(word)), '{}'),
    p_extra ->> 'power', p_extra ->> 'toughness', p_extra ->> 'loyalty',
    (select array_agg(m.sym) from jsonb_array_elements_text(p_extra -> 'produces') as m(sym)),
    (p_extra ->> 'usd')::numeric, 'https://example.invalid/' || p_key, sha256(p_key::bytea)
  ) returning id into new_id;
  insert into public.card_names (card_id, name_normalized, kind) values (new_id, lower(p_name), 'full');
  insert into fx values (p_key, new_id);
end $$;

create or replace function pg_temp.printing(p_key text, p_set text, p_rarity integer) returns void
language sql as $$
  insert into public.printings (id, card_id, set_code, collector_number, lang, finishes, is_digital, rarity, content_hash)
  select gen_random_uuid(), id, p_set, '1', 'en', array['nonfoil'], false, p_rarity, '\x00'::bytea from fx where key = p_key;
$$;

-- W=1 U=2 B=4 R=8 G=16. Rarities: 1 common, 3 rare, 4 special, 5 mythic, 6 bonus.
select pg_temp.card('dragon', 'zzfx Ember Drake', 'Legendary Creature — Dragon', E'Flying\nWhen zzfx Ember Drake enters, draw a card.', 24, 5,
  '{"mana_cost":"{3}{R}{G}","commander":true,"keywords":["Flying"],"power":"4","toughness":"3","usd":"2.50"}');
select pg_temp.card('elf', 'zzfx Elder Elf', 'Creature — Elf Druid', 'Add {G}. (Draw a reminder.)', 16, 1,
  '{"mana_cost":"{G}","power":"*","toughness":"1+*","produces":["G"],"usd":"0.10"}');
select pg_temp.card('percent', 'zzfx Odds', 'Instant', 'There is a 50% chance. Return target_card. Back\slash here.', 2, 2,
  '{"mana_cost":"{1}{U}"}');
select pg_temp.card('percentless', 'zzfx Evens', 'Instant', 'There is a 500 chance. Return targetXcard.', 2, 2,
  '{"mana_cost":"{U}{U}"}');
select pg_temp.card('banned', 'zzfx Forbidden', 'Artifact', 'Add {C}{C}.', 0, 0, '{"mana_cost":"{0}","legal":"banned","produces":["C"]}');
select pg_temp.card('dfc', 'zzfx Day // zzfx Night', 'Creature — Human // Creature — Insect', E'Transforms.\nFlying', 2, 1,
  '{"layout":"transform","mana_cost":"{U}","power":"1","toughness":"1","faces":[{"power":"1","toughness":"1"},{"power":"7","toughness":"7","mana_cost":"{W/U}"}]}');
select pg_temp.card('background', 'zzfx Old Guard', 'Legendary Enchantment — Background', 'Commander creatures you own have menace.', 4, 2,
  '{"mana_cost":"{1}{B/P}","commander":true,"partner":"background"}');

select pg_temp.printing('dragon', 'ZZA', 5);
select pg_temp.printing('dragon', 'ZZB', 3);
select pg_temp.printing('elf', 'ZZA', 1);
select pg_temp.printing('dfc', 'ZZC', 4);
select pg_temp.printing('percent', 'ZZC', 6);

-- A tag of the fixtures' own, for a nickname's ids, and one that is switched off.
insert into public.tags (id, type, slug, label, content_hash, disabled) values
  ('00000000-0000-4000-8000-0000000000a1', 'oracle', 'zzfx-nickname', 'zzfx nickname', '\x00', false),
  ('00000000-0000-4000-8000-0000000000a2', 'oracle', 'zzfx-off', 'zzfx off', '\x00', true);
insert into public.card_tags (card_id, tag_id, weight_raw, weight)
  select id, tag, 'strong', 1 from fx, (values ('00000000-0000-4000-8000-0000000000a1'::uuid), ('00000000-0000-4000-8000-0000000000a2')) t(tag)
  where key = 'elf';

-- --- Helpers ------------------------------------------------------------------------------------------------------
create or replace function pg_temp.term(p_f text, p_v jsonb default null, p_cmp text default null) returns jsonb
language sql as $$ select jsonb_strip_nulls(jsonb_build_object('f', p_f, 'cmp', p_cmp)) || case when p_v is null then '{}' else jsonb_build_object('v', p_v) end $$;

-- The fixtures a tree finds, by key, in key order.
create or replace function pg_temp.found(p_tree jsonb) returns text
language sql as $$
  select coalesce(string_agg(fx.key, ',' order by fx.key), '')
  from unnest(public.search_card_ids(p_tree)) as ids(id) join fx on fx.id = ids.id
$$;

-- The refusal every bad tree gets: invalid_parameter_value, never an error from deeper down.
create or replace function pg_temp.refused(p_tree jsonb) returns boolean
language plpgsql as $$
begin
  perform public.search_card_ids(p_tree);
  return false;
exception when invalid_parameter_value then
  return true;
end $$;

-- The SQL a tree compiles to. A value is never part of it, so two trees that differ only in values give the same text.
create or replace function pg_temp.clause(p_tree jsonb) returns text
language sql as $$ select f.p_clause from public.search_filter_sql(p_tree, 0, false, '{}'::text[], 0) f $$;

-- --- Attacks: hostile text in every field that takes text ---------------------------------------------------------
create temp table hostile (h text);
insert into hostile values
  ($x$'$x$), ($x$''$x$), ($x$'); drop table public.cards; --$x$), ($x$' or '1'='1$x$), ($x$"; select 1; "$x$),
  ($x$\$x$), ($x$\'$x$), ($x$\\'; drop table public.cards; --$x$), ($x$E'\x27$x$),
  ('$$'), ('$$; drop table public.cards; $$'), ('$q$ x $q$'), ('$1'), ('$1[1]'), ('$function$'),
  ('%'), ('%%'), ('_'), ('__'), ('\%'), ('a%b_c\d'),
  ('%L'), ('%s'), ('%I'), ('/*'), ('*/'), ('--'), (';'), (')'), ('(('), (E'\n'), (E'\r\n'), ('{}'), ('null'), ('ß…—→');

create temp table text_fields (f text);
insert into text_fields values ('name'), ('type'), ('oracle'), ('fulltext'), ('keyword'), ('otag'), ('set'), ('in_set');

select pg_temp.chk('no hostile value raises, in any text field',
  not exists (select 1 from hostile, text_fields where pg_temp.refused(pg_temp.term(f, to_jsonb(h)))));
select pg_temp.chk('the SQL text is the same whatever the value holds',
  not exists (
    select 1 from hostile, text_fields
    where pg_temp.clause(pg_temp.term(f, to_jsonb(h))) is distinct from pg_temp.clause(pg_temp.term(f, to_jsonb('x'::text)))
  ));
select pg_temp.chk('the SQL text holds only what the builder writes',
  not exists (
    select 1 from hostile, text_fields
    where position('drop' in lower(pg_temp.clause(pg_temp.term(f, to_jsonb(h))))) > 0
  ));
select pg_temp.chk('the cards are still there', (select count(*) from fx join public.cards c on c.id = fx.id) = 7);

-- Percent, underscore and backslash are characters, not wildcards.
select pg_temp.chk('percent is literal',
  pg_temp.found(jsonb_build_object('op', 'and', 'of', jsonb_build_array(
    pg_temp.term('name', '"zzfx"'), pg_temp.term('oracle', '"50% c"')))) = 'percent');
select pg_temp.chk('underscore is literal',
  pg_temp.found(jsonb_build_object('op', 'and', 'of', jsonb_build_array(
    pg_temp.term('name', '"zzfx"'), pg_temp.term('oracle', '"target_card"')))) = 'percent');
select pg_temp.chk('backslash is literal',
  pg_temp.found(jsonb_build_object('op', 'and', 'of', jsonb_build_array(
    pg_temp.term('name', '"zzfx"'), pg_temp.term('oracle', to_jsonb($x$back\slash$x$::text))))) = 'percent');
select pg_temp.chk('a lone percent finds only text holding one',
  pg_temp.found(jsonb_build_object('op', 'and', 'of', jsonb_build_array(
    pg_temp.term('name', '"zzfx"'), pg_temp.term('oracle', '"%"')))) = 'percent');

-- --- Attacks: shape, types and size -------------------------------------------------------------------------------
create temp table bad (why text, tree jsonb);
insert into bad values
  ('sql null', null), ('json null', 'null'), ('a string', '"t"'), ('a number', '1'), ('an array', '[]'), ('a bool', 'true'),
  ('an empty object', '{}'),
  ('unknown field', '{"f":"password","v":"x"}'), ('field as number', '{"f":1,"v":"x"}'), ('field null', '{"f":null,"v":"x"}'),
  ('field with sql', '{"f":"type) or true --","v":"x"}'),
  ('unknown op', '{"op":"xor","of":[{"f":"type","v":"x"}]}'), ('op with sql', '{"op":"or true","of":[]}'),
  ('and without of', '{"op":"and"}'), ('and of nothing', '{"op":"and","of":[]}'), ('and of a string', '{"op":"and","of":"x"}'),
  ('and of a null', '{"op":"and","of":[null]}'), ('not of an array', '{"op":"not","of":[{"f":"type","v":"x"}]}'),
  ('not of nothing', '{"op":"not"}'),
  ('no value', '{"f":"type"}'), ('null value', '{"f":"type","v":null}'), ('empty value', '{"f":"type","v":""}'),
  ('number for text', '{"f":"type","v":1}'), ('array for text', '{"f":"oracle","v":["x"]}'),
  ('object for text', '{"f":"name","v":{"a":1}}'), ('bool for text', '{"f":"set","v":true}'),
  ('long text', jsonb_build_object('f', 'oracle', 'v', repeat('a', 201))),
  ('text for number', '{"f":"mv","cmp":"=","v":"1; drop table public.cards"}'),
  ('numeric text for number', '{"f":"mv","cmp":"=","v":"1"}'),
  ('huge number', '{"f":"mv","cmp":"=","v":1e9}'), ('very huge number', '{"f":"usd","cmp":"<","v":1e1000}'),
  ('astronomical number', '{"f":"power","cmp":"=","v":1e100000}'),
  ('missing cmp', '{"f":"mv","v":1}'), ('unknown cmp', '{"f":"mv","cmp":"~","v":1}'),
  ('cmp with sql', '{"f":"mv","cmp":"= 1 or 1 =","v":1}'), ('cmp number', '{"f":"mv","cmp":1,"v":1}'),
  ('mask too big', '{"f":"color","cmp":"=","v":32}'), ('mask negative', '{"f":"identity","cmp":"=","v":-1}'),
  ('mask fraction', '{"f":"identity","cmp":"=","v":1.5}'), ('mask text', '{"f":"color","cmp":"=","v":"3"}'),
  ('rarity zero', '{"f":"rarity","cmp":"=","v":0}'), ('rarity seven', '{"f":"rarity","cmp":"=","v":7}'),
  ('unknown stat', '{"f":"power","cmp":">","other":"mana_value"}'), ('stat with sql', '{"f":"power","cmp":">","other":"power or true"}'),
  ('unknown is', '{"f":"is","v":"admin"}'), ('is with sql', '{"f":"is","v":"commander or true"}'),
  ('unknown legality', '{"f":"legal","v":"not_legal"}'),
  ('produces not a list', '{"f":"produces","v":"G"}'), ('produces empty', '{"f":"produces","v":[]}'),
  ('produces unknown', '{"f":"produces","v":["X"]}'), ('produces sql', '{"f":"produces","v":["G''] or true --"]}'),
  ('mana not a list', '{"f":"mana","cmp":">=","v":"{G}","generic":0}'),
  ('mana bad symbol', '{"f":"mana","cmp":">=","v":["G"],"generic":0}'),
  ('mana sql symbol', '{"f":"mana","cmp":">=","v":["{G}'') or (''1''=''1"],"generic":0}'),
  ('mana number symbol', '{"f":"mana","cmp":">=","v":[1],"generic":0}'),
  ('mana null symbol', '{"f":"mana","cmp":">=","v":[null],"generic":0}'),
  ('mana bad cmp', '{"f":"mana","cmp":"~","v":["{G}"],"generic":0}'),
  ('mana no generic', '{"f":"mana","cmp":">=","v":["{G}"]}'),
  ('mana huge generic', '{"f":"mana","cmp":">=","v":[],"generic":1e12}'),
  ('mana too many symbols', jsonb_build_object('f', 'mana', 'cmp', '>=', 'generic', 0,
    'v', (select jsonb_agg('{G}'::text) from generate_series(1, 31)))),
  ('mana not equal', '{"f":"mana","cmp":"!=","v":["{G}"],"generic":0}'),
  ('parity unknown', '{"f":"mv_parity","v":"prime"}'), ('parity sql', '{"f":"mv_parity","v":"even or true"}'),
  ('parity number', '{"f":"mv_parity","v":2}'),
  ('in rarity zero', '{"f":"in_rarity","v":0}'), ('in rarity seven', '{"f":"in_rarity","v":7}'),
  ('in rarity text', '{"f":"in_rarity","v":"1"}'), ('pt text', '{"f":"pt","cmp":"=","v":"4"}'),
  ('pt with other', '{"f":"pt","cmp":"=","other":"power"}'),
  ('tags not a list', '{"f":"tags","v":"00000000-0000-4000-8000-0000000000a1"}'), ('tags empty', '{"f":"tags","v":[]}'),
  ('tags not an id', '{"f":"tags","v":["ramp"]}'), ('tags number', '{"f":"tags","v":[1]}'),
  ('tags null', '{"f":"tags","v":[null]}'),
  ('tags sql', '{"f":"tags","v":["00000000-0000-4000-8000-0000000000a1'') or true --"]}'),
  ('tags too many', jsonb_build_object('f', 'tags',
    'v', (select jsonb_agg('00000000-0000-4000-8000-0000000000a1'::text) from generate_series(1, 11))));

-- Trees built past the limits: nesting, width, node count and total size.
insert into bad
with recursive deep(n, tree) as (
  select 1, '{"f":"type","v":"x"}'::jsonb
  union all
  select n + 1, jsonb_build_object('op', 'not', 'of', tree) from deep where n < 40
)
select 'deep nesting', tree from deep where n = 40;
insert into bad select 'too wide', jsonb_build_object('op', 'or', 'of', jsonb_agg('{"f":"type","v":"x"}'::jsonb))
  from generate_series(1, 41);
-- Few enough terms, but each under a tower of "not"s.
insert into bad
with recursive tower(n, tree) as (
  select 1, '{"f":"type","v":"x"}'::jsonb
  union all
  select n + 1, jsonb_build_object('op', 'not', 'of', tree) from tower where n < 8
)
select 'too many nodes', jsonb_build_object('op', 'or', 'of', (select jsonb_agg(tree) from tower, generate_series(1, 20) where n = 8));
insert into bad values ('too large', jsonb_build_object('f', 'type', 'v', 'x', 'padding', repeat('a', 17000)));

insert into bad select 'twenty-one terms', jsonb_build_object('op', 'or', 'of', jsonb_agg('{"f":"type","v":"x"}'::jsonb))
  from generate_series(1, 21);

select pg_temp.chk('refused: ' || why, pg_temp.refused(tree)) from bad;
select pg_temp.chk('twenty terms, the most the parser writes, are read',
  not pg_temp.refused((select jsonb_build_object('op', 'or', 'of', jsonb_agg('{"f":"type","v":"x"}'::jsonb)) from generate_series(1, 20))));

-- Keys nobody reads change nothing.
select pg_temp.chk('extra keys are ignored',
  pg_temp.clause('{"f":"type","v":"x","sql":"drop table public.cards","op2":"or"}') = pg_temp.clause('{"f":"type","v":"x"}'));

-- The other arguments of the query function are typed parameters, never text in the SQL.
select pg_temp.chk('a hostile sort is just the default order',
  (select count(*) from public.search_cards_query(pg_temp.term('name', '"zzfx ember"'), $x$c.name; drop table public.cards$x$)) = 1);
select pg_temp.chk('hostile card types match nothing and break nothing',
  (select count(*) from public.search_cards_query(pg_temp.term('name', '"zzfx"'), p_card_types => array[$x$'); drop table public.cards; --$x$])) = 0);
select pg_temp.chk('limit and offset are clamped',
  (select count(*) from public.search_cards_query(pg_temp.term('type', '"a"'), p_limit => 2000000000, p_offset => -5)) <= 60);
select pg_temp.chk('the cards are still there, again', (select count(*) from fx join public.cards c on c.id = fx.id) = 7);

-- --- Privileges ---------------------------------------------------------------------------------------------------
-- Run as the caller and unable to write, so a hole in the builder would give away nothing the public key can't read.
select pg_temp.chk('the query functions run as the caller and are stable',
  (select bool_and(not p.prosecdef and p.provolatile = 's') and count(*) = 3 from pg_proc p
   join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname in ('search_cards_query', 'search_card_ids', 'search_filter_sql')));

grant select on fx to anon;
grant insert, select on t to anon;
set local role anon;
select pg_temp.chk('the public key can search',
  (select count(*) from public.search_cards_query(jsonb_build_object('f', 'name', 'v', 'zzfx ember drake'))) = 1);
reset role;

-- --- Meaning ------------------------------------------------------------------------------------------------------
-- Each tree held to the fixtures.
create or replace function pg_temp.among(p_term jsonb) returns text
language sql as $$
  select pg_temp.found(jsonb_build_object('op', 'and', 'of', jsonb_build_array(jsonb_build_object('f', 'name', 'v', 'zzfx'), p_term)))
$$;

select pg_temp.chk('type reads either face', pg_temp.among(pg_temp.term('type', '"insect"')) = 'dfc');
select pg_temp.chk('rules text ignores reminder text', pg_temp.among(pg_temp.term('oracle', '"reminder"')) = '');
select pg_temp.chk('~ is the card itself', pg_temp.among(pg_temp.term('oracle', '"when ~ enters"')) = 'dragon');
select pg_temp.chk('keyword', pg_temp.among(pg_temp.term('keyword', '"flying"')) = 'dragon');
select pg_temp.chk('identity fits inside', pg_temp.among(pg_temp.term('identity', '24', '<=')) = 'banned,dragon,elf');
select pg_temp.chk('color holds at least', pg_temp.among(pg_temp.term('color', '8', '>=')) = 'dragon');
select pg_temp.chk('colorless', pg_temp.among(pg_temp.term('color', '0', '=')) = 'banned');
select pg_temp.chk('two or more colors', pg_temp.among(pg_temp.term('color_count', '2', '>=')) = 'dragon');
select pg_temp.chk('mana value', pg_temp.among(pg_temp.term('mv', '2', '=')) = 'background,percent,percentless');
select pg_temp.chk('price, unpriced cards left out', pg_temp.among(pg_temp.term('usd', '1', '<')) = 'elf');
select pg_temp.chk('excluding a price keeps unpriced cards',
  pg_temp.among(jsonb_build_object('op', 'not', 'of', pg_temp.term('usd', '1', '<'))) = 'background,banned,dfc,dragon,percent,percentless');
select pg_temp.chk('power reads any face', pg_temp.among(pg_temp.term('power', '7', '>=')) = 'dfc');
select pg_temp.chk('each comparison of a stat keeps its direction, over any face',
  pg_temp.among(pg_temp.term('power', '4', '>')) = 'dfc'
  and pg_temp.among(pg_temp.term('power', '4', '>=')) = 'dfc,dragon'
  and pg_temp.among(pg_temp.term('power', '1', '<')) = 'elf'
  and pg_temp.among(pg_temp.term('power', '1', '<=')) = 'dfc,elf'
  and pg_temp.among(pg_temp.term('power', '1', '!=')) = 'dfc,dragon,elf'
  and pg_temp.among(pg_temp.term('toughness', '1', '=')) = 'dfc,elf');
select pg_temp.chk('excluding a stat keeps cards without one',
  pg_temp.among(jsonb_build_object('op', 'not', 'of', pg_temp.term('power', '0', '>='))) = 'background,banned,percent,percentless');
select pg_temp.chk('a generic cost', pg_temp.among('{"f":"mana","cmp":">=","v":[],"generic":3}') = 'dragon');
select pg_temp.chk('a star counts as nothing', pg_temp.among(pg_temp.term('power', '0', '=')) = 'elf');
select pg_temp.chk('one stat against another',
  pg_temp.among('{"f":"power","cmp":">","other":"toughness"}') = 'dragon');
select pg_temp.chk('mana symbols contained', pg_temp.among('{"f":"mana","cmp":">=","v":["{U}","{U}"],"generic":0}') = 'percentless');
select pg_temp.chk('mana cost exactly', pg_temp.among('{"f":"mana","cmp":"=","v":["{U}"],"generic":1}') = 'percent');
select pg_temp.chk('rarity alone takes any printing', pg_temp.among(pg_temp.term('rarity', '3', '=')) = 'dragon');
select pg_temp.chk('rarity runs common, rare, special, mythic, bonus',
  pg_temp.among(jsonb_build_object('op', 'and', 'of', jsonb_build_array(
    pg_temp.term('rarity', '3', '>'), pg_temp.term('rarity', '5', '<')))) = 'dfc'
  and pg_temp.among(pg_temp.term('rarity', '5', '>')) = 'percent'
  and pg_temp.among(pg_temp.term('rarity', '4', '<=')) = 'dfc,dragon,elf');
select pg_temp.chk('set and rarity name one printing',
  pg_temp.among(jsonb_build_object('op', 'and', 'of', jsonb_build_array(
    pg_temp.term('set', '"zza"'), pg_temp.term('rarity', '3', '=')))) = '');
select pg_temp.chk('set and excluded rarity name one printing',
  pg_temp.among(jsonb_build_object('op', 'and', 'of', jsonb_build_array(
    pg_temp.term('set', '"zza"'), jsonb_build_object('op', 'not', 'of', pg_temp.term('rarity', '1', '='))))) = 'dragon');
select pg_temp.chk('excluding a set means a printing outside it',
  pg_temp.among(jsonb_build_object('op', 'not', 'of', pg_temp.term('set', '"zzb"'))) = 'dfc,dragon,elf,percent');
select pg_temp.chk('a card shows through its other printings',
  pg_temp.among(jsonb_build_object('op', 'and', 'of', jsonb_build_array(
    pg_temp.term('type', '"dragon"'), jsonb_build_object('op', 'not', 'of', pg_temp.term('set', '"zza"'))))) = 'dragon');
select pg_temp.chk('excluded sets are judged on one printing',
  pg_temp.among(jsonb_build_object('op', 'and', 'of', jsonb_build_array(
    jsonb_build_object('op', 'not', 'of', pg_temp.term('set', '"zzb"')),
    jsonb_build_object('op', 'or', 'of', jsonb_build_array(
      jsonb_build_object('op', 'not', 'of', pg_temp.term('set', '"zza"')),
      jsonb_build_object('op', 'not', 'of', pg_temp.term('set', '"zzq"')))))))
  = 'dfc,dragon,elf,percent');
select pg_temp.chk('excluded set and rarity are judged on one printing',
  pg_temp.among(jsonb_build_object('op', 'and', 'of', jsonb_build_array(
    jsonb_build_object('op', 'not', 'of', pg_temp.term('set', '"zzb"')),
    jsonb_build_object('op', 'not', 'of', pg_temp.term('rarity', '1', '='))))) = 'dfc,dragon,percent');
select pg_temp.chk('an or of rarities beside a set names one printing',
  pg_temp.among(jsonb_build_object('op', 'and', 'of', jsonb_build_array(
    pg_temp.term('set', '"zza"'),
    jsonb_build_object('op', 'or', 'of', jsonb_build_array(pg_temp.term('rarity', '3', '='), pg_temp.term('rarity', '1', '=')))))) = 'elf');
select pg_temp.chk('in: asks about every printing',
  pg_temp.among(pg_temp.term('in_set', '"zza"')) = 'dragon,elf' and pg_temp.among(pg_temp.term('in_rarity', '5')) = 'dragon');
select pg_temp.chk('excluding in: means never printed there',
  pg_temp.among(jsonb_build_object('op', 'not', 'of', pg_temp.term('in_set', '"zzb"'))) = 'background,banned,dfc,elf,percent,percentless');
select pg_temp.chk('in: stands apart from the printing s: names',
  pg_temp.among(jsonb_build_object('op', 'and', 'of', jsonb_build_array(
    pg_temp.term('set', '"zza"'), pg_temp.term('in_rarity', '3')))) = 'dragon');
select pg_temp.chk('a nickname finds its tags, and not a switched-off one',
  pg_temp.among('{"f":"tags","v":["00000000-0000-4000-8000-0000000000a1"]}') = 'elf'
  and pg_temp.among('{"f":"tags","v":["00000000-0000-4000-8000-0000000000a2"]}') = '');
select pg_temp.chk('partner is every way of sharing the command zone', pg_temp.among(pg_temp.term('is', '"partner"')) = 'background');
select pg_temp.chk('hybrid reads every face''s cost', pg_temp.among(pg_temp.term('is', '"hybrid"')) = 'dfc');
select pg_temp.chk('phyrexian', pg_temp.among(pg_temp.term('is', '"phyrexian"')) = 'background');
select pg_temp.chk('power plus toughness, any face',
  pg_temp.among(pg_temp.term('pt', '14', '>=')) = 'dfc' and pg_temp.among(pg_temp.term('pt', '7', '=')) = 'dragon');
select pg_temp.chk('even and odd mana values',
  pg_temp.among('{"f":"mv_parity","v":"even"}') = 'background,banned,percent,percentless'
  and pg_temp.among('{"f":"mv_parity","v":"odd"}') = 'dfc,dragon,elf');
select pg_temp.chk('full text keeps reminder text', pg_temp.among(pg_temp.term('fulltext', '"reminder"')) = 'elf');
select pg_temp.chk('a cost that fits within another',
  pg_temp.among('{"f":"mana","cmp":"<=","v":["{U}","{U}"],"generic":2}') = 'banned,dfc,percent,percentless'
  and pg_temp.among('{"f":"mana","cmp":"<","v":["{U}","{U}"],"generic":0}') = 'banned,dfc');
select pg_temp.chk('a cost with more than another', pg_temp.among('{"f":"mana","cmp":">","v":["{U}"],"generic":0}') = 'percent,percentless');
select pg_temp.chk('produces', pg_temp.among(pg_temp.term('produces', '["G"]')) = 'elf');
select pg_temp.chk('banned', pg_temp.among(pg_temp.term('legal', '"banned"')) = 'banned');
select pg_temp.chk('is:dfc', pg_temp.among(pg_temp.term('is', '"dfc"')) = 'dfc');
select pg_temp.chk('or', pg_temp.among(jsonb_build_object('op', 'or', 'of', jsonb_build_array(
  pg_temp.term('type', '"dragon"'), pg_temp.term('type', '"elf"')))) = 'dragon,elf');

select pg_temp.chk('results are Commander-legal unless the search asks about legality',
  not exists (select 1 from public.search_cards_query(pg_temp.term('name', '"zzfx forbidden"')))
  and exists (select 1 from public.search_cards_query(jsonb_build_object('op', 'and', 'of', jsonb_build_array(
    pg_temp.term('name', '"zzfx"'), pg_temp.term('legal', '"banned"')))) s join fx on fx.id = s.card_id));
select pg_temp.chk('a picker stays legal even when asked for banned cards',
  not exists (select 1 from public.search_cards_query(pg_temp.term('legal', '"banned"'), p_legal_only => true)));
select pg_temp.chk('a Background is not a first commander',
  (select string_agg(fx.key, ',') from public.search_cards_query(pg_temp.term('name', '"zzfx"'), p_commander_only => true) s
   join fx on fx.id = s.card_id) = 'dragon');
select pg_temp.chk('total counts past the page',
  (select total = 6 and count(*) over () = 2 from public.search_cards_query(pg_temp.term('name', '"zzfx"'), p_limit => 2) limit 1));
select pg_temp.chk('owned ids limit the results',
  (select count(*) from public.search_cards_query(pg_temp.term('name', '"zzfx"'),
     p_owned_ids => (select array_agg(id) from fx where key in ('elf', 'banned')), p_legal_only => true)) = 1);

select name, case when ok then 'PASS' else 'FAIL' end as result, detail from t order by ctid;
select count(*) filter (where not ok) as failures, count(*) as total from t;

rollback;
