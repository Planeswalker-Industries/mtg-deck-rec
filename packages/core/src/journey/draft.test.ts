import { describe, expect, it } from 'vitest';
import type { CardId, CardSummary, DeckId, DeckInput } from '../contract';
import { mockCards } from '../contract/mocks';
import {
  askedAbout,
  askedFor,
  draftsReducer,
  newestUnsaved,
  NO_DRAFTS,
  savesInto,
  stillFor,
  type Asked,
  type DeckDraft,
  type DraftAction,
  type DraftList,
  type Drafts,
  type DraftSlot,
  type ReadAs,
} from './draft';
import { deckKey, journeyReducer, startJourney } from './journey';
import type { ReadyBuild } from './ready-build';
import { storedBuildSchema } from './stored-build';
import stored from './stored-by-browsers.fixture.json';

const [FIRST, SECOND, THIRD] = ['id-1', 'id-2', 'id-3'] as unknown as [DeckId, DeckId, DeckId];
const T0 = 1_000;
const card = (id: number): CardSummary => mockCards.find((c) => c.id === id)!;
const [ALPHA, BETA] = [card(1), card(2)];

const deckOf = (commander: CardSummary, ids: number[]): DeckInput => ({
  commanders: [commander.id],
  cards: ids.map((id) => ({ cardId: id as CardId, quantity: 1, section: 'main' as const })),
});
const list = (commander: CardSummary, ids: number[]): DraftList => ({
  text: `${commander.name}: ${ids.join()}`,
  importedFrom: null,
  deck: deckOf(commander, ids),
  commanders: [commander],
});
const UNMATCHED: DraftList = { text: '1 Sol Rnig', importedFrom: null, deck: null, commanders: [] };
const PLAYERS: ReadAs = { as: 'list', settings: { bracket: 3, competitive: false, budget: null } };
const OPENED: ReadAs = {
  as: 'opened',
  deckId: THIRD,
  code: 'Ab3dEf9h',
  name: 'Mine',
  settings: { bracket: 4, competitive: false, budget: { spendUsd: 50 }, statChoices: { ramp: 'ignore' } },
};

const build = storedBuildSchema.parse(stored.builds.plain);
/** The same build with its last picked card left out: other cards for the same commander. */
const otherBuild: ReadyBuild = {
  ...build,
  result: { ...build.result, groups: build.result.groups.slice(0, -1) },
};

const act = (drafts: Drafts, action: DraftAction, at = T0) => draftsReducer(drafts, action, at);
const ask = (drafts: Drafts, slot: DraftSlot = 'pasted', deckId = FIRST) => {
  const asking = act(drafts, { type: 'asked', slot, deckId });
  return { asking, asked: askedFor(asking, slot)! };
};
/** Asks for a list and reads it. */
const read = (drafts: Drafts, what: DraftList, { id = FIRST, how = PLAYERS, at = T0 }: { id?: DeckId; how?: ReadAs; at?: number } = {}) => {
  const { asking, asked } = ask(drafts, 'pasted', id);
  return act(asking, { type: 'read', asked, list: what, how }, at);
};
const make = (drafts: Drafts, what: ReadyBuild, id = FIRST, at = T0) => {
  const { asking, asked } = ask(drafts, 'built', id);
  return act(asking, { type: 'built', asked, build: what }, at);
};
const pastedOf = (drafts: Drafts): DeckDraft => drafts.pasted!;
const builtOf = (drafts: Drafts): DeckDraft => drafts.built!;
const about = (drafts: Drafts, slot: DraftSlot, of: 'deck' | 'lists'): Asked => askedAbout(drafts, slot, of)!;
const save = (drafts: Drafts, slot: DraftSlot, kept: DeckInput | null = null, answerId?: DeckId) => {
  const { deckId, version } = drafts[slot]!;
  return act(drafts, {
    type: 'saved',
    saves: deckId,
    versions: [version],
    answer: { deckId: answerId ?? deckId, code: 'Zz9yXx8w', name: 'Kept' },
    kept,
  });
};

