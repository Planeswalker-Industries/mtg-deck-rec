-- The serving tables and the reads the request path makes of them (T055): what the API roles may read and run, that
-- each read works out the commander set itself (its pool, its colours, its counts), applies the deck's filters
-- (colours, legality, Game Changers, cards in the deck, owned only) in the old functions' order, and returns each card
-- whole, and that the stored substitutes hold every deck's first N in pool order. Runs in a transaction and rolls back, so
-- it leaves nothing behind. Needs the local catalog.
\set ON_ERROR_STOP on
begin;

create temp table t (name text, ok boolean, detail text);
grant all on t to authenticated, anon, service_role;
create or replace function chk(p_name text, p_ok boolean, p_detail text default '') returns void
language sql as $$ insert into t values (p_name, coalesce(p_ok, false), p_detail); $$;
grant execute on function chk(text, boolean, text) to anon, authenticated, service_role;
create or replace function must_fail(p_name text, p_sql text, p_expect text) returns void
language plpgsql as $$
begin
  execute p_sql;
  insert into t values (p_name, false, 'no error raised');
exception when others then
  insert into t values (p_name, sqlerrm ilike '%' || p_expect || '%', sqlerrm);
end $$;
grant execute on function must_fail(text, text, text) to anon, authenticated, service_role;

-- Thrasios (G/U) and Tymna (W/B): mask 23. The other cards are the most played of their kind (a baseline row is what
-- the partner pool joins on), picked by their flags so a catalog update can't turn a fixture into a Game Changer.
-- `lonely` is a commander the precompute has no set for, so its requests draw on its colours' most played cards.
create temp view played as
  select c.id, c.color_identity, c.game_changer, c.legal_commander, g.rate
  from public.card_global_stats g
  join public.cards c on c.id = g.card_id
  where c.deleted_at is null and not c.is_basic_land;
select
  (select id from public.cards where deleted_at is null and name = 'Thrasios, Triton Hero') as thrasios,
  (select id from public.cards where deleted_at is null and name = 'Tymna the Weaver') as tymna,
  (select id from played where legal_commander = 'legal' and not game_changer and color_identity = 0 order by rate desc, id limit 1) as plain,
  (select id from played where legal_commander = 'legal' and not game_changer and color_identity = 2 order by rate desc, id limit 1) as blue1,
  (select id from played where legal_commander = 'legal' and not game_changer and color_identity = 2 order by rate desc, id offset 1 limit 1) as blue2,
  (select id from played where legal_commander = 'legal' and not game_changer and color_identity = 8 order by rate desc, id limit 1) as red,
  (select id from played where legal_commander = 'legal' and not game_changer and color_identity = 1 order by rate desc, id limit 1) as white,
  (select id from played where legal_commander = 'legal' and game_changer and (color_identity & ~23) = 0 order by rate desc, id limit 1) as changer,
  (select min(id) from public.cards where deleted_at is null and legal_commander = 'banned' and (color_identity & ~23) = 0) as banned,
  (select min(c.id) from public.cards c
    where c.deleted_at is null and c.can_be_commander and c.color_identity = 2
      and not exists (select 1 from public.commander_sets s where s.commander_1 = c.id and s.commander_2 = 0)) as lonely,
  (select min(card_id) from public.card_roles) as with_roles
\gset
select chk('fixtures resolve', :thrasios is not null and :tymna is not null and :plain is not null and :blue1 is not null
  and :blue2 is not null and :blue1 <> :blue2 and :red is not null and :white is not null and :changer is not null
  and :banned is not null and :lonely is not null and :with_roles is not null);
select least(:thrasios, :tymna) as c1, greatest(:thrasios, :tymna) as c2 \gset

-- === the add pool ===
delete from public.commander_sets where commander_1 = :c1 and commander_2 = :c2;
insert into public.commander_sets (commander_1, commander_2, use_commander, has_sources) values (:c1, :c2, true, true);
delete from public.commander_card_scores where commander_1 = :c1 and commander_2 = :c2;
-- The pair may be derived on this database (T070): a stored set has no pool rows there.
delete from public.commander_pair_pool where commander_1 = :c1 and commander_2 = :c2;
delete from public.commander_card_priors where commander_1 = :c1 and commander_2 = :c2;
insert into public.commander_card_scores (commander_1, commander_2, card_id, decks_with, commander_decks, pool_score, corpus_value, weight_scale)
values (:c1, :c2, :plain, 10, 20, 0.9, 0.8, 1),
       (:c1, :c2, :blue1, 5, 20, 0.7, 0.6, 1),
       (:c1, :c2, :red, 5, 20, 0.95, 0.6, 1),
       (:c1, :c2, :changer, 5, 20, 0.8, 0.6, 1),
       (:c1, :c2, :banned, 5, 20, 0.99, 0.6, 1);

