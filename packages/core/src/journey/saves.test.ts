import { describe, expect, it } from 'vitest';
import type { DeckId } from '../contract';
import {
  IDLE_SAVE_MENU,
  NO_NEW_DECK,
  hasUnsavedChanges,
  newDeckBuyStatus,
  newDeckSavesReducer,
  newDeckTarget,
  openDeckReducer,
  saveMenuReducer,
  shownOpenDeck,
  type NewDeckSave,
  type NewDeckSaves,
  type NewDeckSavesAction,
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

describe('a deck saved from the page', () => {
  const buy = (deck: string, over: Partial<{ commanders: string; content: string }> = {}): NewDeckSave => ({
    by: 'buy',
    commanders: 'atraxa',
    deck,
    content: deck,
    ...over,
  });
  const sheet = (deck: string): NewDeckSave => ({ by: 'sheet', commanders: 'atraxa', deck });
  const landed = (n: number): NewDeckSavesAction => ({ type: 'landed', deck: { deckId: id(n), code: `code-${n}`, name: 'Atraxa' } });
  const ask = (save: NewDeckSave): NewDeckSavesAction => ({ type: 'asked', save });
  const run = (state: NewDeckSaves, ...actions: NewDeckSavesAction[]) => actions.reduce(newDeckSavesReducer, state);
  /** The save the next answer is for, and the deck it goes into. */
  const running = (state: NewDeckSaves) => (state.status === 'saving' ? state.running : null);
  const into = (state: NewDeckSaves) => {
    const save = running(state);
    return save && newDeckTarget(state, save);
  };

  it('is made by the first Buy, and written again by the next', () => {
    const first = run(NO_NEW_DECK, ask(buy('a')));
    expect(into(first)).toBeNull();
    const saved = run(first, landed(1));
    expect(saved).toMatchObject({ status: 'saved', made: { deckId: id(1) } });
    expect(into(run(saved, ask(buy('b'))))?.deckId).toBe(id(1));
  });

  it('folds a second Buy into the first while nothing changed (a split cart)', () => {
    const first = run(NO_NEW_DECK, ask(buy('a')));
    expect(run(first, ask(buy('a')))).toBe(first);
    expect(run(first, landed(1)).status).toBe('saved');
  });

  it('has a changed second Buy wait for the first, then go into its deck', () => {
    const both = run(NO_NEW_DECK, ask(buy('a')), ask(buy('b')));
    expect(running(both)).toMatchObject({ deck: 'a' });
    const second = run(both, landed(1));
    expect(running(second)).toMatchObject({ deck: 'b' });
    expect(into(second)?.deckId).toBe(id(1));
    expect(run(second, landed(1)).status).toBe('saved');
  });

  it('has the Save sheet wait for a Buy, even of the same cards: its name and visibility are its own', () => {
    const both = run(NO_NEW_DECK, ask(buy('a')), ask(sheet('a')));
    const second = run(both, landed(1));
    expect(running(second)).toMatchObject({ by: 'sheet' });
    expect(into(second)?.deckId).toBe(id(1));
  });

  it('has a Buy wait for the Save sheet and go into its deck when the cards are the same', () => {
    const second = run(NO_NEW_DECK, ask(sheet('a')), ask(buy('a')), landed(1));
    expect(into(second)?.deckId).toBe(id(1));
  });

  it('folds a repeat into the newest save, not an older one', () => {
    const three = run(NO_NEW_DECK, ask(buy('a')), ask(buy('b')), ask(buy('b')));
    expect(three).toMatchObject({ waiting: [{ deck: 'b' }] });
    expect(run(three, ask(buy('a')))).toMatchObject({ waiting: [{ deck: 'b' }, { deck: 'a' }] });
  });

  it('lets the waiting save make the deck when the first failed', () => {
    const second = run(NO_NEW_DECK, ask(buy('a')), ask(buy('b')), { type: 'refused', message: 'Offline.' });
    expect(running(second)).toMatchObject({ deck: 'b' });
    expect(into(second)).toBeNull();
    expect(run(second, landed(2))).toMatchObject({ status: 'saved', made: { deckId: id(2) } });
  });

  it('makes another deck for other commanders', () => {
    const saved = run(NO_NEW_DECK, ask(buy('a')), landed(1));
    expect(into(run(saved, ask(buy('a', { commanders: 'gwen' }))))).toBeNull();
  });

  it('keeps a deck from the Save sheet to its own cards', () => {
    const saved = run(NO_NEW_DECK, ask(sheet('a')), landed(1));
    expect(into(run(saved, ask(sheet('a'))))?.deckId).toBe(id(1));
    expect(into(run(saved, ask(buy('b'))))).toBeNull();
    expect(newDeckTarget(saved, { commanders: 'atraxa', deck: null })).toBeNull();
  });

  it('keeps the deck it made when a later save fails', () => {
    const failed = run(NO_NEW_DECK, ask(buy('a')), landed(1), ask(buy('b')), { type: 'refused', message: 'Offline.' });
    expect(failed).toMatchObject({ status: 'failed', message: 'Offline.', made: { deckId: id(1) } });
    expect(into(run(failed, ask(buy('b'))))?.deckId).toBe(id(1));
  });

  it('ignores an answer nobody waits for', () => {
    expect(run(NO_NEW_DECK, landed(1))).toBe(NO_NEW_DECK);
  });

  it("says beside Buy what became of Buy's own saves, for its commanders", () => {
    const saving = run(NO_NEW_DECK, ask(buy('a')));
    expect(newDeckBuyStatus(NO_NEW_DECK, 'atraxa')).toEqual({ status: 'idle' });
    expect(newDeckBuyStatus(saving, 'atraxa')).toEqual({ status: 'saving' });
    expect(newDeckBuyStatus(saving, 'gwen')).toEqual({ status: 'idle' });
    const saved = run(saving, landed(1));
    expect(newDeckBuyStatus(saved, 'atraxa')).toEqual({ status: 'saved', code: 'code-1' });
    expect(newDeckBuyStatus(run(saving, { type: 'refused', message: 'Offline.' }), 'atraxa')).toEqual({
      status: 'error',
      message: 'Offline.',
    });
    // The sheet shows its own outcome; a Buy before it is still said.
    expect(newDeckBuyStatus(run(NO_NEW_DECK, ask(sheet('a')), landed(1)), 'atraxa')).toEqual({ status: 'idle' });
    expect(newDeckBuyStatus(run(saved, ask(sheet('a')), landed(1)), 'atraxa')).toEqual({ status: 'saved', code: 'code-1' });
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
