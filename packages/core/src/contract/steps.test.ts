import { describe, expect, it } from 'vitest';
import { isLaterUtcDay } from './steps';

describe('isLaterUtcDay', () => {
  const imported = Date.parse('2026-12-23T23:59:00Z');

  it('is true from the next UTC day, however soon it comes', () => {
    expect(isLaterUtcDay(imported, Date.parse('2026-12-24T00:00:00Z'))).toBe(true);
    expect(isLaterUtcDay(imported, Date.parse('2026-12-29T12:00:00Z'))).toBe(true);
  });

  it('is false on the same UTC day, and for a clock that went back', () => {
    expect(isLaterUtcDay(imported, imported)).toBe(false);
    expect(isLaterUtcDay(Date.parse('2026-12-23T00:00:00Z'), imported)).toBe(false);
    expect(isLaterUtcDay(imported, Date.parse('2026-12-22T23:59:00Z'))).toBe(false);
  });
});
