import { describe, expect, it } from 'vitest';
import type { DeckId } from '../contract';
import {
  IDLE_SAVE_MENU,
  hasUnsavedChanges,
  openDeckReducer,
  saveMenuReducer,
  shownOpenDeck,
  type OpenDeck,
  type OpenDeckAction,
} from './saves';

const id = (n: number) => `deck-${n}` as DeckId;

describe('the open deck', () => {
  const open: OpenDeck = { deckId: id(1), code: 'abc', name: 'Bears', status: 'saved', saved: 'v1' };
  const run = (state: OpenDeck | null, ...actions: OpenDeckAction[]) => actions.reduce(openDeckReducer, state);

  it('goes from saving to saved with the cards that were written', () => {
    const saving = run(open, { type: 'writing', write: 1 });
    expect(saving).toMatchObject({ status: 'saving', saved: 'v1' });
    expect(run(saving, { type: 'written', write: 1, saved: 'v2' })).toMatchObject({ status: 'saved', saved: 'v2' });
  });

  it('says why a write failed, and drops the reason with the next one', () => {
    const failed = run(open, { type: 'writing', write: 1 }, { type: 'refused', write: 1, message: 'Offline.' });
    expect(failed).toMatchObject({ status: 'error', message: 'Offline.', saved: 'v1' });
    expect(run(failed, { type: 'writing', write: 2 })).not.toHaveProperty('message');
  });

  it('listens to the newest write only', () => {
    const second = run(open, { type: 'writing', write: 1 }, { type: 'writing', write: 2 });
    expect(run(second, { type: 'refused', write: 1, message: 'Offline.' })).toBe(second);
    const saved = run(second, { type: 'written', write: 2, saved: 'v3' });
    expect(run(saved, { type: 'written', write: 1, saved: 'v2' })).toBe(saved);
  });

  it('takes nothing from a write once closed, or opened again', () => {
    expect(run(null, { type: 'written', write: 1, saved: 'v2' })).toBeNull();
    expect(run(open, { type: 'written', write: 1, saved: 'v2' })).toBe(open);
  });

  it('keeps a rename and a Buy through a write', () => {
    const state = run(
      open,
      { type: 'writing', write: 1, bought: true },
      { type: 'renamed', name: 'Wolves' },
      { type: 'writing', write: 2 },
      { type: 'written', write: 2, saved: 'v2' },
    );
    expect(state).toMatchObject({ status: 'saved', name: 'Wolves', bought: true });
  });

  it('learns its cards when it is read, and only then', () => {
    const { saved: _, ...unread } = open;
    expect(run(unread as OpenDeck, { type: 'read', saved: 'v1' })).toMatchObject({ saved: 'v1' });
    expect(run(open, { type: 'read', saved: 'v9' })).toBe(open);
  });

  it('is shown as dirty once the round moves on from a saved deck', () => {
    expect(shownOpenDeck(open, 'v1')).toBe(open);
    expect(shownOpenDeck(open, 'v2')?.status).toBe('dirty');
    expect(shownOpenDeck(open, null)).toBe(open);
    const saving = run(open, { type: 'writing', write: 1 });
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
