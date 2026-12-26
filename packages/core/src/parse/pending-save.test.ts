import { describe, expect, it } from 'vitest';
import type { CardId, DeckInput, PrintingId } from '../contract';
import { saveDeckInputSchema } from '../contract/schemas';
import { pendingSaveInput, readPendingSave, writePendingSave, type PendingSave } from './pending-save';

const NOW = 1_800_000_000_000;
const HOUR_MS = 60 * 60 * 1000;
const COMMANDER = 7 as CardId;
const SOL = 5 as CardId;
const SOL_C21 = '0afa0e33-4804-4b00-b625-c2d6b61090fc' as PrintingId;
const deck: DeckInput = { commanders: [COMMANDER], cards: [{ cardId: SOL, quantity: 1, section: 'main' }] };
/** What the import page keeps for a private deck. */
const imported: PendingSave = {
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
      name: 'T160 Chulane',
      deck,
      isPublic: false,
      printings: [{ cardId: SOL, printingId: SOL_C21 }],
    });
  });
});
