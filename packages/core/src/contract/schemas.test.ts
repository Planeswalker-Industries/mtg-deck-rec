import { describe, expect, it } from 'vitest';
import {
  copyDeckInputSchema,
  MAX_ADD_EXCLUDE,
  MAX_BUDGET_USD,
  MAX_COLLECTION_ROWS_PER_CALL,
  MAX_DECK_ENTRIES,
  MAX_DECKLIST_CHARS,
  MAX_FEEDBACK_CHARS,
  MAX_OWNED_CARDS,
  MAX_REC_EVENTS_PER_CALL,
  MAX_CARD_COPIES,
  MAX_STAT_CHOICES,
  MAX_UPGRADES_LIMIT,
  MAX_VOTE_CANDIDATES_SHOWN,
  addInputSchema,
  castVoteInputSchema,
  deckBudgetSchema,
  deckTooLong,
  commanderRequestInputSchema,
  parseDeckInputSchema,
  parseInput,
  recContextSchema,
  recEventInputSchema,
  recEventsInputSchema,
  recordStepInputSchema,
  buildInputSchema,
  deckCoverageInputSchema,
  fixInputSchema,
  saveCollectionBatchInputSchema,
  saveDeckInputSchema,
  submitFeedbackInputSchema,
  reportClientErrorInputSchema,
  swapInputSchema,
  swapPairsInputSchema,
  upgradesInputSchema,
} from './schemas';
import { PLAYER_STEPS } from './steps';
import type { DeckInput } from './decks';
import type { CardId } from './ids';

const context = (overrides: Record<string, unknown> = {}) => ({
  deck: { commanders: [1], cards: [{ cardId: 2, quantity: 1, section: 'main' }] },
  bracket: 3,
  bracketSource: 'inferred',
  includeGameChangers: true,
  ...overrides,
});

describe('recContextSchema', () => {
  it('accepts a collection-less context and fills in ownership', () => {
    const r = parseInput(recContextSchema, context());
    expect(r.ok && r.data.ownership).toBeNull();
    expect(r.ok && r.data.deck.cards[0]?.cardId).toBe(2);
  });

  it('accepts session and account collections', () => {
    const session = parseInput(recContextSchema, context({ ownership: { kind: 'session', catalogEpoch: 'e1', ownedCardIds: [3, 4] } }));
    expect(session.ok && session.data.ownership).toEqual({ kind: 'session', catalogEpoch: 'e1', ownedCardIds: [3, 4] });
    const account = parseInput(recContextSchema, context({ ownership: { kind: 'account' } }));
    expect(account.ok && account.data.ownership?.kind).toBe('account');
  });

  it('rejects a bad bracket with a readable message and its field', () => {
    const r = parseInput(recContextSchema, context({ bracket: 6 }));
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error.code).toBe('VALIDATION');
    expect(r.error.message).toBe('Pick a bracket from 1 to 5.');
    expect(r.error.fieldErrors?.bracket).toEqual(['Pick a bracket from 1 to 5.']);
  });

  it('rejects three commanders and non-integer card ids', () => {
    expect(parseInput(recContextSchema, context({ deck: { commanders: [1, 2, 3], cards: [] } })).ok).toBe(false);
    expect(parseInput(recContextSchema, context({ deck: { commanders: [1.5], cards: [] } })).ok).toBe(false);
    expect(parseInput(recContextSchema, null).ok).toBe(false);
  });

  it('treats an oversized deck as too large, not merely invalid', () => {
    const cards = Array.from({ length: MAX_DECK_ENTRIES + 1 }, (_, i) => ({ cardId: i + 1, quantity: 1, section: 'main' }));
    const r = parseInput(recContextSchema, context({ deck: { commanders: [1], cards } }));
    expect(!r.ok && r.error.code).toBe('PAYLOAD_TOO_LARGE');
    expect(!r.ok && r.error.message).toBe('A deck can list at most 250 cards.');
    // A paste or an import refuses the same list with the same words, before any request sends it.
    expect(deckTooLong({ commanders: [1 as CardId], cards: cards as DeckInput['cards'] })).toEqual({
      code: 'PAYLOAD_TOO_LARGE',
      message: 'A deck can list at most 250 cards.',
    });
    expect(deckTooLong({ commanders: [1 as CardId], cards: cards.slice(0, MAX_DECK_ENTRIES) as DeckInput['cards'] })).toBeNull();
    expect(parseInput(recContextSchema, context({ deck: { commanders: [1], cards: cards.slice(0, MAX_DECK_ENTRIES) } })).ok).toBe(true);
  });

  it('keeps too many copies a validation error', () => {
    const r = parseInput(recContextSchema, context({ deck: { commanders: [1], cards: [{ cardId: 2, quantity: 999, section: 'main' }] } }));
    expect(!r.ok && r.error.code).toBe('VALIDATION');
  });
});

