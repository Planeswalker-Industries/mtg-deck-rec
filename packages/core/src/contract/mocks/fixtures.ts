import { slugify } from '../../parse/normalize';
import { isCompanionCard } from '../../formats/commander/companion';
import type { CardImageSet, CardSummary, TagRef } from '../cards';
import type { TokenPrinting } from '../collection';
import type { CardId, Finish, OracleId, TagId, TokenPrintingId } from '../ids';
import scryfall from './scryfall-cards.json';

export { slugify };

/** When the fixture prices were fetched from Scryfall. */
export const MOCK_AS_OF = scryfall.pricesAsOf;

const uuid = (prefix: string, n: number) => `${prefix}-0000-4000-8000-${String(n).padStart(12, '0')}`;

/** "Sea Gate Restoration // Sea Gate, Reborn" → "Sea Gate Restoration" */
export const frontFaceName = (name: string) => name.split(' // ')[0] ?? name;

const tag = (n: number, slug: string, label: string): TagRef => ({ id: uuid('10000000', n) as TagId, slug, label });

export const mockTags = {
  ramp: tag(1, 'ramp', 'Ramp'),
  manaRock: tag(2, 'mana-rock', 'Mana rock'),
  landRamp: tag(3, 'ramp-land', 'Land ramp'),
  manaDork: tag(4, 'mana-dork', 'Mana dork'),
  removal: tag(5, 'removal', 'Removal'),
  spotRemoval: tag(6, 'removal-creature', 'Creature removal'),
  bounce: tag(7, 'bounce', 'Bounce'),
  counter: tag(8, 'counterspell', 'Counterspell'),
  draw: tag(9, 'card-advantage', 'Card advantage'),
  landTutor: tag(10, 'tutor-land-to-battlefield', 'Land tutor to battlefield'),
} as const;

/** child tag id → parent tag */
export const mockTagParent: Record<string, TagRef> = {
  [mockTags.manaRock.id]: mockTags.ramp,
  [mockTags.landRamp.id]: mockTags.ramp,
  [mockTags.manaDork.id]: mockTags.ramp,
  [mockTags.spotRemoval.id]: mockTags.removal,
  [mockTags.bounce.id]: mockTags.removal,
};

const t = mockTags;
/** Hand-assigned stand-ins for Tagger data, keyed by card name. Command Tower is deliberately untagged. */
const TAGS_BY_NAME: Record<string, TagRef[]> = {
  'Chulane, Teller of Tales': [t.draw],
  'Sol Ring': [t.manaRock],
  'Arcane Signet': [t.manaRock],
  'Mind Stone': [t.manaRock, t.draw],
  'Fellwar Stone': [t.manaRock],
  'Talisman of Unity': [t.manaRock],
  Cultivate: [t.landRamp, t.landTutor],
  "Kodama's Reach": [t.landRamp, t.landTutor],
  Farseek: [t.landRamp, t.landTutor],
  "Nature's Lore": [t.landRamp, t.landTutor],
  'Three Visits': [t.landRamp, t.landTutor],
  'Rampant Growth': [t.landRamp, t.landTutor],
  'Growth Spiral': [t.landRamp, t.draw],
  'Birds of Paradise': [t.manaDork],
  'Llanowar Elves': [t.manaDork],
  'Elvish Mystic': [t.manaDork],
  'Swords to Plowshares': [t.spotRemoval],
  'Path to Exile': [t.spotRemoval],
  'Generous Gift': [t.spotRemoval],
  'Beast Within': [t.spotRemoval],
  'Lightning Bolt': [t.spotRemoval],
  Counterspell: [t.counter],
  'Arcane Denial': [t.counter],
  'Swan Song': [t.counter],
  'Rhystic Study': [t.draw],
  'Guardian Project': [t.draw],
  'Beast Whisperer': [t.draw],
  'Fact or Fiction': [t.draw],
  'Sea Gate Restoration // Sea Gate, Reborn': [t.draw],
  'Cyclonic Rift': [t.bounce],
  'Command Tower': [],
};

