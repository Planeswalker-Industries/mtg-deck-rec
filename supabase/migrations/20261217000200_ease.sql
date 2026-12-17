-- T125. Serving and scheduling are separate switches so the initial backfill can be verified offline.
alter type public.sync_job add value if not exists 'precompute_ease';

insert into public.app_config (key, value) values ('ease', '{
  "enabled": false, "scheduled": false, "generation": 1, "refreshDays": 30,
  "ridgeShare": 0.25, "minSupport": 2, "maxItems": 1000, "minDecks": 20,
  "links": 50, "neutralQuantile": 0.9
}');

create table public.ease_models (
  id integer generated always as identity primary key,
  commander_key_id integer unique references public.commander_keys(id) on delete cascade,
  color_identity smallint unique check (color_identity between 0 and 31),
  card_ids integer[] not null check (cardinality(card_ids) between 1 and 1000),
  deck_hash bytea not null,
  generation integer not null,
  links integer,
  fitted_at timestamptz not null default now(),
  checked_at timestamptz not null default now(),
  check ((commander_key_id is null) <> (color_identity is null)),
  check (case when commander_key_id is null then links is null else links is not null and links > 0 end)
);
create table public.ease_weights (
  model_id integer not null references public.ease_models(id) on delete cascade,
  card_id integer not null references public.cards(id) on delete cascade,
  weights bytea not null,
  primary key (model_id, card_id)
);
alter table public.ease_models enable row level security;
alter table public.ease_weights enable row level security;
revoke all on public.ease_models, public.ease_weights from public, anon, authenticated;
grant select, insert, update, delete on public.ease_models, public.ease_weights to service_role;

-- Missing field means disabled/unavailable. Explicit JSON null means a healthy lookup with no model.
create function public.deck_ease_payload(p_key integer, p_mask smallint, p_deck integer[])
returns jsonb language plpgsql stable set search_path = '' as $$
declare
  cfg jsonb;
  m public.ease_models%rowtype;
begin
  select value into cfg from public.app_config where key = 'ease';
  if (cfg->>'enabled')::boolean is not true then return '{}'::jsonb; end if;
  select * into m from public.ease_models where commander_key_id = p_key;
  if not found then
    select * into m from public.ease_models where color_identity = p_mask;
  end if;
  if not found then
    if not exists (select 1 from public.ease_models) then return '{}'::jsonb; end if;
    return '{"ease":null}'::jsonb;
  end if;
  if m.links is not null and m.links is distinct from (cfg->>'links')::integer then return '{}'::jsonb; end if;
  return jsonb_build_object('ease', jsonb_build_object(
    'format', 1, 'colour', m.color_identity is not null, 'card_ids', m.card_ids,
    -- One row per model card in the deck as clamped here; null weights mark a stored row that is missing.
    'rows', coalesce((
      select jsonb_agg(jsonb_build_array(i.card_id, encode(w.weights, 'base64')) order by i.card_id)
      from unnest(m.card_ids) as i(card_id)
      left join public.ease_weights w on w.model_id = m.id and w.card_id = i.card_id
      where i.card_id = any(p_deck)
    ), '[]'::jsonb)
  ));
exception when others then
  raise warning 'EASE lookup unavailable (%)', sqlstate;
  return '{}'::jsonb;
end
$$;
revoke all on function public.deck_ease_payload(integer, smallint, integer[]) from public, anon, authenticated;
grant execute on function public.deck_ease_payload(integer, smallint, integer[]) to service_role;

-- Preserve the existing affinity query and reuse its clamped deck and resolved commander.
create or replace function public.serving_deck_affinity(
  p_commander_ids integer[],
  p_card_ids integer[],
  p_exclude integer[] default '{}',
  p_allow_game_changers boolean default true,
  p_neighbours integer default null
)
returns jsonb
language sql
stable
security definer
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
    -- Each pair from the deck card's side: the other card, and ln(lift) from the key's table (0) or the corpus's (1).
    select case when exists (select 1 from deck d where d.card_id = x.card_a) then x.card_b else x.card_a end as other,
           ln(x.lift) as pmi,
           x.source
    from (select card_a, card_b, lift, 0 as source from own union all select card_a, card_b, lift, 1 from glob) x
  ),
  strongest as (
    -- A card the key's pairs know is read from them; otherwise from the corpus's.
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
  ) || (select public.deck_ease_payload(t.key_id, t.mask, array(select card_id from deck)) from target t)
$$;

revoke all on function public.serving_deck_affinity(integer[], integer[], integer[], boolean, integer) from public;
grant execute on function public.serving_deck_affinity(integer[], integer[], integer[], boolean, integer)
  to anon, authenticated, service_role;