describe('deckCoverageInputSchema', () => {
  const deck = { commanders: [1], cards: [{ cardId: 2, quantity: 2, section: 'main' }] };
  const ownership = { kind: 'session', catalogEpoch: 'e1', ownedCardIds: [2, 3], quantities: [2, 4] };

  it('requires ownership and accepts aligned session quantities or an account deck id', () => {
    const session = parseInput(deckCoverageInputSchema, { deck, ownership });
    expect(session.ok && session.data.ownership).toEqual(ownership);
    expect(
      parseInput(deckCoverageInputSchema, { deck, ownership: { kind: 'account', deckId: '6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b' } }).ok,
    ).toBe(true);
    for (const missing of [undefined, null]) {
      const result = parseInput(deckCoverageInputSchema, { deck, ownership: missing });
      expect(!result.ok && result.error.code).toBe('VALIDATION');
    }
  });

  it('rejects malformed quantities, misalignment and invalid deck entries without changing existing limits', () => {
    for (const quantities of [[1], [0, 2], [1.5, 2], [MAX_CARD_COPIES + 1, 2]]) {
      const result = parseInput(deckCoverageInputSchema, { deck, ownership: { ...ownership, quantities } });
      expect(!result.ok && result.error.code).toBe('VALIDATION');
    }
    expect(
      parseInput(deckCoverageInputSchema, { deck: { ...deck, cards: [{ cardId: 2, quantity: 0, section: 'main' }] }, ownership }).ok,
    ).toBe(false);
    expect(parseInput(deckCoverageInputSchema, { deck, ownership: { kind: 'account', deckId: 'not-a-uuid' } }).ok).toBe(false);
  });

  it('keeps the deck and collection array bounds', () => {
    const tooManyCards = Array.from({ length: MAX_DECK_ENTRIES + 1 }, (_, i) => ({ cardId: i + 1, quantity: 1, section: 'main' }));
    const deckResult = parseInput(deckCoverageInputSchema, { deck: { ...deck, cards: tooManyCards }, ownership });
    expect(!deckResult.ok && deckResult.error.code).toBe('PAYLOAD_TOO_LARGE');
    const ids = Array.from({ length: MAX_OWNED_CARDS + 1 }, (_, i) => i + 1);
    const collectionResult = parseInput(deckCoverageInputSchema, { deck, ownership: { ...ownership, ownedCardIds: ids } });
    expect(!collectionResult.ok && collectionResult.error.code).toBe('PAYLOAD_TOO_LARGE');
  });
});