const PASTED = read(NO_DRAFTS, list(ALPHA, [5, 6, 7]));
const BUILT = make(NO_DRAFTS, build);

describe('versions', () => {
  it('rise with whatever changes the cards, and are never used twice', () => {
    const seen = [pastedOf(PASTED).version];
    let drafts = read(PASTED, list(ALPHA, [5, 6]));
    seen.push(pastedOf(drafts).version);
    drafts = read(drafts, list(ALPHA, [5]), { how: { as: 'result', placement: { appPlaced: [], playerChosen: [] } } });
    seen.push(pastedOf(drafts).version);
    drafts = make(drafts, build, SECOND);
    seen.push(builtOf(drafts).version);
    drafts = act(drafts, { type: 'improved', build: otherBuild, deckId: THIRD });
    seen.push(builtOf(drafts).version);
    // The same saved deck opened, cleared and opened again has one id: only the version tells the visits apart.
    drafts = read(drafts, list(ALPHA, [5]), { how: OPENED });
    seen.push(pastedOf(drafts).version);
    drafts = read(act(drafts, { type: 'cleared', slots: ['pasted'] }), list(ALPHA, [5]), { how: OPENED });
    seen.push(pastedOf(drafts).version);
    expect(seen).toEqual([...new Set(seen)].sort((a, b) => a - b));
  });

  it('stay with a changed setting, which raises the count of its own', () => {
    const changes: DraftAction[] = [
      { type: 'set', slot: 'pasted', settings: { bracket: 4 } },
      { type: 'set', slot: 'pasted', settings: { competitive: true } },
      { type: 'set', slot: 'pasted', settings: { budget: { spendUsd: 20 } } },
      { type: 'set', slot: 'pasted', settings: { statChoices: { ramp: 'buy' } } },
      { type: 'relisted', slot: 'pasted' },
    ];
    let drafts = PASTED;
    for (const change of changes) {
      const next = act(drafts, change);
      expect(pastedOf(next)).toMatchObject({ version: pastedOf(drafts).version, listings: pastedOf(drafts).listings + 1 });
      drafts = next;
    }
  });

  it('raise neither count for a name, a round or a save', () => {
    const state = startJourney(pastedOf(PASTED).deck!);
    const { version, listings } = pastedOf(PASTED);
    for (const drafts of [
      act(PASTED, { type: 'named', slot: 'pasted', name: 'Mine', isPrivate: true }),
      act(PASTED, { type: 'round', slot: 'pasted', state, bracket: 3 }),
      save(PASTED, 'pasted'),
    ]) {
      expect(pastedOf(drafts)).toMatchObject({ version, listings });
    }
  });

  it('gives the same object back when nothing changed', () => {
    const state = startJourney(pastedOf(PASTED).deck!);
    const playing = act(PASTED, { type: 'round', slot: 'pasted', state, bracket: 3 });
    expect(act(playing, { type: 'round', slot: 'pasted', state, bracket: 3 })).toBe(playing);
    const still: DraftAction[] = [
      { type: 'set', slot: 'pasted', settings: { bracket: 3, budget: null, statChoices: {} } },
      { type: 'set', slot: 'built', settings: { bracket: 5 } },
      { type: 'relisted', slot: 'built' },
      { type: 'named', slot: 'pasted', name: null, isPrivate: false },
      { type: 'givenUp', slot: 'built' },
      { type: 'cleared', slots: ['built'] },
      { type: 'went', to: null },
      { type: 'sentToSignIn', deckId: THIRD, deck: deckOf(ALPHA, [5]) },
      { type: 'saved', saves: THIRD, versions: [1], answer: { deckId: THIRD, code: 'x', name: 'x' }, kept: null },
    ];
    for (const action of still) expect(act(PASTED, action, T0 + 1), action.type).toBe(PASTED);
  });

  it('dates the draft that changed, and only that one', () => {
    const both = make(PASTED, build, SECOND);
    const later = act(both, { type: 'set', slot: 'built', settings: { bracket: 5 } }, T0 + 9);
    expect(builtOf(later).changedAt).toBe(T0 + 9);
    expect(later.pasted).toBe(both.pasted);
    expect(pastedOf(act(both, { type: 'relisted', slot: 'pasted' }, T0 + 9)).changedAt).toBe(T0);
  });
});

