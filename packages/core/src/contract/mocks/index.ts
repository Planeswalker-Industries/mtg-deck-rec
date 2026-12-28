import type { FavoriteKind, TagAdminRow } from '../account';
import type { CardDetail, CardRules, CardSummary, TagRef } from '../cards';
import { parseSearch, type SearchNode } from '../../search/query';
import type {
  CollectionArt,
  CollectionEntry,
  CollectionPrintingCopies,
  CollectionPrintingDetail,
  CollectionSharing,
  PrintingChoice,
  ResolvedCollectionRow,
  ResolvedTokenRow,
  UnresolvedCollectionRow,
} from '../collection';
import type {
  CommanderKeyRef,
  DeckAnalysis,
  DeckCardEntry,
  DeckInput,
  DeckIssue,
  DeckSection,
  ParsedLine,
  ResolvedLine,
  SavedDeckSummary,
  StatChoices,
  StatTargets,
} from '../decks';
import type { ApiError, Result } from '../errors';
import type { CommanderMatch } from '../discover';
import type { AffiliateStore, PricedStore, StorePrices } from '../shop';
import type { Bracket, CardId, CommanderKeyId, DeckId, TagId } from '../ids';
import type {
  AddResult,
  AddSuggestion,
  BuildCard,
  BuildResult,
  CardCategory,
  ComboSuggestion,
  CorpusEvidence,
  CostDelta,
  CutReason,
  CutResult,
  CutSuggestion,
  FixCard,
  FixResult,
  OwnershipInput,
  RecContext,
  ScoreBreakdown,
  ScoreComponent,
  SwapResult,
  SwapMatch,
  SwapSuggestion,
  TagMatch,
  VoteSummary,
} from '../recs';
import type { CommanderRequest, CommanderRequestStatus } from '../commander-requests';
import type { ActionsApi, CatalogApi, DataApi, RecsApi } from '../transport';
import { ownedFirst, ownedOnly, rankKey } from '../../scoring/owned';
import { buyList } from '../../scoring/rank';
import { DEFAULT_UPGRADES_LIMIT, pickUpgrades } from '../../shop/upgrades';
import { effectiveCapUsd, withinBudget } from '../../scoring/budget';
import { storePricing, TCGPLAYER_PRICING, tcgplayerPriceOf, type Pricing } from '../../shop/store-pricing';
import { cardTypes } from '../../scoring/add';
import { canBeCommander } from '../../formats/commander/eligibility';
import { COMMANDER_DECK_SIZE, needsCommanderPick } from '../../formats/commander/validate';
import { companionBreaks, companionRule, companionTest, type CompanionCardFacts } from '../../formats/commander/companion';
import { CURVE_TOP_MANA_VALUE } from '../../journey/deck-stats';
import { deckSaveRows } from '../../journey/builder';
import { deckBeforeSwapped, PAIR_LIMITS, pairTargets, pairUp } from '../../journey/swap-pairs';
import { SHARE_SITE_NAMES, shareLink } from '../../parse/deck-links';
import { decklistText } from '../../parse/decklist-export';
import { isOrdinaryHeading } from '../../parse/headings';
import { cardQuantity, setCardQuantity } from '../../collection/edit';
import { deckCoverage, sessionCopies, tokenEntries, type CollectionCopies } from '../../collection';
import { deckCoverageInputSchema, deckTooLong, MAX_COLLECTION_ROWS_PER_CALL, parseInput } from '../schemas';
import {
  frontFaceName,
  MOCK_AS_OF,
  MOCK_COMMANDER_ID,
  mockCardTags,
  mockCards,
  mockDecklistText,
  mockTagParent,
  mockTags,
  mockToken,
} from './fixtures';

export * from './fixtures';

export interface MockApis {
  recs: RecsApi;
  actions: ActionsApi;
  catalog: CatalogApi;
  data: DataApi;
}

/** Deck stats' roles in the mock app: ids are made up; labels match `deck_role_targets`. */
const MOCK_ROLES = [
  { roleId: 'mock-ramp', label: 'Ramp', target: 10 },
  { roleId: 'mock-card-advantage', label: 'Card advantage', target: 10 },
  { roleId: 'mock-removal', label: 'Removal', target: 9 },
  { roleId: 'mock-protection', label: 'Protection', target: 5 },
];
/** The one role the mock app knows its cards for, so the one line a mock collection build can report short (T089). */
const MOCK_RAMP_ROLE = 'mock-ramp';
/** Sample cards that count as ramp in the mock app. */
const MOCK_RAMP_NAMES = new Set(['Sol Ring', 'Arcane Signet', 'Cultivate', "Kodama's Reach", 'Rampant Growth', 'Command Tower']);

const MOCK_TYPE_TARGETS: StatTargets['types'] = [
  { cardType: 'creature', label: 'Creatures', target: 26 },
  { cardType: 'instant', label: 'Instants', target: 10 },
  { cardType: 'sorcery', label: 'Sorceries', target: 8 },
  { cardType: 'artifact', label: 'Artifacts', target: 12 },
  { cardType: 'enchantment', label: 'Enchantments', target: 6 },
  { cardType: 'planeswalker', label: 'Planeswalkers', target: 1 },
];

/** A mock bracket group (T143): its land count and curve, the rest as the overall targets, so a bracket change shows. */
const mockGroup = (label: string, lands: number, curve: number[]): NonNullable<StatTargets['groups']>['low'] => ({
  source: 'typical',
  label,
  lands,
  basicLands: 20,
  roles: MOCK_ROLES,
  curve,
  types: MOCK_TYPE_TARGETS,
});

const MOCK_STAT_TARGETS: StatTargets = {
  source: 'typical',
  label: 'Typical decks',
  lands: 36,
  basicLands: 20,
  roles: MOCK_ROLES,
  curve: [0, 9, 13, 12, 8, 6, 3, 2],
  types: MOCK_TYPE_TARGETS,
  groups: {
    low: mockGroup('Typical decks at brackets 1–2', 37, [0, 7, 12, 12, 9, 7, 4, 3]),
    mid: mockGroup('Typical decks at bracket 3', 36, [0, 9, 13, 12, 8, 6, 3, 2]),
    high: mockGroup('Typical decks at brackets 4–5', 34, [0, 12, 15, 12, 7, 4, 2, 1]),
    cedh: mockGroup('Typical tournament decks', 30, [0, 18, 17, 10, 5, 2, 1, 0]),
  },
  colourSourceCap: null,
  bracketLimits: {
    massLandDenialFromBracket: 4,
    maxExtraTurnCards: { '1': 0, '2': 2, '3': 2 },
    extraTurnLoopResults: ['Infinite turns'],
    extraTurnLoopFromBracket: 4,
    gameChangerLimits: { '1': 0, '2': 0, '3': 3, '4': 6 },
    categoryLimits: { permanent_fast_mana: { '1': 0, '2': 0, '3': 0, '4': 3 } },
    twoCardComboFromBracket: 4,
    gameChangerCategories: [
      { key: 'disruption', name: 'Disruption', cardIds: [] },
      { key: 'tutors', name: 'Tutors', cardIds: [] },
      { key: 'resource_advantage', name: 'Resource Advantage', cardIds: [] },
      { key: 'permanent_fast_mana', name: 'Permanent Fast Mana', cardIds: [] },
      { key: 'combo_pieces', name: 'Combo Pieces', cardIds: [] },
    ],
  },
};

const mockCardRoles = (cards: readonly { id: number; name: string }[]): Record<number, string[]> =>
  Object.fromEntries(cards.filter((c) => MOCK_RAMP_NAMES.has(c.name)).map((c) => [c.id, ['mock-ramp']]));
/** A suggestion's card with the roles the server would have sent. */
const withMockRoles = (card: CardSummary): CardSummary => ({ ...card, roles: MOCK_RAMP_NAMES.has(card.name) ? ['mock-ramp'] : [] });

const MOCK_DECK_COUNT = 1204;
/** Mock store prices against the card's TCGplayer one: Card Kingdom a little dearer, Mana Pool a little lower. */
const MOCK_CARD_KINGDOM_FACTOR = 1.1;
const MOCK_MANA_POOL_FACTOR = 0.9;
/** Mana Pool lacks every card whose id is a multiple of this. */
const MOCK_MANA_POOL_GAP = 7;
/** Store prices round to whole cents. */
const CENTS = 100;
const MOCK_ACCOUNT_OWNED = new Set<number>([2, 3, 5, 9, 12, 16, 17]);

/** A card's mock price at a store, from its TCGplayer one; undefined when the store lacks it. */
function mockStoreUsd(store: PricedStore, card: CardSummary): number | undefined {
  const usd = tcgplayerPriceOf(card.price)?.usd;
  if (usd === undefined || (store === 'manapool' && card.id % MOCK_MANA_POOL_GAP === 0)) return undefined;
  const factor = store === 'cardkingdom' ? MOCK_CARD_KINGDOM_FACTOR : MOCK_MANA_POOL_FACTOR;
  return Math.round(usd * factor * CENTS) / CENTS;
}

/** What a mock request prices its cards at, as the server does (`RecContext.store`). */
function mockPricing(store: PricedStore | undefined): Pricing {
  if (!store) return TCGPLAYER_PRICING;
  const usd = new Map(
    mockCards.flatMap((card): [number, number][] => {
      const listed = mockStoreUsd(store, card);
      return listed === undefined ? [] : [[card.id, listed]];
    }),
  );
  return storePricing(store, { asOf: MOCK_AS_OF, usd });
}
/** Mock play-rate score below which a card is a severe misfit (mandatory cut), so the mock deck has some to deal. */
const MOCK_SEVERE_SYNERGY_SCORE = 0.2;
/** Mock stand-in for app_config.ownership.firstBoost: how far an owned card moves up in 'first' mode. */
const MOCK_OWNED_FIRST_BOOST = 0.1;
/** As app_config.scoring.swap.ladderMinSuggestions and slotManaValueRange (T088). */
const MOCK_LADDER_MIN = 3;
const MOCK_SLOT_MANA_VALUE_RANGE = 1;
/** The buy list's settings, as `app_config.scoring.collection` starts them (a shorter list, for the mock catalog). */
const MOCK_BUY_LIST = { buyMargin: 0.05, priceFloorUsd: 0.25, buyListSize: 5 };
/** Owned cards that make a commander stand out in mock Discover: the mock catalog is small. */
const MOCK_STANDS_OUT_CARDS = 3;
/** Weakest deck cards mock upgrades scan, fewer than the route's: the mock catalog is small. */
const MOCK_UPGRADE_TARGET_SCAN = 8;
/** Lands a mock build aims for, about what Commander decks run (`app_config.scoring.build` holds the real counts). */
const MOCK_BUILD_LANDS = 36;
/**
 * The mock catalog has no tournament data, so builds at 4 and 5 read power from price: a card's mock cEDH rate is its
 * price over this, capped at 1. Only those brackets read it, so builds at 2 and 3 keep the rules-only estimate other
 * tests use.
 */
const MOCK_POWER_PRICE_USD = 50;
/** The lift cards a mock build that reads power offers. */
const MOCK_LIFT_CARDS = 3;
/** The brackets whose mock builds read power, so they land under them: 4 with a fix to offer, 5 with its notice. */
const MOCK_POWER_BRACKETS = new Set<number>([4, 5]);
/**
 * Stand-in Commander Spellbook combos over fixture cards (not real combos), so mock Add has "complete a combo" entries
 * to show: one usually to buy, one a collection usually holds (Swan Song). Bracket 2 so every estimate (2–4) allows
 * them; results best first, as the server sends them.
 */
