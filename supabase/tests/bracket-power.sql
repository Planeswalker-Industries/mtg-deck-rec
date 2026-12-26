-- Exercise the serving reader under the public app role. Local precomputed catalog required.
begin;
set local role anon;
do $$
declare
  cuts jsonb := public.get_public_config('brackets')->'powerCuts';
  rates jsonb := public.bracket_power_rates();
  card integer;
  expected float8;
  actual float8;
begin
  if (cuts ?& array['2','3','4','5'] and (cuts->>'2')::float8 <= (cuts->>'3')::float8
      and (cuts->>'3')::float8 < (cuts->>'4')::float8 and (cuts->>'4')::float8 < (cuts->>'5')::float8) is not true then
    raise exception 'Invalid calibrated cuts';
  end if;
  select c.id,g.band_decks_with[4]::float8 / (select sum((s.bracket_counts->>'cedh')::integer)
    from public.corpus_identity_stats s where (s.color_identity & c.color_identity)=c.color_identity)
    into card,expected from public.cards c join public.card_global_stats g on c.id=g.card_id where c.name='Rhystic Study';
  select (r->>1)::float8 into actual from jsonb_array_elements(rates) r where (r->>0)::int=card;
  if expected is null or actual is null or abs(actual-expected)>1e-10 then raise exception 'Incorrect color-legal tournament share'; end if;
end;
$$;
rollback;

-- Every win-route tag exists and names cards, so a renamed or retired Tagger tag can't empty a role unnoticed.
begin;
set local role anon;
do $$
declare
  roles jsonb := public.get_public_config('brackets')->'winRoutes'->'tagIds';
  cards jsonb := public.bracket_cards()->'winRoles';
  role text;
begin
  if roles is null then raise exception 'winRoutes.tagIds missing'; end if;
  for role in select jsonb_object_keys(roles) loop
    if coalesce(jsonb_array_length(cards->role), 0) = 0 then raise exception 'Win role % names no cards', role; end if;
  end loop;
end;
$$;
rollback;

-- A combo Spellbook lists notable setup for is served with notable_setup, as collated.
begin;
create temp table pick on commit drop as
select p.variant_id, p.pieces
from public.spellbook_combo_pieces p join public.spellbook_combo_details d using (variant_id)
where d.notable_setup and cardinality(p.commander_pieces) = 0
limit 1;
grant select on pick to anon;
set local role anon;
do $$
declare
  v text;
  ids integer[];
  served boolean;
begin
  select variant_id, pieces into v, ids from pick;
  if v is null then raise exception 'No collated combo needs notable setup'; end if;
  select c.notable_setup into served from public.serving_deck_combos(ids, '{}', '{}', true, false) c where c.variant_id = v;
  if served is not true then raise exception 'serving_deck_combos lost notable_setup for %', v; end if;
end;
$$;
rollback;

-- The cards every deck runs: named in order by bracket_cards(), with no weight in the power score.
begin;
set local role anon;
do $$
declare
  every_deck integer[] := array(select jsonb_array_elements_text(public.bracket_cards()->'everyDeck')::int);
  weighed integer;
begin
  if every_deck <> array(select c.id from unnest(array['sol-ring','command-tower','arcane-signet']) with ordinality as w(slug, place)
                         join public.cards c on c.slug = w.slug order by w.place) then
    raise exception 'bracket_cards() does not name Sol Ring, Command Tower and Arcane Signet in order: %', every_deck;
  end if;
  select count(*) into weighed from jsonb_array_elements(public.bracket_power_rates()) r
    where (r->>0)::int = any (every_deck) and (r->>1)::float8 <> 0;
  if weighed > 0 then raise exception 'A card every deck runs still weighs in the power score'; end if;
end;
$$;
rollback;
