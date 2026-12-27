import { swapDeal } from '../../journey/swap-lead';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DeckAnalysis } from '../decks';
import type { CardId } from '../ids';
import type { RecContext } from '../recs';
import { createMockApis, mockCards, mockDecklistText } from './index';

const idOf = (name: string): CardId => {
  const card = mockCards.find((c) => c.name === name);
  if (!card) throw new Error(`fixture missing: ${name}`);
  return card.id;
};

/** Past the mock lookup's finish: it reports done 19.5 seconds after it starts. */
const MOCK_LOOKUP_DONE_MS = 20_000;

const setup = async () => {
  const apis = createMockApis({ latencyMs: 0 });
  const parsed = await apis.actions.parseDeck({ text: mockDecklistText });
  if (!parsed.ok || !parsed.data.analysis) throw new Error('mock decklist failed to parse');
  const analysis: DeckAnalysis = parsed.data.analysis;
  const context = (overrides: Partial<RecContext> = {}): RecContext => ({
    deck: analysis.deck,
    bracket: analysis.estimatedBracket,
    bracketSource: 'inferred',
    includeGameChangers: true,
    ownership: null,
    ...overrides,
  });
  return { apis, analysis, context };
};

describe('mock commander deck lookups', () => {
  it('starts one lookup per commander, shares it, and reports it as coverage', async () => {
    const apis = createMockApis({ latencyMs: 0 });
    const commanderId = idOf('Chulane, Teller of Tales');
    const before = await apis.actions.getCommanderCoverage({ commanderId });
    expect(before.ok && before.data.request).toBeNull();

    const started = await apis.actions.requestCommanderDecks({ commanderId });
    const joined = await apis.actions.requestCommanderDecks({ commanderId });
    if (!started.ok || !joined.ok) throw new Error('lookup request failed');
    expect(started.data.status).toBe('checking');
    expect(joined.data.id).toBe(started.data.id);

    const coverage = await apis.actions.getCommanderCoverage({ commanderId });
    expect(coverage.ok && coverage.data.request?.id).toBe(started.data.id);
    const progress = await apis.actions.getCommanderRequest({ requestId: started.data.id });
    expect(progress.ok && progress.data.commander.id).toBe(commanderId);
    const missing = await apis.actions.getCommanderRequest({ requestId: '999' });
    expect(!missing.ok && missing.error.code).toBe('NOT_FOUND');
  });
});

describe('mock pair lookups', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("gives a pair no play data until each partner's lookup has finished", async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(0);
    const apis = createMockApis({ latencyMs: 0 });
    const pair = [idOf('Chulane, Teller of Tales'), idOf('Birds of Paradise')];
    const deck = { commanders: pair, cards: pair.map((cardId) => ({ cardId, quantity: 1, section: 'commander' as const })) };
    const confidence = async () => {
      const r = await apis.actions.analyzeDeck({ deck });
      if (!r.ok) throw new Error('mock analysis failed');
      return r.data.commanderKey.confidence;
    };
    const lone = await apis.actions.analyzeDeck({ deck: { commanders: [pair[0]!], cards: [] } });
    expect(lone.ok && lone.data.commanderKey.confidence).toBe('full');
    expect(await confidence()).toBe('none');
    const pasted = await apis.actions.parseDeck({ text: 'Commander\n1 Chulane, Teller of Tales\n1 Birds of Paradise' });
    expect(pasted.ok && pasted.data.analysis?.commanderKey.confidence).toBe('none');

    const first = await apis.actions.requestCommanderDecks({ commanderId: pair[0]! });
    if (!first.ok) throw new Error('lookup request failed');
    vi.setSystemTime(MOCK_LOOKUP_DONE_MS);
    const second = await apis.actions.requestCommanderDecks({ commanderId: pair[1]! });
    if (!second.ok) throw new Error('lookup request failed');
    expect(second.data.id).not.toBe(first.data.id);
    expect(await confidence()).toBe('none');

    vi.setSystemTime(2 * MOCK_LOOKUP_DONE_MS);
    expect(await confidence()).toBe('full');
  });
});