const MOCK_COMBOS = [
  { id: 'mock-combo-1', pieces: ['Sol Ring', 'Guardian Project'], results: ['Draw cards'], minBracket: 2 as Bracket },
  {
    id: 'mock-combo-2',
    pieces: ['Counterspell', 'Swan Song'],
    results: ['Win the game', 'Infinite colorless mana'],
    minBracket: 2 as Bracket,
  },
];
const WEIGHTS: Record<ScoreComponent, number> = {
  tag: 0.4,
  manaValue: 0.1,
  staple: 0.2,
  corpus: 0.2,
  votes: 0.1,
  role: 0,
  curve: 0,
  deck: 0,
  mana: 0,
};
const COMPONENTS: ScoreComponent[] = ['tag', 'manaValue', 'staple', 'corpus', 'votes', 'role', 'curve', 'deck', 'mana'];

const byId = new Map<number, CardSummary>(mockCards.map((c) => [c.id, c]));

/** A saved deck's companion for its summary, spread in: empty when it has none. */
const companionOf = (deck: DeckInput): { companion?: CardSummary } => {
  const entry = deck.cards.find((c) => c.section === 'companion');
  const card = entry ? byId.get(entry.cardId) : undefined;
  return card ? { companion: card } : {};
};
const byName = new Map<string, CardSummary>(
  mockCards.flatMap((c) => [[c.name.toLowerCase(), c] as const, [frontFaceName(c.name).toLowerCase(), c] as const]),
);

class MockNotFound extends Error {}

const ok = <T>(data: T): Result<T> => ({ ok: true, data });
const fail = (code: ApiError['code'], message: string): Result<never> => ({ ok: false, error: { code, message } });
const wait = <T>(value: T, ms: number) => new Promise<T>((resolve) => setTimeout(() => resolve(value), ms));
const round = (n: number) => Math.round(n * 100) / 100;
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

const getCard = (id: number): CardSummary => {
  const card = byId.get(id);
  if (!card) throw new MockNotFound(`Unknown card id ${id}`);
  return card;
};

const withinIdentity = (card: CardSummary, identity: string) => [...card.colorIdentity].every((color) => identity.includes(color));

/**
 * The mock's reading of a code search: names, types, color identity and mana value. The mock cards carry too little
 * for the rest, which match every card.
 */
function mockMatches(card: CardSummary, node: SearchNode): boolean {
  if ('op' in node) {
    if (node.op === 'not') return !mockMatches(card, node.of);
    return node.op === 'and' ? node.of.every((child) => mockMatches(card, child)) : node.of.some((child) => mockMatches(card, child));
  }
  switch (node.f) {
    case 'name':
      return node.exact ? card.name.toLowerCase() === node.v : card.name.toLowerCase().includes(node.v);
    case 'type':
      return card.typeLine.toLowerCase().includes(node.v);
    case 'identity':
      return node.cmp !== '<=' || [...card.colorIdentity].every((color) => (node.v & (1 << 'WUBRG'.indexOf(color))) !== 0);
    case 'mv':
      return node.cmp === '<=' ? card.manaValue <= node.v : node.cmp === '>=' ? card.manaValue >= node.v : card.manaValue === node.v;
    default:
      return true;
  }
}

const unionIdentity = (cards: CardSummary[]) => [...'WUBRG'].filter((color) => cards.some((c) => c.colorIdentity.includes(color))).join('');

const isBasicLand = (card: CardSummary) => card.typeLine.startsWith('Basic Land');
// Mock cards carry no rules text or power and toughness, so only the type line decides here.
const isCommanderEligible = (card: CardSummary) =>
  canBeCommander({ frontTypeLine: card.typeLine.split(' // ')[0] ?? '', oracleText: '', frontPower: null, frontToughness: null });

const categoryOf = (typeLine: string): CardCategory => {
  const order: CardCategory[] = ['land', 'creature', 'planeswalker', 'battle', 'instant', 'sorcery', 'artifact', 'enchantment'];
  const lower = typeLine.toLowerCase();
  return order.find((c) => lower.includes(c)) ?? 'artifact';
};

const corpusFor = (id: number): CorpusEvidence => {
  const inclusionRate = (((id * 37) % 60) + 5) / 100;
  return {
    scope: 'commander',
    decksWith: Math.round(inclusionRate * MOCK_DECK_COUNT),
    commanderDeckCount: MOCK_DECK_COUNT,
    inclusionRate,
    synergy: round(inclusionRate - 0.2),
    limited: false,
  };
};

const corpusScore = (e: CorpusEvidence) =>
  round(clamp(0.6 * (0.5 + 0.5 * clamp(e.synergy / 0.3, -1, 1)) + 0.4 * Math.sqrt(e.inclusionRate), 0, 1));

const blend = (given: Partial<Record<ScoreComponent, number | null>>, voteCount: number): ScoreBreakdown => {
  const components = Object.fromEntries(COMPONENTS.map((k) => [k, given[k] ?? null])) as Record<ScoreComponent, number | null>;
  const raw = Object.fromEntries(
    COMPONENTS.map((k) => {
      if (components[k] === null) return [k, 0];
      return [k, k === 'votes' ? WEIGHTS.votes * (voteCount / (voteCount + 25)) : WEIGHTS[k]];
    }),
  ) as Record<ScoreComponent, number>;
  const sum = COMPONENTS.reduce((acc, k) => acc + raw[k], 0) || 1;
  const effectiveWeights = Object.fromEntries(COMPONENTS.map((k) => [k, round(raw[k] / sum)])) as Record<ScoreComponent, number>;
  const total = COMPONENTS.reduce((acc, k) => acc + (raw[k] / sum) * (components[k] ?? 0), 0);
  return { total: round(total), components, effectiveWeights };
};

const tagMatches = (targetId: number, candidateId: number): TagMatch[] => {
  const matches: TagMatch[] = [];
  for (const tt of mockCardTags[targetId] ?? []) {
    for (const ct of mockCardTags[candidateId] ?? []) {
      if (tt.id === ct.id) {
        matches.push({ targetTag: tt, candidateTag: ct, via: null, distance: 0 });
        continue;
      }
      const tp = mockTagParent[tt.id];
      const cp = mockTagParent[ct.id];
      if (tp && cp && tp.id === cp.id) matches.push({ targetTag: tt, candidateTag: ct, via: tp, distance: 2 });
    }
  }
  return matches;
};

const tagScore = (matches: TagMatch[]) => (matches.length === 0 ? 0 : Math.max(...matches.map((m) => 0.5 ** m.distance)));

const ownedIds = (ownership: OwnershipInput | null): Set<number> | null => {
  if (!ownership) return null;
  return ownership.kind === 'session' ? new Set<number>(ownership.ownedCardIds) : MOCK_ACCOUNT_OWNED;
};

const deckCardIds = (deck: DeckInput) => new Set<number>([...deck.commanders, ...deck.cards.map((c) => c.cardId)]);
const deckIdentity = (deck: DeckInput) => unionIdentity(deck.commanders.map(getCard));

const commanderKeyRef = (commanders: CardId[]): CommanderKeyRef => {
  const has = commanders.length > 0;
  return {
    id: has ? (1 as CommanderKeyId) : null,
    slug: has ? commanders.map((id) => getCard(id).slug).join('--') : null,
    commanders: commanders.map(getCard),
    deckCount: has ? MOCK_DECK_COUNT : 0,
    confidence: has ? 'full' : 'none',
  };
};

const costDelta = (target: CardSummary, replacement: CardSummary, owned: Set<number> | null): CostDelta => {
  const targetUsd = target.price?.usd;
  const replacementUsd = replacement.price?.usd;
  if (owned?.has(replacement.id) && owned.has(target.id)) return { usd: 0, basis: 'both_owned', asOf: MOCK_AS_OF };
  if (owned?.has(replacement.id)) {
    return targetUsd === undefined
      ? { usd: null, basis: 'price_unavailable', asOf: null }
      : { usd: -targetUsd, basis: 'owned_replacement', asOf: MOCK_AS_OF };
  }
  if (targetUsd === undefined || replacementUsd === undefined) return { usd: null, basis: 'price_unavailable', asOf: null };
  return { usd: round(replacementUsd - targetUsd), basis: 'buy_replacement_vs_buy_target', asOf: MOCK_AS_OF };
};

const SECTION_HEADERS: Record<string, DeckSection> = {
  commander: 'commander',
  commanders: 'commander',
  deck: 'main',
  main: 'main',
  mainboard: 'main',
  sideboard: 'sideboard',
  maybeboard: 'maybeboard',
  considering: 'maybeboard',
  companion: 'companion',
};
const LINE = /^(?:(\d+)x?\s+)?(.+?)(?:\s+\(([A-Za-z0-9]+)\)(?:\s+(\S+))?)?$/;

/** The pool's cards that open with the same word ("Sol Rimg": Sol Ring), where the server asks the trigram index. */
const mockSuggestions = (name: string): CardSummary[] => {
  const opening = `${name.toLowerCase().split(' ')[0]} `;
  return [...byName.values()].filter((card) => card.name.toLowerCase().startsWith(opening)).slice(0, 3);
};

/** Deliberately naive; the real parser lives in packages/core/src/parse. */
const mockParse = (text: string): ResolvedLine[] => {
  let section: DeckSection = 'main';
  const out: ResolvedLine[] = [];
  for (const [i, raw] of text.split(/\r?\n/).entries()) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const header = SECTION_HEADERS[trimmed.replace(/[:/]/g, '').trim().toLowerCase()];
    if (header) {
      section = header;
      continue;
    }
    const m = LINE.exec(trimmed);
    const name = m?.[2] ?? trimmed;
    const alchemy = /^a-/i.test(name);
    const card = byName.get(name.toLowerCase().replace(/^a-/, ''));
    const flags: ParsedLine['flags'] = card ? (alchemy ? ['alchemy_mapped'] : []) : ['unresolved'];
    const line: ParsedLine = { lineNo: i + 1, raw, quantity: Number(m?.[1] ?? 1), name, section, flags };
    if (m?.[3]) line.setCode = m[3];
    if (m?.[4]) line.collectorNumber = m[4];
    out.push({
      line,
      resolution: card
        ? { status: 'resolved', card, via: alchemy ? 'alchemy_mapped' : 'exact' }
        : { status: 'unresolved', suggestions: mockSuggestions(name) },
    });
  }
  return out;
};

const deckFromLines = (lines: ResolvedLine[]): DeckInput => {
  const commanders: CardId[] = [];
  const cards: DeckCardEntry[] = [];
  for (const { line, resolution } of lines) {
    if (resolution.status !== 'resolved') continue;
    if (line.section === 'commander') commanders.push(resolution.card.id);
    else cards.push({ cardId: resolution.card.id, quantity: line.quantity, section: line.section });
  }
  return { commanders, cards };
};

const companionFactsOf = (c: CardSummary): CompanionCardFacts => ({
  id: c.id,
  typeLine: c.typeLine,
  manaValue: c.manaValue,
  manaCost: c.manaCost,
  keywords: c.keywords,
});

