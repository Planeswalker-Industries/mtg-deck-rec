import { describe, expect, it } from 'vitest';
import type { CardId, TagId, TagRef } from '../contract';
import { COVERAGE, coverageChanges, coverageCounts, sharedCoverage, type SweeperOf, type TagsOf } from './coverage';
import { coverageWords } from './impact';
import { classifySweeper, UNCLEAR_SWEEPER, type Sweeper, type SweeperKind } from './sweepers';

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

const kind = (kind: SweeperKind, amount?: number): Sweeper => ({
  ...UNCLEAR_SWEEPER,
  kind,
  magnitude: amount === undefined ? null : { amount, upTo: false },
});
const broad = kind('broad');
const oneDamage = kind('damage', 1);
const thirteen = kind('damage', 13);
const sweeperOf =
  (known: Record<number, Sweeper>): SweeperOf =>
  (id) =>
    known[id];

describe('COVERAGE', () => {
  it('names mass removal first, both under Removal', () => {
    expect(COVERAGE.map((k) => [k.key, k.label, k.one, k.tagId, k.roleId])).toEqual([
      ['massRemoval', 'Mass removal', 'mass removal card', SWEEPER, REMOVAL],
      ['targetedRemoval', 'Targeted removal', 'targeted removal card', SPOT, REMOVAL],
    ]);
  });
});

describe('coverageCounts', () => {
  it('counts a card doing both in each and in both, and leaves other removal out', () => {
    expect(coverageCounts(deck(WIPE, SPOT_CARD, RIFT, OTHER_REMOVAL, PLAIN, NO_TAGS), tagsOf)).toEqual({
      counts: { massRemoval: 2, targetedRemoval: 2 },
      both: 1,
      kinds: null,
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
      counts: { massRemoval: 5, targetedRemoval: 3 },
      both: 3,
      kinds: null,
    });
  });

  it('matches tags by id, never by slug or label', () => {
    const lookalike: TagsOf = () => [tag('not-the-sweeper', 'sweeper'), tag('not-spot-removal', 'spot-removal')];
    expect(coverageCounts(deck(WIPE), lookalike)).toEqual({ counts: { massRemoval: 0, targetedRemoval: 0 }, both: 0, kinds: null });
    const renamed: TagsOf = () => [tag(SWEEPER, 'board-clear')];
    expect(coverageCounts(deck(WIPE), renamed)?.counts.massRemoval).toBe(1);
  });

  it('reads no tags as none, and is null while a card is not loaded', () => {
    expect(coverageCounts(deck(NO_TAGS, COMMANDER), tagsOf)).toEqual({
      counts: { massRemoval: 0, targetedRemoval: 0 },
      both: 0,
      kinds: null,
    });
    expect(coverageCounts([], tagsOf)).toEqual({ counts: { massRemoval: 0, targetedRemoval: 0 }, both: 0, kinds: null });
    expect(coverageCounts(deck(WIPE, UNLOADED), tagsOf)).toBeNull();
  });
});