describe('action and route inputs', () => {
  it('requires a card to replace', () => {
    const r = parseInput(swapInputSchema, { context: context() });
    expect(!r.ok && r.error.message).toBe('Pick a card to replace.');
  });

  it('limits decklist text', () => {
    expect(parseInput(parseDeckInputSchema, { text: 'x'.repeat(MAX_DECKLIST_CHARS) }).ok).toBe(true);
    const tooLong = parseInput(parseDeckInputSchema, { text: 'x'.repeat(MAX_DECKLIST_CHARS + 1) });
    expect(!tooLong.ok && tooLong.error.code).toBe('PAYLOAD_TOO_LARGE');
    const notText = parseInput(parseDeckInputSchema, { text: 42 });
    expect(!notText.ok && notText.error.message).toBe('Send the decklist as text.');
  });

  it('takes cards to leave out of adds, within a limit', () => {
    const r = parseInput(addInputSchema, { context: context(), excludeCardIds: [5, 6] });
    expect(r.ok && r.data.excludeCardIds).toEqual([5, 6]);
    expect(parseInput(addInputSchema, { context: context() }).ok).toBe(true);
    expect(parseInput(addInputSchema, { context: context(), excludeCardIds: [0] }).ok).toBe(false);
    const tooMany = Array.from({ length: MAX_ADD_EXCLUDE + 1 }, (_, i) => i + 1);
    expect(parseInput(addInputSchema, { context: context(), excludeCardIds: tooMany }).ok).toBe(false);
  });

  it('takes one deck id to copy, built or not (v43)', () => {
    const id = '00000000-0000-4000-8000-000000000001';
    expect(parseInput(copyDeckInputSchema, { deckId: id }).ok).toBe(true);
    expect(parseInput(copyDeckInputSchema, { deckId: id, built: true }).ok).toBe(true);
    expect(parseInput(copyDeckInputSchema, { deckId: id, built: 'yes' }).ok).toBe(false);
    const bad = parseInput(copyDeckInputSchema, { deckId: 'not-a-deck' });
    expect(!bad.ok && bad.error.message).toBe('That deck is not valid.');
    expect(parseInput(copyDeckInputSchema, {}).ok).toBe(false);
  });

  it('accepts only numeric lookup ids', () => {
    expect(parseInput(commanderRequestInputSchema, { requestId: '12' }).ok).toBe(true);
    expect(parseInput(commanderRequestInputSchema, { requestId: '12; drop' }).ok).toBe(false);
  });
});

describe('castVoteInputSchema', () => {
  const uuid = '0000579f-7b35-4ed3-b44c-db2a538066fe';
  const vote = (overrides: Record<string, unknown> = {}) => ({ targetCardId: 10, replacementCardId: 11, value: 1, ...overrides });
  const swipe = (overrides: Record<string, unknown> = {}) => ({
    source: 'deck',
    sessionId: uuid,
    commanderIds: [1],
    position: 0,
    shownCardIds: [11, 12],
    matchedTagIds: [uuid],
    ...overrides,
  });

  it('accepts a plain vote, a cleared vote and a vote with what the voter saw', () => {
    expect(parseInput(castVoteInputSchema, vote()).ok).toBe(true);
    expect(parseInput(castVoteInputSchema, vote({ value: 0, commanderKeyId: 7 })).ok).toBe(true);
    const r = parseInput(castVoteInputSchema, vote({ value: -1, context: swipe({ source: 'rater', commanderIds: [] }) }));
    expect(r.ok && r.data.context?.source).toBe('rater');
  });

  it('rejects a card replacing itself, other vote values and bad sittings or tags', () => {
    const self = parseInput(castVoteInputSchema, vote({ replacementCardId: 10 }));
    expect(!self.ok && self.error.message).toBe("A card can't replace itself.");
    expect(parseInput(castVoteInputSchema, vote({ value: 2 })).ok).toBe(false);
    expect(parseInput(castVoteInputSchema, vote({ context: swipe({ sessionId: 'abc' }) })).ok).toBe(false);
    expect(parseInput(castVoteInputSchema, vote({ context: swipe({ matchedTagIds: ['not-a-tag'] }) })).ok).toBe(false);
    expect(parseInput(castVoteInputSchema, vote({ context: swipe({ commanderIds: [1, 2, 3] }) })).ok).toBe(false);
    expect(parseInput(castVoteInputSchema, vote({ context: swipe({ source: 'bot' }) })).ok).toBe(false);
  });

  it('treats too many shown candidates as too large', () => {
    const shownCardIds = Array.from({ length: MAX_VOTE_CANDIDATES_SHOWN + 1 }, (_, i) => i + 1);
    const r = parseInput(castVoteInputSchema, vote({ context: swipe({ shownCardIds }) }));
    expect(!r.ok && r.error.code).toBe('PAYLOAD_TOO_LARGE');
  });
});

