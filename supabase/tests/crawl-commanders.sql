-- Exercises the per-commander crawl queue (crawl.queue and the crawl_* functions around it): seeding from EDHREC's
-- list is diff-only, the queue hands out never-visited commanders first and leaves out the ones a run already
-- finished, a visit's outcome decides whether it counts as visited, decks are stored raw in the source's own table
-- with a moved listed time recorded on an unchanged deck, and no API role but service_role reaches any of it. Runs in
-- a transaction and rolls back, so it leaves nothing behind. Needs the local catalog.
\set ON_ERROR_STOP on
begin;

create temp table t (name text, ok boolean, detail text);
grant all on t to authenticated, anon, service_role;
create or replace function chk(p_name text, p_ok boolean, p_detail text default '') returns void
language sql as $$ insert into t values (p_name, coalesce(p_ok, false), p_detail); $$;

create or replace function must_fail(p_name text, p_sql text, p_expect text) returns void
language plpgsql as $$
begin
  execute p_sql;
  insert into t values (p_name, false, 'no error raised');
exception when others then
  insert into t values (p_name, sqlerrm ilike '%' || p_expect || '%', sqlerrm);
end $$;
grant execute on function must_fail(text, text, text) to anon, authenticated, service_role;

-- A source of its own, so the checks see only what they set up; the queue starts empty for it.
insert into crawl.state (source) values ('moxfield') on conflict do nothing;
delete from crawl.queue where source = 'moxfield';

-- Two real commanders, and an EDHREC page for the pair as well as each alone, so a seed sums across pages.
select
  (select id from public.cards where slug = 'thrasios-triton-hero' and deleted_at is null) as c1,
  (select id from public.cards where slug = 'tymna-the-weaver' and deleted_at is null) as c2,
  (select oracle_id::text from public.cards where slug = 'thrasios-triton-hero' and deleted_at is null) as oc1,
  (select oracle_id::text from public.cards where slug = 'tymna-the-weaver' and deleted_at is null) as oc2
\gset
select chk('fixtures resolve', :c1 is not null and :c2 is not null);
delete from corpus.edhrec_commanders;
insert into corpus.edhrec_commanders (slug, commander_1, commander_2, deck_count, fetched_at) values
  ('test-c1', :c1, null, 500, now()),
  ('test-c2', :c2, null, 100, now()),
  ('test-pair', least(:c1, :c2), greatest(:c1, :c2), 50, now());

-- === seeding ===
-- The seed queues every commander in the catalog (crawl-queue-order.sql checks that); these checks follow the two.
select public.crawl_seed_commanders('moxfield') as first_seed \gset
select chk('a first seed adds both commanders',
  :first_seed > 0
    and (select count(*) = 2 from crawl.queue where source = 'moxfield' and commander_card_id in (:c1, :c2)));
select chk('edhrec_deck_count sums the EDHREC pages a commander is on',
  (select edhrec_deck_count = 550 from crawl.queue where source = 'moxfield' and commander_card_id = :c1));
select chk('a second seed writes nothing', public.crawl_seed_commanders('moxfield') = 0);
update corpus.edhrec_commanders set deck_count = 900 where slug = 'test-c2';
select chk('a changed count is the only row rewritten', public.crawl_seed_commanders('moxfield') = 1);

-- The queue as it serves the two commanders, in its order; every other commander the seed added is left out.
create temp table ours_ids (card_id int primary key);
insert into ours_ids values (:c1), (:c2);
create or replace function ours(p_run bigint) returns jsonb
language sql as $$
  select coalesce(jsonb_agg(e order by n), '[]'::jsonb)
    from jsonb_array_elements(public.crawl_next_commanders('moxfield', p_run, 100000)) with ordinality x (e, n)
   where (e ->> 'cardId')::int in (select card_id from ours_ids)
$$;

-- === the queue ===
insert into crawl.runs (source, state) values ('moxfield', 'running') returning id as run_id \gset
select chk('most played first',
  (select ours(:run_id) -> 0 ->> 'cardId')::int = :c2);
select chk('a queued commander carries its oracle id and is not yet visited',
  (select (q -> 'oracleId') is not null and (q ->> 'visited')::boolean = false
     from (select ours(:run_id) -> 0 as q) x));

select public.crawl_finish_commander('moxfield', :c2, :run_id,
  '{"outcome": "done", "queryName": "Tymna the Weaver", "listed": 60, "counted": 40}'::jsonb);
