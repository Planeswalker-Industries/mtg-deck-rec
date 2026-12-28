import { describe, expect, it } from 'vitest';
import type { DeckId } from '../contract';
import { draftsReducer, newestUnsaved, NO_DRAFTS, type DeckDraft } from './draft';
import { MAX_DRAFT_CHARS, readDrafts, readOldDrafts, storableDrafts, withOldRound, type OldStored } from './draft-stored';
import { builtDeckOf } from './ready-build';
import { storedBuildSchema } from './stored-build';
/*
 * What browsers held before there were drafts, as the code of that time wrote it from the mock cards: the pasted deck
 * (`decks`), the build (`builds`) and the round (`rounds`), each under its own key. `decks.taken` and `rounds.built` are what
 * Tune deck wrote beside `builds.plain`.
 */
import stored from './stored-by-browsers.fixture.json';

const { decks, builds, rounds } = stored;
const DAY_MS = 24 * 60 * 60 * 1000;
const AT = { now: Date.parse('2026-12-27T12:00:00Z'), maxAgeMs: 30 * DAY_MS };
const IDS = ['8c5f8a52-8a6b-4c1e-9d6a-0f4be5d0a001', '8c5f8a52-8a6b-4c1e-9d6a-0f4be5d0a002'] as DeckId[];

function old(values: { deck?: unknown; build?: unknown; round?: unknown }, at = AT) {
  const json = (value: unknown) => (value === undefined ? null : typeof value === 'string' ? value : JSON.stringify(value));
  const kept: OldStored = { deck: json(values.deck), build: json(values.build), round: json(values.round) };
  let made = 0;
  return readOldDrafts(kept, at, () => IDS[made++]!);
}

describe('a pasted deck kept before drafts', () => {
  it('comes with its list, settings, name and date', () => {
    const { pasted, built } = old({ deck: decks.pasted });
    expect(built).toBeNull();
    expect(pasted).toMatchObject({
      text: decks.pasted.text,
      deck: decks.pasted.deck,
      bracket: 3,
      competitive: false,
      budget: { cardCapUsd: 10, spendUsd: 100 },
      statChoices: { ramp: 'ignore' },
      name: null,
      isPrivate: false,
      account: null,
      round: null,
      changedAt: decks.pasted.savedAt,
    });
    expect(pasted?.commanders.map((c) => c.name)).toEqual(['Chulane, Teller of Tales']);
  });

  it('keeps the site it came from, and Private with its name', () => {
    expect(old({ deck: decks.imported }).pasted?.importedFrom).toEqual({ source: 'archidekt', url: 'https://archidekt.com/decks/1' });
    expect(old({ deck: decks.private }).pasted).toMatchObject({ name: 'Chulane at home', isPrivate: true });
    expect(old({ deck: { ...decks.pasted, isPublic: 'yes' } }).pasted?.isPrivate).toBe(true);
  });

  it('keeps a list with a line that matched nothing', () => {
    expect(old({ deck: decks.unmatched }).pasted).toMatchObject({ text: decks.unmatched.text, deck: null, commanders: [] });
  });

  it('stays the account deck it was, which no other deck is saved into', () => {
    const drafts = old({ deck: decks.saved, round: rounds.saved });
    expect(drafts.pasted?.account).toEqual({ code: 'Ab3dEf9h', name: null, state: 'saved' });
    expect(drafts.pasted?.round?.accountCode).toBe('Ab3dEf9h');
    expect(drafts.pasted?.keptFor).not.toBeNull();
    expect(newestUnsaved(drafts)).toBeNull();
  });

  it('has the round made on it', () => {
    const { pasted } = old({ deck: decks.pasted, round: rounds.pasted });
    expect(pasted?.round?.state).toMatchObject({ phase: 'fix', adds: rounds.pasted.state.adds });
  });

  it('holds on to a round when its cards were not kept with it, until the list is read', () => {
    const { deck: _deck, commanders: _commanders, ...bare } = decks.pasted;
    expect(old({ deck: bare, round: rounds.pasted }).pasted?.round).not.toBeNull();
  });
});

