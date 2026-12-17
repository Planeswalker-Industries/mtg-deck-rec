-- EASE in the affinity read (T125): `deck_ease_payload` and the `ease` field `serving_deck_affinity` adds to its one round.
-- Switched off, the read returns no `ease` field and touches no EASE table; switched on, a deck's commander model comes
-- ahead of its exact-colour model, JSON null means a healthy lookup with no model, `{}` means unavailable, and the rows
-- are the deck's own cards only, inside the deck clamp. The pair fields equal the previous function's (20261007000100)
-- on the same inputs, and no API role reads the EASE tables or runs the helper. Needs the local catalog and migration
-- 20261217000200. Runs in a transaction and rolls back, so it leaves nothing behind.
\set ON_ERROR_STOP on
begin;

create temp table t (name text, ok boolean, detail text);
grant all on t to authenticated, anon;
create or replace function chk(p_name text, p_ok boolean, p_detail text default '') returns void
language sql as $$ insert into t values (p_name, coalesce(p_ok, false), p_detail); $$;
grant execute on function chk(text, boolean, text) to anon, authenticated;

-- The affinity read before T125 (20261007000100_review_fixes.sql), for the parity checks. Same body, no `ease` field.
create function pg_temp.old_affinity(
  p_commander_ids integer[],
  p_card_ids integer[],
  p_exclude integer[] default '{}',
  p_allow_game_changers boolean default true,
  p_neighbours integer default null
)
returns jsonb
language sql
stable
set search_path = ''
as $$
  with limits as (
    select (select (value ->> 'deckCards')::integer from public.app_config where key = 'serving_limits') as deck_cards,
           (select (value -> 'affinity' ->> 'neighbours')::integer from public.app_config where key = 'scoring') as neighbours
  ),
  commanders as (
    select coalesce(array_agg(distinct x order by x), '{}'::integer[]) as ids
    from unnest(coalesce(p_commander_ids, '{}'::integer[])) as x
  ),
  wanted as (
    select greatest(least(coalesce(p_neighbours, l.neighbours), l.neighbours), 0) as n from limits l
  ),
  target as materialized (
    select m.ids[1] as c1,
           coalesce(m.ids[2], 0) as c2,
           coalesce((select bit_or(c.color_identity) from public.cards c where c.id = any (m.ids) and c.deleted_at is null), 0)::smallint as mask,
           (select k.id from public.commander_keys k
             where k.commander_1 = m.ids[1] and coalesce(k.commander_2, 0) = coalesce(m.ids[2], 0)) as key_id
    from commanders m
  ),
  deck as materialized (
    select distinct x as card_id
    from unnest((coalesce(p_card_ids, '{}'::integer[]))[1:(select deck_cards from limits)]) as x
  ),
  own as materialized (
    select p.card_a, p.card_b, p.lift
    from public.commander_card_pairs p
    join target t on p.commander_1 = t.c1 and p.commander_2 = t.c2
    join deck d on d.card_id = p.card_a
    union
    select p.card_a, p.card_b, p.lift
    from public.commander_card_pairs p
    join target t on p.commander_1 = t.c1 and p.commander_2 = t.c2
    join deck d on d.card_id = p.card_b
  ),
  glob as materialized (
    select p.card_a, p.card_b, p.lift from public.card_pairs p join deck d on d.card_id = p.card_a
    union
    select p.card_a, p.card_b, p.lift from public.card_pairs p join deck d on d.card_id = p.card_b
  ),
  weights as (
    select d.card_id, coalesce(s.inclusion_shrunk, g.rate, 0)::real as rate, coalesce(s.decks_with, 0) as key_decks
    from deck d
    cross join target t
    left join public.commander_card_stats s on s.commander_key_id = t.key_id and s.card_id = d.card_id
    left join public.card_global_stats g on g.card_id = d.card_id
  ),
  links as (
    select case when exists (select 1 from deck d where d.card_id = x.card_a) then x.card_b else x.card_a end as other,
           ln(x.lift) as pmi,
           x.source
    from (select card_a, card_b, lift, 0 as source from own union all select card_a, card_b, lift, 1 from glob) x
  ),
  strongest as (
    select l.other,
           case when bool_or(l.source = 0) then sum(l.pmi) filter (where l.source = 0) else sum(l.pmi) end as strength
    from links l
    where not exists (select 1 from deck d where d.card_id = l.other)
    group by l.other
  ),
  neighbours as materialized (
    select s.other as card_id, row_number() over (order by s.strength desc, s.other) as rank
    from strongest s
    join public.cards card on card.id = s.other
    cross join target t
    cross join wanted w
    where w.n > 0
      and card.deleted_at is null
      and card.legal_commander = 'legal'
      and not card.is_basic_land
      and (card.color_identity & ~t.mask) = 0
      and card.id <> all (coalesce(p_exclude, '{}'::integer[]))
      and (p_allow_game_changers or not card.game_changer)
    order by s.strength desc, s.other
    limit (select n from wanted)
  )
  select jsonb_build_object(
    'own', coalesce((select jsonb_agg(jsonb_build_array(card_a, card_b, lift)) from own), '[]'::jsonb),
    'global', coalesce((select jsonb_agg(jsonb_build_array(card_a, card_b, lift)) from glob), '[]'::jsonb),
    'cards', coalesce((select jsonb_agg(jsonb_build_array(card_id, rate, key_decks)) from weights), '[]'::jsonb),
    'neighbours', coalesce(
      (select jsonb_agg(to_jsonb(r) order by n.rank)
         from public.serving_cards(p_commander_ids, array(select card_id from neighbours)) r
         join neighbours n on n.card_id = r.card_id),
      '[]'::jsonb)
  )
