import { describe, expect, it } from 'vitest';
import { edhrecGap, type EdhrecRecord } from './serving';

const whole: EdhrecRecord = { fetchRunId: 7, wrote: { pages: 2, listings: 500 }, holds: { pages: 2, listings: 500 } };

describe('edhrecGap', () => {
  it('passes a corpus that holds what its collation wrote, and one that never had EDHREC', () => {
    expect(edhrecGap(whole)).toBeNull();
    expect(edhrecGap({ fetchRunId: null, wrote: null, holds: { pages: 0, listings: 0 } })).toBeNull();
  });

  it('names missing pages and missing listings', () => {
    expect(edhrecGap({ ...whole, holds: { pages: 1, listings: 500 } })).toBe('1 pages where the collation wrote 2');
    expect(edhrecGap({ ...whole, holds: { pages: 2, listings: 499 } })).toBe('499 listings where the collation wrote 500');
  });

  it('never takes pages on trust: no record is a gap, emptied tables included', () => {
    expect(edhrecGap({ ...whole, wrote: null })).toMatch(/^no record/);
    expect(edhrecGap({ fetchRunId: null, wrote: null, holds: { pages: 2, listings: 500 } })).toMatch(/^no record/);
    expect(edhrecGap({ fetchRunId: 7, wrote: null, holds: { pages: 0, listings: 0 } })).toMatch(/^no record/);
  });
});
