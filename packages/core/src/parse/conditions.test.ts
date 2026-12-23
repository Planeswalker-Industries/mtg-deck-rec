import { describe, expect, it } from 'vitest';
import { conditionGrade } from './conditions';

describe('conditionGrade', () => {
  it.each([
    ['near_mint', 'near_mint'],
    ['Near Mint', 'near_mint'],
    ['NearMint', 'near_mint'],
    [' nm ', 'near_mint'],
    ['M', 'mint'],
    ['Excellent', 'excellent'],
    ['Good (Lightly Played)', 'good'],
    ['Lightly Played', 'good'],
    ['LP', 'good'],
    ['LightPlayed', 'light_played'],
    ['light_played', 'light_played'],
    ['Moderately Played', 'light_played'],
    ['HP', 'played'],
    ['Damaged', 'poor'],
    ['D', 'poor'],
  ])('%s', (value, grade) => {
    expect(conditionGrade(value)).toBe(grade);
  });

  it("tells ManaBox's played from Moxfield's Played", () => {
    expect(conditionGrade('played')).toBe('played');
    expect(conditionGrade('Played')).toBe('light_played');
  });

  it.each(['', 'PSA 10', 'Signed', '=HYPERLINK("x")'])('has no grade for %j', (value) => {
    expect(conditionGrade(value)).toBeUndefined();
  });
});