$$;

-- Scans of the EASE tables in this transaction so far, to show a read touched them or not.
create function pg_temp.ease_scans() returns bigint language sql as $$
  select coalesce(sum(coalesce(seq_scan, 0) + coalesce(idx_scan, 0)), 0)::bigint
  from pg_stat_xact_user_tables where schemaname = 'public' and relname in ('ease_models', 'ease_weights')
$$;

-- === fixtures ===
-- Three solo commanders of three different colour sets, the first the one with the most pairs of its own (the parity
-- check reads it), and four legal nonland cards.
select k.commander_1 as cmd1, k.id as key1, k.color_identity as mask1
from public.commander_keys k
join public.cards c on c.id = k.commander_1 and c.deleted_at is null
left join lateral (select count(*) as n from public.commander_card_pairs p where p.commander_1 = k.commander_1 and p.commander_2 = 0) p on true
where k.commander_2 is null
order by p.n desc, k.id limit 1 \gset
select k.commander_1 as cmd2, k.id as key2, k.color_identity as mask2
from public.commander_keys k join public.cards c on c.id = k.commander_1 and c.deleted_at is null
where k.commander_2 is null and k.color_identity <> :mask1
order by k.id limit 1 \gset
select k.commander_1 as cmd3, k.id as key3, k.color_identity as mask3
from public.commander_keys k join public.cards c on c.id = k.commander_1 and c.deleted_at is null
where k.commander_2 is null and k.color_identity not in (:mask1, :mask2)
order by k.id limit 1 \gset
select ids[1] as x, ids[2] as y, ids[3] as z, ids[4] as w
from (select array_agg(id order by id) as ids from (
  select id from public.cards
  where legal_commander = 'legal' and not is_basic_land and deleted_at is null and id not in (:cmd1, :cmd2, :cmd3)
  order by id limit 4) s) a \gset
select chk('fixtures resolve', :cmd1 is not null and :cmd2 is not null and :cmd3 is not null and :w is not null
  and (select color_identity from public.cards where id = :cmd1) = :mask1
  and (select color_identity from public.cards where id = :cmd2) = :mask2);

-- Models are this test's own: the backfill's go for the transaction.
truncate public.ease_weights, public.ease_models;
update public.app_config set value = value || '{"enabled": true}' where key = 'ease';

select chk('{} while switched on with no model anywhere',
  public.deck_ease_payload(:key1, :mask1::smallint, array[:x]) = '{}'::jsonb
  and not (public.serving_deck_affinity(array[:cmd1], array[:x]) ? 'ease'));

insert into public.ease_models (commander_key_id, color_identity, card_ids, deck_hash, generation, links) values
  (:key1, null, array[:x, :y, :z], '\x01', 1, 50),
  (null, :mask1, array[:x, :w], '\x02', 1, null),
  (null, :mask2, array[:y, :z], '\x03', 1, null);
