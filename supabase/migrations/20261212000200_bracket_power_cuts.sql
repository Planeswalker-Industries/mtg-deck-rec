-- T139. Read only public catalog and serving aggregates. No tournament data
-- means no reading until the four-band precompute finishes.
create or replace function public.bracket_power_rates() returns jsonb
language sql stable security invoker set search_path = ''
as $$
with coverage as (
 select mask,sum((bracket_counts->>'cedh')::bigint) as n
 from generate_series(0,31) mask join public.corpus_identity_stats s on (mask & ~s.color_identity)=0 group by mask
)
select jsonb_agg(jsonb_build_array(c.id,least(1.0,coalesce(g.band_decks_with[4]::float8/nullif(d.n,0),0)),c.color_identity,c.game_changer,c.legal_commander='legal',split_part(c.type_line,' // ',1) ~ '\mLand\M'))
from public.cards c join coverage d on d.mask=c.color_identity
left join public.card_global_stats g on g.card_id=c.id where c.deleted_at is null and d.n>0
$$;
revoke execute on function public.bracket_power_rates() from public;
grant execute on function public.bracket_power_rates() to anon, authenticated, service_role;

-- Local corpus medians. Apply the snapshot-specific statement separately on release.
update public.app_config set value=jsonb_set(value,'{powerCuts}','{"2":0.037055444139444824,"3":0.05785665248282908,"4":0.08259650595080231,"5":0.40597523155365156}'::jsonb) where key='brackets';