describe('coverageChanges', () => {
  it('says the last board wipe is lost going from 1 to 0', () => {
    expect(coverageChanges(deck(WIPE, PLAIN), [COMMANDER], WIPE, NO_TAGS, tagsOf)).toEqual([
      { key: 'massRemoval', from: 1, to: 0, lostLast: true, gainedFirst: false },
    ]);
  });

  it('counts 2 to 1 without calling it the last', () => {
    expect(coverageChanges(deck(WIPE, SECOND_WIPE), [], WIPE, PLAIN, tagsOf)).toEqual([
      { key: 'massRemoval', from: 2, to: 1, lostLast: false, gainedFirst: false },
    ]);
  });

  it('does not call it the last when a commander does the job', () => {
    expect(coverageChanges(deck(WIPE), [WIPE_COMMANDER], WIPE, PLAIN, tagsOf)).toEqual([
      { key: 'massRemoval', from: 1, to: 0, lostLast: false, gainedFirst: false },
    ]);
  });

  it('loses nothing when a wipe replaces a wipe, once both texts are in', () => {
    expect(coverageChanges(deck(WIPE), [], WIPE, SECOND_WIPE, tagsOf, sweeperOf({ [WIPE]: broad, [SECOND_WIPE]: broad }))).toEqual([]);
    // Until then the swap may yet turn a board wipe into one damage, so nothing is said to stay.
    expect(coverageChanges(deck(WIPE), [], WIPE, SECOND_WIPE, tagsOf)).toBeNull();
  });

  it('keeps the wipe and loses the spot removal when a wipe replaces a card that is both', () => {
    expect(coverageChanges(deck(RIFT), [], RIFT, WIPE, tagsOf)).toEqual([
      { key: 'targetedRemoval', from: 1, to: 0, lostLast: true, gainedFirst: false },
    ]);
  });

  it('marks the first of a job, unless a commander already does it', () => {
    expect(coverageChanges(deck(PLAIN), [], PLAIN, RIFT, tagsOf)).toEqual([
      { key: 'massRemoval', from: 0, to: 1, lostLast: false, gainedFirst: true },
      { key: 'targetedRemoval', from: 0, to: 1, lostLast: false, gainedFirst: true },
    ]);
    expect(coverageChanges(deck(PLAIN), [WIPE_COMMANDER], PLAIN, WIPE, tagsOf)).toEqual([
      { key: 'massRemoval', from: 0, to: 1, lostLast: false, gainedFirst: false },
    ]);
  });

  it('trades one copy, and takes nothing for a card the deck does not hold', () => {
    expect(coverageChanges([{ cardId: WIPE, quantity: 2 }], [], WIPE, null, tagsOf)).toEqual([
      { key: 'massRemoval', from: 2, to: 1, lostLast: false, gainedFirst: false },
    ]);
    expect(coverageChanges(deck(WIPE), [], SECOND_WIPE, null, tagsOf)).toEqual([]);
    expect(coverageChanges(deck(WIPE), [], null, SECOND_WIPE, tagsOf)).toEqual([
      { key: 'massRemoval', from: 1, to: 2, lostLast: false, gainedFirst: false },
    ]);
  });

  it('claims nothing until every card involved is loaded', () => {
    expect(coverageChanges(deck(WIPE, UNLOADED), [], WIPE, PLAIN, tagsOf)).toBeNull();
    expect(coverageChanges(deck(WIPE), [UNLOADED], WIPE, PLAIN, tagsOf)).toBeNull();
    expect(coverageChanges(deck(WIPE), [], UNLOADED, PLAIN, tagsOf)).toBeNull();
    expect(coverageChanges(deck(WIPE), [], WIPE, UNLOADED, tagsOf)).toBeNull();
  });
});