describe('saveCollectionBatchInputSchema', () => {
  const row = (overrides: Record<string, unknown> = {}) => ({
    rowNo: 1,
    printingId: '0000579f-7b35-4ed3-b44c-db2a538066fe',
    cardId: 7,
    finish: 'foil',
    condition: 'NM',
    lang: 'en',
    quantity: 2,
    via: 'scryfall_id',
    ...overrides,
  });
  const batch = (overrides: Record<string, unknown> = {}) => ({
    importId: null,
    sourceApp: 'text',
    mode: 'merge',
    rows: [row()],
    final: true,
    ...overrides,
  });

  it('accepts a first batch and a follow-up with an import id', () => {
    expect(parseInput(saveCollectionBatchInputSchema, batch()).ok).toBe(true);
    expect(
      parseInput(saveCollectionBatchInputSchema, batch({ importId: '42', rows: [row({ printingId: null, via: 'name_only' })] })).ok,
    ).toBe(true);
  });

  it('rejects bad import ids, printings, finishes and quantities', () => {
    expect(parseInput(saveCollectionBatchInputSchema, batch({ importId: '42 or 1=1' })).ok).toBe(false);
    expect(parseInput(saveCollectionBatchInputSchema, batch({ rows: [row({ printingId: 'not-a-uuid' })] })).ok).toBe(false);
    expect(parseInput(saveCollectionBatchInputSchema, batch({ rows: [row({ finish: 'gold' })] })).ok).toBe(false);
    expect(parseInput(saveCollectionBatchInputSchema, batch({ rows: [row({ quantity: 0 })] })).ok).toBe(false);
    expect(parseInput(saveCollectionBatchInputSchema, batch({ mode: 'append' })).ok).toBe(false);
  });

  const token = (overrides: Record<string, unknown> = {}) => ({
    rowNo: 2,
    tokenPrintingId: '7b7f2e3a-ec43-4408-affd-a09338566ce3',
    finish: 'nonfoil',
    condition: 'NM',
    lang: 'en',
    quantity: 1,
    ...overrides,
  });

  it('takes tokens beside the cards, each with its printing', () => {
    expect(parseInput(saveCollectionBatchInputSchema, batch({ tokens: [token()] })).ok).toBe(true);
    expect(parseInput(saveCollectionBatchInputSchema, batch({ tokens: [token({ tokenPrintingId: null })] })).ok).toBe(false);
    expect(parseInput(saveCollectionBatchInputSchema, batch({ tokens: [token({ quantity: 0 })] })).ok).toBe(false);
  });

  it('counts cards and tokens together against the cap', () => {
    const rows = Array.from({ length: MAX_COLLECTION_ROWS_PER_CALL }, (_, i) => row({ rowNo: i }));
    expect(parseInput(saveCollectionBatchInputSchema, batch({ rows, tokens: [] })).ok).toBe(true);
    expect(parseInput(saveCollectionBatchInputSchema, batch({ rows, tokens: [token()] })).ok).toBe(false);
  });

  it('treats more than 2,000 rows as too large', () => {
    const rows = Array.from({ length: MAX_COLLECTION_ROWS_PER_CALL + 1 }, (_, i) => row({ rowNo: i }));
    const r = parseInput(saveCollectionBatchInputSchema, batch({ rows }));
    expect(!r.ok && r.error.code).toBe('PAYLOAD_TOO_LARGE');
  });
});

const event = (overrides: Record<string, unknown> = {}) => ({
  kind: 'shown',
  mode: 'add',
  batchId: '6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b',
  cardIds: [11, 12, 13],
  commanderIds: [1],
  bracket: 3,
  collection: 'none',
  ...overrides,
});

describe('recEventInputSchema (T065)', () => {
  it('accepts a list shown and a decision on one of its cards', () => {
    expect(parseInput(recEventInputSchema, event()).ok).toBe(true);
    expect(
      parseInput(recEventInputSchema, event({ kind: 'accepted', cardIds: [12], position: 1, components: { corpus: 0.8, deck: null } })).ok,
    ).toBe(true);
  });

  it('refuses a decision without a position or with several cards, and a list with one', () => {
    expect(parseInput(recEventInputSchema, event({ kind: 'declined', cardIds: [12] })).ok).toBe(false);
    expect(parseInput(recEventInputSchema, event({ kind: 'accepted', position: 0 })).ok).toBe(false);
    expect(parseInput(recEventInputSchema, event({ position: 0 })).ok).toBe(false);
    expect(parseInput(recEventInputSchema, event({ components: { made_up: 1 }, kind: 'accepted', cardIds: [11], position: 0 })).ok).toBe(
      false,
    );
  });
});