describe('stillFor', () => {
  it('drops a read after Clear, before and after the first deck', () => {
    for (const from of [NO_DRAFTS, PASTED]) {
      const { asking, asked } = ask(from);
      expect(stillFor(asking, asked)).toBe(true);
      const cleared = act(asking, { type: 'cleared', slots: ['built', 'pasted'] });
      expect(stillFor(cleared, asked)).toBe(false);
      expect(act(cleared, { type: 'read', asked, list: list(BETA, [8]), how: PLAYERS })).toBe(cleared);
    }
    expect(stillFor(act(PASTED, { type: 'cleared', slots: ['pasted'] }), about(PASTED, 'pasted', 'lists'))).toBe(false);
  });

  it('drops the older of two lists, and lists made for the deck a newer one replaced', () => {
    const older = ask(PASTED);
    const newer = ask(older.asking, 'pasted', SECOND);
    expect(stillFor(newer.asking, older.asked)).toBe(false);
    expect(stillFor(newer.asking, newer.asked)).toBe(true);
    const landed = act(newer.asking, { type: 'read', asked: newer.asked, list: list(BETA, [8]), how: PLAYERS });
    expect(stillFor(landed, about(PASTED, 'pasted', 'deck'))).toBe(false);
    // What follows the read goes on, until the player asks for something else.
    expect(stillFor(landed, newer.asked)).toBe(true);
    expect(stillFor(ask(landed).asking, newer.asked)).toBe(false);
  });

  it('drops the older of two builds, and leaves the pasted deck to itself', () => {
    const older = ask(PASTED, 'built');
    const newer = ask(older.asking, 'built', SECOND);
    expect(act(newer.asking, { type: 'built', asked: older.asked, build })).toBe(newer.asking);
    const landed = act(newer.asking, { type: 'built', asked: newer.asked, build });
    expect(builtOf(landed).deckId).toBe(SECOND);
    expect(stillFor(landed, about(PASTED, 'pasted', 'lists'))).toBe(true);
  });

  it('drops lists made with an older setting, but not what was asked about the cards', () => {
    const changed = act(PASTED, { type: 'set', slot: 'pasted', settings: { bracket: 5 } });
    expect(stillFor(changed, about(PASTED, 'pasted', 'lists'))).toBe(false);
    expect(stillFor(changed, about(PASTED, 'pasted', 'deck'))).toBe(true);
  });

  it('keeps the lists on their way for the deck a cancelled read leaves', () => {
    const lists = about(PASTED, 'pasted', 'lists');
    const { asking, asked } = ask(PASTED);
    const cancelled = act(asking, { type: 'givenUp', slot: 'pasted' });
    expect(cancelled.pasted).toBe(PASTED.pasted);
    expect(stillFor(cancelled, asked)).toBe(false);
    expect(stillFor(cancelled, lists)).toBe(true);
  });

  it('keeps the lists on their way when a save answers with another id', () => {
    const lists = about(PASTED, 'pasted', 'lists');
    const saved = save(PASTED, 'pasted', null, THIRD);
    expect(pastedOf(saved).deckId).toBe(THIRD);
    expect(stillFor(saved, lists)).toBe(true);
  });
});