describe('mass removal by kind', () => {
  const known = sweeperOf({ [WIPE]: broad, [SECOND_WIPE]: oneDamage, [RIFT]: kind('bounce'), [WIPE_COMMANDER]: broad });
  const swapped = (entries: ReturnType<typeof deck>, out: CardId, into: CardId, of = known, commanders: CardId[] = []) =>
    coverageChanges(entries, commanders, out, into, tagsOf, of);

  it('breaks the total down, with the damage in numbers', () => {
    const counted = coverageCounts(
      [
        { cardId: WIPE, quantity: 1 },
        { cardId: SECOND_WIPE, quantity: 2 },
        { cardId: RIFT, quantity: 1 },
        { cardId: PLAIN, quantity: 1 },
      ],
      tagsOf,
      known,
    );
    expect(counted?.counts.massRemoval).toBe(4);
    expect(counted?.kinds).toEqual({ counts: { broad: 1, selective: 0, damage: 2, bounce: 1 }, amounts: ['1 damage', '1 damage'] });
  });

  it('keeps an unclear one in the total alone, and the total never waits for a text', () => {
    const unclear = coverageCounts(deck(WIPE), tagsOf, sweeperOf({ [WIPE]: UNCLEAR_SWEEPER }));
    expect(unclear?.counts.massRemoval).toBe(1);
    expect(unclear?.kinds?.counts).toEqual({ broad: 0, selective: 0, damage: 0, bounce: 0 });
    const waiting = coverageCounts(deck(WIPE, SECOND_WIPE), tagsOf, sweeperOf({ [WIPE]: broad }));
    expect(waiting?.counts.massRemoval).toBe(2);
    expect(waiting?.kinds).toBeNull();
  });

  it('says one row when the kind is the whole of the move', () => {
    expect(swapped(deck(SECOND_WIPE), SECOND_WIPE, PLAIN)).toEqual([{ key: 'damage', from: 1, to: 0, lostLast: true, gainedFirst: false }]);
    expect(swapped(deck(PLAIN), PLAIN, WIPE)).toEqual([{ key: 'broad', from: 0, to: 1, lostLast: false, gainedFirst: true }]);
  });

  it('says what stays when the last board wipe leaves other mass removal behind', () => {
    expect(swapped(deck(WIPE, SECOND_WIPE), WIPE, PLAIN)).toEqual([
      { key: 'massRemoval', from: 2, to: 1, lostLast: false, gainedFirst: false },
      { key: 'broad', from: 1, to: 0, lostLast: true, gainedFirst: false, stays: { count: 1, only: oneDamage } },
    ]);
    // Traded for one damage, the total stands still and the loss is still said.
    expect(swapped(deck(WIPE), WIPE, SECOND_WIPE)).toEqual([
      { key: 'broad', from: 1, to: 0, lostLast: true, gainedFirst: false, stays: { count: 1, only: oneDamage } },
      { key: 'damage', from: 0, to: 1, lostLast: false, gainedFirst: false },
    ]);
  });

  it('says nothing of another kind leaving while a board wipe stays', () => {
    expect(swapped(deck(WIPE, SECOND_WIPE), SECOND_WIPE, PLAIN)).toEqual([
      { key: 'massRemoval', from: 2, to: 1, lostLast: false, gainedFirst: false },
      { key: 'damage', from: 1, to: 0, lostLast: false, gainedFirst: false },
    ]);
  });

  it('claims no last or first board wipe beside one that may be one', () => {
    const doubt = sweeperOf({ [WIPE]: broad, [SECOND_WIPE]: UNCLEAR_SWEEPER });
    expect(swapped(deck(WIPE, SECOND_WIPE), WIPE, PLAIN, doubt)?.some((c) => c.lostLast || c.gainedFirst)).toBe(false);
    expect(swapped(deck(SECOND_WIPE, PLAIN), PLAIN, WIPE, doubt)?.some((c) => c.gainedFirst)).toBe(false);
  });

  it('counts a commander as doing its own kind', () => {
    const rows = swapped(deck(WIPE), WIPE, PLAIN, known, [WIPE_COMMANDER]);
    expect(rows).toEqual([{ key: 'broad', from: 1, to: 0, lostLast: false, gainedFirst: false }]);
  });

  it('projects the only Wrath of God traded for Crux of Fate as a board wipe gone and a selective one gained', () => {
    const read = (text: string) => classifySweeper({ typeLine: 'Sorcery', keywords: [], text });
    const of = sweeperOf({
      [WIPE]: read("Destroy all creatures. They can't be regenerated."),
      [SECOND_WIPE]: read('Choose one —\n• Destroy all Dragon creatures.\n• Destroy all non-Dragon creatures.'),
    });
    const rows = swapped(deck(WIPE), WIPE, SECOND_WIPE, of);
    expect(rows).toEqual([
      { key: 'broad', from: 1, to: 0, lostLast: true, gainedFirst: false, stays: { count: 1, only: of(SECOND_WIPE) } },
      { key: 'selective', from: 0, to: 1, lostLast: false, gainedFirst: false },
    ]);
    expect(coverageWords(rows![0]!)).toBe('This removes your last board wipe. 1 other mass removal card stays.');
  });

  it('gives the total alone while a kind is not in', () => {
    expect(swapped(deck(WIPE), WIPE, PLAIN, sweeperOf({}))).toEqual([
      { key: 'massRemoval', from: 1, to: 0, lostLast: true, gainedFirst: false },
    ]);
  });

  it('names a shared kind, and the job when the two differ', () => {
    expect(sharedCoverage(WIPE, WIPE, tagsOf, known)?.label).toBe('Board wipes');
    expect(sharedCoverage(SECOND_WIPE, SECOND_WIPE, tagsOf, sweeperOf({ [SECOND_WIPE]: thirteen }))?.label).toBe('Damage-based sweepers');
    expect(sharedCoverage(WIPE, SECOND_WIPE, tagsOf, known)?.label).toBe('Mass removal');
  });
});

describe('sharedCoverage', () => {
  it('names the job both cards do, board wipes first', () => {
    expect(sharedCoverage(RIFT, RIFT, tagsOf)?.key).toBe('massRemoval');
    expect(sharedCoverage(WIPE, RIFT, tagsOf)?.key).toBe('massRemoval');
    expect(sharedCoverage(SPOT_CARD, RIFT, tagsOf)?.key).toBe('targetedRemoval');
  });

  it('is null for different jobs, no tags or tags not loaded', () => {
    expect(sharedCoverage(WIPE, SPOT_CARD, tagsOf)).toBeNull();
    expect(sharedCoverage(OTHER_REMOVAL, OTHER_REMOVAL, tagsOf)).toBeNull();
    expect(sharedCoverage(WIPE, NO_TAGS, tagsOf)).toBeNull();
    expect(sharedCoverage(WIPE, UNLOADED, tagsOf)).toBeNull();
  });
});
