-- Cards every deck runs (owner, 2026-12-23): Build takes them first whenever it may, and they carry no weight in the power
-- score, since a card in nearly every deck says nothing about one. Named by oracle id in app_config.brackets.everyDeck, in
-- the order Build takes them: Sol Ring, Command Tower, Arcane Signet.
--
-- The power cuts move with them. Each is the median score of the decks our rules place in a group (tournament decks for
-- 5), and most decks hold Sol Ring and Arcane Signet, so without them every score is lower. Recalculated by `eval:ranker
-- --bracket-builds` on the 2026-12-15 snapshot, as the cuts they replace were; both go in together or decks would read a
-- bracket too low.
update public.app_config
   set value = value || jsonb_build_object(
         'everyDeck', '["6ad8011d-3471-4369-9d68-b264cc027487", "0895c9b7-ae7d-4bb3-af17-3b75deb50a25", "0bc7f093-bef0-4f1a-852c-4b75ebf54838"]'::jsonb,
         'powerCuts', '{"2": 0.015124252634340734, "3": 0.03556429820908275, "4": 0.04320972120118111, "5": 0.3905112186106491}'::jsonb),
       updated_at = now()
 where key = 'brackets'
   and not value ? 'everyDeck';

-- bracket_cards() names them by card id, beside the other cards the bracket rules watch.
create or replace function public.bracket_cards()

returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with cfg as (
    select value from public.app_config where key = 'brackets'
  ),
  watched as (
    select 'massLandDenial'::text as kind, t::uuid as tag_id from cfg, jsonb_array_elements_text(cfg.value -> 'massLandDenialTagIds') as t
    union all
    select 'extraTurns', t::uuid from cfg, jsonb_array_elements_text(cfg.value -> 'extraTurnTagIds') as t
  ),
  live as (
    select id from public.cards where deleted_at is null and type_line not ilike '%Planeswalker%'
  ),
  tagged as (
    select distinct w.kind, ct.card_id
    from watched w
    join public.tag_closure tc on tc.ancestor_id = w.tag_id
    join public.card_tags ct on ct.tag_id = tc.descendant_id
    join live c on c.id = ct.card_id
  ),
  -- Each tag set of a win role, one row per tag.
  win_tags as (
    select r.key as role, s.ord, jsonb_array_length(s.tags) as size, t::uuid as tag_id
    from cfg,
      jsonb_each(coalesce(cfg.value -> 'winRoutes' -> 'tagIds', '{}'::jsonb)) as r,
      jsonb_array_elements(r.value) with ordinality as s(tags, ord),
      jsonb_array_elements_text(s.tags) as t
  ),
  -- A card fits a role when it carries every tag of one of its sets.
  win as (
    select distinct role, card_id from (
      select w.role, w.ord, w.size, ct.card_id
      from win_tags w
      join public.tag_closure tc on tc.ancestor_id = w.tag_id
      join public.card_tags ct on ct.tag_id = tc.descendant_id
      join live c on c.id = ct.card_id
      group by w.role, w.ord, w.size, ct.card_id
      having count(distinct w.tag_id) = w.size
    ) fits
  )
  select jsonb_build_object(
    'massLandDenial', coalesce((select jsonb_agg(card_id order by card_id) from tagged where kind = 'massLandDenial'), '[]'::jsonb),
    'extraTurns', coalesce((select jsonb_agg(card_id order by card_id) from tagged where kind = 'extraTurns'), '[]'::jsonb),
    'winRoles', coalesce(
      (select jsonb_object_agg(role, ids) from (select role, jsonb_agg(card_id order by card_id) as ids from win group by role) r),
      '{}'::jsonb),
    'gameChangers', coalesce(
      (select jsonb_agg(c.id order by c.id) from public.cards c where c.game_changer and c.deleted_at is null),
      '[]'::jsonb),
    'gameChangerCategories', coalesce(
      (select jsonb_agg(jsonb_build_object('card_id', g.card_id, 'category_key', g.category_key) order by g.card_id)
       from public.game_changer_cards g),
      '[]'::jsonb),
    'gameChangerCategoryNames', coalesce(
      (select jsonb_agg(jsonb_build_object('key', k.key, 'name', k.name) order by k.sort) from public.game_changer_categories k),
      '[]'::jsonb),
    'everyDeck', coalesce(
      (select jsonb_agg(c.id order by e.place)
       from cfg, jsonb_array_elements_text(coalesce(cfg.value -> 'everyDeck', '[]'::jsonb)) with ordinality as e(oracle_id, place)
       join public.cards c on c.oracle_id = e.oracle_id::uuid and c.deleted_at is null),
      '[]'::jsonb)
  )
$$;

revoke all on function public.bracket_cards() from public;
grant execute on function public.bracket_cards() to anon, authenticated, service_role;

-- Their rate reads 0 for every reader of the power score: Build, Deck stats, Review, Swap and Fix.
create or replace function public.bracket_power_rates() returns jsonb
language sql stable set search_path = '' as $$
with coverage as (
 select mask,sum((bracket_counts->>'cedh')::bigint) as n
 from generate_series(0,31) mask join public.corpus_identity_stats s on (mask & ~s.color_identity)=0 group by mask
),
every_deck as (
 select e::uuid as oracle_id
 from public.get_public_config('brackets') as value, jsonb_array_elements_text(coalesce(value->'everyDeck','[]'::jsonb)) as e
)
select jsonb_agg(jsonb_build_array(c.id,
  case when c.oracle_id in (select oracle_id from every_deck) then 0 else least(1.0,coalesce(g.band_decks_with[4]::float8/nullif(d.n,0),0)) end,
  c.color_identity,c.game_changer,c.legal_commander='legal',split_part(c.type_line,' // ',1) ~ '\mLand\M'))
from public.cards c join coverage d on d.mask=c.color_identity
left join public.card_global_stats g on g.card_id=c.id where c.deleted_at is null and d.n>0
$$;

revoke execute on function public.bracket_power_rates() from public;
grant execute on function public.bracket_power_rates() to anon, authenticated, service_role;