select chk('a finished commander is not handed back to the same run',
  (select jsonb_array_length(ours(:run_id)) = 1));
select chk('a complete visit is stamped and its name kept',
  (select last_visited_at is not null and query_name = 'Tymna the Weaver' and counted = 40
     from crawl.queue where source = 'moxfield' and commander_card_id = :c2));

select public.crawl_finish_commander('moxfield', :c1, :run_id, '{"outcome": "partial", "listed": 3}'::jsonb);
select chk('a partial visit is not stamped, so it comes back first',
  (select last_visited_at is null from crawl.queue where source = 'moxfield' and commander_card_id = :c1));
insert into crawl.runs (source, state) values ('moxfield', 'running') returning id as run2 \gset
select chk('the next run starts with the unvisited commander',
  (select ours(:run2) -> 0 ->> 'cardId')::int = :c1);

select public.crawl_finish_commander('moxfield', :c1, :run2, '{"outcome": "not_found"}'::jsonb);
insert into crawl.runs (source, state) values ('moxfield', 'running') returning id as run3 \gset
select chk('a commander not found stays out of the queue',
  (select not exists (select 1 from jsonb_array_elements(ours(:run3)) e
                       where (e ->> 'cardId')::int = :c1)));
select chk('the status counts the verification log',
  (select (public.crawl_state('moxfield') ->> 'commandersNotFound')::int = 1));
select must_fail('outcomes are a closed list',
  format('update crawl.queue set outcome = %L where source = %L', 'maybe', 'moxfield'), 'check');

-- === the queue is ordered by need ===

-- An earlier check marked c1 not_found, which keeps it out of the queue entirely; clear that so this section is about
-- the ordering and nothing else.
update crawl.queue set outcome = null, last_run_id = null where source = 'moxfield';

select (value->>'targetDecks')::int as target from public.app_config where key = 'moxfield' \gset

-- Decks the source's raw table already holds, keyed by the commander that leads them (as oracle ids, the way the
-- crawl stores them), written the way the crawl writes them so the queue's count follows. They go on c2, which an
-- earlier check made the *most played* of the two (900 against 550): need has to beat popularity, and loading the less
-- played commander instead would let this pass for the wrong reason.
select public.crawl_upsert_decks('moxfield', jsonb_agg(jsonb_build_object(
  'source_deck_id', 'zz-held-' || g, 'commanders', jsonb_build_array(:'oc2'), 'cards', jsonb_build_object(:'oc1', 1),
  'deck_size', 100, 'content_hash', 'h-' || g, 'listed_updated_at', now(), 'last_updated_at', now())))
  from generate_series(1, :target + 5) g \gset

-- Its own statement, deliberately: a mutating call and a read of what it wrote cannot share a SELECT, because every
-- subquery in one statement sees the snapshot taken before it ran. Asserting in the same select read 0 and looked like
-- a broken count. The seed in between must leave the count alone.
select public.crawl_seed_commanders('moxfield') as seeded \gset
select chk('writing decks counts them for their commander, and the seed keeps that count',
  (select held_decks = :target + 5 from crawl.queue
    where source = 'moxfield' and commander_card_id = :c2),
  (select held_decks::text from crawl.queue where source = 'moxfield' and commander_card_id = :c2));

insert into crawl.runs (source, state) values ('moxfield', 'running') returning id as run4 \gset
select chk('a commander over the target yields to one under it, however played it is',
  (select ours(:run4) -> 0 ->> 'cardId')::int = :c1,
  ours(:run4)::text);

select chk('the queue reports what it holds, so a log line can say why it chose',
  (select (ours(:run4) -> 1 ->> 'heldDecks')::int = :target + 5),
  ours(:run4)::text);

-- With nothing held they are equally needy and most-played wins again, which is why the first pass is unchanged by any
-- of this: it starts with an empty raw table. Nothing deletes decks in production, so the count is set directly.
update crawl.queue set held_decks = 0 where source = 'moxfield' and commander_card_id = :c2;
select chk('with nothing held, most played leads again',
  (select ours(:run4) -> 0 ->> 'cardId')::int = :c2,
  ours(:run4)::text);

select public.crawl_finish_commander('moxfield', :c1, :run4, '{"outcome": "fetch_cap", "fetched": 120}'::jsonb);
select chk('fetch_cap is an outcome a visit may record',
  (select outcome = 'fetch_cap' and fetched = 120 from crawl.queue
    where source = 'moxfield' and commander_card_id = :c1));

