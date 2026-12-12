-- The cEDH group (T139). Every band array grows from [low, mid, high] to [low, mid, high, cedh], and every band jsonb
-- gains "cedh". The counted bands keep their meaning: decks our estimate places at 1-2, 3 and 4-5, summing to the decks
-- behind a rate. cedh holds TopDeck.gg's tournament decks alone, beside them: TopDeck decks count there whether or not
-- app_config.corpus.countTopdeckDecks counts them in the rates, and Archidekt and user decks never do. So decks_with,
-- eligible_decks, every rate and the counted bands are what they were.
--
-- No column changes type. Rows keep three entries until the precompute rewrites them (aggregate:corpus --force, or the
-- per-commander pass as commanders change); every reader takes a missing fourth entry as 0. serving_cards hands the
-- arrays out as stored, so it passes the fourth entry through unchanged.

comment on column public.commander_card_stats.band_decks_with is
  'Decks of the key running the card, per bracket band [low, mid, high, cedh] (T114, T139): our estimate''s bands of the '
  'counted decks, then the key''s TopDeck decks. Three entries (no cedh) until the precompute rewrites the row.';

comment on column public.commander_card_scores.band_decks_with is
  'band_decks_with summed over the set''s sources at their weights, like decks_with; [low, mid, high, cedh] (T114, T139).';

comment on column public.card_global_stats.band_decks_with is
  'Corpus decks running the card, per bracket band [low, mid, high, cedh] (T114, T139); cedh is summed over the keys '
  'whose counted decks run the card.';

comment on column public.commander_stats.bracket_counts is
  'Decks of the key per bracket band: {"low": n, "mid": n, "high": n, "cedh": n} (T114, T139); {} until the precompute '
  'fills it. No "cedh" until the precompute rewrites the row.';

comment on column public.corpus_identity_stats.bracket_counts is
  'Corpus decks of the colour identity per bracket band: {"low": n, "mid": n, "high": n, "cedh": n} (T114, T139).';

grant select on public.commander_card_stats, public.commander_card_scores, public.card_global_stats,
  public.commander_stats, public.corpus_identity_stats to anon, authenticated;

revoke execute on function public.serving_cards(integer[], integer[]) from public;
grant execute on function public.serving_cards(integer[], integer[]) to anon, authenticated, service_role;