/**
 * The deck's companion as the recommendations read it (T126): `rejects` says a candidate breaks its condition, `cuts`
 * holds the 99's breaking cards. Nothing is rejected without a companion. Mock cards carry no rules text.
 */
const mockCompanion = (deck: DeckInput): { rejects: (c: CardSummary) => boolean; cuts: ReadonlySet<number> } => {
  const entry = deck.cards.find((c) => c.section === 'companion');
  const rule = entry ? companionRule(getCard(entry.cardId).name) : null;
  if (!rule) return { rejects: () => false, cuts: new Set() };
  const starting = {
    commanders: deck.commanders.map((id) => companionFactsOf(getCard(id))),
    cards: deck.cards.filter((c) => c.section === 'main').map((e) => companionFactsOf(getCard(e.cardId))),
  };
  const breaks = companionTest(rule, starting);
  const commanders = new Set<number>(deck.commanders);
  return {
    rejects: (c) => breaks(companionFactsOf(c)),
    cuts: new Set(companionBreaks(rule, starting).filter((id) => !commanders.has(id))),
  };
};

/** The companion's issues, as the server raises them. Mock cards carry no rules text, so Zirda and Kaheera read none. */
const mockCompanionIssues = (deck: DeckInput, commanders: CardSummary[]): DeckIssue[] => {
  const entries = deck.cards.filter((c) => c.section === 'companion');
  const [entry] = entries;
  if (!entry) return [];
  const tooMany: DeckIssue[] =
    entries.reduce((n, e) => n + e.quantity, 0) > 1 ? [{ code: 'INVALID_COMPANION', message: 'A deck can have only one companion.' }] : [];
  if (entries.length > 1) return tooMany;
  const companion = getCard(entry.cardId);
  if (!companion.companion) {
    return [...tooMany, { code: 'INVALID_COMPANION', cardId: companion.id, message: `${companion.name} isn't a companion.` }];
  }
  const rule = companionRule(companion.name);
  if (!rule) return tooMany;
  if (!rule.qualifies) {
    return [
      ...tooMany,
      { code: 'INVALID_COMPANION', cardId: companion.id, message: `${rule.short} can't be a companion in Commander: ${rule.condition}.` },
    ];
  }
  if (commanders.length === 0) return tooMany;
  const main = deck.cards.filter((c) => c.section === 'main').map((e) => ({ card: getCard(e.cardId), quantity: e.quantity }));
  const breaking = new Set(
    companionBreaks(rule, {
      commanders: commanders.map((c) => companionFactsOf(c)),
      cards: main.map((e) => companionFactsOf(e.card)),
    }),
  );
  const message = (name: string) => `${name} breaks ${rule.short}'s condition: ${rule.condition}.`;
  return [
    ...tooMany,
    ...commanders
      .filter((c) => breaking.has(c.id))
      .map((c): DeckIssue => ({ code: 'INVALID_COMPANION', cardId: c.id, message: message(c.name) })),
    ...main
      .filter((e) => breaking.has(e.card.id))
      .map((e): DeckIssue => ({ code: 'COMPANION_CONDITION', cardId: e.card.id, message: message(e.card.name) })),
  ];
};

const analyze = (deck: DeckInput): DeckAnalysis => {
  const commanders = deck.commanders.map(getCard);
  const identity = unionIdentity(commanders);
  const all = [...deck.commanders, ...deck.cards.map((c) => c.cardId)].map(getCard);
  const gameChangerIds = all.filter((c) => c.gameChanger).map((c) => c.id);
  const issues: DeckIssue[] = [];
  if (commanders.length === 0) issues.push({ code: 'MISSING_COMMANDER', message: 'Pick a commander.' });
  for (const c of commanders) {
    if (!isCommanderEligible(c)) issues.push({ code: 'INVALID_COMMANDER', cardId: c.id, message: `${c.name} can't be your commander.` });
  }
  for (const c of all) {
    if (commanders.length > 0 && !withinIdentity(c, identity)) {
      issues.push({ code: 'OUTSIDE_COLOR_IDENTITY', cardId: c.id, message: `${c.name} is outside the commander's color identity.` });
    }
  }
  issues.push(...mockCompanionIssues(deck, commanders));
  const size = deck.commanders.length + deck.cards.filter((c) => c.section === 'main').reduce((n, c) => n + c.quantity, 0);
  if (size !== COMMANDER_DECK_SIZE) {
    issues.push({ code: 'WRONG_DECK_SIZE', message: `Deck has ${size} cards; Commander decks have ${COMMANDER_DECK_SIZE}.` });
  }
  const estimatedBracket: Bracket = gameChangerIds.length === 0 ? 2 : gameChangerIds.length <= 3 ? 3 : 4;
  const analysis: DeckAnalysis = {
    deck,
    colorIdentity: identity,
    commanderKey: commanderKeyRef(deck.commanders),
    estimatedBracket,
    bracketSignals: {
      gameChangerCount: gameChangerIds.length,
      gameChangerCategoryIds: {},
      massLandDenialIds: [],
      extraTurnIds: [],
      comboBracket: null,
      powerBracket: null,
      competitiveShare: null,
      liftIds: [],
      extraTurnLoop: false,
    },
    gameChangerIds,
    combos: [],
    statTargets: commanders.length > 0 ? MOCK_STAT_TARGETS : null,
    cardRoles: mockCardRoles(all),
    issues,
  };
  if (needsCommanderPick(issues)) {
    const main = deck.cards.filter((c) => c.section === 'main').map((c) => c.cardId);
    analysis.commanderCandidates = [...new Set([...deck.commanders, ...main])].map(getCard).filter(isCommanderEligible);
  }
  return analysis;
};

const modeOf = (ctx: RecContext): SwapResult['mode'] => (ctx.ownership ? 'collection_aware' : 'collection_less');
const confidenceOf = (ctx: RecContext): SwapResult['confidence'] => (ctx.deck.commanders.length > 0 ? 'full' : 'none');
const ownedInfo = (owned: Set<number> | null, id: number) => (owned?.has(id) ? { quantity: 1 } : null);

/**
 * The mock combos `held` has every piece of but one, when that one isn't in `excluded`, fits the colours and the
 * bracket allows it. Owned or not, like the server: the client shows the unowned ones as upgrades.
 */
function mockCombos(
  held: ReadonlySet<number>,
  excluded: ReadonlySet<number>,
  identity: string,
  context: RecContext,
  owned: Set<number> | null,
): ComboSuggestion[] {
  return MOCK_COMBOS.flatMap((combo): ComboSuggestion[] => {
    const ids = combo.pieces.map((name) => mockCards.find((c) => c.name === name)!.id);
    const missing = ids.filter((id) => !held.has(id));
    if (missing.length !== 1 || context.bracket < combo.minBracket) return [];
    const card = getCard(missing[0]!);
    if (excluded.has(card.id) || !withinIdentity(card, identity)) return [];
    const corpus = corpusFor(card.id);
    return [
      {
        id: combo.id,
        url: `https://commanderspellbook.com/combo/${combo.id}/`,
        results: combo.results,
        minBracket: combo.minBracket,
        card,
        pieceIds: ids.filter((id) => held.has(id)),
        alsoNeeded: [],
        score: blend({ tag: null, manaValue: null, staple: null, corpus: corpusScore(corpus), votes: null, role: null }, 0),
        owned: ownedInfo(owned, card.id),
      },
    ];
  });
}

/** Digits of a deck's id in its mock code: enough to tell decks apart, and a code holds at most 32 characters. */
const MOCK_CODE_DIGITS = 16;

