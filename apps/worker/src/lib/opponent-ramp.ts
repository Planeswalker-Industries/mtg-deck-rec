import { isFrontLand } from '@mtg/core/scoring';

/** Tagger "donate rampant growth": the card has another player fetch a land. */
export const DONATE_RAMPANT_GROWTH_TAG_ID = 'baf0028c-c0d7-44e2-8840-da458377bdbe';
/** Tagger "swap removal": what the card removes is replaced for its controller. */
const SWAP_REMOVAL_TAG_ID = '6ba18e8c-ca24-4c2e-86e3-304e9096074d';
/** Tagger "ramp" and "tutor-land": what such a card's land search is tagged under, though the opponent gets the land. */
const RAMP_TAG_ID = '2f3e4ad7-5e60-41b4-bdbc-653f16869cf6';
export const TUTOR_LAND_TAG_ID = 'cc2644e4-57c6-46f7-a69c-0cd82dbf2e9d';
const LAND_SEARCH_ROOT_IDS = [RAMP_TAG_ID, TUTOR_LAND_TAG_ID];

/** Every tag the rule reads, by Tagger's name: with one gone it stops working, in part or in full. */
export const OPPONENT_RAMP_TAGS: ReadonlyMap<string, string> = new Map([
  [DONATE_RAMPANT_GROWTH_TAG_ID, 'donate rampant growth'],
  [SWAP_REMOVAL_TAG_ID, 'swap removal'],
  [RAMP_TAG_ID, 'ramp'],
  [TUTOR_LAND_TAG_ID, 'tutor-land'],
]);

/** One direct tagging, with the tag's ancestors in the hierarchy (itself included). */
export interface CardTagging {
  card_id: number;
  type_line: string;
  tag_id: string;
  ancestor_ids: string[];
}

/**
 * The ramp and land-tutor taggings of removal that pays its target's controller with a land (Path to Exile): the player
 * who casts it gets no land. A card with only one of the two marker tags keeps its taggings, since it can ramp its own
 * player too (Tempt with Discovery), and so does a land: Field of Ruin fetches for both players.
 * Takes every tagging of each card it is given.
 */
export function opponentRampTaggings(taggings: readonly CardTagging[]): CardTagging[] {
  const cardsWith = (tagId: string) => new Set(taggings.filter((t) => t.tag_id === tagId).map((t) => t.card_id));
  const donates = cardsWith(DONATE_RAMPANT_GROWTH_TAG_ID);
  const swaps = cardsWith(SWAP_REMOVAL_TAG_ID);
  return taggings.filter(
    (t) =>
      donates.has(t.card_id) &&
      swaps.has(t.card_id) &&
      !isFrontLand(t.type_line) &&
      t.ancestor_ids.some((id) => LAND_SEARCH_ROOT_IDS.includes(id)),
  );
}

/** What to tell the operator when the rule no longer works on Tagger's current tags; null while it does. */
export function opponentRampWarning(liveTagIds: readonly string[], dropped: number): string | null {
  const missing = [...OPPONENT_RAMP_TAGS].flatMap(([id, name]) => (liveTagIds.includes(id) ? [] : [`"${name}" (${id})`]));
  if (missing.length === 0 && dropped > 0) return null;
  return (
    `removal that gives the opponent a land may count as the player's ramp again: ${dropped} taggings left out` +
    `${missing.length > 0 ? `, and Tagger no longer has ${missing.join(', ')}` : ''}. Check the tag ids in lib/opponent-ramp.ts.`
  );
}