describe('a built deck kept before drafts', () => {
  it('comes with what it was asked for', () => {
    const { built, pasted } = old({ build: builds.plain });
    expect(pasted).toBeNull();
    expect(built).toMatchObject({
      bracket: 3,
      budget: { spendUsd: 200 },
      statChoices: { ramp: 'ignore' },
      changedAt: builds.plain.savedAt,
    });
    expect(built?.deck).toEqual(builtDeckOf(built!.build!.result));
    expect(built?.text).toBe(decks.taken.text);
  });

  it('keeps the Save sheet choice, the budget approved for Fix Now, and the list it was fitted to', () => {
    expect(old({ build: builds.private }).built).toMatchObject({ name: 'Quiet build', isPrivate: true });
    expect(old({ build: builds.improved }).built?.budget).toEqual({ spendUsd: 300 });
    expect(old({ build: builds.fitted }).built?.build?.request.list?.cards.size).toBe(2);
  });

  it('has the round made on it, beside the copy Tune deck wrote or without it', () => {
    for (const deck of [undefined, decks.taken]) {
      const { built, pasted } = old({ build: builds.plain, round: rounds.built, deck });
      expect(built?.round?.state).toMatchObject({ phase: 'replace', bought: rounds.built.state.bought });
      expect(pasted).toBeNull();
    }
  });

  it('takes the settings, the name and Private changed in its round', () => {
    const deck = { ...decks.taken, bracketOverride: 4, deckName: 'Tuned', isPublic: false };
    const { built } = old({ build: builds.plain, round: rounds.built, deck });
    expect(built).toMatchObject({ bracket: 4, name: 'Tuned', isPrivate: true, changedAt: decks.taken.savedAt });
    // Made at another bracket than the deck now has, the round goes on from Review.
    expect(built?.round?.state.phase).toBe('fix');
  });

  it('stays private when only its older copy says so', () => {
    const build = { ...builds.plain, savedAt: decks.taken.savedAt + 1 };
    expect(old({ build, deck: { ...decks.taken, isPublic: false } }).built?.isPrivate).toBe(true);
  });

  it('is in the account when Buy saved it before its round', () => {
    expect(newestUnsaved(old({ build: builds.plain, deck: { ...decks.taken, accountCode: 'Ab3dEf9h' } }))).toBeNull();
  });
});

describe('both kept before drafts', () => {
  it('stay two decks, the newer one offered, each with its own round', () => {
    const drafts = old({ build: builds.plain, deck: decks.pasted, round: rounds.pasted });
    expect(drafts.built?.round).toBeNull();
    expect(drafts.pasted?.round).not.toBeNull();
    expect(newestUnsaved(drafts)?.slot).toBe('built');
    expect(new Set([drafts.built?.deckId, drafts.pasted?.deckId]).size).toBe(2);
    expect(new Set([drafts.built?.version, drafts.pasted?.version]).size).toBe(2);
    expect(drafts.clock).toBe(2);
    const other = old({ build: builds.plain, deck: decks.pasted, round: rounds.built });
    expect(other.built?.round).not.toBeNull();
    expect(other.pasted?.round).toBeNull();
  });

  it('stay two when the pasted one has a companion or came from a site', () => {
    const companion = { ...decks.taken.deck, cards: [...decks.taken.deck.cards, { cardId: 60, quantity: 1, section: 'companion' }] };
    for (const deck of [
      { ...decks.taken, deck: companion },
      { ...decks.taken, importedFrom: decks.imported.importedFrom },
    ]) {
      const drafts = old({ build: builds.plain, deck });
      expect(drafts.pasted).not.toBeNull();
      expect(drafts.built).not.toBeNull();
    }
  });

  it('lose only the part that is past its days, malformed or not ours', () => {
    const whole = { build: builds.plain, deck: decks.pasted, round: rounds.pasted };
    const longAgo = AT.now - AT.maxAgeMs - 1;
    const bad = (value: object) => ['{"half', '7', '[]', { some: 'site' }, { ...value, savedAt: longAgo }, { ...value, savedAt: 'today' }];
    for (const build of bad(builds.plain)) {
      const drafts = old({ ...whole, build });
      expect(drafts.built).toBeNull();
      expect(drafts.pasted?.round).not.toBeNull();
    }
    for (const deck of bad(decks.pasted)) {
      const drafts = old({ ...whole, deck });
      expect(drafts.pasted).toBeNull();
      expect(drafts.built).not.toBeNull();
    }
    for (const round of bad(rounds.pasted)) {
      const drafts = old({ ...whole, round });
      expect(drafts.pasted).toMatchObject({ round: null, text: decks.pasted.text });
      expect(drafts.built).not.toBeNull();
    }
  });

  it('are nothing when nothing was kept', () => {
    expect(old({})).toEqual(NO_DRAFTS);
  });
});