insert into public.ease_weights (model_id, card_id, weights)
select m.id, v.card_id, v.weights
from public.ease_models m
join (values
  ('own', :x, '\x0101'::bytea), ('own', :y, '\x0102'::bytea), ('own', :z, '\x0103'::bytea),
  ('colour1', :x, '\x0201'::bytea), ('colour1', :w, '\x0204'::bytea),
  ('colour2', :y, '\x0302'::bytea), ('colour2', :z, '\x0303'::bytea)
) v(model, card_id, weights)
  on v.model = case when m.commander_key_id is not null then 'own' when m.color_identity = :mask1 then 'colour1' else 'colour2' end;

-- === switched on ===
select public.serving_deck_affinity(array[:cmd1], array[:x, :y, :w]) -> 'ease' as e \gset
select chk('a commander with its own model reads it ahead of its colours''',
  (:'e'::jsonb ->> 'colour')::boolean = false
  and (:'e'::jsonb -> 'card_ids') = jsonb_build_array(:x, :y, :z)
  and (:'e'::jsonb ->> 'format')::int = 1, :'e');
select chk('rows are the deck''s cards the model holds, by id, weights in base64',
  (:'e'::jsonb -> 'rows') = jsonb_build_array(jsonb_build_array(:x, encode('\x0101'::bytea, 'base64')),
                                              jsonb_build_array(:y, encode('\x0102'::bytea, 'base64'))), :'e');

select public.serving_deck_affinity(array[:cmd2], array[:y, :x]) -> 'ease' as e \gset
select chk('a commander with no model of its own falls back to its exact colours''',
  (:'e'::jsonb ->> 'colour')::boolean = true
  and (:'e'::jsonb -> 'card_ids') = jsonb_build_array(:y, :z)
  and (:'e'::jsonb -> 'rows') = jsonb_build_array(jsonb_build_array(:y, encode('\x0302'::bytea, 'base64'))), :'e');

select chk('JSON null when neither the commander nor its colours have a model and others exist',
  public.serving_deck_affinity(array[:cmd3], array[:x]) -> 'ease' = 'null'::jsonb
  and public.serving_deck_affinity(array[:cmd3], array[:x]) ? 'ease');

select chk('a deck with none of the model''s cards gets the model and no rows',
  (public.serving_deck_affinity(array[:cmd1], array[:w]) -> 'ease' -> 'rows') = '[]'::jsonb);

update public.app_config set value = jsonb_set(value, '{deckCards}', '2') where key = 'serving_limits';
select chk('rows stop at the deck clamp, as the pairs do',
  (select array_agg((r ->> 0)::int order by (r ->> 0)::int)
     from jsonb_array_elements(public.serving_deck_affinity(array[:cmd1], array[:z, :x, :y]) -> 'ease' -> 'rows') r)
  = (select array_agg(v order by v) from unnest(array[:z, :x]) v));
update public.app_config set value = jsonb_set(value, '{deckCards}', '250') where key = 'serving_limits';

savepoint missing_row;
delete from public.ease_weights w using public.ease_models m
  where w.model_id = m.id and m.commander_key_id = :key1 and w.card_id = :y;
select chk('a model card in the deck with no stored row comes back with null weights',
  (public.serving_deck_affinity(array[:cmd1], array[:x, :y]) -> 'ease' -> 'rows')
  = jsonb_build_array(jsonb_build_array(:x, encode('\x0101'::bytea, 'base64')), jsonb_build_array(:y, null)));
rollback to savepoint missing_row;

update public.app_config set value = value || '{"links": 25}' where key = 'ease';
select chk('{} when the commander model''s links differ from the settings''',
  public.deck_ease_payload(:key1, :mask1::smallint, array[:x]) = '{}'::jsonb
  and not (public.serving_deck_affinity(array[:cmd1], array[:x]) ? 'ease'));
select chk('a colour model carries no links, so it still reads',
  (public.serving_deck_affinity(array[:cmd2], array[:y]) -> 'ease' ->> 'colour')::boolean = true);
update public.app_config set value = value || '{"links": 50}' where key = 'ease';

select pg_temp.ease_scans() as before_on \gset
select public.serving_deck_affinity(array[:cmd1], array[:x]) is not null as ignored \gset
select chk('switched on, the read scans the EASE tables (the counter works)', pg_temp.ease_scans() > :before_on);

