/**
 * Where a page stands with the account behind it, for whatever the browser and the account both keep (the store a visitor
 * buys at, the tours they have seen). The page works from the browser's copy, asks the account once, and merges the
 * answer; each kind of preference has its own merge (`mergeStorePreference`, `mergeTours`). Pure: the web app's stores
 * ask the server and keep the state.
 *
 * `C` is the choice a visitor can make on the page before the account answers, which then wins over the stored one.
 */

/** What the account said. `unknown`: it couldn't be read, and isn't asked again until a sign-in or sign-out. */
export type AccountAnswer = 'signedOut' | 'signedIn' | 'unknown';

interface Generation {
  /** Counts the sign-ins and sign-outs this page has seen, so an answer to a question asked before one is dropped. */
  generation: number;
}

export interface AccountUnread<C> extends Generation {
  state: 'unread';
  early: C | null;
}

export interface AccountReading<C> extends Generation {
  state: 'reading';
  early: C | null;
}

export interface AccountAnswered extends Generation {
  state: AccountAnswer;
}

export type AccountHandshake<C> = AccountUnread<C> | AccountReading<C> | AccountAnswered;

export const ACCOUNT_UNREAD: AccountUnread<never> = { state: 'unread', generation: 0, early: null };

export const askAccount = <C>(account: AccountUnread<C>): AccountReading<C> => ({ ...account, state: 'reading' });

/** Whether the question asked in `generation` still wants its answer: false once a sign-in or sign-out came between. */
export const awaitsAnswer = <C>(account: AccountHandshake<C>, generation: number): account is AccountReading<C> =>
  account.state === 'reading' && account.generation === generation;

/** The answer arrived, so the early choice has been merged and is done with. */
export const answerAccount = <C>({ generation }: AccountReading<C>, answer: AccountAnswer): AccountAnswered => ({
  state: answer,
  generation,
});

/** The account couldn't be read, and the next reader asks again: an early choice waits for that answer. */
export const askAgainLater = <C>(account: AccountReading<C>): AccountUnread<C> => ({ ...account, state: 'unread' });

/** The visitor chose on this page. Once the account has answered there is nothing to win over, so nothing to keep. */
export const chooseEarly = <C>(account: AccountHandshake<C>, choice: C): AccountHandshake<C> =>
  account.state === 'unread' || account.state === 'reading' ? { ...account, early: choice } : account;

/** Somebody signed in or out without the page loading again: the next reader asks, and what was asked before is dropped. */
export const resetAccount = <C>({ generation }: AccountHandshake<C>): AccountUnread<C> => ({
  state: 'unread',
  generation: generation + 1,
  early: null,
});
