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
