import { describe, expect, it } from 'vitest';
import { OPPONENT_RAMP_TAGS, opponentRampTaggings, opponentRampWarning, type CardTagging } from './opponent-ramp';

const DONATE = 'baf0028c-c0d7-44e2-8840-da458377bdbe';
const SWAP_REMOVAL = '6ba18e8c-ca24-4c2e-86e3-304e9096074d';
const RAMP = '2f3e4ad7-5e60-41b4-bdbc-653f16869cf6';
const LAND_RAMP = '8e3bf407-28b7-49ab-83d5-5a9c46b1cd79';
const TUTOR = 'c768d2ec-3264-4a90-a98f-bea8467857d3';
const TUTOR_LAND = 'cc2644e4-57c6-46f7-a69c-0cd82dbf2e9d';
const TUTOR_LAND_BASIC = 'ce97c571-5fd7-4e1d-a642-dfee09f4cde3';
const REMOVAL = '444f824c-f910-4530-9dbe-ede7a84cd7f9';

const ANCESTORS: Record<string, string[]> = {
  [LAND_RAMP]: [LAND_RAMP, RAMP],
  [TUTOR_LAND_BASIC]: [TUTOR_LAND_BASIC, TUTOR_LAND, TUTOR],
};

const card = (id: number, typeLine: string, tagIds: string[]): CardTagging[] =>
  tagIds.map((tagId) => ({ card_id: id, type_line: typeLine, tag_id: tagId, ancestor_ids: ANCESTORS[tagId] ?? [tagId] }));

const dropped = (taggings: CardTagging[]) => opponentRampTaggings(taggings).map((t) => [t.card_id, t.tag_id]);

describe('opponentRampTaggings', () => {
  it('drops the ramp and land-tutor taggings of removal that gives a land, and no other tagging', () => {
    expect(dropped(card(1, 'Instant', [REMOVAL, LAND_RAMP, DONATE, TUTOR_LAND_BASIC, SWAP_REMOVAL]))).toEqual([
      [1, LAND_RAMP],
      [1, TUTOR_LAND_BASIC],
    ]);
  });

  it('drops a tagging with a root tag itself, but not a tutor for something else', () => {
    expect(dropped(card(1, 'Instant', [DONATE, SWAP_REMOVAL, RAMP, TUTOR_LAND, TUTOR]))).toEqual([
      [1, RAMP],
      [1, TUTOR_LAND],
    ]);
  });

  it('keeps the ramp of a card with only one of the marker tags, whatever the other cards carry', () => {
    expect(
      dropped([
        ...card(1, 'Sorcery', [DONATE, LAND_RAMP, TUTOR_LAND_BASIC]),
        ...card(2, 'Sorcery', [SWAP_REMOVAL, LAND_RAMP, TUTOR_LAND_BASIC]),
      ]),
    ).toEqual([]);
  });

  it('keeps a land as tagged, and reads a spell with a land on its back as a spell', () => {
    const tags = [DONATE, SWAP_REMOVAL, TUTOR_LAND_BASIC];
    expect(dropped([...card(1, 'Land', tags), ...card(2, 'Sorcery // Land', tags)])).toEqual([[2, TUTOR_LAND_BASIC]]);
  });
});

describe('opponentRampWarning', () => {
  const live = [...OPPONENT_RAMP_TAGS.keys()];

  it('says nothing while every tag is there and something is left out', () => expect(opponentRampWarning(live, 12)).toBeNull());

  it('warns when nothing is left out, though the tags are there', () =>
    expect(opponentRampWarning(live, 0)).toContain('0 taggings left out'));

  it('names a missing tag, even while the other root still leaves something out', () => {
    const warning = opponentRampWarning(
      live.filter((id) => id !== RAMP),
      6,
    );
    expect(warning).toContain(`"ramp" (${RAMP})`);
    expect(warning).not.toContain('tutor-land');
  });
});
