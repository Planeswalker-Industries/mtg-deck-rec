import { describe, expect, it } from 'vitest';
import { TEST_SCORING } from './test-config';
import { CATEGORY_PRECEDENCE, cardCategory, cardTypes, isFrontLand, roleGap, roleShortfalls, TYPE_FILTERS } from './add';
import { blendScore } from './swap';

describe('cardCategory', () => {
  it('files multi-type cards by precedence and reads only the front face and card types', () => {
    expect(cardCategory('Artifact Creature — Golem')).toBe('creature');
    expect(cardCategory('Legendary Planeswalker — Jace')).toBe('planeswalker');
    expect(cardCategory('Kindred Instant — Goblin')).toBe('instant');
    expect(cardCategory('Creature — Human Sorcerer')).toBe('creature');
    expect(cardCategory('Sorcery // Land')).toBe('sorcery');
    expect(cardCategory('Enchantment — Aura')).toBe('enchantment');
    expect(cardCategory('Legendary Land')).toBe('land');
  });

  it('files a land plus another type under land, as the rules play it, and a spell with a land back face as the spell', () => {
    // Urza's Saga, an artifact land (Seat of the Synod), Dryad Arbor, and Emeria's Call.
    expect(cardCategory("Enchantment Land — Urza's Saga")).toBe('land');
    expect(cardCategory('Artifact Land')).toBe('land');
    expect(cardCategory('Land Creature — Forest Dryad')).toBe('land');
    expect(cardCategory('Sorcery // Land')).toBe('sorcery');
    expect(["Enchantment Land — Urza's Saga", 'Artifact Land', 'Land Creature — Forest Dryad', 'Sorcery // Land'].map(isFrontLand)).toEqual(
      [true, true, true, false],
    );
  });

  it('picks among the same card types the type filter offers, legendary aside', () => {
    expect([...CATEGORY_PRECEDENCE].sort()).toEqual(TYPE_FILTERS.filter((type) => type !== 'legendary').sort());
  });

  it('files every card type the type filter offers under itself', () => {
    const categories = TYPE_FILTERS.filter((type) => type !== 'legendary');
    expect(categories.map((type) => cardCategory(type[0]!.toUpperCase() + type.slice(1)))).toEqual(categories);
  });
});

describe('cardTypes', () => {
  it('lists every card type on the front face, subtypes and back face ignored', () => {
    expect(cardTypes('Artifact Creature — Golem')).toEqual(['creature', 'artifact']);
    expect(cardTypes('Land Creature — Forest Dryad')).toEqual(['creature', 'land']);
    expect(cardTypes('Creature — Human Sorcerer')).toEqual(['creature']);
    expect(cardTypes('Sorcery // Land')).toEqual(['sorcery']);
    expect(cardTypes('Legendary Enchantment Artifact')).toEqual(['legendary', 'artifact', 'enchantment']);
    expect(cardTypes('Legendary Creature — Angel // Legendary Sorcery')).toEqual(['legendary', 'creature']);
    expect(cardTypes('Instant — Legendary')).toEqual(['instant']);
  });
});

describe('roleShortfalls and roleGap', () => {
  const targets = [
    { roleId: 'ramp', label: 'Ramp', target: 10 },
    { roleId: 'removal', label: 'Removal', target: 8 },
    { roleId: 'draw', label: 'Card advantage', target: 10 },
  ];
  const counts = new Map([
    ['ramp', 12],
    ['removal', 2],
    ['draw', 5],
  ]);

  it('measures how far below target each role is', () => {
    const shortfalls = roleShortfalls(counts, targets);
    expect(shortfalls.get('ramp')).toBe(0);
    expect(shortfalls.get('removal')).toBeCloseTo(0.75);
    expect(shortfalls.get('draw')).toBeCloseTo(0.5);
  });

  it('scores a card by its most needed role and lists only roles the deck is short on', () => {
    const shortfalls = roleShortfalls(counts, targets);
    expect(roleGap(['ramp', 'draw', 'removal'], shortfalls)).toEqual({ gap: 0.75, roleIds: ['removal', 'draw'] });
    expect(roleGap(['ramp'], shortfalls)).toEqual({ gap: 0, roleIds: [] });
  });

  it('ranks a card that fills a short role above an equally played card that does not', () => {
    const fills = blendScore({ tag: null, manaValue: null, staple: null, corpus: 0.6, votes: null, role: 0.75 }, TEST_SCORING.weights.add);
    const doesNot = blendScore({ tag: null, manaValue: null, staple: null, corpus: 0.6, votes: null, role: 0 }, TEST_SCORING.weights.add);
    expect(fills.total).toBeGreaterThan(doesNot.total);
    expect(fills.effectiveWeights.corpus).toBeCloseTo(0.8);
  });

  it('keeps a widely played card above a rarely played one that fills the most needed role', () => {
    const staple = blendScore({ tag: null, manaValue: null, staple: null, corpus: 0.68, votes: null, role: 0 }, TEST_SCORING.weights.add);
    const niche = blendScore({ tag: null, manaValue: null, staple: null, corpus: 0.38, votes: null, role: 1 }, TEST_SCORING.weights.add);
    expect(staple.total).toBeGreaterThan(niche.total);
  });
});