describe('mock deck coverage', () => {
  it('allocates browser quantities once, counts only main cards and commanders, and returns target metadata', async () => {
    const apis = createMockApis({ latencyMs: 0 });
    const commander = idOf('Chulane, Teller of Tales');
    const ring = idOf('Sol Ring');
    const deck = {
      commanders: [commander],
      cards: [
        { cardId: commander, quantity: 1, section: 'commander' as const },
        { cardId: ring, quantity: 2, section: 'main' as const },
        { cardId: ring, quantity: 1, section: 'main' as const },
        { cardId: ring, quantity: 4, section: 'sideboard' as const },
      ],
    };
    const result = await apis.actions.getDeckCoverage({
      deck,
      ownership: { kind: 'session', catalogEpoch: 'mock-1', ownedCardIds: [ring, commander], quantities: [2, 1] },
    });
    if (!result.ok) throw new Error(result.error.message);
    expect(result.data.coverage).toMatchObject({ total: 4, owned: 3, standIn: 0, conflict: 0, missing: 1 });
    expect(result.data.coverage.cards.find((card) => card.cardId === ring)?.allocations).toEqual([
      { status: 'owned', quantity: 2 },
      { status: 'missing', quantity: 1 },
    ]);
    expect(result.data.cards.map((card) => card.id)).toEqual([commander, ring].sort((a, b) => a - b));
  });

  it('reads editable account quantities and excludes the current built deck from conflicts', async () => {
    const apis = createMockApis({ latencyMs: 0 });
    const ring = idOf('Sol Ring');
    const deckId = '6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b' as import('../ids').DeckId;
    const deck = { commanders: [], cards: [{ cardId: ring, quantity: 2, section: 'main' as const }] };
    await apis.actions.setCollectionCardQuantity({ cardId: ring, quantity: 2 });
    const entries = await apis.actions.getMyCollectionEntries();
    expect(entries.ok && entries.data.find((entry) => entry.cardId === ring)?.quantity).toBe(2);
    await apis.actions.saveDeck({
      deckId,
      name: 'Held deck',
      deck: { ...deck, cards: [{ cardId: ring, quantity: 1, section: 'main' }] },
      isPublic: false,
    });
    await apis.actions.setDeckBuilt({ deckId, isBuilt: true });

    const held = await apis.actions.getDeckCoverage({ deck, ownership: { kind: 'account' } });
    if (!held.ok) throw new Error(held.error.message);
    expect(held.data.coverage).toMatchObject({ total: 2, owned: 1, conflict: 1, missing: 0 });
    expect(held.data.coverage.cards[0]?.allocations).toEqual([
      { status: 'owned', quantity: 1 },
      { status: 'conflict', quantity: 1, sourceCardId: ring, decks: [{ deckId, code: expect.any(String), name: 'Held deck' }] },
    ]);
    const current = await apis.actions.getDeckCoverage({ deck, ownership: { kind: 'account', deckId } });
    expect(current.ok && current.data.coverage).toMatchObject({ owned: 2, conflict: 0, missing: 0 });
    await apis.actions.setCollectionCardQuantity({ cardId: ring, quantity: 1 });
    const changed = await apis.actions.getDeckCoverage({ deck, ownership: { kind: 'account', deckId } });
    expect(changed.ok && changed.data.coverage).toMatchObject({ owned: 1, missing: 1 });
  });

  it('counts a built commander once when also listed in its commander section', async () => {
    const apis = createMockApis({ latencyMs: 0 });
    const commander = idOf('Chulane, Teller of Tales');
    const deckId = '6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b' as import('../ids').DeckId;
    const deck = { commanders: [commander], cards: [{ cardId: commander, quantity: 1, section: 'commander' as const }] };
    await apis.actions.setCollectionCardQuantity({ cardId: commander, quantity: 2 });
    await apis.actions.saveDeck({ deckId, name: 'Built commander', deck, isPublic: false });
    await apis.actions.setDeckBuilt({ deckId, isBuilt: true });

    const coverage = await apis.actions.getDeckCoverage({ deck, ownership: { kind: 'account' } });
    if (!coverage.ok) throw new Error(coverage.error.message);
    expect(coverage.data.coverage).toMatchObject({ total: 1, owned: 1, conflict: 0, missing: 0 });
    expect(coverage.data.coverage.cards[0]?.allocations).toEqual([{ status: 'owned', quantity: 1 }]);
  });

  it('returns validation or not-found Results', async () => {
    const apis = createMockApis({ latencyMs: 0 });
    const deck = { commanders: [], cards: [{ cardId: idOf('Sol Ring'), quantity: 1, section: 'main' as const }] };
    const ownership = { kind: 'session' as const, catalogEpoch: 'mock-1', ownedCardIds: [] };
    const invalid = await apis.actions.getDeckCoverage({ deck, ownership: undefined } as unknown as Parameters<
      typeof apis.actions.getDeckCoverage
    >[0]);
    expect(!invalid.ok && invalid.error.code).toBe('VALIDATION');
    const badCard = await apis.actions.getDeckCoverage({
      deck: { ...deck, cards: [{ cardId: 0 as CardId, quantity: 1, section: 'main' }] },
      ownership,
    });
    expect(!badCard.ok && badCard.error.code).toBe('VALIDATION');
    // Outside the fixture catalog; the read must not silently drop an unknown target.
    const UNKNOWN_FIXTURE_CARD_ID = 999999 as CardId;
    const unknown = await apis.actions.getDeckCoverage({
      deck: { ...deck, cards: [{ cardId: UNKNOWN_FIXTURE_CARD_ID, quantity: 1, section: 'main' }] },
      ownership,
    });
    expect(!unknown.ok && unknown.error.code).toBe('NOT_FOUND');
  });
});