describe('a list the player brings', () => {
  const marked = read(PASTED, list(ALPHA, [5, 6, 7]), {
    how: { as: 'result', placement: { appPlaced: [5, 6] as CardId[], playerChosen: [7] as CardId[] } },
  });
  const secret = act(marked, { type: 'named', slot: 'pasted', name: 'Secret', isPrivate: true });

  it('is the same deck with the same commanders: its id, Private and the marks of the cards it kept', () => {
    const edited = pastedOf(read(secret, list(ALPHA, [6, 8]), { id: SECOND }));
    expect(edited).toMatchObject({ deckId: FIRST, isPrivate: true, name: null, placement: { appPlaced: [6], playerChosen: [] } });
  });

  it('is a new deck with others', () => {
    const other = pastedOf(read(secret, list(BETA, [6]), { id: SECOND }));
    expect(other).toMatchObject({ deckId: SECOND, isPrivate: false, account: null, placement: { appPlaced: [], playerChosen: [] } });
  });

  it('stays the same deck, and private, through a line that matched nothing', () => {
    const typo = read(secret, UNMATCHED, { id: SECOND });
    expect(pastedOf(typo)).toMatchObject({ deckId: FIRST, isPrivate: true, deck: null });
    expect(pastedOf(read(typo, list(ALPHA, [5]), { id: THIRD }))).toMatchObject({ deckId: FIRST, isPrivate: true });
    // Another deck brought next is still told apart, so it can't be saved over the first.
    expect(pastedOf(read(typo, list(BETA, [5]), { id: THIRD }))).toMatchObject({ deckId: THIRD, isPrivate: false });
  });

  it('is written to the account deck that is open, whatever its commanders', () => {
    const open = read(NO_DRAFTS, list(ALPHA, [5]), { how: OPENED });
    const next = pastedOf(read(open, list(BETA, [6]), { id: SECOND }));
    expect(next).toMatchObject({ deckId: THIRD, account: { code: 'Ab3dEf9h', state: 'open' }, statChoices: { ramp: 'ignore' } });
  });
});

describe('the same list read again', () => {
  const state = journeyReducer(startJourney(pastedOf(PASTED).deck!), { type: 'declineAdd', cardId: 9 as CardId });
  const playing = act(PASTED, { type: 'round', slot: 'pasted', state, bracket: 3 });

  it('keeps the deck, its version and its round', () => {
    const again = pastedOf(read(playing, list(ALPHA, [7, 6, 5]), { how: { as: 'again' } }));
    expect(again).toMatchObject({ deckId: FIRST, version: pastedOf(playing).version, round: { state: { declinedAdds: [9] } } });
  });

  it('drops the round when the cards read otherwise, but not when a line matched nothing', () => {
    expect(pastedOf(read(playing, list(ALPHA, [5, 6]), { how: { as: 'again' } })).round).toBeNull();
    expect(pastedOf(read(playing, UNMATCHED, { how: { as: 'again' } })).round).not.toBeNull();
  });

  it('changes nothing without a draft', () => {
    expect(read(NO_DRAFTS, list(ALPHA, [5]), { how: { as: 'again' } }).pasted).toBeNull();
  });

  it('gives an opened saved deck only the round made on it', () => {
    expect(pastedOf(read(playing, list(ALPHA, [5, 6, 7]), { how: OPENED })).round).toBeNull();
    const open = read(NO_DRAFTS, list(ALPHA, [5, 6, 7]), { how: OPENED });
    const mine = act(open, { type: 'round', slot: 'pasted', state, bracket: 4 });
    expect(pastedOf(read(mine, list(ALPHA, [5, 6, 7]), { how: OPENED })).round?.state.declinedAdds).toEqual([9]);
  });
});

it('a round goes with the account deck from when that is open, though no choice was made since', () => {
  const state = startJourney(pastedOf(PASTED).deck!);
  const round: DraftAction = { type: 'round', slot: 'pasted', state, bracket: 3 };
  const playing = act(PASTED, round);
  const account = { code: 'Ab3dEf9h', name: 'Mine', state: 'open' as const };
  const open = act(playing, { type: 'put', slot: 'pasted', draft: { ...pastedOf(playing), account } });
  expect(pastedOf(open).round?.accountCode).toBeUndefined();
  expect(pastedOf(act(open, round)).round?.accountCode).toBe('Ab3dEf9h');
});

