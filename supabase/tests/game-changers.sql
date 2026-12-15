-- Game Changer tables (T141): the categories, game_changer_cards, cards.scryfall_game_changer, apply_game_changers()
-- and bracket_cards()' categories. Uses synthetic cards only. Runs in a transaction and rolls back.
\set ON_ERROR_STOP on
begin;

create temp table t (name text, ok boolean, detail text);
grant all on t to authenticated, anon;
create or replace function chk(p_name text, p_ok boolean, p_detail text default '') returns void
language sql as $$ insert into t values (p_name, coalesce(p_ok, false), p_detail); $$;

select chk('the five official categories are seeded',
  (select array_agg(key order by sort) from public.game_changer_categories)
    = array['disruption', 'tutors', 'resource_advantage', 'permanent_fast_mana', 'combo_pieces']);
select chk('scryfall_game_changer exists and is not null',
  exists (select 1 from information_schema.columns
          where table_schema = 'public' and table_name = 'cards' and column_name = 'scryfall_game_changer' and is_nullable = 'NO'));

-- Two synthetic cards, neither on the list.
insert into public.cards (oracle_id, name, name_normalized, slug, layout, mana_value, type_line, color_identity,
  is_basic_land, can_be_commander, legal_commander, legalities, is_digital_only, scryfall_uri, content_hash)
select gen_random_uuid(), n, n, n, 'normal', 1, 'Artifact', 0, false, false, 'legal', '{}', false, 'https://example.test', '\x00'
from unnest(array['zz-gc-test-a', 'zz-gc-test-b']) as n;
select (select id from public.cards where slug = 'zz-gc-test-a') as a, (select id from public.cards where slug = 'zz-gc-test-b') as b \gset

-- Baseline: the flags as the list sets them now (before the first import the list is empty and Scryfall's flags go).
select public.apply_game_changers() as baseline_changes \gset
create temp table before as select id, game_changer from public.cards;
select chk('a second apply changes nothing', public.apply_game_changers() = 0);

insert into public.game_changer_cards (card_id, category_key, source_url) values (:a, 'permanent_fast_mana', 'https://example.test/list');
delete from public.search_index_queue where collection = 'cards' and document_id in (:'a', :'b');
select chk('adding one card to the list changes one row', public.apply_game_changers() = 1);
select chk('the listed card is flagged', (select game_changer from public.cards where id = :a));
select chk('nothing else is touched',
  not exists (select 1 from public.cards c join before b on b.id = c.id
              where c.id <> :a and c.game_changer is distinct from b.game_changer));
select chk('the changed card reaches the search queue, the other does not',
  exists (select 1 from public.search_index_queue where collection = 'cards' and document_id = :'a')
  and not exists (select 1 from public.search_index_queue where collection = 'cards' and document_id = :'b'));
select chk('Scryfall''s flag is not written', not (select scryfall_game_changer from public.cards where id = :a));

select public.bracket_cards() as bc \gset
select chk('bracket_cards() returns the card''s category',
  (:'bc'::jsonb -> 'gameChangerCategories') @> jsonb_build_array(jsonb_build_object('card_id', :a, 'category_key', 'permanent_fast_mana')));
select chk('bracket_cards() names every category in its order',
  (:'bc'::jsonb -> 'gameChangerCategoryNames') = (select jsonb_agg(jsonb_build_object('key', key, 'name', name) order by sort)
                                                  from public.game_changer_categories));

update public.game_changer_cards set category_key = 'tutors' where card_id = :a;
select chk('a new category changes no flag', public.apply_game_changers() = 0);

delete from public.game_changer_cards where card_id = :a;
select chk('removing it changes one row', public.apply_game_changers() = 1);
select chk('removal clears the flag', not (select game_changer from public.cards where id = :a));
select chk('every other card is as before',
  not exists (select 1 from public.cards c join before b on b.id = c.id where c.game_changer is distinct from b.game_changer));

do $$
begin
  insert into public.game_changer_cards (card_id, category_key) values ((select id from public.cards where slug = 'zz-gc-test-b'), 'no_such_category');
  insert into t values ('an unknown category is refused', false, 'no error');
exception when foreign_key_violation then
  insert into t values ('an unknown category is refused', true, '');
end $$;

-- The API roles read the list and nothing more.
set local role anon;
select chk('anon reads the categories', (select count(*) from public.game_changer_categories) = 5);
select chk('anon reads the list', (select count(*) >= 0 from public.game_changer_cards));
do $$
begin
  insert into public.game_changer_cards (card_id, category_key) values ((select min(id) from public.cards), 'tutors');
  insert into t values ('anon cannot write the list', false, 'no error');
exception when insufficient_privilege then
  insert into t values ('anon cannot write the list', true, '');
end $$;
do $$
begin
  perform public.apply_game_changers();
  insert into t values ('anon cannot apply the list', false, 'no error');
exception when insufficient_privilege then
  insert into t values ('anon cannot apply the list', true, '');
end $$;
reset role;

set local role authenticated;
do $$
begin
  update public.game_changer_categories set name = 'x';
  insert into t values ('authenticated cannot write the categories', false, 'no error');
exception when insufficient_privilege then
  insert into t values ('authenticated cannot write the categories', true, '');
end $$;
do $$
begin
  perform public.apply_game_changers();
  insert into t values ('authenticated cannot apply the list', false, 'no error');
exception when insufficient_privilege then
  insert into t values ('authenticated cannot apply the list', true, '');
end $$;
reset role;

select name, case when ok then 'PASS' else 'FAIL' end as result, detail from t order by ctid;
select count(*) filter (where not ok) as failures, count(*) as total from t;

rollback;