select chk('a scored commander set draws on its own cards only, best first, in its colours and legal',
  (select array_agg((card).card_id order by "position") from public.serving_add_pool(array[:thrasios, :tymna], '{}', true, null, 10))
    = array[:plain, :changer, :blue1]
  and (select bool_and(pool = 'commander') from public.serving_add_pool(array[:thrasios, :tymna], '{}', true, null, 10)));
select chk('the commanders may come in any order, and twice',
  (select array_agg((card).card_id order by "position") from public.serving_add_pool(array[:tymna, :thrasios, :tymna], '{}', true, null, 10))
    = array[:plain, :changer, :blue1]);
select chk('Game Changers stay out when the bracket allows none',
  (select array_agg((card).card_id order by "position") from public.serving_add_pool(array[:c1, :c2], '{}', false, null, 10)) = array[:plain, :blue1]);
select chk('cards in the deck stay out',
  (select array_agg((card).card_id order by "position") from public.serving_add_pool(array[:c1, :c2], array[:plain], true, null, 10)) = array[:changer, :blue1]);
select chk('owned only keeps to the collection, in the commander''s pool and the colours'' (T059)',
  (select array_agg((card).card_id order by "position") from public.serving_add_pool(array[:c1, :c2], '{}', true, array[:blue1], 10) where pool = 'commander') = array[:blue1]
  and (select bool_and((card).card_id = :blue1) from public.serving_add_pool(array[:c1, :c2], '{}', true, array[:blue1], 10)));
select chk('the pool stops at its limit',
  (select array_agg((card).card_id order by "position") from public.serving_add_pool(array[:c1, :c2], '{}', true, null, 1)) = array[:plain]);
select chk('each pool card comes whole, with the commanders'' stored counts',
  (select (card).decks_with = 10 and (card).commander_decks = 20 and (card).name = c.name and (card).slug = c.slug
          and (card).type_line = c.type_line and (card).color_identity = c.color_identity and (card).partner_decks_with is null
     from public.serving_add_pool(array[:c1, :c2], '{}', true, null, 10) p
     join public.cards c on c.id = (p.card).card_id
     where (p.card).card_id = :plain));

update public.commander_sets set use_commander = false where commander_1 = :c1 and commander_2 = :c2;
select chk('a set whose decks earn no share yet gives adds its colours'' most played cards',
  (select bool_and(pool = 'baseline') and count(*) = 10 from public.serving_add_pool(array[:c1, :c2], '{}', true, null, 10)));
select chk('while the rater and its pages still draw on the decks that count',
  (select array_agg((card).card_id order by "position") from public.serving_add_pool(array[:c1, :c2], '{}', true, null, 10, 'decks'))
    = array[:plain, :changer, :blue1]);

select chk('a commander with no scored set draws on the most played cards in its colours',
  (select array_agg((card).card_id order by "position") from public.serving_add_pool(array[:lonely], array[:lonely], true, null, 20))
  = (select array_agg(card_id order by rate desc, name)
       from (select g.card_id, g.rate, c.name from public.card_global_stats g join public.cards c on c.id = g.card_id
             where c.deleted_at is null and c.legal_commander = 'legal' and not c.is_basic_land and (c.color_identity & ~2) = 0
               and c.id <> :lonely
             order by g.rate desc, c.name limit 20) g));
select chk('and only that pool',
  (select bool_and(pool = 'baseline') from public.serving_add_pool(array[:lonely], '{}', true, null, 20)));

-- === a pair no key knows ===
delete from public.commander_sets where commander_1 = :c1 and commander_2 = :c2;
delete from public.partner_card_totals where commander_id in (:thrasios, :tymna);
insert into public.partner_card_totals (commander_id, card_id, decks_with, too_early)
values (:thrasios, :plain, 30, 0), (:tymna, :plain, 10, 0), (:thrasios, :blue1, 1, 0), (:tymna, :red, 9, 0);
select chk('a pair no key knows gets its partners'' cards inside the pair''s colours, and the colours'' pool beside them',
  (select array_agg((card).card_id order by "position") filter (where pool = 'partners')
     from public.serving_add_pool(array[:c1, :c2], '{}', true, null, 10)) = array[:plain, :blue1]
  and (select count(*) filter (where pool = 'baseline') = 10 and count(*) filter (where pool = 'commander') = 0
         from public.serving_add_pool(array[:c1, :c2], '{}', true, null, 10)));
