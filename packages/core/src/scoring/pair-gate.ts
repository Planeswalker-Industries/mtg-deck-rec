import { BRACKET_BANDS, CEDH_BAND_INDEX, type BracketBand } from '../formats/commander/bracket';
import { gatePairs, type PairLifts } from './affinity';
import type { ScoringConfig } from './config';
import type { BracketBandCounts } from './corpus';
import type { CardPlayRates, RankCorpus } from './rank';

/**
 * A card's played rate for the pair gate: its inclusion under the commander over every bracket (none known reads as 0),
 * or with `bands` 'askedOrHigher' (`build.pairGateBands`, T145) its share of the commander's decks in `band` and every band
 * above it, unsmoothed. Band counts are whole, so each band's decks are scaled by the share of the commander's counted
 * decks that could have run the card (its evidence's `commanderDeckCount`: updated since its release; the rates'
 * own count adds the EDHREC prior's strength), or a new set's cards would read
 * low. The band read falls back to every bracket when the bands hold no decks or under `minDecks` (counted whole: a
 * scaled count under it would send a commander near the bar back to every bracket for most cards), when no decks could
 * have run the card, or when the commander's or the card's band counts are unknown.
 */
export function pairGateRate(
  rates: ReadonlyMap<number, CardPlayRates>,
  corpus: Pick<RankCorpus, 'settings' | 'bandDeckCounts'>,
  bands: ScoringConfig['build']['pairGateBands'],
  band: BracketBand,
): (id: number) => number {
  const all = (id: number) => rates.get(id)?.commanderRate?.inclusion ?? 0;
  const counts = corpus.bandDeckCounts;
  if (bands !== 'askedOrHigher' || !counts) return all;
  const from = BRACKET_BANDS.indexOf(band);
  const above = (row: BracketBandCounts) => row.slice(from).reduce((sum, n) => sum + n, 0);
  // The counted bands sum to the decks behind a rate; cedh holds TopDeck's decks beside them.
  const counted = counts.slice(0, CEDH_BAND_INDEX).reduce((sum, n) => sum + n, 0);
  const decks = above(counts);
  // No decks at all (minDecks 0 lets an empty band set through) reads every bracket rather than dividing by zero.
  if (decks <= 0 || decks < corpus.settings.minDecks || counted <= 0) return all;
  return (id) => {
    const card = rates.get(id);
    const withCard = card?.bandDecksWith;
    if (!withCard) return all(id);
    const eligible = card?.evidence.scope === 'commander' ? card.evidence.commanderDeckCount : 0;
    const couldRun = decks * Math.min(1, eligible / counted);
    return couldRun > 0 ? above(withCard) / couldRun : all(id);
  };
}

/** Apply the played-rate gate to the pair sources scored by a caller. */
export function gatePairLifts(
  lifts: PairLifts,
  rates: ReadonlyMap<number, CardPlayRates>,
  corpus: Pick<RankCorpus, 'effectiveDeckCount' | 'settings' | 'bandDeckCounts'>,
  min: number | undefined,
  bands: ScoringConfig['build']['pairGateBands'],
  band: BracketBand,
  gateOwnPairs?: boolean,
): PairLifts {
  if (min === undefined || corpus.effectiveDeckCount < corpus.settings.minDecks) return lifts;
  const rate = pairGateRate(rates, corpus, bands, band);
  const pass = (id: number) => rate(id) >= min;
  return { own: gateOwnPairs ? gatePairs(lifts.own, pass) : lifts.own, global: gatePairs(lifts.global, pass) };
}
