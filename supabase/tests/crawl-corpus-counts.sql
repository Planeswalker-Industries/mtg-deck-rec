-- The crawl's counts kept at write time (20261201000100_crawl_corpus_counts.sql): crawl_upsert_decks adds the decks
-- it inserts to crawl.state.deck_count and recounts crawl.queue.held_decks for the commanders of every deck it writes,
-- before and after, so unchanged, refused and same-commander writes change nothing and a commander change moves the
-- count. The seed counts only the queue rows it inserts, and crawl_state and the admin overview read the stored count.
-- Runs in a transaction and rolls back, so it leaves nothing behind. Needs the local catalog.
\set ON_ERROR_STOP on
begin;

create temp table t (name text, ok boolean, detail text);
grant all on t to authenticated, anon, service_role;
create or replace function chk(p_name text, p_ok boolean, p_detail text default '') returns void
language sql as $$ insert into t values (p_name, coalesce(p_ok, false), p_detail); $$;

-- A source of its own, emptied: the counts below start from nothing, so every expected number is the test's own.
-- Nothing deletes decks in production; here the delete and the reset counts roll back together.
insert into crawl.state (source) values ('moxfield') on conflict do nothing;
delete from moxfield.decks;
update crawl.state set deck_count = 0 where source = 'moxfield';
delete from crawl.queue where source = 'moxfield';

-- Two partners and a third commander.
select
  (select id from public.cards where slug = 'thrasios-triton-hero' and deleted_at is null) as c1,
  (select id from public.cards where slug = 'tymna-the-weaver' and deleted_at is null) as c2,
  (select id from public.cards where slug = 'atraxa-praetors-voice' and deleted_at is null) as c3,
  (select oracle_id::text from public.cards where slug = 'thrasios-triton-hero' and deleted_at is null) as oc1,
  (select oracle_id::text from public.cards where slug = 'tymna-the-weaver' and deleted_at is null) as oc2,
  (select oracle_id::text from public.cards where slug = 'atraxa-praetors-voice' and deleted_at is null) as oc3,
  (select oracle_id::text from public.cards where deleted_at is null and name = 'Sol Ring' limit 1) as osol
\gset
select chk('fixtures resolve', :c1 is not null and :c2 is not null and :c3 is not null and :'osol' <> '');

-- One deck as the crawl sends it; the listed time is fixed so the same deck sent again is unchanged.
create or replace function deck(p_id text, p_commanders text[], p_hash text) returns jsonb
language sql as $$
  select jsonb_build_object(
    'source_deck_id', p_id, 'commanders', to_jsonb(p_commanders), 'cards', jsonb_build_object(p_commanders[1], 1),
    'deck_size', 2, 'content_hash', p_hash,
    'listed_updated_at', '2026-11-01T00:00:00Z', 'last_updated_at', '2026-11-01T00:00:00Z');
$$;
create or replace function held(p_card int) returns int
language sql as $$ select held_decks from crawl.queue where source = 'moxfield' and commander_card_id = p_card; $$;
create or replace function dc() returns bigint
language sql as $$ select deck_count from crawl.state where source = 'moxfield'; $$;
create or replace function counts(p_c1 int, p_c2 int, p_c3 int) returns text
language sql as $$ select format('deck_count %s, held %s/%s/%s', dc(), held(p_c1), held(p_c2), held(p_c3)); $$;

-- The queue rows the counts land on. The table is empty, so the seed counts nothing.
select public.crawl_seed_commanders('moxfield') as first_seed \gset
select chk('a seed over an empty table queues every commander at 0',
  :first_seed > 0 and held(:c1) = 0 and held(:c2) = 0 and held(:c3) = 0, counts(:c1, :c2, :c3));

-- Each write is its own statement: a read in the same statement would see the snapshot from before the call.

-- === inserts ===
select public.crawl_upsert_decks('moxfield', jsonb_build_array(deck('cc-a', array[:'oc1'], 'a1'))) as w \gset
select chk('an inserted deck adds to the deck count and to its commander',
  dc() = 1 and held(:c1) = 1 and held(:c2) = 0, counts(:c1, :c2, :c3));

select public.crawl_upsert_decks('moxfield', jsonb_build_array(deck('cc-b', array[:'oc1', :'oc2'], 'b1'))) as w \gset
select chk('a partner deck counts once in the deck count and once for each partner',
  dc() = 2 and held(:c1) = 2 and held(:c2) = 1, counts(:c1, :c2, :c3));

-- === writes that change no count ===
select public.crawl_upsert_decks('moxfield', jsonb_build_array(deck('cc-a', array[:'oc1'], 'a1'))) as w \gset
select chk('the same deck sent again writes nothing and changes no count',
  (:'w'::jsonb ->> 'written')::int = 0 and dc() = 2 and held(:c1) = 2, :'w' || ' ' || counts(:c1, :c2, :c3));

