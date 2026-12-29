import { describe, expect, it } from 'vitest';
import { edhrecGap, type EdhrecSnapshot } from './serving';

const snapshot = (over: Partial<EdhrecSnapshot> = {}): EdhrecSnapshot => ({
  version: { fetchRunId: 7, collatedAt: new Date('2026-12-24T06:55:55Z') },
  headers: new Map([
    ['1:0', { id: 1, deckCount: 100, listedFloor: 0.02 }],
    ['1:2', { id: 2, deckCount: 40, listedFloor: 0.05 }],
  ]),
  expected: { pages: 2, listings: 500 },
  ...over,
});

describe('edhrecGap', () => {
  it('passes a corpus that holds what its collation wrote, counted or not', () => {
    expect(edhrecGap(snapshot(), 500)).toBeNull();
    expect(edhrecGap(snapshot(), null)).toBeNull();
  });

  it('names missing pages and missing listings', () => {
    expect(edhrecGap(snapshot({ expected: { pages: 3, listings: 500 } }), 500)).toBe('2 pages where the collation wrote 3');
    expect(edhrecGap(snapshot(), 499)).toBe('499 listings where the collation wrote 500');
  });

  it('refuses pages no collation is on record for', () => {
    expect(edhrecGap(snapshot({ version: null, expected: null }), null)).toBe('2 pages with no collation on record');
  });

  it('takes a corpus without EDHREC, and one whose counts were never recorded', () => {
    expect(edhrecGap({ version: null, headers: new Map(), expected: null }, 0)).toBeNull();
    expect(edhrecGap(snapshot({ expected: null }), 499)).toBeNull();
  });
});
