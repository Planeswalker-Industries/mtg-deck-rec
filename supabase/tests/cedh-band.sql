-- The cEDH group (T139, 20261212000100_cedh_band.sql): the band columns' comments name the four entries, serving_cards
-- hands a card's four-entry set and global band arrays to anon as stored and still serves a three-entry row written
-- before the group, anon reads "cedh" in a key's band totals, and a cedh-only change to a commander's card enqueues no
-- search document. Runs in a transaction and rolls back, so it leaves nothing behind. Needs the local catalog.
\set ON_ERROR_STOP on
begin;

create temp table t (name text, ok boolean, detail text);
grant all on t to authenticated, anon, service_role;
create or replace function chk(p_name text, p_ok boolean, p_detail text default '') returns void
language sql as $$ insert into t values (p_name, coalesce(p_ok, false), p_detail); $$;
grant execute on function chk(text, boolean, text) to anon, authenticated, service_role;

-- === comments ===
select chk('every band column''s comment names the cedh group',
  (select bool_and(col_description(format('public.%I', tbl)::regclass,
                                   (select attnum from pg_attribute where attrelid = format('public.%I', tbl)::regclass and attname = col))
                   like '%cedh%')
     from (values ('commander_card_stats', 'band_decks_with'), ('commander_card_scores', 'band_decks_with'),
                  ('card_global_stats', 'band_decks_with'), ('commander_stats', 'bracket_counts'),
                  ('corpus_identity_stats', 'bracket_counts')) v (tbl, col)));
select chk('anon may run serving_cards',
  has_function_privilege('anon', 'public.serving_cards(integer[], integer[])', 'execute'));

-- === fixtures: Thrasios and Tymna as a stored set; `plain` and `old` played cards in their colours ===
create temp view played as
  select c.id, c.color_identity, c.game_changer, c.legal_commander, g.rate
  from public.card_global_stats g
  join public.cards c on c.id = g.card_id
  where c.deleted_at is null and not c.is_basic_land;
select
  (select id from public.cards where deleted_at is null and name = 'Thrasios, Triton Hero') as thrasios,
  (select id from public.cards where deleted_at is null and name = 'Tymna the Weaver') as tymna,
  (select id from played where legal_commander = 'legal' and not game_changer and color_identity = 0 order by rate desc, id limit 1) as plain,
  (select id from played where legal_commander = 'legal' and not game_changer and color_identity = 2 order by rate desc, id limit 1) as old
\gset
select chk('fixtures resolve', :thrasios is not null and :tymna is not null and :plain is not null and :old is not null);
select least(:thrasios, :tymna) as c1, greatest(:thrasios, :tymna) as c2 \gset

update public.card_global_stats set band_decks_with = array[100, 60, 40, 25] where card_id = :plain;
update public.card_global_stats set band_decks_with = array[9, 8, 7] where card_id = :old;

delete from public.commander_sets where commander_1 = :c1 and commander_2 = :c2;
insert into public.commander_sets (commander_1, commander_2, use_commander, has_sources) values (:c1, :c2, true, true);
delete from public.commander_card_scores where commander_1 = :c1 and commander_2 = :c2;
insert into public.commander_card_scores
  (commander_1, commander_2, card_id, decks_with, commander_decks, pool_score, corpus_value, weight_scale, band_decks_with)
values (:c1, :c2, :plain, 10, 20, 0.9, 0.8, 1, array[2.5, 3, 4.5, 6]::real[]),
       (:c1, :c2, :old, 5, 20, 0.7, 0.6, 1, array[1, 2, 2]::real[]);

-- === serving_cards, as anon ===
set local role anon;
select chk('a card''s set and global band arrays reach the app with their cedh entry',
  (select band_decks_with = array[2.5, 3, 4.5, 6]::real[] and global_band_decks_with = array[100, 60, 40, 25]
     from public.serving_cards(array[:c1, :c2], array[:plain])));
select chk('a row written before the cedh group is served as stored, three entries',
  (select band_decks_with = array[1, 2, 2]::real[] and global_band_decks_with = array[9, 8, 7]
     from public.serving_cards(array[:c1, :c2], array[:old])));
reset role;

-- === a key's band totals ===
insert into public.commander_keys (commander_1, commander_2, color_identity, slug)
select :c1, :c2, 23, 'cedh-band-test-pair'
where not exists (select 1 from public.commander_keys where commander_1 = :c1 and commander_2 = :c2);
select id as pair_key from public.commander_keys where commander_1 = :c1 and commander_2 = :c2 \gset
delete from public.commander_stats where commander_key_id = :pair_key;
insert into public.commander_stats (commander_key_id, deck_count, source_counts, bracket_counts)
values (:pair_key, 7, '{}', '{"low": 2, "mid": 3, "high": 2, "cedh": 40}');
delete from public.commander_card_stats where commander_key_id = :pair_key;
insert into public.commander_card_stats (commander_key_id, card_id, decks_with, inclusion_shrunk, synergy, eligible_decks, band_decks_with)
values (:pair_key, :plain, 3, 0.4, 0.1, 5, array[1, 1, 1, 30]);

set local role anon;
select chk('anon reads a key''s band totals with cedh beside the counted bands',
  (select bracket_counts = '{"low": 2, "mid": 3, "high": 2, "cedh": 40}'::jsonb
     from public.commander_stats where commander_key_id = :pair_key));
select chk('anon reads a key''s four-entry card bands',
  (select band_decks_with = array[1, 1, 1, 30] from public.commander_card_stats where commander_key_id = :pair_key and card_id = :plain));
reset role;

-- === search queue: a cedh-only change enqueues nothing ===
delete from public.search_index_queue where collection = 'commander_cards' and document_id = :pair_key || ':' || :plain;
update public.commander_card_stats set band_decks_with = array[1, 1, 1, 31] where commander_key_id = :pair_key and card_id = :plain;
select chk('a cedh-only change enqueues no search document',
  (select count(*) = 0 from public.search_index_queue where collection = 'commander_cards' and document_id = :pair_key || ':' || :plain));

select name, case when ok then 'PASS' else 'FAIL' end as result, detail from t order by ctid;
select count(*) filter (where not ok) as failures, count(*) as total from t;

rollback;