describe('a build', () => {
  it('of the same cards goes on with its round, one of others starts over', () => {
    const state = journeyReducer(startJourney(builtOf(BUILT).deck!), { type: 'declineAdd', cardId: 9 as CardId });
    const playing = act(BUILT, { type: 'round', slot: 'built', state, bracket: 3 });
    expect(builtOf(make(playing, build, SECOND)).round?.state.declinedAdds).toEqual([9]);
    expect(builtOf(make(playing, otherBuild, SECOND)).round).toBeNull();
  });

  it('and a pasted deck leave each other alone', () => {
    const both = make(PASTED, build, SECOND);
    expect(both.pasted).toBe(PASTED.pasted);
    expect(builtOf(both)).toMatchObject({ deckId: SECOND, bracket: 3, budget: { spendUsd: 200 }, statChoices: { ramp: 'ignore' } });
    expect(read(both, list(BETA, [6]), { id: THIRD }).built).toBe(both.built);
  });

  it('for the same commanders goes into the deck Buy saved, which is then behind', () => {
    const bought = save(BUILT, 'built');
    expect(builtOf(bought).account?.state).toBe('saved');
    expect(builtOf(make(bought, build, SECOND))).toMatchObject({ deckId: FIRST, account: { state: 'saved' } });
    expect(builtOf(make(bought, otherBuild, SECOND))).toMatchObject({ deckId: FIRST, account: { state: 'behind' } });
  });

  it('never goes into a deck the Save sheet kept', () => {
    const kept = save(BUILT, 'built', builtOf(BUILT).deck);
    expect(builtOf(make(kept, otherBuild, SECOND))).toMatchObject({ deckId: SECOND, account: null, keptFor: null });
    const away = act(BUILT, { type: 'sentToSignIn', deckId: FIRST, deck: builtOf(BUILT).deck! });
    expect(builtOf(make(away, otherBuild, SECOND))).toMatchObject({ deckId: SECOND, keptFor: null });
  });

  it('keeps Private and the name of an unsaved deck for the same commanders', () => {
    const secret = act(BUILT, { type: 'named', slot: 'built', name: 'Quiet', isPrivate: true });
    expect(builtOf(make(secret, otherBuild, SECOND))).toMatchObject({ name: 'Quiet', isPrivate: true });
  });

  it('that Fix Now improved starts its round over and keeps the answers given since', () => {
    const answered = act(BUILT, { type: 'set', slot: 'built', settings: { statChoices: { draw: 'ignore' } } });
    const playing = act(answered, { type: 'round', slot: 'built', state: startJourney(builtOf(BUILT).deck!), bracket: 3 });
    const improved = act(playing, { type: 'improved', build: { ...otherBuild, upgrade: { budget: { spendUsd: 300 } } }, deckId: SECOND });
    expect(builtOf(improved)).toMatchObject({ round: null, budget: { spendUsd: 300 }, statChoices: { draw: 'ignore' }, deckId: FIRST });
  });
});

