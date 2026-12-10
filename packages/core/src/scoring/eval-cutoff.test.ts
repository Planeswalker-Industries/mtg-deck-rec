import { describe, expect, it } from 'vitest';
import { couldHaveRun, PREVIEW_MONTHS } from './eval-cutoff';

const DECK_MONTH = '2025-06';

describe('couldHaveRun', () => {
  it('keeps a card printed before or in the deck month', () => {
    expect(couldHaveRun('2019-02', DECK_MONTH)).toBe(true);
    expect(couldHaveRun(DECK_MONTH, DECK_MONTH)).toBe(true);
  });

  it('keeps a card printed the month after, while it was being previewed', () => {
    expect(PREVIEW_MONTHS).toBe(1);
    expect(couldHaveRun('2025-07', DECK_MONTH)).toBe(true);
  });

  it('skips a card printed later than its preview month', () => {
    expect(couldHaveRun('2025-08', DECK_MONTH)).toBe(false);
    expect(couldHaveRun('2026-01', DECK_MONTH)).toBe(false);
  });

  it('counts months across a year end', () => {
    expect(couldHaveRun('2026-01', '2025-12')).toBe(true);
    expect(couldHaveRun('2026-02', '2025-12')).toBe(false);
  });

  it('keeps a card with no known release', () => {
    expect(couldHaveRun(null, DECK_MONTH)).toBe(true);
  });
});
