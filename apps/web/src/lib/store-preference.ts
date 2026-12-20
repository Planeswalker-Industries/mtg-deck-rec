"use client";

import { useSyncExternalStore } from "react";
import type { AffiliateStore } from "@mtg/core/contract";
import { AFFILIATE_STORES } from "@mtg/core/schemas";
import { getApis } from "@/lib/api/client";

/**
 * The store a visitor last picked in the Buy dropdown (v54). Signed in, it is kept on their account
 * (`profiles.affiliate_preferred`) and follows them between browsers; signed out, this browser remembers it. A pick
 * made signed out is carried to the account the first time they are seen signed in without one.
 */

/** The browser's copy, named like the app's other keys. */
const AFFILIATE_PREFERRED_KEY = "mtg-deck-rec:pref-store";

let preferred: AffiliateStore | null = null;
let signedIn = false;
let loaded = false;
/** Set when the visitor picks before the account's answer arrives: their pick then wins over the stored one. */
let pickedEarly = false;
/** Set when the account couldn't be read: every pick is then sent, and the server refuses a signed-out one harmlessly. */
let accountUnknown = false;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((listener) => listener());

const isStore = (value: unknown): value is AffiliateStore => (AFFILIATE_STORES as readonly unknown[]).includes(value);

function readLocal(): AffiliateStore | null {
  try {
    const stored = localStorage.getItem(AFFILIATE_PREFERRED_KEY);
    return isStore(stored) ? stored : null;
  } catch {
    return null;
  }
}

function writeLocal(store: AffiliateStore): void {
  try {
    localStorage.setItem(AFFILIATE_PREFERRED_KEY, store);
  } catch {
    // Storage is blocked; the pick lasts this page load (and the account, when signed in).
  }
}

function save(store: AffiliateStore): void {
  void getApis().actions.setMyAffiliatePreferred({ store });
}

/** Reads the browser's pick at once, then the account's; once per page load. */
function load(): void {
  if (loaded) return;
  loaded = true;
  preferred = readLocal();
  changed();
  void getApis()
    .actions.getMyAffiliatePreferred()
    .then((result) => {
      // The account couldn't be read: a pick made meanwhile is still sent (signed out, the server refuses it, harmlessly).
      if (!result.ok) {
        accountUnknown = true;
        if (pickedEarly && preferred) save(preferred);
        return;
      }
      if (!result.data.signedIn) return;
      signedIn = true;
      const account = result.data.store;
      if (pickedEarly || (account === null && preferred !== null)) {
        if (preferred) save(preferred);
        return;
      }
      if (account !== null && account !== preferred) {
        preferred = account;
        writeLocal(account);
        changed();
      }
    });
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  load();
  return () => listeners.delete(listener);
}

/** For a Buy with no choice of stores: reads nothing and asks the server nothing. */
const subscribeNowhere = () => () => {};

/**
 * The visitor's store, or null until they pick one (and on the server). `enabled` false (only TCGplayer is on) loads
 * nothing, so pages with a Buy make no extra server call on a deploy without the other stores.
 */
export function useAffiliatePreferred(enabled: boolean): AffiliateStore | null {
  return useSyncExternalStore(
    enabled ? subscribe : subscribeNowhere,
    () => (enabled ? preferred : null),
    () => null,
  );
}

/** Remembers the visitor's pick: in this browser, and on their account when signed in. */
export function setAffiliatePreferred(store: AffiliateStore): void {
  if (!loaded) load();
  if (!signedIn) pickedEarly = true;
  preferred = store;
  writeLocal(store);
  changed();
  if (signedIn || accountUnknown) save(store);
}
