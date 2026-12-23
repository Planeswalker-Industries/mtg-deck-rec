import { describe, expect, it } from 'vitest';
import { isReturnVisit } from './steps';

describe('isReturnVisit', () => {
  const imported = Date.parse('2026-12-23T23:55:00Z');

  it('is true on a later UTC day, half a day on', () => {
    expect(isReturnVisit(imported, Date.parse('2026-12-24T11:55:00Z'))).toBe(true);
    expect(isReturnVisit(imported, Date.parse('2026-12-29T12:00:00Z'))).toBe(true);
  });

  it('is false in the same sitting, though the UTC day turned over', () => {
    expect(isReturnVisit(imported, Date.parse('2026-12-24T00:05:00Z'))).toBe(false);
    expect(isReturnVisit(imported, Date.parse('2026-12-24T11:54:00Z'))).toBe(false);
  });

  it('is false on the same UTC day, and for a clock that went back', () => {
    expect(isReturnVisit(Date.parse('2026-12-23T00:00:00Z'), imported)).toBe(false);
    expect(isReturnVisit(imported, Date.parse('2026-12-20T12:00:00Z'))).toBe(false);
  });
});
