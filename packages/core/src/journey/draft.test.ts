import { describe, expect, it } from 'vitest';
import type { CardId, CardSummary, DeckId, DeckInput } from '../contract';
import { mockCards } from '../contract/mocks';
import {
  askedAbout,
  askedFor,
  draftsReducer,
  isAsBuilt,
  lastInRound,
  newestUnsaved,
  NO_DRAFTS,
  offeredInRound,
  playsRound,
  saveChoiceOf,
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
const PLAYERS: ReadAs = { as: 'list', letGo: false, settings: { bracket: 3, competitive: false, budget: null } };
const AGAIN: ReadAs = { as: 'again', letGo: false };
const MENDED: ReadAs = { as: 'mended' };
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
  const answer = { deckId: answerId ?? deckId, code: 'Zz9yXx8w', name: 'Kept' };
  const saved = act(drafts, { type: 'saved', saves: deckId, versions: [version], answer });
  return kept ? act(saved, { type: 'kept', deckId: answer.deckId, deck: kept }) : saved;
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

  it('stay, both of them, with a setting the lists are not made with', () => {
    const lists = about(PASTED, 'pasted', 'lists');
    const changed = act(PASTED, { type: 'set', slot: 'pasted', settings: { competitive: true }, listsStand: true });
    expect(pastedOf(changed).competitive).toBe(true);
    expect(stillFor(changed, lists)).toBe(true);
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
      { type: 'kept', deckId: THIRD, deck: deckOf(ALPHA, [5]) },
      { type: 'saved', saves: THIRD, versions: [1], answer: { deckId: THIRD, code: 'x', name: 'x' } },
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

  it('is not written to an account deck this page has not opened', () => {
    const open = read(NO_DRAFTS, list(ALPHA, [5]), { how: OPENED });
    for (const how of [
      { ...PLAYERS, letGo: true },
      { ...AGAIN, letGo: true },
    ] as ReadAs[]) {
      expect(pastedOf(read(open, list(ALPHA, [5]), { id: SECOND, how }))).toMatchObject({ deckId: SECOND, account: null });
    }
  });

  it("marks a featured deck as the app's, whatever was there", () => {
    const featured: ReadAs = { ...PLAYERS, letGo: true, appListed: true };
    expect(pastedOf(read(secret, list(ALPHA, [6, 8]), { how: featured })).placement).toEqual({ appPlaced: [6, 8], playerChosen: [] });
  });

  it('is written to the account deck that is open, whatever its commanders', () => {
    const open = read(NO_DRAFTS, list(ALPHA, [5]), { how: OPENED });
    const next = pastedOf(read(open, list(BETA, [6]), { id: SECOND }));
    expect(next).toMatchObject({ deckId: THIRD, account: { code: 'Ab3dEf9h', state: 'open' }, statChoices: { ramp: 'ignore' } });
  });
});

describe('a list whose unmatched lines were mended', () => {
  const answered = act(PASTED, { type: 'set', slot: 'pasted', settings: { statChoices: { ramp: 'ignore' }, bracket: 4 } });
  const named = act(answered, { type: 'named', slot: 'pasted', name: 'Secret', isPrivate: true });
  /** The last visit's list, a line of which matches nothing any more. */
  const typo = read(named, UNMATCHED, { how: AGAIN });

  it('is the same deck: its id, name, Private, settings and choices', () => {
    const mended = pastedOf(read(typo, list(ALPHA, [5, 6]), { id: SECOND, how: MENDED }));
    expect(mended).toMatchObject({ deckId: FIRST, name: 'Secret', isPrivate: true, bracket: 4, statChoices: { ramp: 'ignore' } });
    expect(mended.version).toBeGreaterThan(pastedOf(typo).version);
  });

  it('is another deck when it names other commanders', () => {
    const other = pastedOf(read(typo, list(BETA, [5]), { id: SECOND, how: MENDED }));
    expect(other).toMatchObject({ deckId: SECOND, name: null, isPrivate: false, statChoices: {} });
  });

  it("goes on with the round when it is the deck that was played, and stays an open deck's", () => {
    const state = journeyReducer(startJourney(pastedOf(PASTED).deck!), { type: 'declineAdd', cardId: 9 as CardId });
    const open = read(NO_DRAFTS, list(ALPHA, [5, 6, 7]), { how: OPENED });
    const played = act(open, { type: 'round', slot: 'pasted', state, bracket: 4 });
    const mended = pastedOf(read(read(played, UNMATCHED, { how: AGAIN }), list(ALPHA, [5, 6, 7]), { how: MENDED }));
    expect(mended).toMatchObject({ deckId: THIRD, account: { state: 'open' }, round: { state: { declinedAdds: [9] } } });
  });
});

describe('an account deck', () => {
  it('opened before its list is read keeps the round until then, and only its own', () => {
    const state = journeyReducer(startJourney(pastedOf(PASTED).deck!), { type: 'declineAdd', cardId: 9 as CardId });
    const unread: DraftList = { ...list(ALPHA, [5, 6, 7]), deck: null, commanders: [] };
    const played = act(PASTED, { type: 'round', slot: 'pasted', state, bracket: 3 });
    const elses = read(read(played, unread, { how: OPENED }), list(ALPHA, [5, 6, 7]), { how: AGAIN });
    expect(pastedOf(elses)).toMatchObject({ round: null, account: { state: 'open' }, budget: { spendUsd: 50 } });
    const open = act(read(NO_DRAFTS, list(ALPHA, [5, 6, 7]), { how: OPENED }), { type: 'round', slot: 'pasted', state, bracket: 4 });
    const own = read(read(open, unread, { how: OPENED }), list(ALPHA, [5, 6, 7]), { how: AGAIN });
    expect(pastedOf(own).round?.state.declinedAdds).toEqual([9]);
  });

  it('is open once a round is saved as it, with its lists left alone', () => {
    const lists = about(PASTED, 'pasted', 'lists');
    const open = act(PASTED, { type: 'opened', slot: 'pasted', deckId: SECOND, code: 'Ab3dEf9h', name: 'Mine' });
    expect(pastedOf(open)).toMatchObject({ deckId: SECOND, account: { code: 'Ab3dEf9h', name: 'Mine', state: 'open' }, keptFor: null });
    expect(stillFor(open, lists)).toBe(true);
  });

  it('that was closed is in the account as it is, and other cards are another deck', () => {
    const closed = act(read(NO_DRAFTS, list(ALPHA, [5]), { how: OPENED }), { type: 'closed', slot: 'pasted' });
    expect(newestUnsaved(closed)).toBeNull();
    expect(pastedOf(read(closed, list(ALPHA, [6]), { id: SECOND }))).toMatchObject({ deckId: SECOND, account: null });
    expect(act(closed, { type: 'closed', slot: 'pasted' })).toBe(closed);
  });
});

describe("a build's round", () => {
  const { text, deck, commanders } = builtOf(BUILT);
  const itself: DraftList = { text, importedFrom: null, deck, commanders };
  /** The build read for its round. */
  const take = (drafts: Drafts, what = itself) => {
    const { asking, asked } = ask(drafts, 'built', SECOND);
    return act(asking, { type: 'read', asked, list: what, how: AGAIN });
  };
  const state = journeyReducer(startJourney(deck!), { type: 'declineAdd', cardId: 9 as CardId });
  const played = act(take(BUILT), { type: 'round', slot: 'built', state, bracket: 3 });
  const swapped: DraftList = { ...itself, text: 'edited', deck: { ...deck!, cards: deck!.cards.slice(1) } };
  const EDITED: ReadAs = { as: 'list', from: 'built', letGo: false, settings: { bracket: 3, competitive: false, budget: null } };

  it('is on the build itself: nothing is copied, and what was pasted stays', () => {
    const both = make(PASTED, build, SECOND);
    const taken = take(both);
    expect(taken.pasted).toBe(both.pasted);
    expect(builtOf(taken)).toMatchObject({ deckId: SECOND, version: builtOf(both).version, build, isPrivate: false });
    expect(builtOf(take(played)).round?.state.declinedAdds).toEqual([9]);
  });

  it('is gone on with in its round once there is one, and on its own page before', () => {
    expect(playsRound(builtOf(BUILT))).toBe(false);
    expect(playsRound(builtOf(played))).toBe(true);
    expect(playsRound({ ...builtOf(BUILT), build: null })).toBe(true);
    expect(playsRound(pastedOf(PASTED))).toBe(true);
  });

  it("goes to another deck with its list edited, the build's own for the account, and leaves the build as it was", () => {
    const edited = read(played, swapped, { id: SECOND, how: EDITED });
    expect(edited.built).toBe(played.built);
    expect(pastedOf(edited)).toMatchObject({ deckId: FIRST, build: null, round: null, text: 'edited' });
    const bought = read(save(played, 'built'), swapped, { id: SECOND, how: EDITED });
    expect(pastedOf(bought)).toMatchObject({ deckId: FIRST, account: { state: 'behind' } });
    expect(pastedOf(read(played, list(BETA, [6]), { id: SECOND, how: EDITED }))).toMatchObject({ deckId: SECOND, account: null });
  });

  it('goes on with the edited list once its unmatched lines are mended', () => {
    const secret = act(played, { type: 'named', slot: 'built', name: 'Quiet', isPrivate: true });
    const mended = read(secret, itself, { id: SECOND, how: { as: 'mended', from: 'built' } });
    expect(pastedOf(mended)).toMatchObject({ deckId: FIRST, name: 'Quiet', isPrivate: true, round: { state: { declinedAdds: [9] } } });
  });

  it('ends in a deck that is no longer the build, whose page still has it', () => {
    const { asking, asked } = ask(played, 'built');
    const how: ReadAs = { as: 'result', placement: { appPlaced: [], playerChosen: [] } };
    const ended = act(asking, { type: 'read', asked, list: swapped, how });
    expect(isAsBuilt(builtOf(played))).toBe(true);
    expect(isAsBuilt(builtOf(ended))).toBe(false);
    expect(builtOf(ended).build).toBe(builtOf(played).build);
  });

  it('keeps an answer given on the page with those given in the round, and builds nothing', () => {
    const inRound = act(played, { type: 'set', slot: 'built', settings: { statChoices: { ramp: 'ignore', draw: 'ignore' } } });
    const answer: DraftAction = { type: 'answered', line: 'removal', choice: 'ignore' };
    const answered = act(inRound, answer);
    const { version, listings } = builtOf(inRound);
    expect(builtOf(answered)).toMatchObject({ version, listings, statChoices: { ramp: 'ignore', draw: 'ignore', removal: 'ignore' } });
    expect(builtOf(answered).build?.request.choices).toMatchObject({ removal: 'ignore' });
    expect(act(answered, answer)).toBe(answered);
    expect(act(PASTED, answer)).toBe(PASTED);
  });

  it('has the collection the build came from put back without a change of its date', () => {
    const owned = act(BUILT, { type: 'owned', ownership: { kind: 'account' } }, T0 + 9);
    expect(builtOf(owned).build?.context.ownership).toEqual({ kind: 'account' });
    expect(builtOf(owned)).toMatchObject({ version: builtOf(BUILT).version, changedAt: T0 });
  });

  it('is the deck to go on with after a reload when it changed last, a build without one never', () => {
    expect(lastInRound(make(PASTED, build, SECOND, T0 + 1), true)).toBe('pasted');
    expect(lastInRound(BUILT, true)).toBeNull();
    expect(lastInRound(NO_DRAFTS, false)).toBeNull();
    const later = (at: number) => act(make(PASTED, build, SECOND), { type: 'round', slot: 'built', state, bracket: 3 }, at);
    expect(lastInRound(later(T0 + 1), true)).toBe('built');
    expect(lastInRound(read(later(T0 + 1), list(ALPHA, [5]), { at: T0 + 2 }), true)).toBe('pasted');
    // Saved, it waits in My decks unless the player was sent away from it.
    expect(lastInRound(save(later(T0 + 1), 'built'), true)).toBe('pasted');
    expect(lastInRound(save(later(T0 + 1), 'built'), false)).toBe('built');
  });

  it('is what Home offers, not a newer list that matched no commander yet', () => {
    const inRound = act(BUILT, { type: 'round', slot: 'built', state, bracket: 3 });
    const typo = read(inRound, { text: '1 Sol Rnig', importedFrom: null, deck: null, commanders: [] }, { at: T0 + 5 });
    expect(newestUnsaved(typo)?.slot).toBe('built');
    expect(lastInRound(typo, true)).toBe('pasted');
    expect(offeredInRound(typo)).toBe('built');
    // Home offers a build no round was opened on on its own page.
    expect(offeredInRound(BUILT)).toBeNull();
    expect(offeredInRound(PASTED)).toBe('pasted');
  });

  it('is private when its edited list is, and the other way round, each by its own name', () => {
    const edited = read(played, swapped, { id: SECOND, how: EDITED });
    const secret = act(edited, { type: 'named', slot: 'pasted', name: 'Quiet', isPrivate: true });
    expect(saveChoiceOf(secret, 'built')).toEqual({ name: null, isPrivate: true });
    expect(saveChoiceOf(secret, 'pasted')).toEqual({ name: 'Quiet', isPrivate: true });
    const another = act(make(PASTED, build, SECOND), { type: 'named', slot: 'pasted', name: 'Quiet', isPrivate: true });
    expect(saveChoiceOf(another, 'built').isPrivate).toBe(false);
  });
});

describe('the same list read again', () => {
  const state = journeyReducer(startJourney(pastedOf(PASTED).deck!), { type: 'declineAdd', cardId: 9 as CardId });
  const playing = act(PASTED, { type: 'round', slot: 'pasted', state, bracket: 3 });

  it('keeps the deck, its version and its round', () => {
    const again = pastedOf(read(playing, list(ALPHA, [7, 6, 5]), { how: AGAIN }));
    expect(again).toMatchObject({ deckId: FIRST, version: pastedOf(playing).version, round: { state: { declinedAdds: [9] } } });
  });

  it('drops the round when the cards read otherwise, but not when a line matched nothing', () => {
    expect(pastedOf(read(playing, list(ALPHA, [5, 6]), { how: AGAIN })).round).toBeNull();
    expect(pastedOf(read(playing, UNMATCHED, { how: AGAIN })).round).not.toBeNull();
  });

  it('changes nothing without a draft', () => {
    expect(read(NO_DRAFTS, list(ALPHA, [5]), { how: AGAIN }).pasted).toBeNull();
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
    const away = act(BUILT, { type: 'kept', deckId: FIRST, deck: builtOf(BUILT).deck! });
    expect(builtOf(make(away, otherBuild, SECOND))).toMatchObject({ deckId: SECOND, keptFor: null });
  });

  it('keeps Private and the name of an unsaved deck for the same commanders', () => {
    const secret = act(BUILT, { type: 'named', slot: 'built', name: 'Quiet', isPrivate: true });
    expect(builtOf(make(secret, otherBuild, SECOND))).toMatchObject({ name: 'Quiet', isPrivate: true });
    // A build kept before drafts were still asks with the name it had then.
    const asOnce = { ...otherBuild, request: { ...otherBuild.request, savedAs: { name: 'Loud', isPublic: true } } };
    expect(builtOf(make(secret, asOnce, SECOND))).toMatchObject({ name: 'Quiet', isPrivate: true });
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
    expect(pastedOf(act(changed, { type: 'saved', saves: FIRST, versions: [version], answer })).account?.state).toBe('behind');
  });

  it('take a build and its edited list', () => {
    const { text, deck, commanders } = builtOf(BUILT);
    const copy = { ...builtOf(BUILT), build: null };
    const both = act(BUILT, { type: 'put', slot: 'pasted', draft: copy });
    expect(pastedOf(both)).toMatchObject({ text, deck, commanders, deckId: FIRST });
    const versions = [builtOf(both).version, pastedOf(both).version];
    const answer = { deckId: FIRST, code: 'Zz9yXx8w', name: 'Kept' };
    const saved = act(both, { type: 'saved', saves: FIRST, versions, answer });
    expect([builtOf(saved).account?.state, pastedOf(saved).account?.state]).toEqual(['saved', 'saved']);
  });

  it("kept with a round's changes leave the deck the round began on what it was", () => {
    const away = act(PASTED, { type: 'kept', deckId: FIRST, deck: deckOf(ALPHA, [5, 6, 8]) });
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

  it('of the deck this tab works on brings what it is called and where it is kept, and nothing else', () => {
    const lists = about(PASTED, 'pasted', 'lists');
    const account = { code: 'Ab3dEf9h', name: 'Mine', state: 'open' as const };
    const theirs = { ...pastedOf(PASTED), bracket: 5 as const, name: 'Quiet', isPrivate: true, account, changedAt: T0 + 5 };
    const met = act(PASTED, { type: 'met', slot: 'pasted', theirs }, T0 + 9);
    expect(pastedOf(met)).toMatchObject({ bracket: 3, name: 'Quiet', isPrivate: true, account: { state: 'saved' }, changedAt: T0 + 5 });
    expect(stillFor(met, lists)).toBe(true);
    const open = read(NO_DRAFTS, list(ALPHA, [5]), { how: OPENED });
    expect(act(open, { type: 'met', slot: 'pasted', theirs })).toBe(open);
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
