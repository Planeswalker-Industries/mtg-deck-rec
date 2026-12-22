import { describe, expect, it } from 'vitest';
import type { CardId, TagId, TagRef } from '../contract';
import { COVERAGE, coverageChanges, coverageCounts, sharedCoverage, type TagsOf } from './coverage';

const SWEEPER = '3fb7e4fd-5304-4120-b7c4-8a89f70ad3f0';
const SPOT = 'cc12d27d-1d0e-4849-9551-71caead74d24';
const REMOVAL = '444f824c-f910-4530-9dbe-ede7a84cd7f9';

const tag = (id: string, slug: string, depth = 0): TagRef => ({ id: id as TagId, slug, label: slug, depth });
const sweeper = tag(SWEEPER, 'sweeper');
const spot = tag(SPOT, 'spot-removal');
const removal = tag(REMOVAL, 'removal', 1);

const card = (n: number) => n as CardId;
const WIPE = card(1);
const SPOT_CARD = card(2);
/** Cyclonic Rift's shape: spot removal itself, a sweeper through its one-sided child tag. */
const RIFT = card(3);
const PLAIN = card(4);
const NO_TAGS = card(5);
/** Removal that is neither kind. */
const OTHER_REMOVAL = card(6);
const SECOND_WIPE = card(7);
const COMMANDER = card(8);
const WIPE_COMMANDER = card(9);
const UNLOADED = card(99);

const TAGS = new Map<CardId, TagRef[] | null>([
  [WIPE, [sweeper, removal]],
  [SPOT_CARD, [spot, removal]],
  [RIFT, [tag('33b97ce5-f156-4332-9ecc-1e0256702f26', 'sweeper-one-sided'), spot, tag(SWEEPER, 'sweeper', 1), removal]],
  [PLAIN, [tag('some-ramp', 'ramp')]],
  [NO_TAGS, null],
  [OTHER_REMOVAL, [removal]],
  [SECOND_WIPE, [sweeper, removal]],
  [COMMANDER, []],
  [WIPE_COMMANDER, [sweeper, removal]],
]);
const tagsOf: TagsOf = (id) => TAGS.get(id);

const deck = (...ids: CardId[]) => ids.map((cardId) => ({ cardId, quantity: 1 }));

describe('COVERAGE', () => {
  it('names board wipes first, both under Removal', () => {
    expect(COVERAGE.map((k) => [k.key, k.label, k.one, k.tagId, k.roleId])).toEqual([
      ['boardWipes', 'Board wipes', 'board wipe', SWEEPER, REMOVAL],
      ['targetedRemoval', 'Targeted removal', 'targeted removal card', SPOT, REMOVAL],
    ]);
  });
});

describe('coverageCounts', () => {
  it('counts a card doing both in each and in both, and leaves other removal out', () => {
    expect(coverageCounts(deck(WIPE, SPOT_CARD, RIFT, OTHER_REMOVAL, PLAIN, NO_TAGS), tagsOf)).toEqual({
      counts: { boardWipes: 2, targetedRemoval: 2 },
      both: 1,
    });
  });

  it('counts copies', () => {
    expect(
      coverageCounts(
        [
          { cardId: RIFT, quantity: 3 },
          { cardId: WIPE, quantity: 2 },
        ],
        tagsOf,
      ),
    ).toEqual({
      counts: { boardWipes: 5, targetedRemoval: 3 },
      both: 3,
    });
  });

  it('matches tags by id, never by slug or label', () => {
    const lookalike: TagsOf = () => [tag('not-the-sweeper', 'sweeper'), tag('not-spot-removal', 'spot-removal')];
    expect(coverageCounts(deck(WIPE), lookalike)).toEqual({ counts: { boardWipes: 0, targetedRemoval: 0 }, both: 0 });
    const renamed: TagsOf = () => [tag(SWEEPER, 'board-clear')];
    expect(coverageCounts(deck(WIPE), renamed)?.counts.boardWipes).toBe(1);
  });

  it('reads no tags as none, and is null while a card is not loaded', () => {
    expect(coverageCounts(deck(NO_TAGS, COMMANDER), tagsOf)).toEqual({ counts: { boardWipes: 0, targetedRemoval: 0 }, both: 0 });
    expect(coverageCounts([], tagsOf)).toEqual({ counts: { boardWipes: 0, targetedRemoval: 0 }, both: 0 });
    expect(coverageCounts(deck(WIPE, UNLOADED), tagsOf)).toBeNull();
  });
});

