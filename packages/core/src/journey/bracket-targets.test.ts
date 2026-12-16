import { describe, expect, it } from 'vitest';
import type { StatTargets, StatTargetsGroup } from '../contract';
import { targetsAtBracket } from './bracket-targets';

const group = (label: string, lands: number): StatTargetsGroup => ({
  source: 'commander',
  label,
  lands,
  basicLands: lands - 20,
  roles: [{ roleId: 'ramp', label: 'Ramp', target: lands / 3 }],
  curve: [0, lands],
  types: [{ cardType: 'creature', label: 'Creatures', target: lands - 10 }],
});

const targets = (groups?: StatTargets['groups']): StatTargets => ({
  source: 'commander',
  label: 'Atraxa decks (900)',
  lands: 36,
  basicLands: 12,
  roles: [{ roleId: 'ramp', label: 'Ramp', target: 11 }],
  curve: [0, 9],
  types: [{ cardType: 'creature', label: 'Creatures', target: 25 }],
  colourSourceCap: 18,
  bracketLimits: {} as StatTargets['bracketLimits'],
  ...(groups ? { groups } : {}),
});

const all = targets({ low: group('low', 38), mid: group('mid', 37), high: group('high', 35), cedh: group('cedh', 30) });

describe('targetsAtBracket', () => {
  it('reads low at 1–2, mid at 3, high at 4 and 5, and cedh only at 5 with the Tournament switch', () => {
    const at = (bracket: number, competitive?: boolean) => targetsAtBracket(all, bracket, competitive).label;
    expect([at(1), at(2), at(3), at(4), at(5)]).toEqual(['low', 'low', 'mid', 'high', 'high']);
    expect(at(5, true)).toBe('cedh');
    expect(at(4, true)).toBe('high');
  });
  it("lays the group's lines and label over the overall targets, keeping the rest", () => {
    const t = targetsAtBracket(all, 4, false);
    expect(t).toEqual({ ...all, ...group('high', 35) });
    expect(t.colourSourceCap).toBe(18);
  });
  it('returns the targets unchanged when the group is absent or there are no groups', () => {
    const some = targets({ high: group('high', 35) });
    expect(targetsAtBracket(some, 3, false)).toBe(some);
    const none = targets();
    expect(targetsAtBracket(none, 4, false)).toBe(none);
    expect(targetsAtBracket(null, 4, false)).toBeNull();
  });
});
