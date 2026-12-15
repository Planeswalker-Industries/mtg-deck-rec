-- Game Changers in our own tables (T141, Wizards' Brackets Beta Update of 2026-12-14). Membership and each card's
-- official category live here, and cards.game_changer, the column every reader uses, is set from them. Scryfall's flag
-- moves to cards.scryfall_game_changer, which sync:catalog fills, and is only compared against ours. Card lists never
-- go in a migration: `cli import:game-changers` loads Wizards' list, and the admin page edits it.

-- === The five official categories (definitions, not card lists) ===

create table public.game_changer_categories (
  key text primary key check (key ~ '^[a-z_]+$'),
  name text not null check (char_length(name) between 1 and 60),
  sort smallint not null unique
);

insert into public.game_changer_categories (key, name, sort) values
  ('disruption', 'Disruption', 1),
  ('tutors', 'Tutors', 2),
  ('resource_advantage', 'Resource Advantage', 3),
  ('permanent_fast_mana', 'Permanent Fast Mana', 4),
  ('combo_pieces', 'Combo Pieces', 5);

alter table public.game_changer_categories enable row level security;
create policy game_changer_categories_read on public.game_changer_categories for select to anon, authenticated using (true);
revoke all on public.game_changer_categories from anon, authenticated;
grant select on public.game_changer_categories to anon, authenticated;
grant all on public.game_changer_categories to service_role;

-- === Membership: one category per card ===

create table public.game_changer_cards (
  card_id integer primary key references public.cards (id),
  category_key text not null references public.game_changer_categories (key),
  -- Where the membership comes from (Wizards' announcement); null for an admin edit with no source.
  source_url text check (source_url is null or char_length(source_url) between 1 and 500),
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users (id) on delete set null
);
create index game_changer_cards_category on public.game_changer_cards (category_key);

alter table public.game_changer_cards enable row level security;
-- Readable by all; written only by the import job (service role) and the admin_* functions.
create policy game_changer_cards_read on public.game_changer_cards for select to anon, authenticated using (true);
revoke all on public.game_changer_cards from anon, authenticated;
grant select on public.game_changer_cards to anon, authenticated;
grant all on public.game_changer_cards to service_role;

-- === Scryfall's flag in its own column ===

alter table public.cards add column scryfall_game_changer boolean not null default false;
comment on column public.cards.scryfall_game_changer is
  'Scryfall''s game_changer flag, written by sync:catalog and only compared against game_changer_cards (T141).';
comment on column public.cards.game_changer is
  'A Game Changer by our list (game_changer_cards), set by apply_game_changers(); never by sync:catalog (T141).';

-- Today's flag is Scryfall's: copied, so nothing changes until the first import.
update public.cards set scryfall_game_changer = true where game_changer;

-- === Setting cards.game_changer from the list ===

-- Sets cards.game_changer from game_changer_cards, writing only the rows whose flag changes, and returns how many.
-- Those rows reach the search index queue through search_index_cards_update (game_changer is in its column list).
create function public.apply_game_changers()
returns integer
language sql
security definer
set search_path = ''
as $$
  with target as (
    select c.id, exists (select 1 from public.game_changer_cards g where g.card_id = c.id) as flag
    from public.cards c
    where c.game_changer or c.id in (select g.card_id from public.game_changer_cards g)
  ),
  changed as (
    update public.cards c
    set game_changer = t.flag
    from target t
    where t.id = c.id and c.game_changer is distinct from t.flag
    returning 1
  )
  select count(*)::int from changed;
$$;

revoke all on function public.apply_game_changers() from public, anon, authenticated;
grant execute on function public.apply_game_changers() to service_role;

-- === bracket_cards(): also each Game Changer's category ===

-- As 20261212000300_win_routes.sql, plus gameChangers: every card cards.game_changer flags (Scryfall's flags until
-- the first import), gameChangerCategories: {card_id, category_key} for every listed card, and
-- gameChangerCategoryNames: {key, name} for every category, in its order.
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
      '[]'::jsonb)
  )
$$;

revoke all on function public.bracket_cards() from public;
grant execute on function public.bracket_cards() to anon, authenticated, service_role;