-- === the run records pushback ===
select public.crawl_finish_run(:run4,
  '{"state": "succeeded", "throttles": 4, "throttled_position": "Liesa, Forgotten Archangel page 3"}'::jsonb);
select chk('a run keeps how often the source pushed back, and where it was',
  (select throttles = 4 and throttled_position = 'Liesa, Forgotten Archangel page 3'
     from crawl.runs where id = :run4));
select chk('a quiet run records no position',
  (select throttled_position is null from crawl.runs where id = :run_id));

-- === writing decks ===
-- The crawler sends oracle ids, as the source reports them, and the raw table keeps them as they came: resolving them
-- to card ids is the collator's job.
select
  (select oracle_id::text from public.cards where deleted_at is null and name = 'Sol Ring' limit 1) as osol
\gset

select public.crawl_upsert_decks('moxfield', jsonb_build_array(jsonb_build_object(
  'source_deck_id', 'test-deck', 'commanders', jsonb_build_array(:'oc1'), 'cards', jsonb_build_object(:'osol', 1),
  'deck_size', 2, 'content_hash', 'h1',
  'listed_updated_at', '2026-09-01T00:00:00Z', 'last_updated_at', '2026-09-01T00:00:00Z'))) as first_write \gset
select chk('a new deck is written', (:'first_write'::jsonb ->> 'written')::int = 1, :'first_write');
select chk('it is stored as the source sent it, in oracle ids, in the source''s own table',
  (select commanders = array[:'oc1'::uuid] and card_oracle_ids = array[:'osol'::uuid] and quantities = array[1]::smallint[]
     from moxfield.decks where source_deck_id = 'test-deck'),
  (select commanders::text || ' ' || card_oracle_ids::text || ' ' || quantities::text
     from moxfield.decks where source_deck_id = 'test-deck'));
select chk('nothing lands in another source''s table',
  not exists (select 1 from archidekt.decks where source_deck_id = 'test-deck'));
select chk('the same deck written again changes nothing',
  (public.crawl_upsert_decks('moxfield', jsonb_build_array(jsonb_build_object(
    'source_deck_id', 'test-deck', 'commanders', jsonb_build_array(:'oc1'), 'cards', jsonb_build_object(:'osol', 1),
    'deck_size', 2, 'content_hash', 'h1',
    'listed_updated_at', '2026-09-01T00:00:00Z', 'last_updated_at', '2026-09-01T00:00:00Z'))) ->> 'written')::int = 0);
select chk('the same cards with a later listed time records the time',
  (public.crawl_upsert_decks('moxfield', jsonb_build_array(jsonb_build_object(
    'source_deck_id', 'test-deck', 'commanders', jsonb_build_array(:'oc1'), 'cards', jsonb_build_object(:'osol', 1),
    'deck_size', 2, 'content_hash', 'h1',
    'listed_updated_at', '2026-09-10T00:00:00Z', 'last_updated_at', '2026-09-01T00:00:00Z'))) ->> 'written')::int = 1);
select chk('crawl_deck_versions reads back the hash and the listed time',
  (select v -> 'test-deck' ->> 'hash' = 'h1'
      and (v -> 'test-deck' ->> 'listedUpdatedAt')::timestamptz = '2026-09-10T00:00:00Z'
     from (select public.crawl_deck_versions('moxfield', array['test-deck', 'nope']) as v) x));

-- A deck naming a card the catalog does not have yet is stored all the same: the raw table keeps what the source
-- published, and the collator holds the deck back from the corpus until every card resolves. Only an id that is not an
-- oracle id at all is refused, and comes back so the run can count it; one bad value must not fail the batch it
-- arrived in.
select public.crawl_upsert_decks('moxfield', jsonb_build_array(
  jsonb_build_object(
    'source_deck_id', 'test-unknown', 'commanders', jsonb_build_array(:'oc1'),
    'cards', jsonb_build_object(:'osol', 1, '00000000-0000-4000-8000-00000000dead', 1),
    'deck_size', 3, 'content_hash', 'h-unknown',
    'listed_updated_at', '2026-09-01T00:00:00Z', 'last_updated_at', '2026-09-01T00:00:00Z'),
  jsonb_build_object(
    'source_deck_id', 'test-malformed', 'commanders', jsonb_build_array('not-an-oracle-id'),
    'cards', jsonb_build_object(:'osol', 1),
    'deck_size', 2, 'content_hash', 'h-malformed',
    'listed_updated_at', '2026-09-01T00:00:00Z', 'last_updated_at', '2026-09-01T00:00:00Z'),
  jsonb_build_object(
    'source_deck_id', 'test-fine', 'commanders', jsonb_build_array(:'oc1'), 'cards', jsonb_build_object(:'osol', 1),
    'deck_size', 2, 'content_hash', 'h-fine',
    'listed_updated_at', '2026-09-01T00:00:00Z', 'last_updated_at', '2026-09-01T00:00:00Z'))) as mixed \gset