select chk('its cards carry both partners'' totals at full weight, and no stored counts',
  (select (card).partner_decks_with = 40 and (card).partner_too_early = 0 and (card).decks_with is null
     from public.serving_add_pool(array[:c1, :c2], '{}', true, null, 10) where pool = 'partners' and (card).card_id = :plain));

-- === cards ===
insert into public.commander_sets (commander_1, commander_2, use_commander, has_sources) values (:c1, :c2, true, true);
select chk('a card carries the commanders'' stored counts',
  (select decks_with = 10 and commander_decks = 20 and color_identity = 0 and partner_decks_with is null
     from public.serving_cards(array[:c1, :c2], array[:plain])));
select chk('a card no source deck ran comes back without counts, with its colours',
  (select decks_with is null and commander_decks is null and color_identity = 2 from public.serving_cards(array[:c1, :c2], array[:blue2])));
select chk('one row per card asked for',
  (select count(*) = 2 from public.serving_cards(array[:c1, :c2], array[:plain, :plain, :blue1])));
select chk('a card carries what fetchCardsById reads, its first printing''s month and its baseline',
  (select s.name = c.name and s.oracle_id = c.oracle_id and s.mana_value = c.mana_value and s.images = c.images
          and s.legal_commander = c.legal_commander and s.can_be_commander = c.can_be_commander
          and s.release_month = to_char(coalesce(st.first_printed_at, c.released_at), 'YYYY-MM')
          and s.baseline_rate = g.rate and s.baseline_decks_with = g.decks_with and s.baseline_eligible_decks = g.eligible_decks
     from public.serving_cards(array[:c1, :c2], array[:plain]) s
     join public.cards c on c.id = s.card_id
     left join public.card_stats st on st.card_id = c.id
     join public.card_global_stats g on g.card_id = c.id));
update public.commander_card_scores set prior_rate = 0.42, prior_decks = 900
 where commander_1 = :c1 and commander_2 = :c2 and card_id = :plain;
update public.commander_sets set edhrec_floor = 0.03, edhrec_decks = 1200 where commander_1 = :c1 and commander_2 = :c2;
select chk('a card carries its EDHREC listing and the set its page, for the prior (T061)',
  (select prior_rate = 0.42::real and prior_decks = 900 and edhrec_floor = 0.03::real and edhrec_decks = 1200
     from public.serving_cards(array[:c1, :c2], array[:plain]))
  and (select prior_rate is null and edhrec_decks = 1200 from public.serving_cards(array[:c1, :c2], array[:blue2])));
update public.commander_sets set edhrec_role_profile = '{"r": 9.5}', edhrec_curve_profile = '{"2": 12}'
 where commander_1 = :c1 and commander_2 = :c2;
select chk('the commanders'' EDHREC profile comes with its decks, in any order (T062)',
  public.serving_commander_profile(array[:c2, :c1]) = '{"roles": {"r": 9.5}, "curve": {"2": 12}, "decks": 1200}'::jsonb
  and public.serving_commander_profile(array[:plain]) is null);
select chk('commander stats hold a curve and land counts (T062)',
  (select count(*) = count(*) filter (where curve_profile is not null) from public.commander_stats)
  and exists (select 1 from information_schema.columns where table_name = 'commander_stats' and column_name = 'basic_land_count'));
select chk('a card carries its roles',
  (select role_ids = (select array_agg(role_id order by role_id) from public.card_roles where card_id = :with_roles)
     from public.serving_cards('{}', array[:with_roles])));
select chk('a single commander nobody scored has no partner totals',
  (select decks_with is null and partner_decks_with is null from public.serving_cards(array[:lonely], array[:plain])));
update public.cards set deleted_at = now() where id = :blue2;
select chk('soft-deleted cards are left out',
  (select count(*) = 0 from public.serving_cards(array[:c1, :c2], array[:blue2])));
update public.cards set deleted_at = null where id = :blue2;
select chk('a stored set''s cards carry no own counts',
  (select own_decks_with is null and own_too_early is null from public.serving_cards(array[:c1, :c2], array[:plain])));

