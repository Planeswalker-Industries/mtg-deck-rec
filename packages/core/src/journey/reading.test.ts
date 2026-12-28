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
const read = run(started, { type: 'landed', deck: deck('first') });

// Which answers still land is the drafts' to say (`stillFor`, tested in draft.test.ts).
describe('reading a decklist', () => {
  it('starts empty, reads, and holds the deck', () => {
    expect(heldDeck(NOTHING_READ)).toBeNull();
    expect(started).toEqual({ status: 'reading', held: null });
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
    const unmatched = run(started, { type: 'landed', deck: deck('typo', { analysis: null }) });
    expect(unmatched.status).toBe('read');
    expect(heldDeck(unmatched)?.analysis).toBeNull();
  });

  it('drops the deck when every line was skipped, with why', () => {
    const emptied = run(read, { type: 'emptied', message: 'No cards left.' });
    expect(emptied).toEqual({ status: 'failed', message: 'No cards left.', held: null });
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
    const restored = run(NOTHING_READ, { type: 'restored' });
    expect(restored.status).toBe('restored');
    expect(heldDeck(restored)).toBeNull();
    expect(run(restored, { type: 'started' }, { type: 'landed', deck: deck('first') })).toEqual(read);
  });

  it('is only put back until a list is read, so a try that fails or is cancelled opens nothing', () => {
    const restored = run(NOTHING_READ, { type: 'restored' });
    const trying = run(restored, { type: 'started' });
    const failed = run(trying, { type: 'failed', message: 'No.' });
    for (const state of [restored, trying, failed, run(failed, { type: 'started' })]) expect(isPutBack(state)).toBe(true);
    expect(run(trying, { type: 'cancelled' })).toEqual(restored);
    expect(isPutBack(run(failed, { type: 'started' }, { type: 'landed', deck: deck('other') }))).toBe(false);
    expect(isPutBack(run(failed, { type: 'cleared' }))).toBe(false);
    for (const state of [started, read, run(read, { type: 'failed', message: 'No.' })]) expect(isPutBack(state)).toBe(false);
  });

  it('never takes the place of a deck the player has brought or is reading', () => {
    expect(run(read, { type: 'restored' })).toBe(read);
    expect(run(started, { type: 'restored' })).toBe(started);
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
