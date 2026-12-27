import { describe, expect, it } from 'vitest';
import {
  ACCOUNT_UNREAD,
  answerAccount,
  askAccount,
  askAgainLater,
  awaitsAnswer,
  chooseEarly,
  resetAccount,
  type AccountHandshake,
  type AccountReading,
} from './handshake';

const reading = (early: string | null = null): AccountReading<string> => ({ ...askAccount<string>(ACCOUNT_UNREAD), early });

describe('the account handshake', () => {
  it('asks, then holds the answer', () => {
    const asked = reading();
    expect(awaitsAnswer(asked, asked.generation)).toBe(true);
    const answered = answerAccount(asked, 'signedIn');
    expect(answered).toEqual({ state: 'signedIn', generation: 0 });
    expect(awaitsAnswer(answered, asked.generation)).toBe(false);
  });

  it('keeps a choice made before the answer, and only then', () => {
    expect(chooseEarly<string>(ACCOUNT_UNREAD, 'a')).toMatchObject({ state: 'unread', early: 'a' });
    expect(chooseEarly(reading('a'), 'b')).toMatchObject({ state: 'reading', early: 'b' });
    for (const answer of ['signedOut', 'signedIn', 'unknown'] as const) {
      const answered: AccountHandshake<string> = answerAccount(reading(), answer);
      expect(chooseEarly(answered, 'a')).toBe(answered);
    }
  });

  it('carries an early choice through a failed read to the next one', () => {
    const later = askAgainLater(reading('a'));
    expect(later).toEqual({ state: 'unread', generation: 0, early: 'a' });
    expect(askAccount(later)).toMatchObject({ state: 'reading', early: 'a' });
  });

  it('starts over from every state after a sign-in or sign-out', () => {
    const states: AccountHandshake<string>[] = [
      ACCOUNT_UNREAD,
      reading('a'),
      answerAccount(reading(), 'signedIn'),
      answerAccount(reading(), 'signedOut'),
      answerAccount(reading(), 'unknown'),
    ];
    for (const state of states) expect(resetAccount(state)).toEqual({ state: 'unread', generation: 1, early: null });
  });

  it('drops the answer to a question asked before the reset, even while a newer one is out', () => {
    const before = reading();
    const reset = resetAccount(before);
    expect(awaitsAnswer(reset, before.generation)).toBe(false);
    const again = askAccount(reset);
    expect(awaitsAnswer(again, before.generation)).toBe(false);
    expect(awaitsAnswer(again, again.generation)).toBe(true);
  });
});
