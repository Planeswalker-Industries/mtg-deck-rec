import { describe, expect, it } from 'vitest';
import type { CardId, DeckId, DeckInput, PrintingId } from '../contract';
import { saveDeckInputSchema } from '../contract/schemas';
import { pendingSaveInput, readPendingSave, writePendingSave, type PendingSave } from './pending-save';

const NOW = 1_800_000_000_000;
const HOUR_MS = 60 * 60 * 1000;
const COMMANDER = 7 as CardId;
const SOL = 5 as CardId;
const SOL_C21 = '0afa0e33-4804-4b00-b625-c2d6b61090fc' as PrintingId;
const DECK_ID = '7d0f6c0e-6f3b-4b0e-9a55-1f2f6b1c9d10' as DeckId;
const MADE_ID = '2b1c7a34-90de-4c6f-8a1b-5e7d3f9c0a21' as DeckId;
const deck: DeckInput = { commanders: [COMMANDER], cards: [{ cardId: SOL, quantity: 1, section: 'main' }] };
/** What the import page keeps for a private deck. */
const imported: PendingSave = {
  deckId: DECK_ID,
  name: 'T160 Chulane',
  deck,
  isPublic: false,
  bracket: null,
  printings: [{ cardId: SOL, printingId: SOL_C21 }],
};

/** A save as it comes back from sign-in: kept, read and turned into the request. */
const afterSignIn = (save: PendingSave) => {
  const back = readPendingSave(writePendingSave(save, NOW), NOW + HOUR_MS);
  return back && pendingSaveInput(back);
};
/** The stored text with fields replaced, as an older version or a broken write left it. */
const stored = (fields: Record<string, unknown>) => JSON.stringify({ ...imported, savedAt: NOW, ...fields });

describe('a save waiting on sign-in', () => {
  it('stays private through sign-in', () => {
    expect(afterSignIn(imported)?.isPublic).toBe(false);
  });

  it('stays public through sign-in', () => {
    expect(afterSignIn({ ...imported, isPublic: true })?.isPublic).toBe(true);
  });

  it('sends the same request as a save made at once', () => {
    const full: PendingSave = {
      ...imported,
      bracket: 3,
      original: { commanders: [COMMANDER], cards: [] },
      statChoices: { curve: 'ignore' },
      budget: { spendUsd: 20 },
      competitive: true,
      placement: { appPlaced: [SOL], playerChosen: [] },
    };
    expect(afterSignIn(full)).toEqual(pendingSaveInput(full));
    expect(saveDeckInputSchema.safeParse(pendingSaveInput(full)).success).toBe(true);
  });

  it('remembers a pick from Discover without sending it with the save', () => {
    const kept = readPendingSave(writePendingSave({ ...imported, fromDiscovery: true }, NOW), NOW);
    expect(kept?.fromDiscovery).toBe(true);
    expect(pendingSaveInput(kept!)).not.toHaveProperty('fromDiscovery');
  });

  it('is public when it was kept before the choice existed', () => {
    expect(readPendingSave(stored({ isPublic: undefined }), NOW)?.isPublic).toBe(true);
  });

  it.each([null, 'false', 'true', 0, 1])('is private when the choice reads as %j', (isPublic) => {
    expect(readPendingSave(stored({ isPublic }), NOW)?.isPublic).toBe(false);
  });

  it('keeps its id, so two tabs finishing one sign-in make one deck', () => {
    expect(afterSignIn(imported)).toMatchObject({ deckId: DECK_ID, isNew: true });
  });

  it.each([undefined, null, 7, 'not-an-id'])('gets an id when it was kept with %j for one', (deckId) => {
    const back = readPendingSave(stored({ deckId }), NOW, () => MADE_ID);
    expect(back?.deckId).toBe(MADE_ID);
    expect(saveDeckInputSchema.safeParse(pendingSaveInput(back!)).success).toBe(true);
  });

  it('is dropped when missing, broken or a day old', () => {
    expect(readPendingSave(null, NOW)).toBeNull();
    expect(readPendingSave('{', NOW)).toBeNull();
    expect(readPendingSave(stored({ deck: {} }), NOW)).toBeNull();
    expect(readPendingSave(stored({}), NOW + 25 * HOUR_MS)).toBeNull();
  });
});

describe('pendingSaveInput', () => {
  it("marks none of an imported deck's cards as the app's, and keeps its printings", () => {
    expect(pendingSaveInput(imported)).toEqual({
      deckId: DECK_ID,
      isNew: true,
      name: 'T160 Chulane',
      deck,
      isPublic: false,
      printings: [{ cardId: SOL, printingId: SOL_C21 }],
    });
  });
});
