-- Bracket bands (T114). The bracket a player asks for changes no ranking today. The precompute now estimates every
-- corpus deck's bracket with our own estimator (@mtg/core deckBracket; a TopDeck deck is 5 by source, a declared
-- bracket never counts) and counts decks per band: low = 1-2, mid = 3, high = 4-5. Every band array below holds three
-- counts in that order (BRACKET_BANDS in @mtg/core), and is null until the precompute first fills the row.
--
-- serving_cards hands the app each card's band counts for the commander set (summed over its sources at their weights,
-- like decks_with; null for a derived pair, which gets the global counts only) and its global band counts. Band totals
-- reach the request with each key's stats (commander_stats.bracket_counts) and per colour identity
-- (corpus_identity_stats.bracket_counts), as deck counts do. Learned ranker v2 reads them.

-- === serving tables ===

alter table public.commander_card_stats add column if not exists band_decks_with integer[];
comment on column public.commander_card_stats.band_decks_with is
  'Decks of the key running the card, per estimated bracket band [low, mid, high] (T114).';

alter table public.commander_card_scores add column if not exists band_decks_with real[];
comment on column public.commander_card_scores.band_decks_with is
  'band_decks_with summed over the set''s sources at their weights, like decks_with; [low, mid, high] (T114).';

alter table public.card_global_stats add column if not exists band_decks_with integer[];
comment on column public.card_global_stats.band_decks_with is
  'Corpus decks running the card, per estimated bracket band [low, mid, high] (T114).';

-- commander_stats.bracket_counts exists (written '{}' until now) and keeps its shape: {"low": n, "mid": n, "high": n}.
comment on column public.commander_stats.bracket_counts is
  'Decks of the key per estimated bracket band: {"low": n, "mid": n, "high": n} (T114); {} until the precompute fills it.';

alter table public.corpus_identity_stats add column if not exists bracket_counts jsonb not null default '{}'::jsonb;
comment on column public.corpus_identity_stats.bracket_counts is
  'Corpus decks of the colour identity per estimated bracket band: {"low": n, "mid": n, "high": n} (T114).';

-- The search index reads none of the band counts, so a band-only change to a commander's card enqueues nothing: the
-- first precompute after this migration fills band_decks_with on every row (about 5M) and would otherwise queue each.
drop trigger if exists search_index_commander_card_stats on public.commander_card_stats;
create trigger search_index_commander_card_stats
after insert or delete on public.commander_card_stats
for each row execute function public.enqueue_search_commander_card();
drop trigger if exists search_index_commander_card_stats_update on public.commander_card_stats;
create trigger search_index_commander_card_stats_update
after update on public.commander_card_stats
for each row
when ((old.decks_with, old.inclusion_shrunk, old.synergy, old.eligible_decks)
      is distinct from (new.decks_with, new.inclusion_shrunk, new.synergy, new.eligible_decks))
execute function public.enqueue_search_commander_card();

grant select on public.commander_card_stats, public.commander_card_scores, public.card_global_stats,
  public.commander_stats, public.corpus_identity_stats to anon, authenticated;

-- === serving_card ===

alter type public.serving_card
  add attribute band_decks_with real[],
  add attribute global_band_decks_with integer[];

-- serving_cards: as 20261103000100_serving_staple.sql, with the two band columns last (the type's attribute order).
create or replace function public.serving_cards(p_commander_ids integer[], p_card_ids integer[])
returns setof public.serving_card
language sql
stable
security definer
set search_path = ''
set enable_nestloop = on
as $$
  with commanders as (
    select coalesce(array_agg(distinct x order by x), '{}'::integer[]) as ids from unnest(p_commander_ids) as x
  ),
  target_set as (
    select m.ids[1] as c1,
           coalesce(m.ids[2], 0) as c2,
           cardinality(m.ids) as n,
           s.commander_1 is not null as known,
           coalesce(s.derived, false) as derived,
           s.edhrec_floor,
           s.edhrec_decks,
           k.id as key_id,
           st.deck_count as key_decks
    from commanders m
    left join public.commander_sets s on s.commander_1 = m.ids[1] and s.commander_2 = coalesce(m.ids[2], 0)
    left join public.commander_keys k on s.derived and k.commander_1 = m.ids[1] and k.commander_2 = m.ids[2]
    left join public.commander_stats st on st.commander_key_id = k.id
  )
  select c.id,
         c.oracle_id, c.name, c.slug, c.mana_value, c.mana_cost, c.type_line, c.color_identity, c.images, c.game_changer,
         c.released_at, c.reference_price_usd, c.reference_price_finish, c.prices_as_of, c.legal_commander,
         c.can_be_commander, c.partner_kind, c.partner_qualifier, c.copy_limit, c.is_basic_land, c.artist, c.keywords,
         to_char(coalesce(st.first_printed_at, c.released_at), 'YYYY-MM'),
         g.rate, g.decks_with, g.eligible_decks,
         s.decks_with, s.commander_decks,
         p.decks_with, p.too_early,
         coalesce(r.role_ids, '{}'::uuid[]),
         coalesce(s.prior_rate, pr.prior_rate), coalesce(s.prior_decks, pr.prior_decks), t.edhrec_floor, t.edhrec_decks,
         case when t.derived then coalesce(o.decks_with, 0) end,
         case when t.derived then coalesce(t.key_decks - coalesce(o.eligible_decks, t.key_decks), 0) end,
         c.produced_mana, c.fetchable_mana, c.fetchable_basic_only, c.layout, st.staple_score,
         case when not t.derived then s.band_decks_with end,
         g.band_decks_with
  from (select distinct unnest(p_card_ids) as id) ids
  join public.cards c on c.id = ids.id and c.deleted_at is null
  cross join target_set t
  left join public.card_stats st on st.card_id = c.id
  left join public.card_global_stats g on g.card_id = c.id
  left join public.commander_card_scores s
    on t.known and s.commander_1 = t.c1 and s.commander_2 = t.c2 and s.card_id = c.id
  left join public.commander_card_stats o
    on t.derived and o.commander_key_id = t.key_id and o.card_id = c.id
  left join public.commander_card_priors pr
    on t.derived and pr.commander_1 = t.c1 and pr.commander_2 = t.c2 and pr.card_id = c.id
  left join lateral (
    select sum(pt.decks_with)::integer as decks_with, sum(pt.too_early)::integer as too_early
    from public.partner_card_totals pt
    where (not t.known or t.derived) and t.n = 2 and pt.commander_id in (t.c1, t.c2) and pt.card_id = c.id
  ) p on true
  left join lateral (
    select array_agg(cr.role_id order by cr.role_id) as role_ids from public.card_roles cr where cr.card_id = c.id
  ) r on true
$$;

revoke execute on function public.serving_cards(integer[], integer[]) from public;
grant execute on function public.serving_cards(integer[], integer[]) to anon, authenticated, service_role;