-- === a derived pair (T070) ===
-- A keyed pair under minDecks: 7 decks of its own, 3 of them running `plain`, 5 updated since it came out. Its pool order
-- and listings are stored; its counts come from its own key and the partners' totals (40 for `plain`, 1 for `blue1`).
insert into public.commander_keys (commander_1, commander_2, color_identity, slug)
select :c1, :c2, 23, 'serving-test-derived-pair'
where not exists (select 1 from public.commander_keys where commander_1 = :c1 and commander_2 = :c2);
select id as pair_key from public.commander_keys where commander_1 = :c1 and commander_2 = :c2 \gset
delete from public.commander_stats where commander_key_id = :pair_key;
insert into public.commander_stats (commander_key_id, deck_count, source_counts, bracket_counts) values (:pair_key, 7, '{}', '{}');
delete from public.commander_card_stats where commander_key_id = :pair_key;
insert into public.commander_card_stats (commander_key_id, card_id, decks_with, inclusion_shrunk, synergy, eligible_decks)
values (:pair_key, :plain, 3, 0.4, 0.1, 5);
update public.commander_sets set derived = true where commander_1 = :c1 and commander_2 = :c2;
delete from public.commander_card_scores where commander_1 = :c1 and commander_2 = :c2;
delete from public.commander_pair_pool where commander_1 = :c1 and commander_2 = :c2;
delete from public.commander_card_priors where commander_1 = :c1 and commander_2 = :c2;
insert into public.commander_pair_pool (commander_1, commander_2, card_id, pool_score)
values (:c1, :c2, :plain, 0.9), (:c1, :c2, :blue1, 0.7), (:c1, :c2, :changer, 0.8), (:c1, :c2, :red, 0.95);
insert into public.commander_card_priors (commander_1, commander_2, card_id, prior_rate, prior_decks)
values (:c1, :c2, :blue2, 0.5, 300);
update public.commander_sets set use_commander = true where commander_1 = :c1 and commander_2 = :c2;

select chk('a derived pair draws on its stored pool, best first, in its colours',
  (select array_agg((card).card_id order by "position") from public.serving_add_pool(array[:c1, :c2], '{}', true, null, 10))
    = array[:plain, :changer, :blue1]
  and (select bool_and(pool = 'commander') from public.serving_add_pool(array[:c1, :c2], '{}', true, null, 10)));
select chk('with the deck''s filters applied to it',
  (select array_agg((card).card_id order by "position") from public.serving_add_pool(array[:c1, :c2], array[:plain], false, null, 10))
    = array[:blue1]);
select chk('its cards carry its own key''s counts and both partners'' totals, and no stored counts',
  (select decks_with is null and commander_decks is null and own_decks_with = 3 and own_too_early = 2 and partner_decks_with = 40
     from public.serving_cards(array[:c1, :c2], array[:plain])));
select chk('a card its own key never ran counts 0 of its own',
  (select own_decks_with = 0 and own_too_early = 0 and partner_decks_with = 1 from public.serving_cards(array[:c1, :c2], array[:blue1])));
select chk('its EDHREC listings come from commander_card_priors, for any card',
  (select prior_rate = 0.5::real and prior_decks = 300 and edhrec_decks = 1200 from public.serving_cards(array[:c1, :c2], array[:blue2]))
  and (select prior_rate is null from public.serving_cards(array[:c1, :c2], array[:plain])));
-- Back to the stored set the checks below read.
update public.commander_sets set derived = false where commander_1 = :c1 and commander_2 = :c2;
delete from public.commander_pair_pool where commander_1 = :c1 and commander_2 = :c2;
delete from public.commander_card_priors where commander_1 = :c1 and commander_2 = :c2;
insert into public.commander_card_scores (commander_1, commander_2, card_id, decks_with, commander_decks, pool_score, corpus_value, weight_scale)
values (:c1, :c2, :plain, 10, 20, 0.9, 0.8, 1),
       (:c1, :c2, :blue1, 5, 20, 0.7, 0.6, 1),
       (:c1, :c2, :red, 5, 20, 0.95, 0.6, 1),
       (:c1, :c2, :changer, 5, 20, 0.8, 0.6, 1),
       (:c1, :c2, :banned, 5, 20, 0.99, 0.6, 1);