select public.crawl_upsert_decks('moxfield', jsonb_build_array(deck('cc-a', array[:'oc1'], 'a2'))) as w \gset
select chk('an update that keeps its commanders changes no count',
  (:'w'::jsonb ->> 'written')::int = 1 and dc() = 2 and held(:c1) = 2 and held(:c2) = 1, :'w' || ' ' || counts(:c1, :c2, :c3));

select public.crawl_upsert_decks('moxfield', jsonb_build_array(deck('cc-bad', array['not-an-oracle-id'], 'x1'))) as w \gset
select chk('a refused deck changes no count',
  jsonb_array_length(:'w'::jsonb -> 'unresolved') = 1 and dc() = 2, :'w' || ' ' || counts(:c1, :c2, :c3));

-- === a commander change ===
select public.crawl_upsert_decks('moxfield', jsonb_build_array(deck('cc-a', array[:'oc3'], 'a3'))) as w \gset
select chk('an update that changes commander moves the count from the old to the new',
  dc() = 2 and held(:c1) = 1 and held(:c3) = 1, counts(:c1, :c2, :c3));

select public.crawl_upsert_decks('moxfield', jsonb_build_array(deck('cc-b', array[:'oc3'], 'b2'))) as w \gset
select chk('a partner deck that changes to one commander drops both partners',
  dc() = 2 and held(:c1) = 0 and held(:c2) = 0 and held(:c3) = 2, counts(:c1, :c2, :c3));

-- === a batch ===
select public.crawl_upsert_decks('moxfield', jsonb_build_array(
  deck('cc-c', array[:'oc2'], 'c1'),
  deck('cc-d', array[:'oc1', :'oc2'], 'd1'),
  deck('cc-a', array[:'oc3'], 'a3'),
  deck('cc-bad2', array[:'oc1', 'nope'], 'x2'))) as w \gset
select chk('a batch adds only its inserts, and counts every commander they lead',
  (:'w'::jsonb ->> 'written')::int = 2 and dc() = 4 and held(:c1) = 1 and held(:c2) = 2 and held(:c3) = 2,
  :'w' || ' ' || counts(:c1, :c2, :c3));

-- The stored counts agree with a full count of the table.
select chk('held_decks matches a recount of the table for every queue row',
  not exists (
    select 1 from crawl.queue q join public.cards k on k.id = q.commander_card_id
     where q.source = 'moxfield'
       and q.held_decks <> (select count(*) from moxfield.decks d where d.commanders @> array[k.oracle_id])));
select chk('deck_count matches a count of the table', dc() = (select count(*) from moxfield.decks), counts(:c1, :c2, :c3));

-- === the seed ===
select public.crawl_seed_commanders('moxfield') as reseed \gset
select chk('a seed with no new commanders writes nothing and leaves the counts',
  :reseed = 0 and held(:c1) = 1 and held(:c2) = 2 and held(:c3) = 2, :'reseed' || ' ' || counts(:c1, :c2, :c3));

delete from crawl.queue where source = 'moxfield' and commander_card_id = :c2;
select public.crawl_seed_commanders('moxfield') as requeued \gset
select chk('a queue row seeded again gets its count from the decks held',
  :requeued = 1 and held(:c2) = 2, :'requeued' || ' ' || counts(:c1, :c2, :c3));

-- === the readers ===
select chk('crawl_state reports the stored deck count',
  (public.crawl_state('moxfield') ->> 'deckCount')::bigint = dc(), public.crawl_state('moxfield')::text);

insert into auth.users (id, instance_id, aud, role, email, encrypted_password, created_at, updated_at)
values ('eeeeeeee-0000-4000-8000-000000000112', '00000000-0000-0000-0000-000000000000', 'authenticated',
        'authenticated', 'crawl-counts-admin@test.invalid', '', now(), now());
insert into public.platform_admins (user_id, note) values ('eeeeeeee-0000-4000-8000-000000000112', 'crawl counts test');
select dc() as stored_count \gset

set local role authenticated;
set local request.jwt.claims = '{"sub":"eeeeeeee-0000-4000-8000-000000000112"}';
select chk('the admin overview reports the stored deck count, and the newest fetch',
  (select decks = :stored_count and last_fetched_at is not null
     from public.admin_crawl_overview() where source = 'moxfield'));
reset role;

select name, case when ok then 'PASS' else 'FAIL' end as result, detail from t order by ctid;
select count(*) filter (where not ok) as failures, count(*) as total from t;

rollback;