const toFinish = (finish: string): Finish => (finish === 'foil' || finish === 'etched' ? finish : 'nonfoil');

/** What the mock pool's mana cards make and find, as the catalog would fill producedMana / findsMana. */
const MANA_BY_NAME: Record<string, Pick<CardSummary, 'producedMana' | 'findsMana' | 'findsBasicOnly'>> = {
  'Sol Ring': { producedMana: 'C' },
  'Arcane Signet': { producedMana: 'WUBRG' },
  'Mind Stone': { producedMana: 'C' },
  'Fellwar Stone': { producedMana: 'WUBRG' },
  'Talisman of Unity': { producedMana: 'WGC' },
  Cultivate: { findsMana: 'WUBRGC', findsBasicOnly: true },
  "Kodama's Reach": { findsMana: 'WUBRGC', findsBasicOnly: true },
  Farseek: { findsMana: 'WUBR' },
  "Nature's Lore": { findsMana: 'G' },
  'Three Visits': { findsMana: 'G' },
  'Rampant Growth': { findsMana: 'WUBRGC', findsBasicOnly: true },
  'Birds of Paradise': { producedMana: 'WUBRG' },
  'Llanowar Elves': { producedMana: 'G' },
  'Elvish Mystic': { producedMana: 'G' },
  'Command Tower': { producedMana: 'WUBRG' },
  'Sea Gate Restoration // Sea Gate, Reborn': { producedMana: 'U' },
  Plains: { producedMana: 'W' },
  Island: { producedMana: 'U' },
  Forest: { producedMana: 'G' },
};

/** Real Scryfall data (names, images, prices, Game Changer flags) for a small card pool. */
export const mockCards: CardSummary[] = scryfall.cards.map((c, i) => ({
  id: (i + 1) as CardId,
  oracleId: c.oracleId as OracleId,
  name: c.name,
  slug: slugify(c.name),
  manaValue: c.manaValue,
  manaCost: c.manaCost,
  typeLine: c.typeLine,
  colorIdentity: c.colorIdentity,
  images: c.images,
  gameChanger: c.gameChanger,
  keywords: c.keywords ?? [],
  ...(isCompanionCard(c.keywords ?? []) ? { companion: true as const } : {}),
  ...MANA_BY_NAME[c.name],
  price: c.price ? { usd: c.price.usd, finish: toFinish(c.price.finish), asOf: MOCK_AS_OF, source: 'scryfall' } : null,
}));

const MOCK_TOKEN_ID = '7b7f2e3a-ec43-4408-affd-a09338566ce3';
const mockTokenFace = (face: 'front' | 'back'): CardImageSet => {
  const image = (size: string) => `https://cards.scryfall.io/${size}/${face}/7/b/${MOCK_TOKEN_ID}.jpg`;
  return { small: image('small'), normal: image('normal'), large: image('large'), artCrop: image('art_crop') };
};

/** The one token the mocks know, a real two-faced one, so a spec that names it passes on the real catalog too. */
export const mockToken: TokenPrinting = {
  id: MOCK_TOKEN_ID as TokenPrintingId,
  name: 'Incubator // Phyrexian',
  typeLine: 'Token Artifact — Incubator // Token Artifact Creature — Phyrexian',
  setCode: 'TFRC',
  collectorNumber: '13',
  images: { front: mockTokenFace('front'), back: mockTokenFace('back') },
};

export const mockCardTags: Record<number, TagRef[]> = Object.fromEntries(mockCards.map((c) => [c.id, TAGS_BY_NAME[c.name] ?? []]));

export const MOCK_COMMANDER_ID = 1 as CardId;

export const mockDecklistText = `Commander
1 Chulane, Teller of Tales

Deck
1 Sol Ring
1 Arcane Signet
1 Mind Stone
1 Cultivate
1 Kodama's Reach
1 Birds of Paradise
1 Llanowar Elves
1 Swords to Plowshares
1 Beast Within
1 Counterspell
1 Cyclonic Rift
1 Rhystic Study
1 Fact or Fiction
1 Sea Gate Restoration
1 Lightning Bolt
1 Command Tower
`;