-- === switched off ===
update public.app_config set value = value || '{"enabled": false}' where key = 'ease';
select pg_temp.ease_scans() as before_off \gset
select chk('switched off, no ease field',
  not (public.serving_deck_affinity(array[:cmd1], array[:x, :y]) ? 'ease')
  and not (public.serving_deck_affinity(array[:cmd2], array[:y]) ? 'ease')
  and public.deck_ease_payload(:key1, :mask1::smallint, array[:x]) = '{}'::jsonb);
select chk('switched off, the read touches no EASE table', pg_temp.ease_scans() = :before_off,
  (pg_temp.ease_scans() - :before_off)::text || ' scans');

delete from public.app_config where key = 'ease';
select chk('no ease settings reads as switched off',
  not (public.serving_deck_affinity(array[:cmd1], array[:x]) ? 'ease'));
insert into public.app_config (key, value) values ('ease', '{"enabled": true, "links": 50}');

-- === the pair fields are unchanged ===
-- The most played cards of cmd1's key make a deck its own pairs know; a commander with no key of its own reads the
-- corpus's alone. Each read compared with the old function's, switched on (the models above) and off.
select array(select s.card_id from public.commander_card_stats s where s.commander_key_id = :key1
             order by s.decks_with desc, s.card_id limit 60) as deck1 \gset
select chk('the parity deck has cards', cardinality(:'deck1'::int[]) > 0);
select chk('switched on, own, global, cards and neighbours equal the old read''s',
  (public.serving_deck_affinity(array[:cmd1], :'deck1'::int[]) - 'ease') = pg_temp.old_affinity(array[:cmd1], :'deck1'::int[])
  and (public.serving_deck_affinity(array[:cmd1], :'deck1'::int[], array[:x], false, 10) - 'ease')
      = pg_temp.old_affinity(array[:cmd1], :'deck1'::int[], array[:x], false, 10)
  and (public.serving_deck_affinity(array[:x], :'deck1'::int[]) - 'ease') = pg_temp.old_affinity(array[:x], :'deck1'::int[])
  and (public.serving_deck_affinity(array[:cmd2, :cmd3], :'deck1'::int[]) - 'ease')
      = pg_temp.old_affinity(array[:cmd2, :cmd3], :'deck1'::int[]));
update public.app_config set value = value || '{"enabled": false}' where key = 'ease';
select chk('switched off, the whole read equals the old one''s',
  public.serving_deck_affinity(array[:cmd1], :'deck1'::int[]) = pg_temp.old_affinity(array[:cmd1], :'deck1'::int[])
  and public.serving_deck_affinity(array[:cmd1], :'deck1'::int[], '{}', true, 0)
      = pg_temp.old_affinity(array[:cmd1], :'deck1'::int[], '{}', true, 0));
select chk('the parity read is not empty',
  jsonb_array_length(pg_temp.old_affinity(array[:cmd1], :'deck1'::int[]) -> 'own') > 0
  and jsonb_array_length(pg_temp.old_affinity(array[:cmd1], :'deck1'::int[]) -> 'neighbours') > 0);

-- === who may read ===
update public.app_config set value = value || '{"enabled": true}' where key = 'ease';
select chk('no API role reads the EASE tables',
  not has_table_privilege('anon', 'public.ease_models', 'select')
  and not has_table_privilege('authenticated', 'public.ease_models', 'select')
  and not has_table_privilege('anon', 'public.ease_weights', 'select')
  and not has_table_privilege('authenticated', 'public.ease_weights', 'select'));
select chk('no API role runs deck_ease_payload',
  not has_function_privilege('anon', 'public.deck_ease_payload(integer, smallint, integer[])', 'execute')
  and not has_function_privilege('authenticated', 'public.deck_ease_payload(integer, smallint, integer[])', 'execute'));

set local role anon;
select chk('anon gets a deck''s EASE rows through the affinity read',
  jsonb_array_length(public.serving_deck_affinity(array[:cmd1], array[:x]) -> 'ease' -> 'rows') = 1);
do $$
begin
  perform 1 from public.ease_weights limit 1;
  insert into t values ('anon cannot read ease_weights directly', false, 'no error');
exception when insufficient_privilege then
  insert into t values ('anon cannot read ease_weights directly', true, '');
end $$;
reset role;

select name, case when ok then 'PASS' else 'FAIL' end as result, detail from t order by ctid;
select count(*) filter (where not ok) as failures, count(*) as total from t;

rollback;