describe('recordStepInputSchema', () => {
  it('takes every counted step', () => {
    for (const step of PLAYER_STEPS) expect(parseInput(recordStepInputSchema, { step, fromDiscovery: false }).ok).toBe(true);
  });

  it('refuses an unknown step or a missing flag', () => {
    expect(parseInput(recordStepInputSchema, { step: 'deck_deleted', fromDiscovery: false }).ok).toBe(false);
    expect(parseInput(recordStepInputSchema, { step: 'deck_saved' }).ok).toBe(false);
  });

  it('keeps nothing else it is sent', () => {
    const parsed = parseInput(recordStepInputSchema, { step: 'deck_saved', fromDiscovery: true, commanderId: 4, signedIn: true });
    expect(parsed).toEqual({ ok: true, data: { step: 'deck_saved', fromDiscovery: true } });
  });
});

describe('recEventsInputSchema', () => {
  const accepted = (position: number, overrides: Record<string, unknown> = {}) =>
    event({ kind: 'accepted', mode: 'build', cardIds: [100 + position], position, ...overrides });

  it('takes a batch of decisions sharing one batch id', () => {
    expect(parseInput(recEventsInputSchema, { events: [0, 1, 2].map((p) => accepted(p)) }).ok).toBe(true);
  });

  it('refuses an empty list or one past the cap', () => {
    expect(parseInput(recEventsInputSchema, { events: [] }).ok).toBe(false);
    const tooMany = Array.from({ length: MAX_REC_EVENTS_PER_CALL + 1 }, (_, p) => accepted(p % 100));
    expect(parseInput(recEventsInputSchema, { events: tooMany }).ok).toBe(false);
  });

  it('refuses events from different batches', () => {
    const other = accepted(1, { batchId: '7a2b3c4d-5e6f-4a70-8b8c-9d0e1f2a3b4c' });
    expect(parseInput(recEventsInputSchema, { events: [accepted(0), other] }).ok).toBe(false);
  });
});

describe('swapPairsInputSchema (v63)', () => {
  it('takes a deck, a purpose and the swaps so far', () => {
    expect(parseInput(swapPairsInputSchema, { context: context(), purpose: 'upgrades' }).ok).toBe(true);
    const swapped = [{ targetId: 1, replacementId: 2 }];
    expect(parseInput(swapPairsInputSchema, { context: context(), purpose: 'swap', swapped }).ok).toBe(true);
  });

  it('refuses another purpose or a half swap', () => {
    expect(parseInput(swapPairsInputSchema, { context: context(), purpose: 'both' }).ok).toBe(false);
    expect(parseInput(swapPairsInputSchema, { context: context() }).ok).toBe(false);
    expect(parseInput(swapPairsInputSchema, { context: context(), purpose: 'swap', swapped: [{ targetId: 1 }] }).ok).toBe(false);
  });
});

describe('upgradesInputSchema (v40)', () => {
  it('takes a context and a limit up to the cap', () => {
    expect(parseInput(upgradesInputSchema, { context: context() }).ok).toBe(true);
    expect(parseInput(upgradesInputSchema, { context: context(), limit: MAX_UPGRADES_LIMIT }).ok).toBe(true);
  });

  it('refuses a limit past the cap', () => {
    expect(parseInput(upgradesInputSchema, { context: context(), limit: MAX_UPGRADES_LIMIT + 1 }).ok).toBe(false);
  });
});

describe('buildInputSchema (T063)', () => {
  it('takes a context and an optional fill', () => {
    expect(parseInput(buildInputSchema, { context: context(), fill: 'value' }).ok).toBe(true);
    expect(parseInput(buildInputSchema, { context: context(), fill: 'everything' }).ok).toBe(false);
  });
});

