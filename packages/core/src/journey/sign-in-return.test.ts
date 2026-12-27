import { describe, expect, it } from 'vitest';
import { UNTAKEN, signInReturnReducer, takesUpNow, type SignInReturn, type SignInReturnAction } from './sign-in-return';

type State = SignInReturn<string>;
const run = (state: State, ...actions: SignInReturnAction<string>[]) => actions.reduce<State>(signInReturnReducer, state);

const running = run(UNTAKEN, { type: 'taken', kept: 'a save' });
const failed = run(running, { type: 'finished', message: 'Offline.' });
const done = run(running, { type: 'finished', message: null });
const nothing = run(UNTAKEN, { type: 'taken', kept: null });

describe('back from signing in', () => {
  it('leaves what was asked for in the browser until they are known to be signed in', () => {
    expect(takesUpNow(UNTAKEN, { asked: true, signedIn: false })).toBe(false);
    expect(takesUpNow(UNTAKEN, { asked: true, signedIn: true })).toBe(true);
  });

  it('takes nothing when the address says nothing was asked', () => {
    expect(takesUpNow(UNTAKEN, { asked: false, signedIn: true })).toBe(false);
  });

  it('takes it once, whatever came of it', () => {
    for (const state of [running, failed, done, nothing]) {
      expect(takesUpNow(state, { asked: true, signedIn: true })).toBe(false);
      expect(run(state, { type: 'taken', kept: 'another' })).toBe(state);
    }
  });

  it('runs what was kept, and is done', () => {
    expect(running).toEqual({ status: 'running', kept: 'a save' });
    expect(done).toEqual({ status: 'done' });
    expect(nothing).toEqual({ status: 'nothing' });
  });

  it('holds one that failed for another try, which can fail again', () => {
    expect(failed).toEqual({ status: 'failed', kept: 'a save', message: 'Offline.' });
    const again = run(failed, { type: 'retried' });
    expect(again).toEqual(running);
    expect(run(again, { type: 'finished', message: 'Still offline.' })).toMatchObject({ kept: 'a save', message: 'Still offline.' });
    expect(run(again, { type: 'finished', message: null })).toEqual(done);
  });

  it('retries only what failed, and finishes only what runs', () => {
    for (const state of [UNTAKEN as State, running, done, nothing]) expect(run(state, { type: 'retried' })).toBe(state);
    for (const state of [UNTAKEN as State, failed, done, nothing]) expect(run(state, { type: 'finished', message: null })).toBe(state);
  });
});