describe('mock parseDeck', () => {
  it('resolves the sample deck and analyzes it', async () => {
    const { analysis } = await setup();
    expect(analysis.deck.commanders).toEqual([idOf('Chulane, Teller of Tales')]);
    expect(analysis.colorIdentity).toBe('WUG');
    expect(analysis.gameChangerIds).toEqual([idOf('Cyclonic Rift'), idOf('Rhystic Study')]);
    expect(analysis.estimatedBracket).toBe(3);
    expect(analysis.issues.map((i) => i.code)).toContain('OUTSIDE_COLOR_IDENTITY');
  });

  it('leaves headings out of a list with quantities, and names those that are not ordinary ones', async () => {
    const apis = createMockApis({ latencyMs: 0 });
    const r = await apis.actions.parseDeck({
      text: 'Commander\n1 Chulane, Teller of Tales\nRamp\n1 Sol Ring\nCyc Rift\n1 Birds of Paradise',
    });
    expect(r.ok && r.data.lines.map((l) => l.line.name)).toEqual(['Chulane, Teller of Tales', 'Sol Ring', 'Birds of Paradise']);
    expect(r.ok && r.data.leftOut).toEqual(['Cyc Rift']);
  });

  it('flags unknown cards as unresolved and withholds analysis', async () => {
    const apis = createMockApis({ latencyMs: 0 });
    const r = await apis.actions.parseDeck({ text: 'Commander\n1 Chulane, Teller of Tales\n\nDeck\n1 Not A Real Card' });
    expect(r.ok && r.data.analysis).toBe(null);
    expect(r.ok && r.data.lines[1]?.resolution.status).toBe('unresolved');
  });
});

