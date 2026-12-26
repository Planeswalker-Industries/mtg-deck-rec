-- The admin view of the crawled corpus: readable by a platform admin, refused to everyone else, and never through
-- PostgREST. Runs in a transaction and rolls back, so it leaves nothing behind.
--
-- The point of these checks is the guard. The raw deck schemas (archidekt, moxfield) hold third-party decklists and
-- are deliberately off PostgREST's exposed schema list; these functions are the single doorway to them, so "a
-- signed-in non-admin gets nothing" is the property that has to keep being true.
\set ON_ERROR_STOP on
begin;

create temp table t (name text, ok boolean, detail text);
grant all on t to authenticated, anon;
create or replace function chk(p_name text, p_ok boolean, p_detail text default '') returns void
language sql as $$ insert into t values (p_name, coalesce(p_ok, false), p_detail); $$;

insert into auth.users (id, instance_id, aud, role, email, encrypted_password, created_at, updated_at)
values
  ('dddddddd-0000-4000-8000-000000000001', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'crawl-admin@test.invalid', '', now(), now()),
  ('dddddddd-0000-4000-8000-000000000002', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'crawl-player@test.invalid', '', now(), now());

create temp table parked as select * from public.platform_admins;
delete from public.platform_admins;
insert into public.platform_admins (user_id, note) values ('dddddddd-0000-4000-8000-000000000001', 'crawl test admin');

-- A deck of the test's own, stored the way the crawl stores it (oracle ids), with a commander the catalog knows so
-- name resolution is actually exercised. The second card's oracle id names no catalog row, standing in for a card the
-- catalog doesn't have yet.
insert into archidekt.decks (source_deck_id, commanders, card_oracle_ids, quantities, deck_size, content_hash, listed_updated_at, last_updated_at)
select 'zz-admin-test-deck',
       array[(select oracle_id from public.cards where deleted_at is null and name = 'Sol Ring' limit 1)],
       array[(select oracle_id from public.cards where deleted_at is null and name = 'Sol Ring' limit 1),
             '00000000-0000-4000-8000-00000000beef'::uuid],
       array[1, 29]::smallint[],
       100, 'zz-admin-test-hash', now(), now();

-- Four decks under a commander no real deck has (an ante card), a second apart, three from Archidekt and one from
-- TopDeck, so a search for it has a known order and end.
create temp table paged (n integer, source text, source_deck_id text);
insert into paged
values (1, 'archidekt', 'zz-admin-page-1'), (2, 'topdeck', 'zz-admin-page-2'), (3, 'archidekt', 'zz-admin-page-3'), (4, 'archidekt', 'zz-admin-page-4');
grant select on paged to authenticated;

insert into topdeck.tournaments (tid, format, started_at, players) values ('zz-admin-test-tid', 'EDH', now(), 4);
insert into archidekt.decks (source_deck_id, commanders, card_oracle_ids, quantities, deck_size, content_hash, listed_updated_at, last_updated_at, fetched_at)
select p.source_deck_id, array[c.oracle_id], array[c.oracle_id], array[100]::smallint[], 100, p.source_deck_id, now(), now(), now() - make_interval(secs => p.n)
  from paged p, public.cards c where p.source = 'archidekt' and c.name = 'Contract from Below';
insert into topdeck.decks (source_deck_id, commanders, card_oracle_ids, quantities, deck_size, content_hash, listed_updated_at, last_updated_at, fetched_at, tid, standing, wins, draws, losses)
select p.source_deck_id, array[c.oracle_id], array[c.oracle_id], array[100]::smallint[], 100, p.source_deck_id, now(), now(), now() - make_interval(secs => p.n), 'zz-admin-test-tid', 1, 0, 0, 0
  from paged p, public.cards c where p.source = 'topdeck' and c.name = 'Contract from Below';

-- What a word matching thousands of decks should list, read the plain way.
create temp table broad as
select d.id, row_number() over (order by d.fetched_at desc, d.id desc) as n
  from crawl.decks d
 where d.commanders && (select coalesce(array_agg(oracle_id), '{}') from public.cards where name ilike '%the%')
 order by d.fetched_at desc, d.id desc
 limit 30;
grant select on broad to authenticated;

-- === signed out ===
set local role anon;
do $$
begin
  perform public.admin_crawl_overview();
  perform chk('anon cannot read the crawl overview', false, 'it answered');
exception when others then
  perform chk('anon cannot read the crawl overview', true, sqlerrm);
end;
$$;
do $$
begin
  perform public.admin_list_crawled_decks();
  perform chk('anon cannot list crawled decks', false, 'it answered');
exception when others then
  perform chk('anon cannot list crawled decks', true, sqlerrm);
end;
$$;
reset role;

-- === a signed-in player who is not an admin ===
set local role authenticated;
set local request.jwt.claims = '{"sub":"dddddddd-0000-4000-8000-000000000002"}';
do $$
begin
  perform public.admin_list_crawled_decks();
  perform chk('a non-admin cannot list crawled decks', false, 'it answered');
exception when others then
  perform chk('a non-admin cannot list crawled decks', true, sqlerrm);
end;
$$;
do $$
begin
  perform public.admin_crawled_deck_cards(1);
  perform chk('a non-admin cannot read a deck''s cards', false, 'it answered');
exception when others then
  perform chk('a non-admin cannot read a deck''s cards', true, sqlerrm);
end;
$$;
-- The schema itself stays unreachable: these functions are the only doorway, not a convenience over an open table.
do $$
begin
  perform 1 from archidekt.decks limit 1;
  perform chk('a non-admin cannot read archidekt.decks directly', false, 'it answered');