describe('fix, buyFor and stat choices (v35)', () => {
  const manyLines = Array.from({ length: MAX_STAT_CHOICES + 1 }, (_, i) => `line-${i}`);

  it('accepts a fix request, with or without lines opened to buying', () => {
    expect(parseInput(fixInputSchema, { context: context() }).ok).toBe(true);
    const buying = parseInput(fixInputSchema, { context: context({ buyFor: ['creature', 'sources:U'] }) });
    expect(buying.ok && buying.data.context.buyFor).toEqual(['creature', 'sources:U']);
    expect(parseInput(fixInputSchema, {}).ok).toBe(false);
  });

  it('refuses empty, long or too many line keys', () => {
    expect(parseInput(recContextSchema, context({ buyFor: [''] })).ok).toBe(false);
    expect(parseInput(recContextSchema, context({ buyFor: ['x'.repeat(65)] })).ok).toBe(false);
    expect(parseInput(recContextSchema, context({ buyFor: manyLines })).ok).toBe(false);
  });

  it("saves a deck with the player's choices, or without any", () => {
    const deck = { name: 'Deck', deck: { commanders: [1], cards: [] }, isPublic: true };
    expect(parseInput(saveDeckInputSchema, deck).ok).toBe(true);
    const chosen = parseInput(saveDeckInputSchema, { ...deck, statChoices: { curve: 'ignore', 'sources:B': 'buy' } });
    expect(chosen.ok && chosen.data.statChoices).toEqual({ curve: 'ignore', 'sources:B': 'buy' });
    expect(parseInput(saveDeckInputSchema, { ...deck, statChoices: { curve: 'skip' } }).ok).toBe(false);
    expect(parseInput(saveDeckInputSchema, { ...deck, statChoices: Object.fromEntries(manyLines.map((l) => [l, 'ignore'])) }).ok).toBe(
      false,
    );
  });

  it('takes a new deck only with the id made for it (v65)', () => {
    const deck = { name: 'Deck', deck: { commanders: [1], cards: [] }, isPublic: true };
    const deckId = '6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b';
    const made = parseInput(saveDeckInputSchema, { ...deck, deckId, isNew: true });
    expect(made.ok && made.data).toMatchObject({ deckId, isNew: true });
    expect(parseInput(saveDeckInputSchema, { ...deck, isNew: true }).ok).toBe(false);
    expect(parseInput(saveDeckInputSchema, { ...deck, deckId, isNew: false }).ok).toBe(false);
    const open = parseInput(saveDeckInputSchema, { ...deck, deckId });
    expect(open.ok && 'isNew' in open.data).toBe(false);
  });

  it("takes the app's and the player's cards only from the deck, never one card in both (v54)", () => {
    const deck = { name: 'Deck', deck: { commanders: [1], cards: [{ cardId: 2, quantity: 1, section: 'main' }] }, isPublic: true };
    const marked = parseInput(saveDeckInputSchema, { ...deck, appPlaced: [2] });
    expect(marked.ok && marked.data.appPlaced).toEqual([2]);
    expect(parseInput(saveDeckInputSchema, { ...deck, appPlaced: [] }).ok).toBe(true);
    expect(parseInput(saveDeckInputSchema, { ...deck, appPlaced: [3] }).ok).toBe(false);
    expect(parseInput(saveDeckInputSchema, { ...deck, appPlaced: Array.from({ length: MAX_DECK_ENTRIES + 1 }, () => 2) }).ok).toBe(false);
    expect(parseInput(saveDeckInputSchema, { ...deck, playerChosen: [2] }).ok).toBe(true);
    expect(parseInput(saveDeckInputSchema, { ...deck, playerChosen: [3] }).ok).toBe(false);
    expect(parseInput(saveDeckInputSchema, { ...deck, appPlaced: [2], playerChosen: [2] }).ok).toBe(false);
  });
});