describe('mock swap', () => {
  it('returns gated, sorted, bounded suggestions in collection-less mode', async () => {
    const { apis, context } = await setup();
    const r = await apis.recs.swap({ context: context(), targetCardId: idOf('Swords to Plowshares') });
    if (!r.ok) throw new Error(r.error.message);
    const names = r.data.suggestions.map((s) => s.card.name);
    expect(r.data.mode).toBe('collection_less');
    expect(names).toContain('Path to Exile');
    expect(names).not.toContain('Lightning Bolt'); // outside color identity and already in deck
    // Best first within a rung: the mock pool is small, so the looser rungs follow the tag matches (T088).
    for (const rung of ['tags', 'role', 'slot'] as const) {
      const totals = r.data.suggestions.filter((s) => s.match === rung).map((s) => s.score.total);
      expect(totals).toEqual([...totals].sort((a, b) => b - a));
    }
    expect(r.data.suggestions.find((s) => s.card.name === 'Path to Exile')?.match).toBe('tags');
    for (const s of r.data.suggestions) {
      expect(s.score.total).toBeGreaterThanOrEqual(0);
      expect(s.score.total).toBeLessThanOrEqual(1);
      if (s.match === 'tags') expect(s.score.components.tag).toBeGreaterThanOrEqual(0.25);
    }
  });

  it('gives unvoted pairs the prior, not zero, and no vote weight', async () => {
    const { apis, context } = await setup();
    const r = await apis.recs.swap({ context: context(), targetCardId: idOf('Swords to Plowshares') });
    if (!r.ok) throw new Error(r.error.message);
    const first = r.data.suggestions[0];
    expect(first?.votes.voteCount).toBe(0);
    expect(first?.votes.score).toBe(0.5);
    expect(first?.score.effectiveWeights.votes).toBe(0);
  });

  it('excludes game changers when the toggle is off', async () => {
    const { apis, context } = await setup();
    const r = await apis.recs.swap({ context: context({ includeGameChangers: false }), targetCardId: idOf('Counterspell') });
    if (!r.ok) throw new Error(r.error.message);
    expect(r.data.suggestions.every((s) => !s.card.gameChanger)).toBe(true);
  });

  it('restricts to owned cards and prices the swap as a saving', async () => {
    const { apis, context } = await setup();
    const ownership = { kind: 'session' as const, catalogEpoch: 'mock-1', ownedCardIds: [idOf('Generous Gift')] };
    const r = await apis.recs.swap({ context: context({ ownership }), targetCardId: idOf('Swords to Plowshares') });
    if (!r.ok) throw new Error(r.error.message);
    expect(r.data.mode).toBe('collection_aware');
    expect(r.data.suggestions.map((s) => s.card.name)).toEqual(['Generous Gift']);
    expect(r.data.suggestions[0]?.costDelta).toMatchObject({ basis: 'owned_replacement', usd: -1.52 });
  });

  it('reports NOTHING_OWNED_FITS when no owned card matches', async () => {
    const { apis, context } = await setup();
    const ownership = { kind: 'session' as const, catalogEpoch: 'mock-1', ownedCardIds: [idOf('Farseek')] };
    const r = await apis.recs.swap({ context: context({ ownership }), targetCardId: idOf('Counterspell') });
    if (!r.ok) throw new Error(r.error.message);
    expect(r.data.suggestions).toEqual([]);
    expect(r.data.emptyReason).toBe('NOTHING_OWNED_FITS');
  });

  it('says which rung found each suggestion, and scores a looser rung without tags (T088)', async () => {
    const { apis, context } = await setup();
    const served = await apis.recs.swap({ context: context(), targetCardId: idOf('Swords to Plowshares') });
    if (!served.ok) throw new Error(served.error.message);
    expect(served.data.suggestions.length).toBeGreaterThan(0);
    for (const s of served.data.suggestions) {
      expect(['tags', 'role', 'slot']).toContain(s.match);
      if (s.match !== 'tags') expect(s.score.components.tag).toBeNull();
    }
    // The tags rung always leads.
    const order = served.data.suggestions.map((s) => ['tags', 'role', 'slot'].indexOf(s.match));
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });
});

describe('mock pairs (v63)', () => {
  it('gives each weaker card the replacements the card-by-card swap gives it, one that can lead first', async () => {
    const { apis, context } = await setup();
    const pairs = await apis.recs.swaps({ context: context(), purpose: 'swap' });
    if (!pairs.ok) throw new Error(pairs.error.message);
    expect(pairs.data.pairs.length).toBeGreaterThan(0);
    for (const { cut, replacements } of pairs.data.pairs) {
      expect(cut.severity).toBe('suggested');
      const one = await apis.recs.swap({ context: context(), targetCardId: cut.card.id });
      if (!one.ok) throw new Error(one.error.message);
      expect(replacements).toEqual(swapDeal(cut.corpus, one.data.suggestions));
    }
  });
});

