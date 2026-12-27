/*
 * Something a signed-out player asked for (a save, a copy), kept in this browser while they signed in, and what became of it
 * once they were back. The address says they are back from asking; `Kept` is what the browser held for them.
 */

export type SignInReturn<Kept> =
  /** Whatever was asked for is still in this browser: they aren't known to be signed in, or nothing was asked. */
  | { status: 'untaken' }
  /** Taken out of the browser, so a reload can't do it twice, and under way. */
  | { status: 'running'; kept: Kept }
  /** The browser held nothing: signed in by another way, too long ago, or a shared link. */
  | { status: 'nothing' }
  | { status: 'done' }
  /** Held here for another try, as the browser no longer has it. */
  | { status: 'failed'; kept: Kept; message: string };

export type SignInReturnAction<Kept> =
  | { type: 'taken'; kept: Kept | null }
  /** `message`: why it couldn't be done, or null once it is. */
  | { type: 'finished'; message: string | null }
  | { type: 'retried' };

export const UNTAKEN: SignInReturn<never> = { status: 'untaken' };

/**
 * Whether to take up what was asked for: once, and only when they are known to be signed in. Until then it stays in the
 * browser, so a player who came back signed out keeps it for their next try.
 */
export const takesUpNow = (state: SignInReturn<unknown>, { asked, signedIn }: { asked: boolean; signedIn: boolean }): boolean =>
  asked && signedIn && state.status === 'untaken';

export function signInReturnReducer<Kept>(state: SignInReturn<Kept>, action: SignInReturnAction<Kept>): SignInReturn<Kept> {
  switch (action.type) {
    case 'taken':
      if (state.status !== 'untaken') return state;
      return action.kept === null ? { status: 'nothing' } : { status: 'running', kept: action.kept };
    case 'finished':
      if (state.status !== 'running') return state;
      return action.message === null ? { status: 'done' } : { status: 'failed', kept: state.kept, message: action.message };
    case 'retried':
      return state.status === 'failed' ? { status: 'running', kept: state.kept } : state;
  }
}