exception when others then
  perform chk('a non-admin cannot read archidekt.decks directly', true, sqlerrm);
end;
$$;
do $$
begin
  perform 1 from crawl.decks limit 1;
  perform chk('a non-admin cannot read crawl.decks directly', false, 'it answered');
exception when others then
  perform chk('a non-admin cannot read crawl.decks directly', true, sqlerrm);
end;
$$;
reset role;

-- === the admin ===
set local role authenticated;
set local request.jwt.claims = '{"sub":"dddddddd-0000-4000-8000-000000000001"}';

select chk('an admin sees the crawl overview',
           (select count(*) from public.admin_crawl_overview()) >= 1,
           (select count(*)::text || ' source(s)' from public.admin_crawl_overview()));

select chk('an admin sees the test deck',
           exists (select 1 from public.admin_list_crawled_decks() where source_deck_id = 'zz-admin-test-deck'));

-- Commander card ids are resolved to names, because an id on screen tells nobody anything.
select chk('commanders come back as names',
           (select 'Sol Ring' = any(commander_names) from public.admin_list_crawled_decks(p_search => 'zz-admin-test-deck')),
           (select array_to_string(commander_names, ', ') from public.admin_list_crawled_decks(p_search => 'zz-admin-test-deck')));

select chk('distinct cards counts the keys, not the copies',
           (select distinct_cards = 2 and deck_size = 100 from public.admin_list_crawled_decks(p_search => 'zz-admin-test-deck')));

select chk('search finds a deck by its id',
           (select count(*) = 1 from public.admin_list_crawled_decks(p_search => 'zz-admin-test-deck')));

select chk('search that matches nothing returns nothing',
           (select count(*) = 0 from public.admin_list_crawled_decks(p_search => 'zzzz-no-such-deck')));

-- Paging: has_more says whether a row follows the page, and is the same on each of its rows.
select chk('a page that ends early says there are more',
           (select count(*) = 3 and bool_and(has_more) from public.admin_list_crawled_decks(p_search => 'Contract from Below', p_limit => 3)));

select chk('a page that ends on the last deck says there are none',
           (select count(*) = 4 and not bool_or(has_more) from public.admin_list_crawled_decks(p_search => 'Contract from Below', p_limit => 4)));

select chk('the next page starts where the last one ended',
           (select array_agg(source_deck_id) = array['zz-admin-page-4'] and not bool_or(has_more)
              from public.admin_list_crawled_decks(p_search => 'Contract from Below', p_offset => 3, p_limit => 3)));

select chk('the whole list pages the same way',
           (select count(*) = 2 and bool_and(has_more) from public.admin_list_crawled_decks(p_limit => 2)));

select chk('a commander search lists every source, newest first',
           (select array_agg(source_deck_id order by n) from paged)
             = (select array_agg(source_deck_id) from public.admin_list_crawled_decks(p_search => lower('Contract from Below'))));

select chk('a deck id search has nothing after it',
           (select count(*) = 1 and not bool_or(has_more) from public.admin_list_crawled_decks(p_search => 'zz-admin-page-2', p_limit => 1)));

-- Each source alone, searched and not.
select chk('a source filter keeps its own decks: ' || f.source,
           (select array_agg(p.source_deck_id order by p.n) from paged p where p.source = f.source)
             = (select array_agg(d.source_deck_id) from public.admin_list_crawled_decks(p_source => f.source, p_search => 'Contract from Below') d)
           and (select count(*) >= 1 and bool_and(d.source = f.source) from public.admin_list_crawled_decks(p_source => f.source) d))
  from (values ('archidekt'), ('topdeck')) f(source);

select chk('a source with no such deck lists none',
           not exists (select 1 from public.admin_list_crawled_decks(p_source => 'moxfield', p_search => 'Contract from Below')));

select chk('a word matching thousands of decks lists the newest of them',
           (select array_agg(id order by n) from broad where n between 6 and 30)
             is not distinct from (select array_agg(id) from public.admin_list_crawled_decks(p_search => 'the', p_offset => 5, p_limit => 25)));

-- The cards, with quantities, and a card the catalog no longer has kept rather than quietly dropped: a stored deck
-- shrinking on screen would hide exactly the sort of thing this page exists to show.
select chk('a deck''s cards come back with quantities',
           (select count(*) = 2 from public.admin_crawled_deck_cards(
              (select id from public.admin_list_crawled_decks(p_search => 'zz-admin-test-deck')))));

select chk('a card the catalog does not have is kept, with a null name and its oracle id',
           (select count(*) = 1 from public.admin_crawled_deck_cards(
              (select id from public.admin_list_crawled_decks(p_search => 'zz-admin-test-deck')))
             where name is null and oracle_id = '00000000-0000-4000-8000-00000000beef'));

select chk('a known card comes back with its oracle id',
           (select count(*) = 1 from public.admin_crawled_deck_cards(
              (select id from public.admin_list_crawled_decks(p_search => 'zz-admin-test-deck')))
             where name = 'Sol Ring'
               and oracle_id = (select oracle_id::text from public.cards
                                 where deleted_at is null and name = 'Sol Ring' limit 1)));

select chk('the quantity is the deck''s, not a count of rows',
           (select quantity = 29 from public.admin_crawled_deck_cards(
              (select id from public.admin_list_crawled_decks(p_search => 'zz-admin-test-deck'))) where name is null));

reset role;

insert into public.platform_admins select * from parked;

select name, case when ok then 'pass' else 'FAIL' end as result, detail from t order by name;
select count(*) filter (where not ok) as failures, count(*) as total from t;

rollback;
