import { describe, expect, it } from 'vitest';
import { mergeStorePreference } from './store-preference';

const none = { store: null, pickedEarly: false } as const;
const browserKept = { store: 'manapool', pickedEarly: false } as const;
const pickedNow = { store: 'cardkingdom', pickedEarly: true } as const;

describe('mergeStorePreference', () => {
  it('signed out, keeps the browser pick and sends nothing', () => {
    expect(mergeStorePreference(browserKept, { signedIn: false, store: null })).toEqual({
      store: 'manapool',
      save: null,
      signedIn: false,
      accountUnknown: false,
    });
  });

  it('signed out, a pick made on the page stays in the browser alone', () => {
    expect(mergeStorePreference(pickedNow, { signedIn: false, store: null })).toMatchObject({ store: 'cardkingdom', save: null });
  });

  it("carries the browser's pick to an account that has none", () => {
    expect(mergeStorePreference(browserKept, { signedIn: true, store: null })).toEqual({
      store: 'manapool',
      save: 'manapool',
      signedIn: true,
      accountUnknown: false,
    });
  });

  it("takes the account's pick over the browser's", () => {
    expect(mergeStorePreference(browserKept, { signedIn: true, store: 'tcgplayer' })).toEqual({
      store: 'tcgplayer',
      save: null,
      signedIn: true,
      accountUnknown: false,
    });
  });

  it("a pick made before the account's answer wins and is saved", () => {
    expect(mergeStorePreference(pickedNow, { signedIn: true, store: 'manapool' })).toMatchObject({
      store: 'cardkingdom',
      save: 'cardkingdom',
    });
  });

  it('signed in with no pick anywhere, opens on none and sends nothing', () => {
    expect(mergeStorePreference(none, { signedIn: true, store: null })).toMatchObject({ store: null, save: null, signedIn: true });
  });

  it("an account that couldn't be read keeps the browser's pick, sending only one made on the page", () => {
    expect(mergeStorePreference(browserKept, null)).toEqual({ store: 'manapool', save: null, signedIn: false, accountUnknown: true });
    expect(mergeStorePreference(pickedNow, null)).toMatchObject({ store: 'cardkingdom', save: 'cardkingdom', accountUnknown: true });
  });
});
