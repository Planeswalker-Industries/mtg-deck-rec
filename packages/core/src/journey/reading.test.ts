import { describe, expect, it } from 'vitest';
import type { DeckAnalysis } from '../contract';
import {
  NOTHING_READ,
  awaitsRead,
  deckReadingReducer,
  heldDeck,
  isStale,
  refreshTakes,
  type DeckReading,
  type DeckReadingAction,
  type ReadDeck,
} from './reading';

interface Remembered {
  text: string;
}
type State = DeckReading<Remembered>;

const analysis = (name: string) => ({ colorIdentity: name }) as DeckAnalysis;
const deck = (text: string, over: Partial<ReadDeck> = {}): ReadDeck => ({
  text,
  lines: [],
  analysis: analysis(text),
  importedFrom: null,
  skipped: [],
  ...over,
});
const run = (state: State, ...actions: DeckReadingAction<Remembered>[]) => actions.reduce<State>(deckReadingReducer, state);

const started = run(NOTHING_READ, { type: 'started' });
const read = run(started, { type: 'landed', request: started.asked, deck: deck('first') });

describe('reading a decklist', () => {
  it('starts empty, reads, and holds the deck as a new round', () => {
    expect(heldDeck(NOTHING_READ)).toBeNull();
    expect(started).toMatchObject({ status: 'reading', held: null });
    expect(read).toMatchObject({ status: 'read', round: NOTHING_READ.round + 1 });
    expect(heldDeck(read)?.text).toBe('first');
  });

  it('keeps the deck on screen through a new read and after one that failed', () => {
    const again = run(read, { type: 'started' });
    expect(again.status).toBe('reading');
    expect(heldDeck(again)?.text).toBe('first');
    const failed = run(again, { type: 'failed', request: again.asked, message: 'No.' });
    expect(failed).toMatchObject({ status: 'failed', message: 'No.', round: read.round });
    expect(heldDeck(failed)?.text).toBe('first');
  });

  it('holds a deck whose lines still need fixing', () => {
    const unmatched = run(started, { type: 'landed', request: started.asked, deck: deck('typo', { analysis: null }) });
    expect(unmatched.status).toBe('read');
    expect(heldDeck(unmatched)?.analysis).toBeNull();
  });

  it('drops the deck when every line was skipped, with why', () => {
    const emptied = run(read, { type: 'emptied', message: 'No cards left.' });
    expect(emptied).toMatchObject({ status: 'failed', message: 'No cards left.' });
    expect(heldDeck(emptied)).toBeNull();
  });

  it('says why a deck that was read cannot be used, and still holds it', () => {
    const blocked = run(read, { type: 'blocked', message: 'No collection.' });
    expect(blocked).toMatchObject({ status: 'failed', message: 'No collection.', round: read.round });
    expect(heldDeck(blocked)?.text).toBe('first');
  });
});

