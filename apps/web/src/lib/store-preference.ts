"use client";

import { useSyncExternalStore } from "react";
import {
  ACCOUNT_UNREAD,
  answerAccount,
  askAccount,
  awaitsAnswer,
  chooseEarly,
  resetAccount,
  type AccountHandshake,
} from "@mtg/core/account";
import type { AffiliateStore } from "@mtg/core/contract";
import { AFFILIATE_STORES } from "@mtg/core/schemas";
import { mergeStorePreference } from "@mtg/core/shop";
import { getApis } from "@/lib/api/client";

/**
 * The store a visitor last picked in the Buy dropdown (v55). Signed in, it is kept on their account
 * (`profiles.affiliate_preferred`) and follows them between browsers; signed out, this browser remembers it. A pick
 * made signed out is carried to the account the first time they are seen signed in without one; `mergeStorePreference`
 * (@mtg/core/shop) decides, this module keeps the state.
 */

/** The browser's copy, named like the app's other keys. */
const AFFILIATE_PREFERRED_KEY = "mtg-deck-rec:pref-store";

let preferred: AffiliateStore | null = null;
/**
 * Where the account's answer stands; its early choice is a pick made before it. A failed read stays `unknown`: every pick
 * is then sent, and the server refuses a signed-out one harmlessly.
 */
let account: AccountHandshake<AffiliateStore> = ACCOUNT_UNREAD;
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

/** Reads the browser's pick at once, then the account's: once per page load, and again after a sign-in or sign-out. */
function load(): void {
  if (account.state !== "unread") return;
  account = askAccount(account);
  const asked = account.generation;
  // A pick already in memory stands: with storage blocked it is the only copy.
  preferred ??= readLocal();
  changed();
  void getApis()
    .actions.getMyAffiliatePreferred()
    .then((result) => {
      if (!awaitsAnswer(account, asked)) return;
      const merged = mergeStorePreference({ store: preferred, pickedEarly: account.early !== null }, result.ok ? result.data : null);
      account = answerAccount(account, merged.account);
      if (merged.save) save(merged.save);
      if (merged.store !== preferred && merged.store !== null) {
        preferred = merged.store;
        writeLocal(merged.store);
        changed();
      }
    });
}

/**
 * Forgets whose pick this is, after a sign-in or sign-out that doesn't load the page again. A Buy or a price that stays on
 * screen through it won't subscribe again, so the account is asked at once for those; otherwise the next reader asks.
 */
export function forgetStoreAccount(): void {
  account = resetAccount(account);
  if (listeners.size > 0) load();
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

/** The pick as it stands, for a handler: the browser's at once, the account's once it has answered. */
export function currentPreferred(): AffiliateStore | null {
  load();
  return preferred;
}

/** Remembers the visitor's pick: in this browser, and on their account when signed in. */
export function setAffiliatePreferred(store: AffiliateStore): void {
  load();
  account = chooseEarly(account, store);
  preferred = store;
  writeLocal(store);
  changed();
  if (account.state === "signedIn" || account.state === "unknown") save(store);
}