select chk('a deck with a card the catalog lacks is kept raw, unknown card included',
  (select card_oracle_ids @> array['00000000-0000-4000-8000-00000000dead'::uuid]
     from moxfield.decks where source_deck_id = 'test-unknown'));
select chk('a deck with a malformed id is not stored',
  not exists (select 1 from moxfield.decks where source_deck_id = 'test-malformed'));
select chk('the rest of the batch is',
  (:'mixed'::jsonb ->> 'written')::int = 2
    and exists (select 1 from moxfield.decks where source_deck_id = 'test-fine'),
  :'mixed');
select chk('only the malformed deck comes back, with the id that failed',
  (:'mixed'::jsonb -> 'unresolved') = '[{"deckId": "test-malformed", "missing": ["not-an-oracle-id"]}]'::jsonb,
  :'mixed');

select public.crawl_upsert_decks('moxfield', jsonb_build_array(jsonb_build_object(
  'source_deck_id', 'test-bracket', 'commanders', jsonb_build_array(:'oc1'), 'cards', jsonb_build_object(:'osol', 1),
  'deck_size', 2, 'content_hash', 'h-bracket', 'declared_bracket', 3,
  'listed_updated_at', '2026-09-01T00:00:00Z', 'last_updated_at', '2026-09-01T00:00:00Z'))) as bracketed \gset
select chk('a declared bracket is kept when the source sends one',
  (select declared_bracket = 3 from moxfield.decks where source_deck_id = 'test-bracket'));
select chk('a deck the source sends no bracket for stores none',
  (select declared_bracket is null from moxfield.decks where source_deck_id = 'test-deck'));
select chk('a revisit''s share of new decks replaced its page count (T056)',
  (select bool_and((value ->> 'revisitNewDecks')::int > 0 and not value ? 'revisitPages')
     from public.app_config where key in ('archidekt', 'moxfield')));
select chk('Archidekt''s revisits gather 50 new decks of 100 views or more',
  (select value -> 'revisitNewDecks' = '50'::jsonb and value -> 'minDeckViews' = '100'::jsonb
     from public.app_config where key = 'archidekt'));
select must_fail('a source without a raw table is refused',
  $q$select public.crawl_upsert_decks('nope', '[]'::jsonb)$q$, 'no raw deck table');

insert into crawl.runs (source, state) values ('moxfield', 'running') returning id as run5 \gset
select public.crawl_finish_run(:run5, '{"state": "succeeded", "skipped_unresolved": 2}'::jsonb);
select chk('a run records how many decks it could not resolve',
  (select skipped_unresolved = 2 from crawl.runs where id = :run5));

-- === API roles ===
set local role anon;
select must_fail('anon cannot seed', $q$select public.crawl_seed_commanders('moxfield')$q$, 'permission denied');
select must_fail('anon cannot read the queue', $q$select public.crawl_next_commanders('moxfield', 1, 1)$q$, 'permission denied');
select must_fail('anon cannot finish a commander',
  $q$select public.crawl_finish_commander('moxfield', 1, 1, '{}'::jsonb)$q$, 'permission denied');
select must_fail('anon cannot read held decks', $q$select public.crawl_deck_versions('moxfield', array['x'])$q$, 'permission denied');
select must_fail('anon cannot write decks', $q$select public.crawl_upsert_decks('moxfield', '[]'::jsonb)$q$, 'permission denied');
reset role;

set local role authenticated;
set local request.jwt.claims = '{"sub":"11111111-1111-1111-1111-111111111111"}';
select must_fail('a signed-in user cannot read the queue', $q$select public.crawl_next_commanders('moxfield', 1, 1)$q$, 'permission denied');
reset role;

set local role service_role;
select chk('service_role reads the queue', (select jsonb_typeof(public.crawl_next_commanders('moxfield', 0, 1)) = 'array'));
reset role;

select name, case when ok then 'PASS' else 'FAIL' end as result, detail from t order by ctid;
select count(*) filter (where not ok) as failures, count(*) as total from t;

rollback;
