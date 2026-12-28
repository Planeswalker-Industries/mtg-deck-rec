import { describe, expect, it } from 'vitest';
import type { DeckAnalysis } from '../contract';
import {
  NOTHING_READ,
  deckReadingReducer,
  heldDeck,
  isPutBack,
  isStale,
  type DeckReading,
  type DeckReadingAction,
  type ReadDeck,
} from './reading';

const analysis = (name: string) => ({ colorIdentity: name }) as DeckAnalysis;
const deck = (text: string, over: Partial<ReadDeck> = {}): ReadDeck => ({
  version: 1,
  text,
  lines: [],
  analysis: analysis(text),
  importedFrom: null,
  skipped: [],
  ...over,
});
const run = (state: DeckReading, ...actions: DeckReadingAction[]) => actions.reduce(deckReadingReducer, state);

const started = run(NOTHING_READ, { type: 'started' });
const read = run(started, { type: 'landed', slot: 'pasted', deck: deck('first') });

// Which answers still land is the drafts' to say (`stillFor`, tested in draft.test.ts).
describe('reading a decklist', () => {
  it('starts empty, reads, and holds the deck', () => {
    expect(heldDeck(NOTHING_READ)).toBeNull();
    expect(started).toEqual({ status: 'reading', slot: 'pasted', held: null });
    expect(heldDeck(read)?.text).toBe('first');
  });

  it('keeps the deck on screen through a new read and after one that failed', () => {
    const again = run(read, { type: 'started' });
    expect(again.status).toBe('reading');
    expect(heldDeck(again)?.text).toBe('first');
    const failed = run(again, { type: 'failed', message: 'No.' });
    expect(failed).toMatchObject({ status: 'failed', message: 'No.' });
    expect(heldDeck(failed)?.text).toBe('first');
  });

  it('holds a deck whose lines still need fixing', () => {
    const unmatched = run(started, { type: 'landed', slot: 'pasted', deck: deck('typo', { analysis: null }) });
    expect(unmatched.status).toBe('read');
    expect(heldDeck(unmatched)?.analysis).toBeNull();
  });

  it('drops the deck when every line was skipped, with why', () => {
    const emptied = run(read, { type: 'emptied', message: 'No cards left.' });
    expect(emptied).toEqual({ status: 'failed', slot: 'pasted', message: 'No cards left.', held: null });
  });
});

describe('Cancel and Clear', () => {
  it('go back to the deck on screen, without the error that stopped the last try', () => {
    const again = run(read, { type: 'started' });
    for (const stopped of [again, run(read, { type: 'failed', message: 'No.' }), run(again, { type: 'failed', message: 'No.' })]) {
      expect(run(stopped, { type: 'cancelled' })).toEqual(read);
    }
  });

  it('leave an empty box when there was no deck', () => {
    expect(run(started, { type: 'cancelled' })).toEqual(NOTHING_READ);
    expect(run(read, { type: 'cleared' })).toEqual(NOTHING_READ);
  });
});

describe('the deck from the last visit', () => {
  it('sits in the box unread, and reading it lets go of it', () => {
    const restored = run(NOTHING_READ, { type: 'restored', slot: 'pasted' });
    expect(restored.status).toBe('restored');
    expect(heldDeck(restored)).toBeNull();
    expect(run(restored, { type: 'started' }, { type: 'landed', slot: 'pasted', deck: deck('first') })).toEqual(read);
  });

  it('is only put back until a list is read, so a try that fails or is cancelled opens nothing', () => {
    const restored = run(NOTHING_READ, { type: 'restored', slot: 'pasted' });
    const trying = run(restored, { type: 'started' });
    const failed = run(trying, { type: 'failed', message: 'No.' });
    for (const state of [restored, trying, failed, run(failed, { type: 'started' })]) expect(isPutBack(state)).toBe(true);
    expect(run(trying, { type: 'cancelled' })).toEqual(restored);
    expect(isPutBack(run(failed, { type: 'started' }, { type: 'landed', slot: 'pasted', deck: deck('other') }))).toBe(false);
    expect(isPutBack(run(failed, { type: 'cleared' }))).toBe(false);
    for (const state of [started, read, run(read, { type: 'failed', message: 'No.' })]) expect(isPutBack(state)).toBe(false);
  });

  it('never takes the place of a deck the player has brought or is reading', () => {
    expect(run(read, { type: 'restored', slot: 'pasted' })).toBe(read);
    expect(run(started, { type: 'restored', slot: 'pasted' })).toBe(started);
  });
});

it('isStale compares the box with the deck on screen, and says nothing without one', () => {
  expect(isStale(read, 'first')).toBe(false);
  expect(isStale(read, 'edited')).toBe(true);
  expect(isStale(NOTHING_READ, 'anything')).toBe(false);
});

describe('analyzing the deck again', () => {
  it('replaces the analysis alone, while another list is read too', () => {
    for (const state of [read, run(read, { type: 'started' })]) {
      const refreshed = run(state, { type: 'refreshed', analysis: analysis('newer') });
      expect(refreshed.status).toBe(state.status);
      expect(heldDeck(refreshed)).toEqual({ ...heldDeck(read), analysis: analysis('newer') });
    }
  });

  it('has nothing to do without a deck', () => {
    expect(run(NOTHING_READ, { type: 'refreshed', analysis: analysis('old') })).toBe(NOTHING_READ);
  });
});

describe('the draft the tool works on', () => {
  const built = run(NOTHING_READ, { type: 'started' }, { type: 'landed', slot: 'built', deck: deck('build') });

  it('is that of the deck on screen, until another list has landed', () => {
    const editing = run(built, { type: 'started' });
    expect(editing.slot).toBe('built');
    expect(run(editing, { type: 'cancelled' }).slot).toBe('built');
    expect(run(editing, { type: 'failed', message: 'No.' }).slot).toBe('built');
    expect(run(editing, { type: 'landed', slot: 'pasted', deck: deck('edited') }).slot).toBe('pasted');
  });

  it("is the last visit's, once put back in an empty box", () => {
    const back = run(NOTHING_READ, { type: 'restored', slot: 'built' });
    expect(back.slot).toBe('built');
    expect(run(back, { type: 'started' }, { type: 'cancelled' })).toEqual(back);
    expect(run(read, { type: 'restored', slot: 'built' }).slot).toBe('pasted');
  });

  it('is the pasted one for an account deck, and with nothing read', () => {
    expect(run(built, { type: 'opened' })).toEqual({ ...built, slot: 'pasted' });
    expect(run(built, { type: 'cleared' })).toEqual(NOTHING_READ);
  });
});