describe('coverageChanges', () => {
  it('says the last board wipe is lost going from 1 to 0', () => {
    expect(coverageChanges(deck(WIPE, PLAIN), [COMMANDER], WIPE, NO_TAGS, tagsOf)).toEqual([
      { key: 'boardWipes', from: 1, to: 0, lostLast: true, gainedFirst: false },
    ]);
  });

  it('counts 2 to 1 without calling it the last', () => {
    expect(coverageChanges(deck(WIPE, SECOND_WIPE), [], WIPE, PLAIN, tagsOf)).toEqual([
      { key: 'boardWipes', from: 2, to: 1, lostLast: false, gainedFirst: false },
    ]);
  });

  it('does not call it the last when a commander does the job', () => {
    expect(coverageChanges(deck(WIPE), [WIPE_COMMANDER], WIPE, PLAIN, tagsOf)).toEqual([
      { key: 'boardWipes', from: 1, to: 0, lostLast: false, gainedFirst: false },
    ]);
  });

  it('loses nothing when a wipe replaces a wipe', () => {
    expect(coverageChanges(deck(WIPE), [], WIPE, SECOND_WIPE, tagsOf)).toEqual([]);
  });

  it('keeps the wipe and loses the spot removal when a wipe replaces a card that is both', () => {
    expect(coverageChanges(deck(RIFT), [], RIFT, WIPE, tagsOf)).toEqual([
      { key: 'targetedRemoval', from: 1, to: 0, lostLast: true, gainedFirst: false },
    ]);
  });

  it('marks the first of a job, unless a commander already does it', () => {
    expect(coverageChanges(deck(PLAIN), [], PLAIN, RIFT, tagsOf)).toEqual([
      { key: 'boardWipes', from: 0, to: 1, lostLast: false, gainedFirst: true },
      { key: 'targetedRemoval', from: 0, to: 1, lostLast: false, gainedFirst: true },
    ]);
    expect(coverageChanges(deck(PLAIN), [WIPE_COMMANDER], PLAIN, WIPE, tagsOf)).toEqual([
      { key: 'boardWipes', from: 0, to: 1, lostLast: false, gainedFirst: false },
    ]);
  });

  it('trades one copy, and takes nothing for a card the deck does not hold', () => {
    expect(coverageChanges([{ cardId: WIPE, quantity: 2 }], [], WIPE, null, tagsOf)).toEqual([
      { key: 'boardWipes', from: 2, to: 1, lostLast: false, gainedFirst: false },
    ]);
    expect(coverageChanges(deck(WIPE), [], SECOND_WIPE, null, tagsOf)).toEqual([]);
    expect(coverageChanges(deck(WIPE), [], null, SECOND_WIPE, tagsOf)).toEqual([
      { key: 'boardWipes', from: 1, to: 2, lostLast: false, gainedFirst: false },
    ]);
  });

  it('claims nothing until every card involved is loaded', () => {
    expect(coverageChanges(deck(WIPE, UNLOADED), [], WIPE, PLAIN, tagsOf)).toBeNull();
    expect(coverageChanges(deck(WIPE), [UNLOADED], WIPE, PLAIN, tagsOf)).toBeNull();
    expect(coverageChanges(deck(WIPE), [], UNLOADED, PLAIN, tagsOf)).toBeNull();
    expect(coverageChanges(deck(WIPE), [], WIPE, UNLOADED, tagsOf)).toBeNull();
  });
});

describe('sharedCoverage', () => {
  it('names the job both cards do, board wipes first', () => {
    expect(sharedCoverage(RIFT, RIFT, tagsOf)?.key).toBe('boardWipes');
    expect(sharedCoverage(WIPE, RIFT, tagsOf)?.key).toBe('boardWipes');
    expect(sharedCoverage(SPOT_CARD, RIFT, tagsOf)?.key).toBe('targetedRemoval');
  });

  it('is null for different jobs, no tags or tags not loaded', () => {
    expect(sharedCoverage(WIPE, SPOT_CARD, tagsOf)).toBeNull();
    expect(sharedCoverage(OTHER_REMOVAL, OTHER_REMOVAL, tagsOf)).toBeNull();
    expect(sharedCoverage(WIPE, NO_TAGS, tagsOf)).toBeNull();
    expect(sharedCoverage(WIPE, UNLOADED, tagsOf)).toBeNull();
  });
});