-- === substitutes ===
delete from public.card_substitutes where card_id = :blue1;
insert into public.card_substitutes (card_id, substitute_id, tag_similarity, is_functional_twin)
values (:blue1, :blue2, 0.5, false), (:blue1, :plain, 0.4, true), (:blue1, :red, 0.9, false), (:blue1, :white, 0.9, false),
       (:blue1, :banned, 0.9, false);
select chk('substitutes come twin first, in the colours asked for and legal',
  (select array_agg((card).card_id) from public.serving_swap_candidates(:blue1, '{}', '{}', true, null, 10, 2::smallint) where rung = 1) = array[:plain, :blue2]);
select chk('cards in the deck stay out of the substitutes',
  (select array_agg((card).card_id) from public.serving_swap_candidates(:blue1, '{}', array[:plain], true, null, 10, 2::smallint) where rung = 1) = array[:blue2]);
select chk('without a mask the colours are the commanders''',
  (select array_agg((card).card_id) from public.serving_swap_candidates(:blue1, array[:thrasios, :tymna], '{}', true, null, 10))
    @> array[:plain, :blue2, :white]
  and not (select array_agg((card).card_id) from public.serving_swap_candidates(:blue1, array[:thrasios, :tymna], '{}', true, null, 10))
    @> array[:red]);
select chk('and colourless with no commanders',
  (select array_agg((card).card_id) from public.serving_swap_candidates(:blue1, '{}', '{}', true, null, 10) where rung = 1) = array[:plain]);
select chk('each substitute comes whole, with the commanders'' counts',
  (select (card).decks_with = 10 and (card).name is not null
     from public.serving_swap_candidates(:blue1, array[:c1, :c2], '{}', true, null, 10) where (card).card_id = :plain));