describe('saves', () => {
  it('leave a deck that changed meanwhile behind', () => {
    const { version } = pastedOf(PASTED);
    const changed = read(PASTED, list(ALPHA, [5]));
    const answer = { deckId: FIRST, code: 'Zz9yXx8w', name: 'Kept' };
    expect(pastedOf(act(changed, { type: 'saved', saves: FIRST, versions: [version], answer, kept: null })).account?.state).toBe('behind');
  });

  it('take a build and the copy its round is played on', () => {
    const { text, deck, commanders } = builtOf(BUILT);
    const copy = { ...builtOf(BUILT), build: null };
    const both = act(BUILT, { type: 'put', slot: 'pasted', draft: copy });
    expect(pastedOf(both)).toMatchObject({ text, deck, commanders, deckId: FIRST });
    const versions = [builtOf(both).version, pastedOf(both).version];
    const answer = { deckId: FIRST, code: 'Zz9yXx8w', name: 'Kept' };
    const saved = act(both, { type: 'saved', saves: FIRST, versions, answer, kept: null });
    expect([builtOf(saved).account?.state, pastedOf(saved).account?.state]).toEqual(['saved', 'saved']);
  });

  it("kept with a round's changes leave the deck the round began on what it was", () => {
    const away = act(PASTED, { type: 'sentToSignIn', deckId: FIRST, deck: deckOf(ALPHA, [5, 6, 8]) });
    const again = pastedOf(read(away, list(ALPHA, [5, 6, 7]), { id: SECOND }));
    expect(again.deckId).toBe(FIRST);
    expect(again.keptFor).toBe(pastedOf(away).keptFor);
    expect(pastedOf(read(away, list(ALPHA, [5, 6]), { id: SECOND }))).toMatchObject({ deckId: SECOND, keptFor: null });
  });

  it('of other cards than the Save sheet kept need a deck of their own', () => {
    const cards = deckOf(ALPHA, [5, 6, 7]);
    const kept = save(PASTED, 'pasted', cards);
    expect(pastedOf(kept).keptFor).toBe(deckKey(cards));
    expect(savesInto(pastedOf(kept), cards)).toBe(true);
    expect(savesInto(pastedOf(kept), deckOf(ALPHA, [5]))).toBe(false);
    const renewed = pastedOf(act(kept, { type: 'renewed', slot: 'pasted', deckId: SECOND }));
    expect(renewed).toMatchObject({ deckId: SECOND, account: null, keptFor: null });
  });
});

describe('a draft from another tab', () => {
  it('comes with its date and a version of its own, so nothing asked before lands on it', () => {
    const lists = about(PASTED, 'pasted', 'lists');
    const theirs = { ...pastedOf(PASTED), deckId: SECOND, changedAt: T0 + 5 };
    const taken = act(PASTED, { type: 'put', slot: 'pasted', draft: theirs }, T0 + 9);
    expect(pastedOf(taken)).toMatchObject({ deckId: SECOND, changedAt: T0 + 5 });
    expect(pastedOf(taken).version).toBeGreaterThan(pastedOf(PASTED).version);
    expect(stillFor(taken, lists)).toBe(false);
  });

  it('can be none', () => {
    expect(act(PASTED, { type: 'put', slot: 'pasted', draft: null }).pasted).toBeNull();
    expect(act(PASTED, { type: 'put', slot: 'built', draft: null })).toBe(PASTED);
  });
});

describe('newestUnsaved', () => {
  const pastedLater = read(BUILT, list(ALPHA, [5]), { id: SECOND, at: T0 + 1 });

  it('is the newer, and the built one when they are as new', () => {
    expect(newestUnsaved(NO_DRAFTS)).toBeNull();
    expect(newestUnsaved(pastedLater)?.slot).toBe('pasted');
    expect(newestUnsaved(read(BUILT, list(ALPHA, [5]), { id: SECOND }))?.slot).toBe('built');
  });

  it('passes over a deck an account holds, and one with a line that matched nothing', () => {
    expect(newestUnsaved(save(pastedLater, 'pasted'))?.slot).toBe('built');
    expect(newestUnsaved(read(BUILT, UNMATCHED, { id: SECOND, at: T0 + 1 }))?.slot).toBe('built');
  });
});

it('knows the draft the player is on until it is cleared', () => {
  const on = act(PASTED, { type: 'went', to: 'pasted' });
  expect(on.on).toBe('pasted');
  expect(act(on, { type: 'cleared', slots: ['built', 'pasted'] })).toMatchObject({ on: null, pasted: null });
});