describe('budgets (v37)', () => {
  it('accepts a card cap, a spend of 0, or both', () => {
    const cap = parseInput(recContextSchema, context({ budget: { cardCapUsd: 5 } }));
    expect(cap.ok && cap.data.budget).toEqual({ cardCapUsd: 5 });
    const spent = parseInput(recContextSchema, context({ budget: { spendLeftUsd: 0 } }));
    expect(spent.ok && spent.data.budget).toEqual({ spendLeftUsd: 0 });
    expect(parseInput(deckBudgetSchema, { cardCapUsd: 2.5, spendUsd: MAX_BUDGET_USD }).ok).toBe(true);
  });

  it('reads an empty budget as none', () => {
    const empty = parseInput(recContextSchema, context({ budget: {} }));
    expect(empty.ok && empty.data.budget).toBeUndefined();
    const none = parseInput(deckBudgetSchema, {});
    expect(none.ok && none.data).toBeUndefined();
  });

  it('saves a deck with a budget, keeps an empty one to clear the stored one, and leaves an absent one out', () => {
    const deck = { name: 'Deck', deck: { commanders: [1], cards: [] }, isPublic: true };
    const set = parseInput(saveDeckInputSchema, { ...deck, budget: { cardCapUsd: 5 } });
    expect(set.ok && set.data.budget).toEqual({ cardCapUsd: 5 });
    const cleared = parseInput(saveDeckInputSchema, { ...deck, budget: {} });
    expect(cleared.ok && cleared.data.budget).toEqual({});
    const kept = parseInput(saveDeckInputSchema, deck);
    expect(kept.ok && 'budget' in kept.data).toBe(false);
    expect(parseInput(saveDeckInputSchema, { ...deck, budget: { spendUsd: -1 } }).ok).toBe(false);
  });

  it('refuses negative, non-finite or over-bound amounts', () => {
    for (const bad of [-1, Number.NaN, Number.POSITIVE_INFINITY, MAX_BUDGET_USD + 1, '5']) {
      expect(parseInput(recContextSchema, context({ budget: { cardCapUsd: bad } })).ok).toBe(false);
      expect(parseInput(recContextSchema, context({ budget: { spendLeftUsd: bad } })).ok).toBe(false);
      expect(parseInput(deckBudgetSchema, { spendUsd: bad }).ok).toBe(false);
    }
  });
});

describe('submitFeedbackInputSchema', () => {
  it('takes a message and a site path, trimming the message', () => {
    const parsed = parseInput(submitFeedbackInputSchema, { message: '  Hello  ', pagePath: '/decks/atraxa/abcd1234' });
    expect(parsed).toEqual({ ok: true, data: { message: 'Hello', pagePath: '/decks/atraxa/abcd1234' } });
  });

  it('refuses a blank message and treats a long one as too large', () => {
    expect(parseInput(submitFeedbackInputSchema, { message: '   ', pagePath: '/' }).ok).toBe(false);
    const long = parseInput(submitFeedbackInputSchema, { message: 'x'.repeat(MAX_FEEDBACK_CHARS + 1), pagePath: '/' });
    expect(!long.ok && long.error.code).toBe('PAYLOAD_TOO_LARGE');
  });

  it('refuses a full URL, a query string or a fragment as the page', () => {
    for (const pagePath of ['https://example.com/', '/deck?d=abc', '/privacy#credits', 'decks', '/a b']) {
      expect(parseInput(submitFeedbackInputSchema, { message: 'Hi', pagePath }).ok, pagePath).toBe(false);
    }
  });
});

describe('reportClientErrorInputSchema', () => {
  const report = { area: 'window.error', message: 'x is not a function', pagePath: '/deck' };

  it('takes a report and cuts a long message short instead of refusing it', () => {
    const parsed = parseInput(reportClientErrorInputSchema, {
      ...report,
      message: `  ${'y'.repeat(5_000)}  `,
      context: { rows: 3, ok: true },
    });
    expect(parsed.ok && parsed.data.message.length).toBe(2_000);
  });

  it('refuses what a ticket cannot hold', () => {
    for (const bad of [
      { ...report, area: 'has spaces' },
      { ...report, pagePath: '/deck?list=Sol+Ring' },
      { ...report, message: '   ' },
      { ...report, context: { deck: { cards: [] } } },
      { ...report, context: Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`k${i}`, i])) },
    ]) {
      expect(parseInput(reportClientErrorInputSchema, bad).ok, JSON.stringify(bad).slice(0, 80)).toBe(false);
    }
  });
});
