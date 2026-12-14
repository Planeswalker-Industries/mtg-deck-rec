-- T139: how Build finds a way to win at brackets 3 to 5, from data only. Spellbook results that win by themselves (or
-- with an attacker), and Tagger tags (UUIDs, children through the hierarchy) for the cards a combat or drain finish is
-- made of: per role a list of tag sets, a card fitting the role when it carries every tag of one set (typal-share and
-- quadratic for a typal payoff). bracket_cards() gains the cards in each win role.

update public.app_config
set value = value || jsonb_build_object('winRoutes', $json$
{
  "maxComboPieces": 3,
  "comboWinResults": [
    "^(Win the game|Each opponent loses the game|Target opponent loses the game)$",
    "^Infinite (combat )?damage$",
    "^Infinite lifeloss$",
    "^Infinite mill$",
    "^Infinite hasty creature tokens$"
  ],
  "combatResults": ["^Infinite (turns|combat phases)"],
  "wideBoardCreatures": 6,
  "sharedTypeMinimum": 5,
  "tagIds": {
    "overrun": [["d206f5ab-b97c-4c39-84a5-5b0c305db5f6"]],
    "typalPayoff": [["b550dc28-c712-4f0f-a5d9-2e2a0e754b9a", "1244d241-3a8e-4bc9-83ec-a863c4305f96"]],
    "deathDrain": [["00dd108a-d034-45a8-92e1-02c8fc59980d"]],
    "sacrificeOutlet": [["2ffaa10e-0f39-4a97-a7d2-a78f76826334"]],
    "tokenEngine": [["ce1f9c34-7191-49e5-bdfe-f4eeae2ad0c2"]],
    "tokenDamage": [["2805baba-e957-4608-8cca-d547485d5cb6"]]
  },
  "supportResults": {
    "combat": ["^Infinite (turns|combat phases|(hasty )?creature tokens)"],
    "drain": ["^Infinite (creature tokens|creature ETB|death triggers|sacrifice triggers)"]
  }
}
$json$::jsonb)
where key = 'brackets';

-- The cards the bracket rules watch, and the cards in each win role (winRoutes.tagIds).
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
      '{}'::jsonb)
  )
$$;

revoke all on function public.bracket_cards() from public;
grant execute on function public.bracket_cards() to anon, authenticated, service_role;