-- Counterspell's list rebuilt the way the worker builds it, then read the way a request reads it.
select (select id from public.cards where deleted_at is null and name = 'Counterspell') as counterspell \gset
delete from public.card_substitutes where card_id = :counterspell;
insert into public.card_substitutes (card_id, substitute_id, tag_similarity, is_functional_twin)
select :counterspell, card_id, tag_similarity, is_functional_twin
from public.precompute_substitutes(:counterspell, 220);
-- The reference: every candidate the similarity reaches (a depth past any colour identity's list), in the pool order
-- the swap functions use: twins first, then 0.4 similarity + 0.2 staple score + 0.1 mana value proximity, then name.
create temp table deep as
select d.card_id, d.tag_similarity, d.is_functional_twin, c.color_identity, c.game_changer,
       row_number() over (
         order by d.is_functional_twin desc,
                  (0.4 * d.tag_similarity + 0.2 * coalesce(st.staple_score, 0)
                    + 0.1 * exp(greatest(-abs(c.mana_value - (select mana_value from public.cards where id = :counterspell)) / 1.5, -700))) desc,
                  c.name
       ) as pool_rank
from public.precompute_substitutes(:counterspell, 100000) d
join public.cards c on c.id = d.card_id
left join public.card_stats st on st.card_id = d.card_id;
select chk('a shallower list is part of a deeper one, with the same similarity',
  not exists (
    select 1
    from public.precompute_substitutes(:counterspell, 40) n
    left join deep d on d.card_id = n.card_id
    where d.card_id is null or d.tag_similarity <> n.tag_similarity or d.is_functional_twin <> n.is_functional_twin
  ));
select chk('every colour identity that can hold the card gets its own first N, with and without Game Changers',
  not exists (
    select 1
    from generate_series(0, 31) k (mask)
    cross join (values (true), (false)) g (gc)
    cross join lateral (
      select d.card_id from deep d
      where (d.color_identity & ~k.mask) = 0 and (g.gc or not d.game_changer)
      order by d.pool_rank limit 40
    ) o
    where (2 & ~k.mask) = 0
      and o.card_id not in (select card_id from public.precompute_substitutes(:counterspell, 40))
  ));
select chk('read back, the stored list is the first N in pool order inside the deck''s colours',
  (select array_agg(card_id order by pool_rank)
     from (select d.card_id, d.pool_rank from deep d
           join public.cards c on c.id = d.card_id
           where (d.color_identity & ~23) = 0 and c.legal_commander = 'legal' and not c.is_basic_land
           order by d.pool_rank limit 60) x)
  = (select array_agg((card).card_id order by ord)
     from public.serving_swap_candidates(:counterspell, array[:thrasios, :tymna], '{}', true, null, 60)
          with ordinality as s (tag_similarity, staple_score, is_functional_twin, matches, match_tags, card, rung, ord)));
select chk('every tag a match names comes with its slug and label',
  not exists (
    select 1
    from public.serving_swap_candidates(:counterspell, array[:thrasios, :tymna], '{}', true, null, 60) s
    cross join lateral jsonb_array_elements(s.matches) m
    cross join lateral (values (m ->> 'targetTagId'), (m ->> 'candidateTagId'), (m ->> 'viaTagId')) as v (tag_id)
    where v.tag_id is not null
      and not exists (
        select 1 from jsonb_array_elements(s.match_tags) mt
        where mt ->> 'id' = v.tag_id and mt ->> 'slug' is not null and mt ->> 'label' is not null
      )
  )
  and (select count(*) > 0 from public.serving_swap_candidates(:counterspell, array[:thrasios, :tymna], '{}', true, null, 60) where matches <> '[]'));

-- === swap ladder (T088) ===
-- blue1 with mask 2 has two rung 1 rows (plain, blue2): under the minimum of 3, so the lower rungs open. Its
-- substitutes and roles are set here, so the block reads the same whatever ran above.
delete from public.card_substitutes where card_id = :blue1;
insert into public.card_substitutes (card_id, substitute_id, tag_similarity, is_functional_twin)
values (:blue1, :blue2, 0.5, false), (:blue1, :plain, 0.4, true), (:blue1, :red, 0.9, false), (:blue1, :white, 0.9, false),
       (:blue1, :banned, 0.9, false);
select (select role_id from public.card_roles order by role_id limit 1) as ladder_role \gset
delete from public.card_roles where card_id = :blue1;
insert into public.card_roles (card_id, role_id) values (:blue1, :'ladder_role');
create temp table ladder as
  select f.rung, (f.card).card_id as card_id, (f.card).is_basic_land as is_basic_land, (f.card).color_identity as color_identity,
         f.matches, f.match_tags, f.ord
  from public.serving_swap_candidates(:blue1, '{}', '{}', true, null, 10, 2::smallint)
       with ordinality as f (tag_similarity, staple_score, is_functional_twin, matches, match_tags, card, rung, ord);
select chk('rung 1 comes first and is what it was',
  (select array_agg(card_id order by ord) from ladder where rung = 1) = array[:plain, :blue2]
  and not exists (select 1 from ladder a join ladder b on b.ord = a.ord + 1 where b.rung < a.rung));
select chk('a short rung 1 opens the role rung', (select count(*) > 0 from ladder where rung = 2));
select chk('role rung cards share the role',
  not exists (select 1 from ladder l where l.rung = 2
              and not exists (select 1 from public.card_roles cr where cr.card_id = l.card_id and cr.role_id = :'ladder_role')));
select chk('and name it in their matches, with its slug and label',
  not exists (select 1 from ladder where rung = 2
              and (matches -> 0 ->> 'candidateTagId' is distinct from :'ladder_role'
                   or match_tags -> 0 ->> 'id' is distinct from :'ladder_role'
                   or match_tags -> 0 ->> 'label' is null)));
select chk('no card is on two rungs, and never the target',
  (select count(*) = count(distinct card_id) from ladder) and not exists (select 1 from ladder where card_id = :blue1));
select chk('the slot rung stays shut while rungs 1 and 2 reach the minimum', not exists (select 1 from ladder where rung = 3));
select chk('lower rungs keep the colours and leave basics out',
  not exists (select 1 from ladder where rung > 1 and (is_basic_land or (color_identity & ~2) <> 0)));

-- Enough on rung 1 (a minimum of 2 against two rows): nothing lower is read.
update public.app_config set value = jsonb_set(value, '{swap,ladderMinSuggestions}', '2') where key = 'scoring';
select chk('enough on rung 1 reads no lower rung',
  (select count(*) filter (where rung > 1) = 0 and count(*) = 2
     from public.serving_swap_candidates(:blue1, '{}', '{}', true, null, 10, 2::smallint)));
update public.app_config set value = jsonb_set(value, '{swap,ladderMinSuggestions}', '3') where key = 'scoring';

-- No role: the slot rung opens.
delete from public.card_roles where card_id = :blue1;
create temp table slots as
  select rung, (card).card_id as card_id, (card).mana_value as mana_value, (card).type_line as type_line, (card).is_basic_land as is_basic_land
  from public.serving_swap_candidates(:blue1, '{}', '{}', true, null, 10, 2::smallint);
select chk('without a role the slot rung opens', (select count(*) > 0 from slots where rung = 3) and not exists (select 1 from slots where rung = 2));
select chk('slot rung cards have the target''s type and a mana value within the range, and are not basics',
  not exists (select 1 from slots s, public.cards t where t.id = :blue1 and s.rung = 3
              and (public.card_category(s.type_line) <> public.card_category(t.type_line)
                   or abs(s.mana_value - t.mana_value) > 1 or s.is_basic_land)));
select (select card_id from slots where rung = 3 order by card_id limit 1) as slot_card \gset
select chk('owned only limits every rung to the collection',
  (select array_agg((card).card_id) from public.serving_swap_candidates(:blue1, '{}', '{}', true, array[:slot_card], 10, 2::smallint)) = array[:slot_card]);
select chk('with no commander and no mask the lower rungs are colourless',
  not exists (select 1 from public.serving_swap_candidates(:blue1, '{}', '{}', true, null, 10) f where f.rung > 1 and (f.card).color_identity <> 0));
select chk('the ladder is configured', (select value -> 'swap' ? 'ladderMinSuggestions' and value -> 'swap' ? 'slotManaValueRange' from public.app_config where key = 'scoring'));

-- A land plus another type (an artifact land) files as a land (T153), so its slot rung offers lands, read through
-- cards_slot_pool as before. Its substitutes and roles are cleared so the rung opens.
select id as artland from public.cards
where deleted_at is null and legal_commander = 'legal' and not game_changer and type_line like 'Artifact Land%'
order by id limit 1 \gset
delete from public.card_substitutes where card_id = :artland;
delete from public.card_roles where card_id = :artland;
create temp table land_slots as
  select rung, (card).type_line as type_line, (card).is_basic_land as is_basic_land
  from public.serving_swap_candidates(:artland, '{}', '{}', true, null, 10, 31::smallint);
select chk('an artifact land''s slot rung offers lands, never basics',
  (select count(*) > 0 and bool_and(public.card_category(type_line) = 'land' and not is_basic_land) from land_slots where rung = 3)
  and public.card_category((select type_line from public.cards where id = :artland)) = 'land');

-- === access ===
set local role anon;
select chk('anon reads scores, partner totals, substitutes and roles',
  (select count(*) >= 0 from public.commander_card_scores where commander_1 = :c1)
  and (select count(*) >= 0 from public.partner_card_totals where commander_id = :thrasios)
  and (select count(*) >= 0 from public.card_substitutes where card_id = :blue1)
  and (select count(*) >= 0 from public.card_roles where card_id = :blue1));
select chk('anon runs the serving reads',
  (select count(*) > 0 from public.serving_add_pool(array[:c1, :c2], '{}', true, null, 1))
  and (select count(*) > 0 from public.serving_cards(array[:c1, :c2], array[:plain]))
  and (select count(*) > 0 from public.serving_swap_candidates(:blue1, array[:c1, :c2], '{}', true, null, 10)));
select must_fail('anon cannot read the commander sets', 'select count(*) from public.commander_sets', 'permission denied');
select must_fail('anon cannot run the commander pool on its own',
  format('select count(*) from public.serving_commander_pool(%s, %s, 23::smallint, ''{}'', true, null, 1)', :c1, :c2), 'permission denied');
select must_fail('anon cannot run the baseline pool on its own',
  'select count(*) from public.serving_baseline_pool(31::smallint, ''{}'', true, null, 1)', 'permission denied');
select must_fail('anon cannot run the partner pool on its own',
  format('select count(*) from public.serving_partner_pool(%s, %s, 23::smallint, ''{}'', true, null, 1)', :c1, :c2), 'permission denied');
select must_fail('anon cannot write scores', 'delete from public.commander_card_scores', 'permission denied');
select must_fail('anon cannot read a derived pair''s pool (T070)', 'select count(*) from public.commander_pair_pool', 'permission denied');
select must_fail('anon cannot read a derived pair''s EDHREC listings', 'select count(*) from public.commander_card_priors', 'permission denied');
select must_fail('anon cannot write substitutes', 'delete from public.card_substitutes', 'permission denied');
select must_fail('anon cannot read combo pieces', 'select count(*) from public.spellbook_combo_pieces', 'permission denied');
select must_fail('anon cannot read the precompute state', 'select count(*) from public.precompute_state', 'permission denied');
select must_fail('anon cannot read the substitute build state', 'select count(*) from public.substitute_targets', 'permission denied');
select must_fail('anon cannot run the precompute similarity', 'select count(*) from public.precompute_substitutes(1, 1)', 'permission denied');
reset role;
set local role authenticated;
set local request.jwt.claims = '{"sub":"11111111-1111-1111-1111-111111111111"}';
select must_fail('a signed-in user cannot write roles', 'delete from public.card_roles', 'permission denied');
select must_fail('a signed-in user cannot read the commander sets', 'select count(*) from public.commander_sets', 'permission denied');
reset role;
set local role service_role;
select chk('service_role reads combo pieces, commander sets and the precompute state',
  (select count(*) >= 0 from public.spellbook_combo_pieces) and (select count(*) >= 0 from public.commander_sets)
  and (select count(*) >= 0 from public.precompute_state));
reset role;

-- === settings ===
select chk('the EDHREC prior is configured by its cap, and the old share and function are gone',
  (select value ? 'edhrecPriorCap' and not value ? 'externalPriorShare' from public.app_config where key = 'corpus')
  and to_regprocedure('public.edhrec_card_priors(integer[],integer[])') is null);
select chk('the retired rec functions are gone (T081)',
  not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where n.nspname = 'public'
                and p.proname in ('rec_add_candidates', 'rec_swap_candidates', 'rec_card_roles', 'log_rec_timeout')));