describe('stored drafts', () => {
  const drafts = old({ build: builds.fitted, deck: decks.private, round: rounds.pasted });

  it('read back as they were', () => {
    expect(readDrafts(storableDrafts(drafts), AT)).toEqual(drafts);
    expect(storableDrafts(NO_DRAFTS)).toBeNull();
    expect(readDrafts(null, AT)).toEqual(NO_DRAFTS);
  });

  it('leave the collection out of a build', () => {
    const build = storedBuildSchema.parse(builds.plain);
    const owned = { ...build, context: { ...build.context, ownership: { kind: 'account' as const } } };
    const asking = draftsReducer(NO_DRAFTS, { type: 'asked', slot: 'built', deckId: IDS[0]! }, AT.now);
    const asked = { of: 'ask', slot: 'built', version: asking.clock } as const;
    const kept = draftsReducer(asking, { type: 'built', asked, build: owned }, AT.now);
    expect(readDrafts(storableDrafts(kept), AT).built?.build?.context.ownership).toBeNull();
  });

  const reread = (change: Partial<Record<keyof DeckDraft, unknown>>) => {
    const value = JSON.parse(storableDrafts(drafts)!) as { pasted: object };
    return readDrafts(JSON.stringify({ ...value, pasted: { ...value.pasted, ...change } }), AT);
  };

  it('lose only the part that is malformed', () => {
    expect(reread({ round: { state: {} } }).pasted).toMatchObject({ round: null, name: 'Chulane at home' });
    expect(reread({ commanders: [{ name: 'half a card' }] }).pasted).toMatchObject({ commanders: [], text: decks.private.text });
    expect(reread({ budget: 'all of it' }).pasted).toMatchObject({ budget: null });
    expect(reread({ isPrivate: undefined }).pasted?.isPrivate).toBe(true);
    const gone = reread({ text: 7 });
    expect(gone.pasted).toBeNull();
    expect(gone.built).not.toBeNull();
  });

  it('are good for their days from the last change, each on its own', () => {
    const { changedAt } = drafts.pasted!;
    expect(readDrafts(storableDrafts(drafts), { ...AT, now: changedAt + AT.maxAgeMs }).pasted).not.toBeNull();
    const after = readDrafts(storableDrafts(drafts), { ...AT, now: changedAt + AT.maxAgeMs + 1 });
    expect(after.pasted).toBeNull();
    expect(after.built).not.toBeNull();
  });

  it('over the limit drop the round first, then the build, and always keep the deck', () => {
    const { built } = old({ build: builds.plain, round: rounds.built });
    const only = { ...NO_DRAFTS, built };
    const sizeOf = (draft: DeckDraft) => storableDrafts({ ...NO_DRAFTS, built: draft })!.length;
    const fitted = (maxChars: number) => readDrafts(storableDrafts(only, 'nothing', maxChars), AT).built!;
    expect(fitted(MAX_DRAFT_CHARS).round).not.toBeNull();
    const withoutRound = fitted(sizeOf({ ...built!, round: null }));
    expect(withoutRound.round).toBeNull();
    expect(withoutRound.build).not.toBeNull();
    expect(fitted(1)).toMatchObject({ round: null, build: null, deck: built!.deck, text: built!.text });
    // A browser with less room than that asks for the same, one part at a time.
    const trimmed = (trim: 'round' | 'build') => readDrafts(storableDrafts(only, trim), AT).built!;
    expect(trimmed('round').round).toBeNull();
    expect(trimmed('round').build).not.toBeNull();
    expect(trimmed('build')).toMatchObject({ round: null, build: null, text: built!.text });
  });
});

describe('a round an old tab went on with after its deck was taken over', () => {
  const drafts = old({ build: builds.plain, deck: decks.pasted, round: rounds.pasted });
  const later = (round: { savedAt: number; state: object }, savedAt: number) =>
    JSON.stringify({ ...round, state: { ...round.state, adds: [] }, savedAt });

  it('is taken up by the deck it was made on', () => {
    const savedAt = AT.now - 1;
    const pasted = withOldRound(drafts, later(rounds.pasted, savedAt), AT).pasted;
    expect(pasted?.round?.state.adds).toEqual([]);
    expect(pasted).toMatchObject({ changedAt: savedAt, deckId: drafts.pasted!.deckId });
    expect(withOldRound(drafts, later(rounds.built, savedAt), AT).built?.round?.state.adds).toEqual([]);
  });

  it('is left when the draft was changed since, or it is of another deck', () => {
    expect(withOldRound(drafts, later(rounds.pasted, drafts.pasted!.changedAt), AT)).toBe(drafts);
    expect(withOldRound({ ...drafts, pasted: null }, later(rounds.pasted, AT.now), AT).built).toBe(drafts.built);
    expect(withOldRound(drafts, null, AT)).toBe(drafts);
  });
});