/** In-memory implementations of the contract for frontend work (NEXT_PUBLIC_USE_MOCKS=1). */
export function createMockApis({ latencyMs = 150 }: { latencyMs?: number } = {}): MockApis {
  const delay = <T>(value: T, ms = latencyMs) => wait(value, ms);
  /**
   * Saved decks. `ownedByOther` marks another player's public deck (v43): it never lists among the caller's decks,
   * and only copyDeck acts on it.
   */
  const decks = new Map<
    string,
    {
      name: string;
      deck: DeckInput;
      isPublic: boolean;
      isBuilt: boolean;
      bracket?: Bracket;
      competitive?: boolean;
      statChoices: StatChoices;
      updatedAt: string;
      ownedByOther?: true;
    }
  >();
  /** The caller's own deck by id, as the owner-only writes see it: another player's deck is missing to them. */
  const ownDeck = (id: string) => {
    const saved = decks.get(id);
    return saved && !saved.ownedByOther ? saved : undefined;
  };
  /** Mock codes stand in for the database's random ones, and match the shape openSavedDeckInputSchema accepts. */
  const deckCode = (id: string) => `mockdeck${id.replace(/\D/g, '').slice(0, MOCK_CODE_DIGITS) || '1'}`;
  const favorites = new Set<string>();
  const votes = new Map<string, -1 | 1>();
  const disabledTags = new Map<string, { reason: string; at: string }>();
  let collectionRows: ResolvedCollectionRow[] = [];
  let collectionTokens: ResolvedTokenRow[] = [];
  let collectionSharing: CollectionSharing | null = null;
  /** Printings chosen in the card zoom, by card (v45). */
  const printingChoices = new Map<number, PrintingChoice>();
  let collectionArt: CollectionArt | null = null;
  let affiliatePreferred: AffiliateStore | null = null;
  /** Feedback reports sent in this session; the mock only counts them for an id. */
  let feedbackReports = 0;

  /** The mock collection folded to one entry per card, like `my_collection_entries`. */
  function collectionEntries(): CollectionEntry[] {
    const byCard = new Map<number, { quantity: number; setCodes: Set<string>; printings: Map<string, CollectionPrintingCopies> }>();
    for (const row of collectionRows) {
      const entry = byCard.get(row.cardId) ?? { quantity: 0, setCodes: new Set<string>(), printings: new Map() };
      entry.quantity += row.quantity;
      if (row.setCode) entry.setCodes.add(row.setCode);
      const key = `${row.printingId ?? ''}:${row.finish}`;
      const copies = entry.printings.get(key) ?? { printingId: row.printingId, finish: row.finish, quantity: 0 };
      copies.quantity += row.quantity;
      entry.printings.set(key, copies);
      byCard.set(row.cardId, entry);
    }
    return [...byCard].map(([cardId, e]) => ({
      cardId: cardId as CardId,
      quantity: e.quantity,
      setCodes: [...e.setCodes],
      printings: [...e.printings.values()].toSorted((a, b) => b.quantity - a.quantity),
      preferred: printingChoices.get(cardId) ?? null,
    }));
  }
  let nextDeckId = 1;

  const voteSummary = (targetId: number, replacementId: number): VoteSummary => {
    const value = votes.get(`${targetId}:${replacementId}`);
    const up = value === 1 ? 1 : 0;
    const down = value === -1 ? 1 : 0;
    return { score: round((up + 10 * 0.5) / (up + down + 10)), voteCount: up + down, myVote: value ?? 0 };
  };

  const recs: RecsApi = {
    async swap({ context, targetCardId, limit = 10 }) {
      const pricing = mockPricing(context.store);
      const found = byId.get(targetCardId);
      if (!found) return delay(fail('NOT_FOUND', `Unknown card ${targetCardId}`));
      const target = pricing.card(found);
      try {
        const owned = ownedIds(context.ownership);
        const only = ownedOnly(context) ? owned : null;
        const boost = ownedFirst(context) ? MOCK_OWNED_FIRST_BOOST : 0;
        const inDeck = deckCardIds(context.deck);
        const identity = deckIdentity(context.deck);
        const companion = mockCompanion(context.deck);
        const suggest = (c: CardSummary, match: SwapMatch): SwapSuggestion => {
          const matchedTags = match === 'tags' ? tagMatches(target.id, c.id) : [];
          const corpus = corpusFor(c.id);
          const votesFor = voteSummary(target.id, c.id);
          return {
            card: withMockRoles(c),
            functionalTwin: false,
            match,
            matchedTags,
            corpus,
            score: blend(
              {
                tag: match === 'tags' ? tagScore(matchedTags) : null,
                manaValue: round(Math.exp(-Math.abs(c.manaValue - target.manaValue) / 1.5)),
                staple: null,
                corpus: corpusScore(corpus),
                votes: votesFor.score,
                role: null,
              },
              votesFor.voteCount,
            ),
            votes: votesFor,
            costDelta: costDelta(target, c, owned),
            owned: ownedInfo(owned, c.id),
          };
        };
        const cap = effectiveCapUsd(context.budget);
        const eligible = mockCards
          .map(pricing.card)
          .filter((c) => c.id !== target.id && !inDeck.has(c.id) && !isBasicLand(c) && withinIdentity(c, identity))
          .filter((c) => context.includeGameChangers || !c.gameChanger)
          .filter((c) => !companion.rejects(c))
          // The budget (v37): unowned cards over the cap, or unpriced, stay out.
          .filter((c) => withinBudget(c, owned?.has(c.id) ?? false, false, cap));
        // The ladder (T088): similar tags, then a shared role, then the same type at a close mana value.
        const scored = eligible.map((c) => suggest(c, 'tags')).filter((s) => (s.score.components.tag ?? 0) >= 0.25);
        const taken = new Set<number>(scored.map((s) => s.card.id));
        const targetRoles = new Set(withMockRoles(target).roles ?? []);
        const roleRung = eligible
          .filter((c) => !taken.has(c.id) && (withMockRoles(c).roles ?? []).some((r) => targetRoles.has(r)))
          .map((c) => suggest(c, 'role'));
        for (const s of roleRung) taken.add(s.card.id);
        const slotRung = eligible
          .filter(
            (c) =>
              !taken.has(c.id) &&
              categoryOf(c.typeLine) === categoryOf(target.typeLine) &&
              Math.abs(c.manaValue - target.manaValue) <= MOCK_SLOT_MANA_VALUE_RANGE,
          )
          .map((c) => suggest(c, 'slot'));
        const ranked = (rung: SwapSuggestion[]) =>
          rung
            .filter((s) => !only || only.has(s.card.id))
            .sort((a, b) => rankKey(b.score.total, b.owned !== null, boost) - rankKey(a.score.total, a.owned !== null, boost));
        const listed: SwapSuggestion[] = [];
        for (const rung of [scored, roleRung, slotRung]) if (listed.length < MOCK_LADDER_MIN) listed.push(...ranked(rung));
        const suggestions = listed.slice(0, limit);

        const result: SwapResult = { mode: modeOf(context), target, confidence: confidenceOf(context), suggestions };
        if (only) {
          const best = listed.reduce((max, s) => Math.max(max, s.score.total), 0);
          result.buyList = buyList(
            scored.filter((s) => !only.has(s.card.id)),
            () => best,
            MOCK_BUY_LIST,
          );
        }
        if (suggestions.length === 0) {
          result.emptyReason = only ? 'NOTHING_OWNED_FITS' : 'NO_CANDIDATES';
        }
        return delay(ok(result));
      } catch (e) {
        return delay(fail('VALIDATION', (e as Error).message));
      }
    },

    async swaps({ context, purpose, swapped = [] }) {
      const limits = PAIR_LIMITS[purpose];
      const cuts = await recs.cut({ context: { ...context, deck: deckBeforeSwapped(context.deck, swapped) }, limit: limits.cuts });
      if (!cuts.ok) return cuts;
      const targets = pairTargets(purpose, cuts.data.suggestions, swapped);
      const lists = await Promise.all(targets.map((t) => recs.swap({ context, targetCardId: t.card.id, limit: limits.replacements })));
      const pairs = targets.flatMap((cut, i) => {
        const r = lists[i];
        const pair = r?.ok ? pairUp(purpose, cut, r.data.suggestions, swapped) : null;
        return pair ? [pair] : [];
      });
      return ok({ mode: cuts.data.mode, confidence: cuts.data.confidence, pairs });
    },

    async add({ context, limitPerCategory = 5, excludeCardIds = [] }) {
      try {
        const owned = ownedIds(context.ownership);
        const only = ownedOnly(context) ? owned : null;
        const boost = ownedFirst(context) ? MOCK_OWNED_FIRST_BOOST : 0;
        const inDeck = new Set<number>([...deckCardIds(context.deck), ...excludeCardIds]);
        const identity = deckIdentity(context.deck);
        const companion = mockCompanion(context.deck);
        const groups = new Map<CardCategory, AddSuggestion[]>();
        const unowned: AddSuggestion[] = [];
        const cap = effectiveCapUsd(context.budget);
        let unpricedSkipped = 0;
        for (const c of mockCards.map(mockPricing(context.store).card)) {
          if (inDeck.has(c.id) || isBasicLand(c) || !withinIdentity(c, identity)) continue;
          if (!context.includeGameChangers && c.gameChanger) continue;
          if (companion.rejects(c)) continue;
          // The budget (v37): unowned cards over the cap, or unpriced, stay out.
          if (!withinBudget(c, owned?.has(c.id) ?? false, false, cap)) {
            if (c.price === null) unpricedSkipped++;
            continue;
          }
          const corpus = corpusFor(c.id);
          const category = categoryOf(c.typeLine);
          const suggestion: AddSuggestion = {
            card: withMockRoles(c),
            category,
            corpus,
            score: blend({ tag: null, manaValue: null, staple: null, corpus: corpusScore(corpus), votes: null, role: null }, 0),
            fillsRoles: (mockCardTags[c.id] ?? []).map((tag): TagRef => mockTagParent[tag.id] ?? tag),
            owned: ownedInfo(owned, c.id),
          };
          if (only && !only.has(c.id)) unowned.push(suggestion);
          else groups.set(category, [...(groups.get(category) ?? []), suggestion]);
        }
        const best = new Map([...groups].map(([category, list]) => [category, Math.max(...list.map((s) => s.score.total))]));
        const result: AddResult = {
          mode: modeOf(context),
          commanderKey: commanderKeyRef(context.deck.commanders),
          confidence: confidenceOf(context),
          groups: [...groups].map(([category, list]) => ({
            category,
            suggestions: list
              .sort((a, b) => rankKey(b.score.total, b.owned !== null, boost) - rankKey(a.score.total, a.owned !== null, boost))
              .slice(0, limitPerCategory),
          })),
          ...(only ? { buyList: buyList(unowned, (s) => best.get(s.category) ?? 0, MOCK_BUY_LIST) } : {}),
          combos: mockCombos(
            deckCardIds(context.deck),
            new Set([...excludeCardIds, ...mockCards.filter(companion.rejects).map((c) => c.id)]),
            identity,
            context,
            owned,
          ),
          ...(cap === null ? {} : { unpricedSkipped }),
        };
        return delay(ok(result));
      } catch (e) {
        return delay(fail('VALIDATION', (e as Error).message));
      }
    },

    async build({ context, fill = 'none' }) {
      try {
        const owned = ownedIds(context.ownership);
        const pricing = mockPricing(context.store);
        const catalog = mockCards.map(pricing.card);
        const commanders = context.deck.commanders.map(getCard).map(pricing.card);
        const identity = unionIdentity(commanders);
        const slots = COMMANDER_DECK_SIZE - commanders.length;
        const kept = [...new Set(context.deck.cards.filter((e) => e.section === 'main').map((e) => e.cardId))]
          .map(getCard)
          .map(pricing.card)
          .filter((c) => !isBasicLand(c));
        const taken = new Set<number>([...context.deck.commanders, ...kept.map((c) => c.id)]);
        const scored = (c: CardSummary, origin: BuildCard['origin']): BuildCard => {
          const corpus = corpusFor(c.id);
          return {
            card: c,
            category: categoryOf(c.typeLine),
            corpus,
            score: blend({ tag: null, manaValue: null, staple: null, corpus: corpusScore(corpus), votes: null, role: null }, 0),
            fillsRoles: [],
            owned: ownedInfo(owned, c.id),
            origin,
          };
        };
        // Brackets 4 and 5 read power from price (`MOCK_POWER_PRICE_USD`). The mock catalog is too small to leave anything out,
        // so the build holds back its dearest cards: they are the lift cards Fix Now offers.
        const power = MOCK_POWER_BRACKETS.has(context.bracket);
        // TCGplayer's price whatever the store: power is how a card ranks, not what it costs.
        const rate = (c: CardSummary) => Math.min(1, (tcgplayerPriceOf(c.price)?.usd ?? 0) / MOCK_POWER_PRICE_USD);
        const eligible = catalog
          .filter((c) => !taken.has(c.id) && !isBasicLand(c) && withinIdentity(c, identity))
          .filter((c) => context.includeGameChangers || !c.gameChanger);
        const dearestFirst = (list: readonly CardSummary[]) => [...list].sort((a, b) => rate(b) - rate(a) || a.id - b.id);
        const heldBack = power ? dearestFirst(eligible).slice(0, MOCK_LIFT_CARDS) : [];
        // A deck already holding the cards a build would hold back (Fix Now's rebuild reserves them) reaches its bracket,
        // since Fix Now offers only a rebuild that does.
        const reachesPower =
          power &&
          dearestFirst(
            catalog.filter((c) => !isBasicLand(c) && withinIdentity(c, identity) && (context.includeGameChangers || !c.gameChanger)),
          )
            .filter((c) => !context.deck.commanders.includes(c.id))
            .slice(0, MOCK_LIFT_CARDS)
            .every((c) => taken.has(c.id));
        // The mock catalog is small: every eligible card the collection supplies, best first, up to the nonland slots.
        const candidates = eligible
          .filter((c) => !heldBack.includes(c))
          .map((c) => scored(c, 'pick'))
          .sort((a, b) => b.score.total - a.score.total || a.card.name.localeCompare(b.card.name));
        const room = Math.max(0, slots - MOCK_BUILD_LANDS - kept.length);
        // The budget (v37), spent as the real build spends it: an unowned card comes in only under the card cap and
        // what is left to spend, and what it costs comes off what is left. Owned cards are free.
        const cardCap = context.budget?.cardCapUsd;
        let spendLeft = context.budget?.spendLeftUsd;
        const affordable = (s: BuildCard) => {
          const supplied = owned?.has(s.card.id) ?? false;
          const cap = effectiveCapUsd({
            ...(cardCap !== undefined ? { cardCapUsd: cardCap } : {}),
            ...(spendLeft !== undefined ? { spendLeftUsd: spendLeft } : {}),
          });
          if (!withinBudget(s.card, supplied, false, cap)) return false;
          if (!supplied && spendLeft !== undefined) spendLeft -= s.card.price?.usd ?? 0;
          return true;
        };
        /** The first `n` of `list` the budget allows, in order. */
        const takeAffordable = (list: readonly BuildCard[], n: number) => {
          const taken: BuildCard[] = [];
          for (const s of list) {
            if (taken.length >= n) break;
            if (affordable(s)) taken.push(s);
          }
          return taken;
        };
        const picks = takeAffordable(
          candidates.filter((s) => !owned || owned.has(s.card.id)),
          room,
        );
        const unownedLeft = owned ? candidates.filter((s) => !owned.has(s.card.id)) : [];
        const isRamp = (s: BuildCard) => MOCK_RAMP_NAMES.has(s.card.name);
        // A collection build reports ramp short when cards outside the collection could have filled it; a line opened
        // to buying (`buyFor`) takes those cards first, as the real build does.
        const buyingRamp = owned !== null && (context.buyFor ?? []).includes(MOCK_RAMP_ROLE);
        const bought = buyingRamp ? takeAffordable(unownedLeft.filter(isRamp), room - picks.length) : [];
        const fills = [
          ...bought,
          ...(owned && fill === 'value'
            ? takeAffordable(
                unownedLeft.filter((s) => !bought.includes(s)),
                room - picks.length - bought.length,
              )
            : []),
        ];
        const cards = [...kept.map((c) => scored(c, 'kept')), ...picks, ...fills.map((s) => ({ ...s, origin: 'fill' as const }))];
        const collectionGaps = owned && unownedLeft.some((s) => isRamp(s) && !fills.includes(s)) ? [MOCK_RAMP_ROLE] : [];
        const basicCards = catalog.filter((c) => isBasicLand(c) && withinIdentity(c, identity));
        // The mock catalog can't fill 99 slots. A collection that lists a basic land fills every one with basics, so the
        // app has a build the collection supplies in full to show.
        const basicsFillAll = basicCards.some((c) => owned?.has(c.id));
        const basicTotal = basicsFillAll ? slots - cards.length : Math.min(MOCK_BUILD_LANDS, slots - cards.length);
        const basics = basicCards.map((card, i) => ({
          card,
          quantity: Math.floor(basicTotal / basicCards.length) + (i < basicTotal % basicCards.length ? 1 : 0),
        }));
        const placed = cards.length + basics.reduce((n, b) => n + b.quantity, 0);
        const gameChangerCount = [...commanders, ...cards.map((s) => s.card)].filter((c) => c.gameChanger).length;
        const groups = new Map<CardCategory, BuildCard[]>();
        for (const s of cards) groups.set(s.category, [...(groups.get(s.category) ?? []), s]);
        const rulesBracket: Bracket = gameChangerCount === 0 ? 2 : gameChangerCount <= 3 ? 3 : 4;
        const estimatedBracket: Bracket = reachesPower ? (Math.max(rulesBracket, context.bracket) as Bracket) : rulesBracket;
        // Brackets 4 and 5 only: a power reading from price, under the bracket, with the held-back cards as lifts.
        const spells = cards.map((s) => s.card).filter((c) => !isBasicLand(c));
        const share = spells.length ? spells.reduce((sum, c) => sum + rate(c), 0) / spells.length : 0;
        const liftIds = heldBack.filter((c) => rate(c) > share).map((c) => c.id);
        const result: BuildResult = {
          mode: modeOf(context),
          commanderKey: commanderKeyRef(context.deck.commanders),
          confidence: confidenceOf(context),
          groups: [...groups].map(([category, list]) => ({ category, cards: list })),
          basics: basics.filter((b) => b.quantity > 0),
          landTarget: MOCK_BUILD_LANDS,
          combos: mockCombos(
            new Set<number>([...context.deck.commanders, ...cards.map((s) => s.card.id)]),
            new Set<number>(),
            identity,
            context,
            owned,
          ),
          estimatedBracket,
          bracketSignals: {
            gameChangerCount,
            gameChangerCategoryIds: {},
            massLandDenialIds: [],
            extraTurnIds: [],
            comboBracket: null,
            powerBracket: power ? estimatedBracket : null,
            competitiveShare: power ? share : null,
            liftIds,
            extraTurnLoop: false,
          },
          feasibility: { slots, filled: placed - fills.length, filledByValue: fills.length, open: slots - placed, collectionGaps },
          ...(owned && (fill === 'value' || buyingRamp)
            ? {
                fillCost: {
                  usd: round(fills.reduce((sum, s) => sum + (s.card.price?.usd ?? 0), 0)),
                  cards: fills.length,
                  asOf: fills.find((s) => s.card.price)?.card.price?.asOf ?? null,
                },
              }
            : {}),
        };
        return delay(ok(result));
      } catch (e) {
        return delay(fail('VALIDATION', (e as Error).message));
      }
    },

    async cut({ context, limit = 15 }) {
      try {
        const owned = ownedIds(context.ownership);
        const identity = deckIdentity(context.deck);
        const companion = mockCompanion(context.deck);
        const suggestions = context.deck.cards
          .filter((entry) => entry.section === 'main')
          .flatMap((entry): CutSuggestion[] => {
            const c = mockPricing(context.store).card(getCard(entry.cardId));
            if (isBasicLand(c)) return [];
            const corpus = corpusFor(c.id);
            const score = corpusScore(corpus);
            const reasons: CutReason[] = [];
            if (!withinIdentity(c, identity)) reasons.push('OUTSIDE_COLOR_IDENTITY');
            if (c.gameChanger && !context.includeGameChangers) reasons.push('GAME_CHANGER_EXCLUDED');
            if (companion.cuts.has(c.id)) reasons.push('COMPANION_CONDITION');
            if (c.manaValue >= 5) reasons.push('HIGH_MANA_VALUE');
            if (score < 0.5) reasons.push('LOW_SYNERGY');
            if (owned && ownedOnly(context) && !owned.has(c.id)) reasons.push('NOT_OWNED');
            const hard = (['OUTSIDE_COLOR_IDENTITY', 'GAME_CHANGER_EXCLUDED', 'COMPANION_CONDITION'] as const).some((r) =>
              reasons.includes(r),
            );
            const severity = hard || score < MOCK_SEVERE_SYNERGY_SCORE ? 'mandatory' : 'suggested';
            return [{ card: c, cutScore: hard ? 1 : round(1 - score), reasons, severity, corpus, owned: ownedInfo(owned, c.id) }];
          })
          .sort((a, b) => Number(b.severity === 'mandatory') - Number(a.severity === 'mandatory') || b.cutScore - a.cutScore)
          .slice(0, limit);
        const result: CutResult = { mode: modeOf(context), confidence: confidenceOf(context), suggestions };
        return delay(ok(result));
      } catch (e) {
        return delay(fail('VALIDATION', (e as Error).message));
      }
    },

    async fix({ context }) {
      try {
        const owned = ownedIds(context.ownership);
        const only = owned !== null && ownedOnly(context);
        const boost = ownedFirst(context) ? MOCK_OWNED_FIRST_BOOST : 0;
        const identity = deckIdentity(context.deck);
        const inDeck = deckCardIds(context.deck);
        const companion = mockCompanion(context.deck);
        const pricing = mockPricing(context.store);
        const catalog = mockCards.map(pricing.card);
        const fixCard = (c: CardSummary, score: number): FixCard => {
          const card = withMockRoles(c);
          return { card, roles: card.roles ?? [], score: round(score), owned: ownedInfo(owned, c.id) };
        };
        const main = context.deck.cards.filter((entry) => entry.section === 'main').map((entry) => pricing.card(getCard(entry.cardId)));
        // The mock catalog is small: every eligible card the collection supplies, and the basic lands of the deck's colours.
        const ins = catalog
          .filter((c) => !inDeck.has(c.id) && !isBasicLand(c) && withinIdentity(c, identity))
          .filter((c) => context.includeGameChangers || !c.gameChanger)
          .filter((c) => !only || owned.has(c.id))
          .filter((c) => !companion.rejects(c))
          .map((c) => fixCard(c, corpusScore(corpusFor(c.id))))
          // Best first; in 'first' mode an owned card moves up, as the mock adds do.
          .sort(
            (a, b) =>
              rankKey(b.score, b.owned !== null, boost) - rankKey(a.score, a.owned !== null, boost) ||
              a.card.name.localeCompare(b.card.name),
          );
        const basics = catalog
          .filter((c) => isBasicLand(c) && withinIdentity(c, identity) && !companion.rejects(c))
          .map((c) => fixCard(c, 0));
        const result: FixResult = {
          mode: modeOf(context),
          confidence: confidenceOf(context),
          pool: {
            ins: [...ins, ...basics],
            deck: main.map((c) => fixCard(c, isBasicLand(c) ? 1 : corpusScore(corpusFor(c.id)))),
          },
          illegalIds: main.filter((c) => !withinIdentity(c, identity) || companion.cuts.has(c.id)).map((c) => c.id),
        };
        return delay(ok(result));
      } catch (e) {
        return delay(fail('VALIDATION', (e as Error).message));
      }
    },

    async discover({ ownership }) {
      const owned = ownedIds(ownership) ?? new Set<number>();
      const spells = mockCards.filter((c) => !cardTypes(c.typeLine).includes('land'));
      const matches = mockCards
        .filter((c) => owned.has(c.id) && isCommanderEligible(c))
        .map((commander): CommanderMatch => {
          const played = spells
            .filter((c) => c.id !== commander.id && withinIdentity(c, commander.colorIdentity))
            .map((card) => ({ card, decksWith: corpusFor(card.id).decksWith }))
            .sort((a, b) => b.decksWith - a.decksWith || a.card.name.localeCompare(b.card.name));
          const held = played.filter((p) => owned.has(p.card.id));
          return {
            slug: commander.slug,
            commanders: [commander],
            deckCount: MOCK_DECK_COUNT,
            standsOut: held.length >= MOCK_STANDS_OUT_CARDS,
            averageDeck: { owned: held.length, cards: played.length },
            signature: held.slice(0, 5),
            popularMissing: played.filter((p) => !owned.has(p.card.id)).slice(0, 10),
            shortRoles: [],
          };
        })
        .sort((a, b) => b.averageDeck.owned - a.averageDeck.owned || a.slug.localeCompare(b.slug));
      return delay(ok({ matches: matches.slice(0, 12), built: [], considered: matches.length }));
    },

    async upgrades({ context, limit = DEFAULT_UPGRADES_LIMIT }) {
      // As the route: nothing without a collection or with no money left to spend.
      if (context.ownership === null || context.budget?.spendLeftUsd === 0) return delay(ok({ suggestions: [] }));
      const only = { ...context, ownershipMode: 'only' as const };
      const cuts = await recs.cut({ context: only, limit: MOCK_UPGRADE_TARGET_SCAN });
      if (!cuts.ok) return cuts;
      const swaps = await Promise.all(cuts.data.suggestions.map((s) => recs.swap({ context: only, targetCardId: s.card.id })));
      return ok({
        suggestions: pickUpgrades(
          swaps.flatMap((r) => (r.ok ? [r.data] : [])),
          limit,
        ),
      });
    },
  };

  // Commander deck lookups advance with the clock, so the deck tool's progress UI runs without the worker.
  const lookups = new Map<string, { commanderId: CardId; startedAt: number }>();
  const LOOKUP_DECKS = 100;
  const lookupProgress = (id: string): CommanderRequest => {
    const lookup = lookups.get(id);
    if (!lookup) throw new MockNotFound(`Unknown lookup ${id}`);
    const elapsed = Date.now() - lookup.startedAt;
    const collected = clamp(Math.floor((elapsed - 3_500) / 120), 0, LOOKUP_DECKS);
    const status: CommanderRequestStatus =
      elapsed < 1_500 ? 'checking' : elapsed < 15_500 ? 'collecting' : elapsed < 19_500 ? 'aggregating' : 'done';
    const etaSeconds = status === 'done' ? null : Math.max(Math.round((19_500 - elapsed) / 1000), 1);
    return {
      id,
      commander: getCard(lookup.commanderId),
      status,
      decksListed: status === 'checking' ? null : 240,
      decksCollected: status === 'checking' ? 0 : status === 'collecting' ? collected : LOOKUP_DECKS,
      decksTarget: LOOKUP_DECKS,
      queuePosition: 0,
      etaSeconds,
      joined: false,
      collectorOnline: true,
      error: null,
      updatedAt: new Date(lookup.startedAt + Math.min(elapsed, 19_500)).toISOString(),
    };
  };
  const activeLookupFor = (commanderId: CardId) =>
    [...lookups.entries()].find(([id, l]) => l.commanderId === commanderId && lookupProgress(id).status !== 'done')?.[0];
  const lookedUp = (commanderId: CardId) =>
    [...lookups.entries()].some(([id, l]) => l.commanderId === commanderId && lookupProgress(id).status === 'done');
  /**
   * The mock analysis, where a partner pair has no play data until each partner's lookup has finished, so the deck
   * tool's pair lookup (T126) runs on mocks. A lone commander keeps its data.
   */
  const analyzeWithLookups = (deck: DeckInput): DeckAnalysis => {
    const analysis = analyze(deck);
    if (deck.commanders.length < 2 || deck.commanders.every(lookedUp)) return analysis;
    return { ...analysis, commanderKey: { ...analysis.commanderKey, deckCount: 0, confidence: 'none' } };
  };

  const actions: ActionsApi = {
    async getDeckCoverage(input) {
      const parsed = parseInput(deckCoverageInputSchema, input);
      if (!parsed.ok) return delay(parsed);
      const { deck, ownership } = parsed.data;
      const collection: CollectionCopies =
        ownership.kind === 'session'
          ? sessionCopies(ownership)!
          : {
              // The same editable rows getMyCollectionEntries reads; account coverage must reflect quantity edits.
              owned: collectionRows.reduce(
                (owned, row) => owned.set(row.cardId, (owned.get(row.cardId) ?? 0) + row.quantity),
                new Map<number, number>(),
              ),
              builtDecks: [...decks]
                .filter(([id, saved]) => saved.isBuilt && id !== ownership.deckId)
                .map(([id, saved]) => {
                  const copies = new Map<number, number>();
                  const commanderIds = new Set(saved.deck.commanders);
                  for (const cardId of commanderIds) copies.set(cardId, 1);
                  for (const entry of saved.deck.cards) {
                    if (entry.section === 'commander' && commanderIds.has(entry.cardId)) continue;
                    copies.set(entry.cardId, (copies.get(entry.cardId) ?? 0) + entry.quantity);
                  }
                  return { deck: { deckId: id as DeckId, code: deckCode(id), name: saved.name }, copies };
                }),
            };
      const targets = [
        ...new Set([...deck.commanders, ...deck.cards.filter((entry) => entry.section === 'main').map((entry) => entry.cardId)]),
      ];
      if (targets.some((id) => !byId.has(id))) return delay(fail('NOT_FOUND', "One of those cards isn't in the catalog anymore."));
      // The fixture catalog has no rules-identical twins; use its basic-land classification, not caller input.
      const basics = new Set(targets.filter((id) => isBasicLand(getCard(id))));
      const coverage = deckCoverage(deck, collection, new Map(), basics);
      return delay(ok({ coverage, cards: targets.sort((a, b) => a - b).map(getCard) }));
    },

    async getCommanderCoverage({ commanderId }) {
      if (!byId.has(commanderId)) return delay(fail('NOT_FOUND', 'Unknown commander.'));
      const active = activeLookupFor(commanderId);
      return delay(ok({ request: active ? lookupProgress(active) : null, estimatedSeconds: 20, collectorOnline: true }));
    },

    async requestCommanderDecks({ commanderId }) {
      if (!byId.has(commanderId)) return delay(fail('VALIDATION', "That card can't lead a Commander deck."));
      const active = activeLookupFor(commanderId);
      const id = active ?? String(lookups.size + 1);
      if (!active) lookups.set(id, { commanderId, startedAt: Date.now() });
      return delay(ok(lookupProgress(id)));
    },

    async getCommanderRequest({ requestId }) {
      if (!lookups.has(requestId)) return delay(fail('NOT_FOUND', "That deck lookup doesn't exist."));
      return delay(ok(lookupProgress(requestId)));
    },

    async parseDeck({ text }) {
      if (text.length > 20_000) return delay(fail('PAYLOAD_TOO_LARGE', 'Decklist exceeds 20 KB.'));
      const read = mockParse(text);
      // As the real parser does: a line without a quantity that is no card, in a list that has quantities, is a heading.
      const numbered = read.filter((l) => /^\s*\d/.test(l.line.raw)).length;
      const isHeading = (l: ResolvedLine) =>
        l.resolution.status === 'unresolved' && !/^\s*\d/.test(l.line.raw) && numbered > 0 && numbered >= read.length - numbered;
      const lines = read.filter((l) => !isHeading(l));
      const leftOut = read.filter((l) => isHeading(l) && !isOrdinaryHeading(l.line.raw)).map((l) => l.line.raw.trim());
      const resolved = lines.every((l) => l.resolution.status === 'resolved');
      const deck = resolved ? deckFromLines(lines) : null;
      const tooLong = deck && deckTooLong(deck);
      if (tooLong) return delay({ ok: false, error: tooLong });
      return delay(ok({ lines, analysis: deck ? analyzeWithLookups(deck) : null, ...(leftOut.length > 0 ? { leftOut } : {}) }));
    },

    async importDeckFromUrl({ url }) {
      const link = shareLink(url);
      if (link?.kind === 'export') {
        return delay(
          fail('UPSTREAM_NOT_AUTHORIZED', `${SHARE_SITE_NAMES[link.site]} links can't be imported. Paste the decklist text instead.`),
        );
      }
      if (link?.kind !== 'deck') return delay(fail('VALIDATION', 'Unsupported deck URL.'));
      const lines = mockParse(mockDecklistText);
      return delay(ok({ lines, analysis: analyzeWithLookups(deckFromLines(lines)), source: link.site, sourceUrl: link.sourceUrl }), 600);
    },

    async analyzeDeck({ deck }) {
      try {
        return delay(ok(analyzeWithLookups(deck)));
      } catch (e) {
        return delay(fail('VALIDATION', (e as Error).message));
      }
    },

    async resolveCollectionRows({ rows }) {
      if (rows.length > MAX_COLLECTION_ROWS_PER_CALL) {
        return delay(fail('PAYLOAD_TOO_LARGE', `Send at most ${MAX_COLLECTION_ROWS_PER_CALL.toLocaleString('en-US')} rows per call.`));
      }
      const resolved: ResolvedCollectionRow[] = [];
      const tokens: ResolvedTokenRow[] = [];
      const unresolved: UnresolvedCollectionRow[] = [];
      for (const row of rows) {
        const copy = {
          rowNo: row.rowNo,
          finish: row.finish ?? 'nonfoil',
          condition: row.condition ?? 'NM',
          lang: row.lang ?? 'en',
          quantity: row.quantity,
        };
        const isToken =
          row.scryfallId === mockToken.id || (row.setCode === mockToken.setCode && row.collectorNumber === mockToken.collectorNumber);
        if (isToken && row.quantity > 0) {
          tokens.push({ ...copy, tokenPrintingId: mockToken.id });
          continue;
        }
        const card = row.name ? byName.get(row.name.toLowerCase()) : undefined;
        if (!card || row.quantity <= 0) {
          unresolved.push({ rowNo: row.rowNo, input: row, reason: card ? 'INVALID' : 'NOT_FOUND' });
          continue;
        }
        resolved.push({ ...copy, printingId: null, cardId: card.id, via: 'name_only', setCode: null });
      }
      return delay(ok({ catalogEpoch: 'mock-1', resolved, tokens, tokenPrintings: tokens.length > 0 ? [mockToken] : [], unresolved }));
    },

    async saveCollectionBatch({ importId, mode, rows, tokens = [], final }) {
      if (importId === null && mode === 'replace') {
        collectionRows = [];
        collectionTokens = [];
      }
      collectionRows.push(...rows);
      collectionTokens.push(...tokens);
      const totals = final
        ? {
            uniqueCards: new Set(collectionRows.map((r) => r.cardId)).size,
            totalQuantity: collectionRows.reduce((n, r) => n + r.quantity, 0),
            updatedAt: new Date().toISOString(),
          }
        : null;
      return delay(ok({ importId: importId ?? 'mock-import-1', totals }));
    },

    async deleteCollection() {
      collectionRows = [];
      collectionTokens = [];
      return delay(ok(null));
    },

    async getMyCollectionEntries() {
      return delay(ok(collectionEntries()));
    },

    async getMyCollectionTokens() {
      return delay(ok(tokenEntries(collectionTokens, [mockToken])));
    },

    async removeCollectionToken({ tokenPrintingId }) {
      collectionTokens = collectionTokens.filter((row) => row.tokenPrintingId !== tokenPrintingId);
      return delay(ok(null));
    },

    async getMyCollectionSharing() {
      return delay(ok(collectionSharing));
    },

    async setCollectionSharing({ shared }) {
      collectionSharing = { code: collectionSharing?.code ?? 'mockShare01', shared };
      return delay(ok(collectionSharing));
    },

    async getSharedCollection({ code }) {
      if (!collectionSharing?.shared || collectionSharing.code !== code) return delay(fail('NOT_FOUND', 'Collection not found.'));
      return delay(
        ok({ displayName: null, entries: collectionEntries(), tokens: tokenEntries(collectionTokens, [mockToken]), art: collectionArt }),
      );
    },

    async setCollectionPrintingChoice({ cardId, choice }) {
      if (choice === null) printingChoices.delete(cardId);
      else if (!collectionRows.some((r) => r.cardId === cardId && r.printingId === choice.printingId && r.finish === choice.finish)) {
        return delay(fail('NOT_FOUND', "You don't own that printing."));
      } else printingChoices.set(cardId, choice);
      return delay(ok(null));
    },

    async getMyCollectionArt() {
      return delay(ok(collectionArt));
    },

    async setCollectionArt({ art }) {
      if (art && !collectionRows.some((r) => r.cardId === art.cardId))
        return delay(fail('NOT_FOUND', "That card isn't in your collection."));
      collectionArt = art;
      return delay(ok(collectionArt));
    },

    async setCollectionCardQuantity({ cardId, quantity }) {
      if (!byId.has(cardId)) return delay(fail('NOT_FOUND', `Unknown card ${cardId}`));
      collectionRows = setCardQuantity(collectionRows, cardId, quantity);
      return delay(ok({ cardId, quantity: cardQuantity(collectionRows, cardId) }));
    },

    async saveDeck({ deckId, isNew, name, deck, isPublic, bracket, competitive, statChoices }) {
      if (isNew && deckId && decks.get(deckId)?.ownedByOther) return delay(fail('NOT_FOUND', 'That deck no longer exists.'));
      const id = deckId ?? (`mock-deck-${nextDeckId++}` as DeckId);
      const before = deckId ? decks.get(deckId) : undefined;
      const isBuilt = before?.isBuilt ?? false;
      // Choices left out keep the stored ones, as save_deck does.
      const choices = statChoices ?? before?.statChoices ?? {};
      // Stored as save_deck stores it: the commanders, one companion and the 99, nothing from other boards.
      decks.set(id, {
        name,
        deck: { commanders: deck.commanders, cards: deckSaveRows(deck) },
        // A new deck sent again can be hidden, never published, as create_deck does.
        isPublic: isNew && before ? before.isPublic && isPublic : isPublic,
        isBuilt,
        ...(bracket === undefined ? {} : { bracket }),
        // Left out keeps the stored switch, as save_deck does.
        competitive: competitive ?? before?.competitive ?? false,
        statChoices: choices,
        updatedAt: new Date().toISOString(),
      });
      return delay(ok({ deckId: id, code: deckCode(id) }));
    },

    async openSavedDeck({ code }) {
      const found = [...decks].find(([id, saved]) => deckCode(id) === code && !saved.ownedByOther);
      if (!found) return delay(fail('NOT_FOUND', 'That deck no longer exists.'));
      const [id, saved] = found;
      const entry = (cardId: number, quantity: number, section: string) => ({
        name: getCard(cardId).name,
        quantity,
        commander: section === 'commander',
        companion: section === 'companion',
      });
      return delay(
        ok({
          deckId: id as DeckId,
          code,
          name: saved.name,
          ...(saved.bracket === undefined ? {} : { bracket: saved.bracket }),
          ...(saved.competitive ? { competitive: true } : {}),
          text: decklistText([
            ...saved.deck.commanders.map((cardId) => entry(cardId, 1, 'commander')),
            ...saved.deck.cards
              .filter((c) => c.section === 'main' || c.section === 'companion')
              .map((c) => entry(c.cardId, c.quantity, c.section)),
          ]),
          statChoices: saved.statChoices,
        }),
      );
    },

    async renameDeck({ deckId, name }) {
      const saved = ownDeck(deckId);
      if (!saved) return delay(fail('NOT_FOUND', 'Deck not found.'));
      decks.set(deckId, { ...saved, name, updatedAt: new Date().toISOString() });
      return delay(ok(null));
    },

    async duplicateDeck({ deckId, name }) {
      const saved = ownDeck(deckId);
      if (!saved) return delay(fail('NOT_FOUND', 'Deck not found.'));
      const id = `mock-deck-${nextDeckId++}` as DeckId;
      decks.set(id, { ...saved, name: name ?? `${saved.name} (copy)`, isBuilt: false, updatedAt: new Date().toISOString() });
      return delay(ok({ deckId: id }));
    },

    async setDeckVisibility({ deckId, isPublic }) {
      const saved = ownDeck(deckId);
      if (!saved) return delay(fail('NOT_FOUND', 'Deck not found.'));
      decks.set(deckId, { ...saved, isPublic, updatedAt: new Date().toISOString() });
      return delay(ok(null));
    },

    async setDeckBuilt({ deckId, isBuilt }) {
      const saved = ownDeck(deckId);
      if (!saved) return delay(fail('NOT_FOUND', 'Deck not found.'));
      decks.set(deckId, { ...saved, isBuilt });
      return delay(ok(null));
    },

    async copyDeck({ deckId, built }) {
      const saved = decks.get(deckId);
      if (!saved?.ownedByOther || !saved.isPublic) return delay(fail('NOT_FOUND', 'Deck not found.'));
      const id = `mock-deck-${nextDeckId++}` as DeckId;
      // The owner's Deck stats choices stay with the owner, as copy_deck leaves them.
      decks.set(id, {
        name: `${saved.name} (copy)`,
        deck: saved.deck,
        isPublic: true,
        isBuilt: built === true,
        ...(saved.bracket === undefined ? {} : { bracket: saved.bracket }),
        statChoices: {},
        updatedAt: new Date().toISOString(),
      });
      const lead = saved.deck.commanders[0];
      return delay(ok({ deckId: id, code: deckCode(id), commanderSlug: lead === undefined ? 'deck' : getCard(lead).slug }));
    },

    async deleteDeck({ deckId }) {
      if (!ownDeck(deckId)) return delay(fail('NOT_FOUND', 'Deck not found.'));
      decks.delete(deckId);
      return delay(ok(null));
    },

    async exportDeck({ deckId, format }) {
      const saved = decks.get(deckId);
      if (!saved) return delay(fail('NOT_FOUND', 'Deck not found.'));
      const line = (id: number, qty: number) => `${qty} ${getCard(id).name}`;
      const content = [
        'Commander',
        ...saved.deck.commanders.map((id) => line(id, 1)),
        '',
        'Deck',
        ...saved.deck.cards.map((c) => line(c.cardId, c.quantity)),
      ].join('\n');
      return delay(ok({ filename: `${saved.name || 'deck'}.${format === 'archidekt_csv' ? 'csv' : 'txt'}`, content }));
    },

    async castVote({ targetCardId, replacementCardId, value }) {
      const key = `${targetCardId}:${replacementCardId}`;
      if (value === 0) votes.delete(key);
      else votes.set(key, value);
      return delay(ok(voteSummary(targetCardId, replacementCardId)));
    },

    // Events only feed the accept rate, which the mocks don't keep.
    async recordRecEvent() {
      return delay(ok(null));
    },

    async recordRecEvents() {
      return delay(ok(null));
    },

    // Journey counts only feed the admin home, which the mocks don't have.
    async recordJourneyStart() {
      return delay(ok(null));
    },

    // Step counts only feed the admin home too.
    async recordStep() {
      return delay(ok(null));
    },

    // As do buy presses.
    async recordBuyPress() {
      return delay(ok(null));
    },

    // The mock visitor counts as signed in, so the pick round-trips as a signed-in one does.
    async getMyAffiliatePreferred() {
      return delay(ok({ signedIn: true, store: affiliatePreferred }));
    },

    async setMyAffiliatePreferred({ store }) {
      affiliatePreferred = store;
      return delay(ok(null));
    },

    // Signed out, so the browser's own seen list stands: an account here would be empty again after every page load.
    async getMyTours() {
      return delay(ok({ account: null, seen: [], on: null }));
    },

    async addMyToursSeen() {
      return delay(ok(null));
    },

    async setMyToursOn() {
      return delay(ok(null));
    },

    async setFavorite({ kind, refId, on }) {
      const key = `${kind}:${refId}`;
      if (on) favorites.add(key);
      else favorites.delete(key);
      return delay(ok(null));
    },

    async adminSetTagDisabled({ tagId, disabled, reason, includeDescendants }) {
      const affected: TagId[] = [tagId];
      if (includeDescendants) {
        for (const [childId, parent] of Object.entries(mockTagParent)) {
          if (parent.id === tagId) affected.push(childId as TagId);
        }
      }
      for (const id of affected) {
        if (disabled) disabledTags.set(id, { reason, at: new Date().toISOString() });
        else disabledTags.delete(id);
      }
      return delay(ok({ affected }));
    },

    async dealRaterCards({ commanderIds, commanderSlug }) {
      const commanders = commanderIds
        ? commanderIds.flatMap((id) => byId.get(id) ?? [])
        : (commanderSlug ?? '').split('--').flatMap((slug) => mockCards.find((c) => c.slug === slug) ?? []);
      if (commanders.length === 0 || !commanders.every(isCommanderEligible)) {
        return delay(fail('NOT_FOUND', "That card can't lead a Commander deck."));
      }
      const ids = commanders.map((c) => c.id);
      const identity = unionIdentity(commanders);
      const cards = mockCards
        .filter((c) => !ids.includes(c.id) && !c.typeLine.includes('Land') && withinIdentity(c, identity))
        .sort((a, b) => corpusScore(corpusFor(b.id)) - corpusScore(corpusFor(a.id)))
        .slice(0, 40);
      return delay(ok({ commanderKey: commanderKeyRef(ids), cards }), 400);
    },

    async submitFeedback() {
      feedbackReports += 1;
      return delay(ok({ id: feedbackReports }));
    },
    // Mocks have no admin page to read reports on: a browser's failure goes to the console instead.
    async reportClientError(input) {
      console.warn(`[mock] client error in ${input.area}: ${input.message}`);
      return ok(null);
    },
  };

  const catalog: CatalogApi = {
    async searchPage(input, options) {
      const parsed = parseSearch(input.q);
      const { offset = 0, limit = 24 } = input;
      if (parsed.kind === 'query') {
        const { tree } = parsed;
        const { colorIdentity, cardTypes: types = [], manaValues = [], ownedOnly, sort } = input;
        const owned = ownedOnly ? ownedIds(ownedOnly) : null;
        const inBar = (mv: number, bar: number) => (bar >= CURVE_TOP_MANA_VALUE ? mv >= bar : Math.floor(mv) === bar);
        // Priced at the store named, so `usd:` and the price sorts read its prices; unpriced cards sort last.
        const priced = mockCards.map(mockPricing(input.store).card);
        const byPrice = (a: CardSummary, b: CardSummary, dir: number) =>
          a.price && b.price ? dir * (a.price.usd - b.price.usd) : Number(!a.price) - Number(!b.price);
        const hits = (tree ? priced.filter((card) => mockMatches(card, tree)) : [])
          .filter((c) => !input.commanderEligible || (isCommanderEligible(c) && c.partner !== 'background'))
          .filter((c) => colorIdentity === undefined || withinIdentity(c, colorIdentity))
          .filter((c) => types.every((t) => cardTypes(c.typeLine).includes(t)))
          .filter((c) => manaValues.length === 0 || manaValues.some((bar) => inBar(c.manaValue, bar)))
          .filter((c) => owned === null || owned.has(c.id))
          .sort((a, b) => {
            if (sort === 'price_asc' || sort === 'price_desc') return byPrice(a, b, sort === 'price_asc' ? 1 : -1);
            return sort === 'name_asc' ? a.name.localeCompare(b.name) : sort === 'name_desc' ? b.name.localeCompare(a.name) : 0;
          });
        const cards = hits
          .slice(offset, offset + limit)
          .map((card) => ({ card, ...(input.commanderEligible ? { hasCommanderPage: true as const } : {}) }));
        return delay(ok({ cards, total: hits.length, notes: [] }), 50);
      }
      const { sort } = input;
      const named = await catalog.searchCards(
        {
          q: input.q,
          offset,
          limit,
          ...(sort === 'name_asc' || sort === 'name_desc' ? { sort } : {}),
          ...(input.commanderEligible ? { commanderEligible: true } : {}),
          ...(input.colorIdentity !== undefined ? { colorIdentity: input.colorIdentity } : {}),
          ...(input.cardTypes ? { cardTypes: input.cardTypes } : {}),
          ...(input.manaValues ? { manaValues: input.manaValues } : {}),
          ...(input.ownedOnly ? { ownedOnly: input.ownedOnly } : {}),
          ...(input.partnerFor !== undefined ? { partnerFor: input.partnerFor } : {}),
        },
        options,
      );
      if (!named.ok) return named;
      // The mock commanders each have a commander page, as built commanders do on the real catalog.
      const cards = named.data.map((card) => ({ card, ...(input.commanderEligible ? { hasCommanderPage: true as const } : {}) }));
      return ok({ cards, total: null, notes: [] });
    },

    async searchCardIds(q, options) {
      const parsed = parseSearch(q, { allCards: true });
      if (parsed.kind === 'name') return delay(fail('VALIDATION', 'That search has no codes.'), 50);
      const { tree } = parsed;
      const priced = mockCards.map(mockPricing(options?.store).card);
      return delay(ok(tree ? priced.filter((card) => mockMatches(card, tree)).map((card) => card.id) : []), 50);
    },

    async searchCards({
      q,
      commanderEligible,
      limit = 8,
      colorIdentity,
      cardTypes: types = [],
      manaValues = [],
      offset = 0,
      sort,
      ownedOnly,
      partnerFor,
    }) {
      const needle = q.trim().toLowerCase();
      // The mock catalog pairs any two cards that can share the command zone; the server applies the pair rules.
      if (partnerFor !== undefined) {
        const partners = mockCards
          .filter((c) => c.id !== partnerFor && c.partner !== undefined && c.name.toLowerCase().includes(needle))
          .filter((c) => ownedOnly === undefined || (ownedIds(ownedOnly)?.has(c.id) ?? true))
          .slice(offset, offset + limit);
        return delay(ok(byId.get(partnerFor)?.partner ? partners : []), 50);
      }
      const filtered = colorIdentity !== undefined || types.length > 0 || manaValues.length > 0;
      const inBar = (mv: number, bar: number) => (bar >= CURVE_TOP_MANA_VALUE ? mv >= bar : Math.floor(mv) === bar);
      if (needle.length < 2 && !filtered) return delay(fail('VALIDATION', 'Type at least 2 letters.'));
      const hits = mockCards
        .filter((c) => needle.length < 2 || c.name.toLowerCase().includes(needle))
        // A first commander pick never offers a Background, as on the server: it can't lead alone.
        .filter((c) => !commanderEligible || (isCommanderEligible(c) && c.partner !== 'background'))
        .filter((c) => colorIdentity === undefined || withinIdentity(c, colorIdentity))
        .filter((c) => types.every((t) => cardTypes(c.typeLine).includes(t)))
        .filter((c) => manaValues.length === 0 || manaValues.some((bar) => inBar(c.manaValue, bar)))
        .filter((c) => ownedOnly === undefined || (ownedIds(ownedOnly)?.has(c.id) ?? true))
        .sort((a, b) =>
          sort === undefined
            ? Number(b.name.toLowerCase().startsWith(needle)) - Number(a.name.toLowerCase().startsWith(needle))
            : (sort === 'name_asc' ? 1 : -1) * a.name.localeCompare(b.name),
        )
        .slice(offset, offset + limit);
      return delay(ok(hits), 50);
    },

    async collectionCards({ cardIds, setCodes, printingIds = [] }) {
      const cards = cardIds.flatMap((id) => {
        const card = byId.get(id);
        const oracleText = `${card?.name ?? ''} does what its type line says.`;
        return card ? [{ card, tags: (mockCardTags[id] ?? []).filter((t) => t.depth === 0).map((t) => t.label), oracleText }] : [];
      });
      const sets = setCodes.map((code) => ({ code, name: code, setType: 'expansion', releasedAt: null }));
      // The mock knows a printing only from the collection rows that name it.
      const printings = printingIds.flatMap((id): CollectionPrintingDetail[] => {
        const row = collectionRows.find((r) => r.printingId === id);
        if (!row) return [];
        const usd = byId.get(row.cardId)?.price?.usd ?? null;
        return [
          {
            id,
            cardId: row.cardId,
            setCode: row.setCode ?? 'MOK',
            collectorNumber: '1',
            artist: null,
            prices: { nonfoil: usd, foil: usd === null ? null : usd * 2, etched: null },
          },
        ];
      });
      return delay(ok({ cards, sets, printings }), 40);
    },

    async cardTags({ cardIds }) {
      const rows = cardIds.map((id) => ({ cardId: id, tags: mockCardTags[id] ?? [] })).filter((row) => row.tags.length > 0);
      return delay(ok(rows), 40);
    },

    // Each store's price is the card's mock TCGplayer price scaled, so totals differ by store; Mana Pool lacks every
    // seventh card, so the dropdown shows a store that can't fill the cart. Each price has a product page shaped like
    // the store's own (they don't exist there).
    async storePrices({ cardIds }) {
      const slug = (id: CardId) =>
        (byId.get(id)?.name ?? String(id))
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-|-$/g, '');
      const pages: Record<StorePrices['store'], (id: CardId) => string> = {
        cardkingdom: (id) => `https://www.cardkingdom.com/mtg/mock/${slug(id)}`,
        manapool: (id) => `https://manapool.com/card/mock/${id}/${slug(id)}`,
      };
      const stores = (['cardkingdom', 'manapool'] as const).map((store): StorePrices => ({
        store,
        asOf: MOCK_AS_OF,
        prices: cardIds.flatMap((id) => {
          const card = byId.get(id);
          const usd = card && mockStoreUsd(store, card);
          return usd === undefined ? [] : [{ cardId: id, usd, url: pages[store](id) }];
        }),
      }));
      return delay(ok(stores));
    },

    async cardRules({ cardIds }) {
      const rows = cardIds.flatMap((id): CardRules[] => {
        const card = byId.get(id);
        if (!card) return [];
        const creature = /Creature/.test(card.typeLine);
        return [
          {
            cardId: card.id,
            oracleText: `${card.name} does what its type line says. Mock rules text for the card panel.`,
            power: creature ? '2' : null,
            toughness: creature ? '2' : null,
            loyalty: /Planeswalker/.test(card.typeLine) ? '4' : null,
            defense: null,
            faces: null,
          },
        ];
      });
      return delay(ok(rows), 40);
    },
  };

  const unwrap = <T>(r: Result<T>): T | null => (r.ok ? r.data : null);

  const data: DataApi = {
    async getCardBySlug(slug) {
      const card = mockCards.find((c) => c.slug === slug);
      if (!card) return delay(null);
      const tags = mockCardTags[card.id] ?? [];
      const ancestors = new Map<string, TagRef>();
      for (const tag of tags) {
        const parent = mockTagParent[tag.id];
        if (parent) ancestors.set(parent.id, parent);
      }
      const detail: CardDetail = {
        ...card,
        oracleText: 'Mock oracle text.',
        layout: 'normal',
        faces: null,
        legalCommander: 'legal',
        canBeCommander: isCommanderEligible(card),
        tags,
        tagAncestors: [...ancestors.values()],
        scryfallUri: `https://scryfall.com/search?q=${encodeURIComponent(`!"${card.name}"`)}`,
      };
      return delay(detail);
    },

    async getCardAlternatives(slug, opts) {
      const card = mockCards.find((c) => c.slug === slug);
      if (!card) return delay(null);
      const commander = opts?.commanderSlug ? mockCards.find((c) => c.slug === opts.commanderSlug) : getCard(MOCK_COMMANDER_ID);
      if (!commander) return delay(null);
      const context: RecContext = {
        deck: { commanders: [commander.id], cards: [] },
        bracket: 3,
        bracketSource: 'inferred',
        includeGameChangers: true,
        ownership: null,
      };
      return unwrap(await recs.swap({ context, targetCardId: card.id }));
    },

    async getCommanderBySlug(slug) {
      const commander = mockCards.find((c) => c.slug === slug && isCommanderEligible(c));
      if (!commander) return delay(null);
      const context: RecContext = {
        deck: { commanders: [commander.id], cards: [] },
        bracket: 3,
        bracketSource: 'inferred',
        includeGameChangers: true,
        ownership: null,
      };
      const top = unwrap(await recs.add({ context }));
      if (!top) return null;
      return {
        key: commanderKeyRef([commander.id]),
        top,
        roleProfile: [
          { tag: mockTags.ramp, avgPerDeck: 11.2 },
          { tag: mockTags.draw, avgPerDeck: 9.1 },
          { tag: mockTags.removal, avgPerDeck: 8.4 },
          { tag: mockTags.counter, avgPerDeck: 3 },
        ],
        computedAt: MOCK_AS_OF,
      };
    },

    async searchCards(q, opts) {
      const needle = q.trim().toLowerCase();
      const hits = mockCards
        .filter((c) => c.name.toLowerCase().includes(needle))
        .filter((c) => !opts?.commanderEligible || (isCommanderEligible(c) && c.partner !== 'background'))
        .slice(0, opts?.limit ?? 10);
      return delay(hits, 50);
    },

    async getMySavedDecks() {
      const list: SavedDeckSummary[] = [...decks]
        .filter(([, d]) => !d.ownedByOther)
        .map(([id, d]) => ({
          id: id as DeckId,
          code: deckCode(id),
          name: d.name,
          commanderKey: commanderKeyRef(d.deck.commanders),
          isPublic: d.isPublic,
          isBuilt: d.isBuilt,
          cardCount: d.deck.commanders.length + d.deck.cards.reduce((n, c) => n + c.quantity, 0),
          ...(d.bracket === undefined ? {} : { bracket: d.bracket }),
          ...companionOf(d.deck),
          updatedAt: d.updatedAt,
        }));
      return delay(list);
    },

    async getMyCollectionTotals() {
      if (collectionRows.length === 0) return delay(null);
      return delay({
        uniqueCards: new Set(collectionRows.map((r) => r.cardId)).size,
        totalQuantity: collectionRows.reduce((n, r) => n + r.quantity, 0),
        updatedAt: MOCK_AS_OF,
      });
    },

    async getMyFavorites() {
      return delay(
        [...favorites].map((key) => {
          const [kind, refId] = key.split(':') as [FavoriteKind, string];
          return { kind, refId };
        }),
      );
    },

    async adminListTags(q) {
      const needle = q?.trim().toLowerCase() ?? '';
      const rows: TagAdminRow[] = Object.values(mockTags)
        .filter((tag) => tag.label.toLowerCase().includes(needle) || tag.slug.includes(needle))
        .map((tag) => {
          const disabled = disabledTags.get(tag.id);
          const cardCount = mockCards.filter((c) =>
            (mockCardTags[c.id] ?? []).some((ct) => ct.id === tag.id || mockTagParent[ct.id]?.id === tag.id),
          ).length;
          return {
            tag,
            cardCount,
            disabled: disabled !== undefined,
            disabledReason: disabled?.reason ?? null,
            disabledAt: disabled?.at ?? null,
          };
        });
      return delay(rows);
    },

    async adminSyncStatus() {
      return delay([
        { job: 'scryfall_catalog', status: 'succeeded', startedAt: MOCK_AS_OF, finishedAt: MOCK_AS_OF, rowsChanged: 412, error: null },
        { job: 'oracle_tags', status: 'succeeded', startedAt: MOCK_AS_OF, finishedAt: MOCK_AS_OF, rowsChanged: 1893, error: null },
        { job: 'archidekt_crawl', status: 'running', startedAt: MOCK_AS_OF, finishedAt: null, rowsChanged: 5120, error: null },
      ]);
    },
  };

  return { recs, actions, catalog, data };
}