select chk('the rec timeout log is gone (T081)', to_regclass('public.rec_timeouts') is null);
select chk('the serving reads switch is gone (T081)', not exists (select 1 from public.app_config where key = 'recs'));
select chk('the scoring weights are configured and private',
  (select value ? 'weights' and value ? 'corpus' and value ? 'swap' and value ? 'cuts' and not is_public
     from public.app_config where key = 'scoring'));
set local role anon;
select chk('anon cannot read the scoring weights through the public config',
  (select public.get_public_config('scoring')) is null);
reset role;
select chk('the substitute depth is configured and private',
  (select (value ->> 'substitutesDepth')::int > 0 and not value ? 'substitutesOwn' and not is_public
     from public.app_config where key = 'precompute'));

-- typical_deck_profile (T045): readable by anon, and each bucket is the deck-weighted average of the keys' curves.
set local role anon;
do $$
declare
  v jsonb := public.typical_deck_profile();
begin
  if not (v ? 'decks' and v ? 'curve' and v ? 'types') then
    raise exception 'typical_deck_profile: expected decks, curve and types, got %', v;
  end if;
end $$;
reset role;
do $$
declare
  v jsonb := public.typical_deck_profile();
  expected numeric;
begin
  select round(sum((s.curve_profile ->> '3')::numeric * s.deck_count) / nullif(sum(s.deck_count), 0), 2)
    into expected
  from public.commander_stats s
  where s.curve_profile <> '{}'::jsonb and s.deck_count > 0 and s.curve_profile ? '3';
  -- Keys without bucket 3 add decks but no cards, so the function's value is at most the expected one over keys with it.
  if expected is not null and (v -> 'curve' ->> '3')::numeric > expected then
    raise exception 'typical_deck_profile: bucket 3 is % but cannot exceed %', v -> 'curve' ->> '3', expected;
  end if;
