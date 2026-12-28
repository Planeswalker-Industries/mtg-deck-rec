import { describe, expect, it } from 'vitest';
import type { DeckId } from '../contract';
import {
  IDLE_SAVE_MENU,
  NOTHING_WRITTEN,
  deckWritesReducer,
  hasUnsavedChanges,
  saveMenuReducer,
  shownOpenDeck,
  type DeckWrites,
  type DeckWritesAction,
  type OpenDeck,
} from './saves';

const id = (n: number) => `deck-${n}` as DeckId;

describe('writing to the open deck', () => {
  const read: DeckWrites = { status: 'saved', saved: 'v1' };
  const run = (state: DeckWrites, ...actions: DeckWritesAction[]) => actions.reduce(deckWritesReducer, state);
  const open = (writes: DeckWrites): OpenDeck => ({ deckId: id(1), code: 'abc', name: 'Bears', ...writes });

  it('goes from saving to saved with the cards that were written', () => {
    const saving = run(read, { type: 'writing', write: 1 });
    expect(saving).toMatchObject({ status: 'saving', saved: 'v1' });
    expect(run(saving, { type: 'written', write: 1, saved: 'v2' })).toMatchObject({ status: 'saved', saved: 'v2' });
  });

  it('says why a write failed, and drops the reason with the next one', () => {
    const failed = run(read, { type: 'writing', write: 1 }, { type: 'refused', write: 1, message: 'Offline.' });
    expect(failed).toMatchObject({ status: 'error', message: 'Offline.', saved: 'v1' });
    expect(run(failed, { type: 'writing', write: 2 })).not.toHaveProperty('message');
  });

  it('listens to the newest write only', () => {
    const second = run(read, { type: 'writing', write: 1 }, { type: 'writing', write: 2 });
    expect(run(second, { type: 'refused', write: 1, message: 'Offline.' })).toBe(second);
    const saved = run(second, { type: 'written', write: 2, saved: 'v3' });
    expect(run(saved, { type: 'written', write: 1, saved: 'v2' })).toBe(saved);
  });

  it('takes nothing from a write to the deck that was open before', () => {
    const next = run(read, { type: 'writing', write: 1, bought: true }, { type: 'opened' });
    expect(next).toEqual(NOTHING_WRITTEN);
    expect(run(next, { type: 'written', write: 1, saved: 'v2' })).toBe(next);
  });

  it('keeps a Buy through a write', () => {
    const state = run(
      read,
      { type: 'writing', write: 1, bought: true },
      { type: 'writing', write: 2 },
      { type: 'written', write: 2, saved: 'v2' },
    );
    expect(state).toMatchObject({ status: 'saved', bought: true });
  });

  it('learns its cards when it is read, and only then', () => {
    expect(run(NOTHING_WRITTEN, { type: 'read', saved: 'v1' })).toMatchObject({ saved: 'v1' });
    expect(run(read, { type: 'read', saved: 'v9' })).toBe(read);
  });

  it('is shown as dirty once the round moves on from a saved deck', () => {
    const saved = open(read);
    expect(shownOpenDeck(saved, 'v1')).toBe(saved);
    expect(shownOpenDeck(saved, 'v2')?.status).toBe('dirty');
    expect(shownOpenDeck(saved, null)).toBe(saved);
    const saving = open(run(read, { type: 'writing', write: 1 }));
    expect(shownOpenDeck(saving, 'v2')?.status).toBe('saving');
    expect(hasUnsavedChanges(saving, 'v2')).toBe(true);
    expect(hasUnsavedChanges(null, 'v2')).toBe(false);
  });
});

describe('the Save menu', () => {
  const copying = saveMenuReducer(IDLE_SAVE_MENU, { type: 'pressed', action: 'copy' });

  it('runs one action at a time', () => {
    expect(copying).toMatchObject({ status: 'saving', action: 'copy' });
    expect(saveMenuReducer(copying, { type: 'pressed', action: 'copy' })).toBe(copying);
    expect(saveMenuReducer(copying, { type: 'pressed', action: 'changes' })).toBe(copying);
  });

  it('remembers the cards of a copy past its message', () => {
    const copied = saveMenuReducer(copying, { type: 'copied', deck: 'a', name: 'Bears (copy)', code: 'xyz' });
    expect(copied).toEqual({ status: 'copied', name: 'Bears (copy)', code: 'xyz', copied: 'a' });
    expect(saveMenuReducer(copied, { type: 'newRound' })).toEqual({ status: 'idle', copied: 'a' });
  });

  it('says which action failed until the next press or round', () => {
    const changes = saveMenuReducer(IDLE_SAVE_MENU, { type: 'pressed', action: 'changes' });
    const failed = saveMenuReducer(changes, { type: 'failed', message: 'Offline.' });
    expect(failed).toMatchObject({ status: 'failed', action: 'changes', message: 'Offline.' });
    expect(saveMenuReducer(failed, { type: 'pressed', action: 'copy' })).toMatchObject({ status: 'saving', action: 'copy' });
    expect(saveMenuReducer(failed, { type: 'newRound' }).status).toBe('idle');
  });

  it('keeps running through the new round Save changes starts, until it is finished', () => {
    const changes = saveMenuReducer(IDLE_SAVE_MENU, { type: 'pressed', action: 'changes' });
    expect(saveMenuReducer(changes, { type: 'newRound' })).toBe(changes);
    expect(saveMenuReducer(changes, { type: 'finished' }).status).toBe('idle');
  });
});
