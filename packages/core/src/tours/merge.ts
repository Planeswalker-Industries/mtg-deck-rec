import type { TourPreferences } from '../contract';
import { MAX_TOURS_SEEN, TOUR_ID_PATTERN } from './ids';

// Which tours a player has seen, once the account's answer arrives (v58). Signed in, the account keeps the list and it
// follows them between browsers; signed out, the browser keeps it. Seen in either is seen. Pure, so the web app's store
// only reads and writes.

/** The tours one account was last known to hold, as this browser heard it. */
export interface SyncedTours {
  account: string;
  ids: readonly string[];
}

/** What the browser knew when the account's answer arrived. */
export interface LocalTours {
  /** The ids seen in this browser, whoever was signed in. */
  seen: readonly string[];
  /** What this browser last knew an account to hold; null in one that has never talked to an account. */
  synced: SyncedTours | null;
}

/** What to do with the account's answer. */
export interface ToursMerge {
  /** The ids this browser counts as seen from now. */
  seen: string[];
  /** Whether tours show, when the account says; null leaves the browser's own setting. */
  on: boolean | null;
  /** The ids to add to the account; none sends nothing. */
  send: string[];
  /** What the browser now knows the account to hold, before `send` lands. */
  synced: SyncedTours | null;
}

/**
 * Merges the browser's seen tours with the account's. Signed out, the browser's stand. Signed in, the account's list
 * counts plus every id the browser holds that this account never had: tours finished signed out, or before accounts
 * kept them.
 *
 * An id this browser knows the same account held, and that is there no longer, was emptied by the player turning
 * tutorials on again on some device: it is dropped here too, never sent back.
 */
export function mergeTours(local: LocalTours, account: TourPreferences): ToursMerge {
  if (account.account === null) return { seen: [...local.seen], on: null, send: [], synced: local.synced };
  const held = local.synced?.account === account.account ? new Set(local.synced.ids) : new Set<string>();
  const known = new Set(account.seen);
  const fresh = [...new Set(local.seen)].filter((id) => !known.has(id) && !held.has(id));
  return {
    seen: [...known, ...fresh],
    on: account.on,
    // Browser storage can hold anything; the server refuses a whole request over one bad id.
    send: fresh.filter((id) => TOUR_ID_PATTERN.test(id)).slice(0, MAX_TOURS_SEEN - known.size),
    synced: { account: account.account, ids: [...known] },
  };
}