end $$;
-- Types average over the keys that have a type profile only (T071): two keys, 30 and 10 decks, 20 and 40 creatures.
do $$
declare
  k1 integer;
  k2 integer;
  v jsonb;
begin
  select s.commander_key_id into k1 from public.commander_stats s order by s.commander_key_id limit 1;
  select s.commander_key_id into k2 from public.commander_stats s order by s.commander_key_id offset 1 limit 1;
  if k2 is null then
    raise notice 'typical_deck_profile types: fewer than two commander_stats rows, skipped';
    return;
  end if;
  update public.commander_stats set type_profile = '{}'::jsonb;
  update public.commander_stats set deck_count = 30, type_profile = '{"creature": 20, "instant": 9}' where commander_key_id = k1;
  update public.commander_stats set deck_count = 10, type_profile = '{"creature": 40}' where commander_key_id = k2;
  v := public.typical_deck_profile();
  if (v -> 'types') <> '{"creature": 25.00, "instant": 6.75}'::jsonb then
    raise exception 'typical_deck_profile: expected creature 25 and instant 6.75, got %', v -> 'types';
  end if;
end $$;

select name, case when ok then 'PASS' else 'FAIL' end as result, detail from t order by ctid;
select count(*) filter (where not ok) as failures, count(*) as total from t;

rollback;
