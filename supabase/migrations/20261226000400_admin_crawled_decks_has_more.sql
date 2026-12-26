-- Deck sources (/admin/crawls) never listed a deck on hosted: admin_list_crawled_decks counted crawl.decks on every page
-- (15 s against the API's 8 s limit), and a commander search walked the decks by fetched_at until it had met enough
-- of them (20 s). The count is gone: the page reads one row past its end and says whether there are more.
--
-- A search gathers the matching decks through the commanders and deck id indexes, then sorts them. Words that match
-- more than c_max_gathered decks ("the") are spread through the whole crawl, so there the walk by fetched_at soon fills
-- a page. Timed on hosted: a page in 0.1 s, the commanders named Atraxa (2,000 decks) in 0.3 s, broad words in 1 to 2 s.
-- No new index.
--
-- total_count becomes has_more, which Postgres takes only as a drop and a create; the arguments stay.
--
-- Rollback: drop function public.admin_list_crawled_decks(text, text, integer, integer), then run the function and
-- grants of 20261126000600_crawled_decks_list_speed.sql. Deploy the app before this change first.

drop function if exists public.admin_list_crawled_decks(text, text, integer, integer);

create function public.admin_list_crawled_decks(
  p_source text default null,
  p_search text default null,
  p_offset integer default 0,
  p_limit integer default 25
)
returns table (
  id bigint,
  source text,
  source_deck_id text,
  commander_names text[],
  deck_size integer,
  distinct_cards integer,
  listed_updated_at timestamptz,
  last_updated_at timestamptz,
  fetched_at timestamptz,
  content_hash text,
  -- The same on every row: the list goes on past this page.
  has_more boolean
)
language plpgsql
stable
security definer
set search_path = ''
-- A plan kept for any search reads the whole crawl for a broad word: plan each call for the words it was given.
set plan_cache_mode = force_custom_plan
as $$
declare
  -- Well above one commander's decks (2,000 for a popular one), and few enough to read in about a second.
  c_max_gathered constant integer := 10000;
  v_limit integer := least(greatest(coalesce(p_limit, 25), 1), 100);
  v_offset integer := greatest(coalesce(p_offset, 0), 0);
  v_search text := nullif(btrim(coalesce(p_search, '')), '');
  -- Oracle ids of the cards whose name matches the search; the decks led by any of them match.
  v_commanders uuid[];
  v_gathered integer;
  -- The page's decks and the one after them, newest first.
  v_ids bigint[];
begin
  perform public.require_platform_admin();

  if v_search is not null then
    select coalesce(array_agg(c.oracle_id), '{}'::uuid[])
      into v_commanders
      from public.cards c
     where c.name ilike '%' || v_search || '%';

    -- Table by table and unsorted: ordered by fetched_at here, the planner walks that index and filters.
    with matching as materialized (
      select m.id, m.fetched_at
        from (
          select d.id, d.fetched_at from archidekt.decks d
           where (p_source is null or p_source = 'archidekt') and (d.source_deck_id = v_search or d.commanders && v_commanders)
          union all
          select d.id, d.fetched_at from moxfield.decks d
           where (p_source is null or p_source = 'moxfield') and (d.source_deck_id = v_search or d.commanders && v_commanders)
          union all
          select d.id, d.fetched_at from topdeck.decks d
           where (p_source is null or p_source = 'topdeck') and (d.source_deck_id = v_search or d.commanders && v_commanders)
        ) m
       limit c_max_gathered + 1
    )
    select (select count(*) from matching),
           array(select m.id from matching m order by m.fetched_at desc, m.id desc offset v_offset limit v_limit + 1)
      into v_gathered, v_ids;
  end if;

  if v_search is null or v_gathered > c_max_gathered then
    v_ids := array(
      select d.id
        from crawl.decks d
       where (p_source is null or d.source = p_source)
         and (v_search is null or d.source_deck_id = v_search or d.commanders && v_commanders)
       order by d.fetched_at desc, d.id desc
      offset v_offset
       limit v_limit + 1
    );
  end if;

  return query
  select
    d.id, d.source, d.source_deck_id,
    coalesce(
      (select array_agg(c.name order by c.name) from public.cards c where c.oracle_id = any (d.commanders)),
      '{}'::text[]
    ) as commander_names,
    d.deck_size, cardinality(d.card_oracle_ids) as distinct_cards, d.listed_updated_at, d.last_updated_at, d.fetched_at,
    d.content_hash, cardinality(v_ids) > v_limit as has_more
  from crawl.decks d
  where d.id = any (v_ids[1:v_limit])
  order by d.fetched_at desc, d.id desc;
end;
$$;

revoke execute on function public.admin_list_crawled_decks(text, text, integer, integer) from public, anon;
grant execute on function public.admin_list_crawled_decks(text, text, integer, integer) to authenticated, service_role;