describe('mock cut and votes', () => {
  it('pins hard reasons to the top of the cut list', async () => {
    const { apis, context } = await setup();
    const r = await apis.recs.cut({ context: context({ includeGameChangers: false }) });
    if (!r.ok) throw new Error(r.error.message);
    const top = r.data.suggestions
      .slice(0, 3)
      .map((s) => s.card.name)
      .sort();
    expect(top).toEqual(['Cyclonic Rift', 'Lightning Bolt', 'Rhystic Study']);
  });

  it('records a vote and shifts the Bayesian score', async () => {
    const { apis } = await setup();
    const r = await apis.actions.castVote({
      targetCardId: idOf('Swords to Plowshares'),
      replacementCardId: idOf('Path to Exile'),
      value: 1,
    });
    if (!r.ok) throw new Error(r.error.message);
    expect(r.data.voteCount).toBe(1);
    expect(r.data.score).toBeGreaterThan(0.5);
    expect(r.data.myVote).toBe(1);
  });

  it('imports a link from a site we fetch, named after it', async () => {
    const { apis } = await setup();
    const r = await apis.actions.importDeckFromUrl({ url: 'https://deckbox.org/sets/42/' });
    expect(r.ok ? [r.data.source, r.data.sourceUrl] : r.error).toEqual(['deckbox', 'https://deckbox.org/sets/42']);
  });

  it('refuses Moxfield URLs, which are never fetched', async () => {
    const { apis } = await setup();
    const r = await apis.actions.importDeckFromUrl({ url: 'https://moxfield.com/decks/abc123' });
    expect(r.ok ? null : r.error.code).toBe('UPSTREAM_NOT_AUTHORIZED');
  });
});

describe('mock collection modes', () => {
  it("'only' keeps adds to owned cards; 'first' suggests everything, owned cards ranked up", async () => {
    const { apis, context } = await setup();
    const ownership = { kind: 'account' as const };
    const flat = (r: Awaited<ReturnType<typeof apis.recs.add>>) => (r.ok ? r.data.groups.flatMap((g) => g.suggestions) : []);

    const only = flat(await apis.recs.add({ context: context({ ownership }) }));
    expect(only.every((s) => s.owned !== null)).toBe(true);

    const first = await apis.recs.add({ context: context({ ownership, ownershipMode: 'first' }) });
    const all = flat(first);
    expect(all.some((s) => s.owned === null)).toBe(true);
    expect(all.some((s) => s.owned !== null)).toBe(true);

    // Within each group an owned card never sits below an unowned one that scores less than the boost above it.
    const groups = first.ok ? first.data.groups : [];
    for (const { suggestions } of groups) {
      for (let i = 1; i < suggestions.length; i++) {
        const [above, below] = [suggestions[i - 1]!, suggestions[i]!];
        if (below.owned && !above.owned) expect(above.score.total - below.score.total).toBeGreaterThanOrEqual(0.1);
      }
    }
  });

  it("'first' never flags cuts as not owned", async () => {
    const { apis, context } = await setup();
    const cut = await apis.recs.cut({ context: context({ ownership: { kind: 'account' }, ownershipMode: 'first' }) });
    expect(cut.ok && cut.data.suggestions.every((s) => !s.reasons.includes('NOT_OWNED'))).toBe(true);
  });
});

describe('mock add exclusions', () => {
  it('leaves out cards the player passed on, and offers the next ones instead', async () => {
    const { apis, context } = await setup();
    const ids = (r: Awaited<ReturnType<typeof apis.recs.add>>) =>
      r.ok ? r.data.groups.flatMap((g) => g.suggestions.map((s) => s.card.id)) : [];
    const before = ids(await apis.recs.add({ context: context() }));
    expect(before.length).toBeGreaterThan(0);
    const passed = before.slice(0, 2);
    const after = ids(await apis.recs.add({ context: context(), excludeCardIds: passed }));
    expect(after.some((id) => passed.includes(id))).toBe(false);
  });
});

