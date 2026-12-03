-- Bracket bands (T114): the band columns exist with their types, the API roles read them, serving_cards hands a card's
-- set and global band counts to anon (none of the set's for a derived pair), and a band-only change to a commander's
-- card enqueues no search document. Runs in a transaction and rolls back, so it leaves nothing behind. Needs the local
-- catalog.
\set ON_ERROR_STOP on
begin;

create temp table t (name text, ok boolean, detail text);
grant all on t to authenticated, anon, service_role;
create or replace function chk(p_name text, p_ok boolean, p_detail text default '') returns void
language sql as $$ insert into t values (p_name, coalesce(p_ok, false), p_detail); $$;
grant execute on function chk(text, boolean, text) to anon, authenticated, service_role;

-- === columns and types ===
create temp view col as
  select table_name::text as tbl, column_name::text as col, udt_name::text as udt, is_nullable::text as nullable,
         column_default::text as dflt
  from information_schema.columns where table_schema = 'public';
select chk('commander_card_stats.band_decks_with is integer[]',
  (select udt = '_int4' and nullable = 'YES' from col where tbl = 'commander_card_stats' and col = 'band_decks_with'));
select chk('commander_card_scores.band_decks_with is real[]',
  (select udt = '_float4' and nullable = 'YES' from col where tbl = 'commander_card_scores' and col = 'band_decks_with'));
select chk('card_global_stats.band_decks_with is integer[]',
  (select udt = '_int4' and nullable = 'YES' from col where tbl = 'card_global_stats' and col = 'band_decks_with'));
select chk('commander_stats.bracket_counts keeps its type and default',
  (select udt = 'jsonb' and nullable = 'NO' and dflt is null from col where tbl = 'commander_stats' and col = 'bracket_counts'));
select chk('corpus_identity_stats.bracket_counts is jsonb, {} by default',
  (select udt = 'jsonb' and nullable = 'NO' and dflt = '''{}''::jsonb' from col where tbl = 'corpus_identity_stats' and col = 'bracket_counts'));
select chk('serving_card ends with the two band attributes',
  (select array_agg(attname::text order by attnum) from (
     select attname, attnum from pg_attribute
     where attrelid = 'public.serving_card'::regclass and attnum > 0 and not attisdropped
     order by attnum desc limit 2) last_two)
    = array['band_decks_with', 'global_band_decks_with']);

-- === fixtures: Thrasios and Tymna as a stored set; `plain` and `blue1` played cards in their colours ===
create temp view played as
  select c.id, c.color_identity, c.game_changer, c.legal_commander, g.rate
  from public.card_global_stats g
  join public.cards c on c.id = g.card_id
  where c.deleted_at is null and not c.is_basic_land;
select
  (select id from public.cards where deleted_at is null and name = 'Thrasios, Triton Hero') as thrasios,
  (select id from public.cards where deleted_at is null and name = 'Tymna the Weaver') as tymna,
  (select id from played where legal_commander = 'legal' and not game_changer and color_identity = 0 order by rate desc, id limit 1) as plain,
  (select id from played where legal_commander = 'legal' and not game_changer and color_identity = 2 order by rate desc, id limit 1) as blue1
\gset
select chk('fixtures resolve', :thrasios is not null and :tymna is not null and :plain is not null and :blue1 is not null);
select least(:thrasios, :tymna) as c1, greatest(:thrasios, :tymna) as c2 \gset

update public.card_global_stats set band_decks_with = array[100, 60, 40] where card_id = :plain;
update public.card_global_stats set band_decks_with = null where card_id = :blue1;

delete from public.commander_sets where commander_1 = :c1 and commander_2 = :c2;
insert into public.commander_sets (commander_1, commander_2, use_commander, has_sources) values (:c1, :c2, true, true);
delete from public.commander_card_scores where commander_1 = :c1 and commander_2 = :c2;
insert into public.commander_card_scores
  (commander_1, commander_2, card_id, decks_with, commander_decks, pool_score, corpus_value, weight_scale, band_decks_with)
values (:c1, :c2, :plain, 10, 20, 0.9, 0.8, 1, array[2.5, 3, 4.5]::real[]),
       (:c1, :c2, :blue1, 5, 20, 0.7, 0.6, 1, null);

-- === serving_cards, as anon ===
set local role anon;
select chk('a stored set''s card carries its weighted band counts and its global ones',
  (select band_decks_with = array[2.5, 3, 4.5]::real[] and global_band_decks_with = array[100, 60, 40]
     from public.serving_cards(array[:c1, :c2], array[:plain])));
select chk('a card not yet counted by band reads null for both',
  (select band_decks_with is null and global_band_decks_with is null
     from public.serving_cards(array[:c1, :c2], array[:blue1])));
select chk('anon reads the band columns of the serving tables',
  (select count(band_decks_with) >= 0 from public.commander_card_stats where card_id = :plain)
  and (select count(band_decks_with) >= 0 from public.commander_card_scores where card_id = :plain)
  and (select count(*) = 1 from public.card_global_stats where card_id = :plain and band_decks_with is not null)
  and (select count(bracket_counts) >= 0 from public.corpus_identity_stats));
reset role;

-- === a derived pair: no set band counts, the global ones only ===
insert into public.commander_keys (commander_1, commander_2, color_identity, slug)
select :c1, :c2, 23, 'bracket-bands-test-derived-pair'
where not exists (select 1 from public.commander_keys where commander_1 = :c1 and commander_2 = :c2);
select id as pair_key from public.commander_keys where commander_1 = :c1 and commander_2 = :c2 \gset
delete from public.commander_stats where commander_key_id = :pair_key;
insert into public.commander_stats (commander_key_id, deck_count, source_counts, bracket_counts)
values (:pair_key, 7, '{}', '{"low": 2, "mid": 3, "high": 2}');
delete from public.commander_card_stats where commander_key_id = :pair_key;
insert into public.commander_card_stats (commander_key_id, card_id, decks_with, inclusion_shrunk, synergy, eligible_decks, band_decks_with)
values (:pair_key, :plain, 3, 0.4, 0.1, 5, array[1, 1, 1]);
update public.commander_sets set derived = true where commander_1 = :c1 and commander_2 = :c2;

set local role anon;
select chk('a derived pair''s card has no set band counts, only the global ones',
  (select band_decks_with is null and global_band_decks_with = array[100, 60, 40] and own_decks_with = 3
     from public.serving_cards(array[:c1, :c2], array[:plain])));
select chk('anon reads a key''s band totals',
  (select bracket_counts = '{"low": 2, "mid": 3, "high": 2}'::jsonb from public.commander_stats where commander_key_id = :pair_key));
reset role;

-- === search queue: band-only changes enqueue nothing ===
delete from public.search_index_queue where collection = 'commander_cards' and document_id = :pair_key || ':' || :plain;
update public.commander_card_stats set band_decks_with = array[0, 2, 1] where commander_key_id = :pair_key and card_id = :plain;
select chk('a band-only change enqueues no search document',
  (select count(*) = 0 from public.search_index_queue where collection = 'commander_cards' and document_id = :pair_key || ':' || :plain));
update public.commander_card_stats set decks_with = 4 where commander_key_id = :pair_key and card_id = :plain;
select chk('a deck-count change still enqueues one',
  (select count(*) = 1 from public.search_index_queue where collection = 'commander_cards' and document_id = :pair_key || ':' || :plain));
delete from public.commander_card_stats where commander_key_id = :pair_key and card_id = :plain;
select chk('a delete still enqueues one',
  (select count(*) = 1 from public.search_index_queue where collection = 'commander_cards' and document_id = :pair_key || ':' || :plain));

select name, case when ok then 'PASS' else 'FAIL' end as result, detail from t order by ctid;
select count(*) filter (where not ok) as failures, count(*) as total from t;

rollback;