describe('a read nobody waits for any more', () => {
  const landing = (state: State, request: number) => run(state, { type: 'landed', request, deck: deck('late') });
  const failing = (state: State, request: number) => run(state, { type: 'failed', request, message: 'Late.' });

  it('changes nothing after Clear', () => {
    const cleared = run(started, { type: 'cleared' });
    expect(awaitsRead(cleared, started.asked)).toBe(false);
    expect(landing(cleared, started.asked)).toBe(cleared);
    expect(failing(cleared, started.asked)).toBe(cleared);
    expect(cleared.status).toBe('empty');
  });

  it('changes nothing after Cancel, which goes back to the deck on screen', () => {
    const again = run(read, { type: 'started' });
    const cancelled = run(again, { type: 'cancelled' });
    expect(cancelled).toMatchObject({ status: 'read', round: read.round });
    expect(landing(cancelled, again.asked)).toBe(cancelled);
    expect(heldDeck(cancelled)?.text).toBe('first');
  });

  it('goes back to the deck on screen without the error that stopped the last try', () => {
    const again = run(read, { type: 'started' });
    for (const stopped of [run(read, { type: 'blocked', message: 'No.' }), failing(again, again.asked)]) {
      expect(stopped.status).toBe('failed');
      expect(run(stopped, { type: 'cancelled' })).toMatchObject({ status: 'read', held: heldDeck(read), round: read.round });
    }
  });

  it('leaves an empty box when the first read is cancelled', () => {
    const cancelled = run(started, { type: 'cancelled' });
    expect(cancelled.status).toBe('empty');
    expect(landing(cancelled, started.asked)).toBe(cancelled);
  });

  it('changes nothing once a newer read started, whichever answers first', () => {
    const newer = run(started, { type: 'started' });
    expect(landing(newer, started.asked)).toBe(newer);
    const landed = run(newer, { type: 'landed', request: newer.asked, deck: deck('newer') });
    expect(landing(landed, started.asked)).toBe(landed);
    expect(failing(landed, started.asked)).toBe(landed);
    expect(heldDeck(landed)?.text).toBe('newer');
  });

  it('is not taken for a read started after Clear', () => {
    const afterClear = run(started, { type: 'cleared' }, { type: 'started' });
    expect(awaitsRead(afterClear, started.asked)).toBe(false);
    expect(awaitsRead(afterClear, afterClear.asked)).toBe(true);
  });

  it('counts Clear, Cancel and a new read against what waits after a landed read, but not the landing itself', () => {
    expect(read.asked).toBe(started.asked);
    for (const type of ['cleared', 'cancelled', 'started'] as const) expect(run(read, { type }).asked).not.toBe(read.asked);
  });
});

describe('the deck from the last visit', () => {
  const remembered = { text: 'last' };

  it('sits in the box unread, and reading it lets go of it', () => {
    const restored = run(NOTHING_READ, { type: 'restored', remembered });
    expect(restored).toMatchObject({ status: 'restored', remembered });
    expect(heldDeck(restored)).toBeNull();
    expect(run(restored, { type: 'started' })).toMatchObject({ status: 'reading', held: null });
  });

  it('never takes the place of a deck the player has brought or is reading', () => {
    expect(run(read, { type: 'restored', remembered })).toBe(read);
    expect(run(started, { type: 'restored', remembered })).toBe(started);
  });
});

describe('isStale', () => {
  it('compares the box with the deck on screen, and says nothing without one', () => {
    expect(isStale(read, 'first')).toBe(false);
    expect(isStale(read, 'edited')).toBe(true);
    expect(isStale(NOTHING_READ, 'anything')).toBe(false);
  });
});

describe('analyzing the deck again', () => {
  it('replaces the analysis alone, in the same round', () => {
    const refreshed = run(read, { type: 'refreshed', round: read.round, analysis: analysis('newer') });
    expect(refreshed).toMatchObject({ status: 'read', round: read.round, asked: read.asked });
    expect(heldDeck(refreshed)).toEqual({ ...heldDeck(read), analysis: analysis('newer') });
  });

  it('reaches the deck held while another list is read', () => {
    const again = run(read, { type: 'started' });
    const refreshed = run(again, { type: 'refreshed', round: read.round, analysis: analysis('newer') });
    expect(refreshed.status).toBe('reading');
    expect(heldDeck(refreshed)?.analysis).toEqual(analysis('newer'));
  });

  it('leaves another deck alone', () => {
    const other = run(read, { type: 'started' });
    const landed = run(other, { type: 'landed', request: other.asked, deck: deck('other') });
    expect(run(landed, { type: 'refreshed', round: read.round, analysis: analysis('old') })).toBe(landed);
    const cleared = run(read, { type: 'cleared' });
    expect(run(cleared, { type: 'refreshed', round: read.round, analysis: analysis('old') })).toBe(cleared);
  });

  it('takes the analysis but not the lists when only a setting changed meanwhile', () => {
    expect(refreshTakes({ round: 1, lists: 4 }, { round: 1, lists: 4 })).toBe('everything');
    expect(refreshTakes({ round: 1, lists: 4 }, { round: 1, lists: 5 })).toBe('analysis');
    expect(refreshTakes({ round: 1, lists: 4 }, { round: 2, lists: 5 })).toBe('nothing');
  });
});