describe('mock build', () => {
  it('builds from owned cards, accounts for every slot, and fills by value on request', async () => {
    const { apis, context } = await setup();
    const ownership = { kind: 'account' as const };
    const base = context({ ownership });
    const commanderOnly = { ...base, deck: { ...base.deck, cards: [] } };
    const owned = await apis.recs.build({ context: commanderOnly });
    expect(owned.ok).toBe(true);
    if (!owned.ok) return;
    const f = owned.data.feasibility;
    expect(f.filled + f.filledByValue + f.open).toBe(f.slots);
    expect(owned.data.groups.flatMap((g) => g.cards).every((c) => c.owned !== null && c.origin === 'pick')).toBe(true);

    const filled = await apis.recs.build({ context: commanderOnly, fill: 'value' });
    expect(filled.ok && filled.data.fillCost !== undefined && filled.data.feasibility.filledByValue > 0).toBe(true);
  });

  it('spends no more than the budget, as the real build does', async () => {
    const { apis, context } = await setup();
    const base = context({ budget: { cardCapUsd: 10, spendLeftUsd: 100 } });
    const r = await apis.recs.build({ context: { ...base, deck: { ...base.deck, cards: [] } } });
    if (!r.ok) throw new Error(r.error.message);
    const prices = r.data.groups.flatMap((g) => g.cards).map((c) => c.card.price?.usd ?? 0);
    expect(prices.length).toBeGreaterThan(0);
    expect(prices.every((usd) => usd <= 10)).toBe(true);
    expect(prices.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(100);
  });
});

describe('mock combos', () => {
  const chulane = () => idOf('Chulane, Teller of Tales');
  const ring = () => idOf('Sol Ring');
  const project = () => idOf('Guardian Project');
  const deckOf = (...ids: CardId[]) => ({
    commanders: [chulane()],
    cards: ids.map((cardId) => ({ cardId, quantity: 1, section: 'main' as const })),
  });

  it('offers the missing piece as "complete a combo", credited to Spellbook', async () => {
    const { apis, context } = await setup();
    const r = await apis.recs.add({ context: context({ deck: deckOf(ring()) }) });
    if (!r.ok) throw new Error(r.error.message);
    expect(r.data.combos).toHaveLength(1);
    expect(r.data.combos?.[0]).toMatchObject({ card: { id: project() }, pieceIds: [ring()], alsoNeeded: [], owned: null });
    expect(r.data.combos?.[0]?.url).toMatch(/^https:\/\/commanderspellbook\.com\/combo\//);
  });

  it('leaves it out once the piece is in the deck or skipped, and keeps cards to buy in owned-only mode', async () => {
    const { apis, context } = await setup();
    const both = await apis.recs.add({ context: context({ deck: deckOf(ring(), project()) }) });
    expect(both.ok && both.data.combos).toEqual([]);
    const skipped = await apis.recs.add({ context: context({ deck: deckOf(ring()) }), excludeCardIds: [project()] });
    expect(skipped.ok && skipped.data.combos).toEqual([]);
    const ownedOnly = await apis.recs.add({
      context: context({ deck: deckOf(ring()), ownership: { kind: 'session', catalogEpoch: 'mock-1', ownedCardIds: [ring()] } }),
    });
    expect(ownedOnly.ok && ownedOnly.data.combos?.map((c) => [c.card.id, c.owned])).toEqual([[project(), null]]);
    const owned = await apis.recs.add({
      context: context({ deck: deckOf(ring()), ownership: { kind: 'session', catalogEpoch: 'mock-1', ownedCardIds: [project()] } }),
    });
    expect(owned.ok && owned.data.combos?.[0]?.owned).toEqual({ quantity: 1 });
  });
});

describe('mock fix and stat choices (v35)', () => {
  it('hands Fix every main-deck card and cards to bring in that the deck does not hold', async () => {
    const { apis, analysis, context } = await setup();
    const result = await apis.recs.fix({ context: context() });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const main = analysis.deck.cards.filter((c) => c.section === 'main').map((c) => c.cardId);
    expect(result.data.pool.deck.map((c) => c.card.id).sort()).toEqual([...new Set(main)].sort());
    const held = new Set<number>([...analysis.deck.commanders, ...main]);
    expect(result.data.pool.ins.every((c) => !held.has(c.card.id) || c.card.typeLine.startsWith('Basic Land'))).toBe(true);
    expect(result.data.pool.ins.every((c) => c.score >= 0 && c.score <= 1 && c.card.roles !== undefined)).toBe(true);
  });

  it("limits the cards to bring in to the collection in 'only' mode", async () => {
    const { apis, context } = await setup();
    const result = await apis.recs.fix({ context: context({ ownership: { kind: 'account' } }) });
    expect(result.ok && result.data.pool.ins.every((c) => c.owned !== null || c.card.typeLine.startsWith('Basic Land'))).toBe(true);
  });

  it('makes a new deck once with the id it is given, and never publishes it on a repeat (v65)', async () => {
    const { apis, analysis } = await setup();
    const deckId = '6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b' as import('../ids').DeckId;
    const save = (isPublic: boolean) =>
      apis.actions.saveDeck({ deckId, isNew: true, name: isPublic ? 'Shown' : 'Hidden', deck: analysis.deck, isPublic });
    const mine = async () => {
      const decks = await apis.data.getMySavedDecks();
      return decks.filter((d) => d.id === deckId).map((d) => [d.name, d.isPublic]);
    };
    const first = await save(true);
    expect(first.ok && first.data.deckId).toBe(deckId);
    expect(await mine()).toEqual([['Shown', true]]);
    expect(await save(false)).toEqual(first);
    expect(await mine()).toEqual([['Hidden', false]]);
    await save(true);
    expect(await mine()).toEqual([['Shown', false]]);
  });

  it("keeps a saved deck's choices until a save replaces them", async () => {
    const { apis, analysis } = await setup();
    const saved = await apis.actions.saveDeck({ name: 'Deck', deck: analysis.deck, isPublic: true, statChoices: { curve: 'ignore' } });
    if (!saved.ok) throw new Error('save failed');
    const { deckId, code } = saved.data;
    const opened = await apis.actions.openSavedDeck({ code });
    expect(opened.ok && opened.data.statChoices).toEqual({ curve: 'ignore' });
    await apis.actions.saveDeck({ deckId, name: 'Deck', deck: analysis.deck, isPublic: true });
    const kept = await apis.actions.openSavedDeck({ code });
    expect(kept.ok && kept.data.statChoices).toEqual({ curve: 'ignore' });
    await apis.actions.saveDeck({ deckId, name: 'Deck', deck: analysis.deck, isPublic: true, statChoices: {} });
    const cleared = await apis.actions.openSavedDeck({ code });
    expect(cleared.ok && cleared.data.statChoices).toEqual({});
  });
});

describe('mock companion (T126)', () => {
  const withLurrus = (deck: RecContext['deck']): RecContext['deck'] => ({
    ...deck,
    cards: [...deck.cards, { cardId: idOf('Lurrus of the Dream-Den'), quantity: 1, section: 'companion' }],
  });
  const breaksLurrus = (c: { typeLine: string; manaValue: number }) =>
    /\b(Artifact|Creature|Enchantment|Planeswalker|Battle|Land)\b/.test(c.typeLine.split(' // ')[0]!) && c.manaValue > 2;

  it('keeps cards that break Lurrus out of adds, swaps and Fix, and cuts the ones in the deck first', async () => {
    const { apis, analysis, context } = await setup();
    const ctx = context({ deck: withLurrus(analysis.deck) });
    const adds = await apis.recs.add({ context: ctx, limitPerCategory: 50 });
    const swaps = await apis.recs.swap({ context: ctx, targetCardId: idOf('Mind Stone'), limit: 50 });
    const fix = await apis.recs.fix({ context: ctx });
    const cuts = await apis.recs.cut({ context: ctx, limit: 50 });
    if (!adds.ok || !swaps.ok || !fix.ok || !cuts.ok) throw new Error('mock recs failed');
    const added = adds.data.groups.flatMap((g) => g.suggestions.map((s) => s.card));
    expect(added.length).toBeGreaterThan(0);
    expect(added.some(breaksLurrus)).toBe(false);
    expect(swaps.data.suggestions.some((s) => breaksLurrus(s.card))).toBe(false);
    expect(fix.data.pool.ins.some((c) => breaksLurrus(c.card))).toBe(false);
    const rhystic = idOf('Rhystic Study');
    expect(fix.data.illegalIds).toContain(rhystic);
    const [first] = cuts.data.suggestions.filter((s) => s.reasons.includes('COMPANION_CONDITION'));
    expect(first?.card.id).toBe(rhystic);
    expect(first?.severity).toBe('mandatory');
  });

  it('changes nothing without a companion', async () => {
    const { apis, context } = await setup();
    const before = await apis.recs.add({ context: context(), limitPerCategory: 50 });
    if (!before.ok) throw new Error(before.error.message);
    expect(before.data.groups.flatMap((g) => g.suggestions).some((s) => breaksLurrus(s.card))).toBe(true);
  });
});
