import type { AffiliatePreference, AffiliateStore } from '../contract';

// Which store a visitor's Buy opens on, once the account's answer arrives (v55). Signed in, the account keeps the
// pick and follows them between browsers; signed out, the browser keeps it. A pick made signed out is carried to the
// account the first time they are seen signed in without one. Pure, so the web app's store only reads and writes.

/** What the browser knew when the account's answer arrived. */
export interface LocalStorePreference {
  /** The browser's pick, or the one made on this page. */
  store: AffiliateStore | null;
  /** True when the visitor picked on this page before the answer arrived: their pick then wins. */
  pickedEarly: boolean;
}

/** What to do with the account's answer. */
export interface StorePreferenceMerge {
  /** The store Buy opens on from now: null until the visitor or the account has one. */
  store: AffiliateStore | null;
  /** The store to keep on the account, or null to send nothing. */
  save: AffiliateStore | null;
  /** True when the visitor is signed in, so every later pick is kept on the account. */
  signedIn: boolean;
  /** True when the account couldn't be read: every later pick is sent, and a signed-out one is refused harmlessly. */
  accountUnknown: boolean;
}

/**
 * Merges the browser's pick with the account's. `account` is null when it couldn't be read. A pick made on this page
 * wins and is saved; a signed-in account with no pick takes the browser's; otherwise the account's pick wins.
 */
export function mergeStorePreference(local: LocalStorePreference, account: AffiliatePreference | null): StorePreferenceMerge {
  if (account === null) {
    return { store: local.store, save: local.pickedEarly ? local.store : null, signedIn: false, accountUnknown: true };
  }
  if (!account.signedIn) return { store: local.store, save: null, signedIn: false, accountUnknown: false };
  if (local.pickedEarly || account.store === null) {
    return { store: local.store, save: local.store, signedIn: true, accountUnknown: false };
  }
  return { store: account.store, save: null, signedIn: true, accountUnknown: false };
}
