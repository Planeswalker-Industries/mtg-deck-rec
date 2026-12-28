import { z } from 'zod';
import type { CardSummary } from '../contract';
import { deckBudgetSchema, MAX_DECK_NAME_CHARS, recContextSchema, statChoicesSchema } from '../contract/schemas';
import type { ReadyBuild } from './ready-build';

/*
 * A card and a built deck as browser storage keeps them. Storage is untrusted: anything can be in it, and a page that
 * renders a half-card breaks on every visit until the entry expires. So every field a screen reads is checked, and images
 * are taken only over https.
 */

const imageUrl = z.string().startsWith('https://');
const imageSet = z.looseObject({ small: imageUrl, normal: imageUrl, large: imageUrl, artCrop: imageUrl });

export const storedCardSchema = z.looseObject({
  id: z.int().positive(),
  oracleId: z.string(),
  name: z.string().min(1),
  slug: z.string(),
  manaValue: z.number(),
  manaCost: z.string(),
  typeLine: z.string(),
  colorIdentity: z.string(),
  images: z.looseObject({ front: imageSet, back: imageSet.nullable() }).nullable(),
  gameChanger: z.boolean(),
  keywords: z.array(z.string()),
  price: z.looseObject({ usd: z.number(), finish: z.string(), asOf: z.string(), source: z.string() }).nullable(),
  artist: z.string().optional(),
  roles: z.array(z.string()).optional(),
}) as unknown as z.ZodType<CardSummary>;

/** A deck's commanders: one or two. */
export const storedCommandersSchema = z.array(storedCardSchema).min(1).max(2);

export const storedBracketSchema = z.literal([1, 2, 3, 4, 5]);

const cardId = z.int().positive();
const entry = z.looseObject({ cardId, quantity: z.int().positive(), section: z.string() });
const category = z.enum(['creature', 'instant', 'sorcery', 'artifact', 'enchantment', 'planeswalker', 'battle', 'land']);
const score = z.looseObject({
  total: z.number(),
  components: z.record(z.string(), z.number().nullable()),
  effectiveWeights: z.record(z.string(), z.number()),
});
const owned = z.looseObject({ quantity: z.number() }).nullable();
const ids = z.array(cardId);

const resultSchema = z.looseObject({
  commanderKey: z.looseObject({ slug: z.string().nullable(), commanders: storedCommandersSchema, deckCount: z.number() }),
  confidence: z.string(),
  groups: z.array(
    z.looseObject({
      category,
      cards: z.array(z.looseObject({ card: storedCardSchema, origin: z.enum(['kept', 'pick', 'fill']), owned, score })),
    }),
  ),
  basics: z.array(z.looseObject({ card: storedCardSchema, quantity: z.int().positive() })),
  combos: z.array(z.looseObject({ card: storedCardSchema, url: z.string().startsWith('https://'), results: z.array(z.string()) })),
  estimatedBracket: storedBracketSchema,
  bracketSignals: z.looseObject({
    gameChangerCount: z.number(),
    comboBracket: storedBracketSchema.nullable(),
    gameChangerCategoryIds: z.record(z.string(), ids),
    massLandDenialIds: ids,
    extraTurnIds: ids,
  }),
  shortfall: z.looseObject({ budgeted: z.boolean(), excludesGameChangers: z.boolean(), openSlots: z.number(), missingIds: ids }).optional(),
  feasibility: z.looseObject({
    slots: z.number(),
    filled: z.number(),
    filledByValue: z.number(),
    open: z.number(),
    collectionGaps: z.array(z.string()),
  }),
});

const storedBuildShape = z.object({
  fromCollection: z.boolean(),
  request: z.object({
    commanders: storedCommandersSchema,
    bracket: storedBracketSchema,
    competitive: z.boolean().optional(),
    kept: z.array(entry).optional(),
    list: z.object({ entries: z.array(entry), cards: z.array(storedCardSchema) }).optional(),
    choices: statChoicesSchema.optional(),
    budget: deckBudgetSchema.optional(),
    savedAs: z.object({ name: z.string().max(MAX_DECK_NAME_CHARS), isPublic: z.boolean() }).optional(),
  }),
  context: recContextSchema,
  upgrade: z.object({ budget: deckBudgetSchema.nullable() }).optional(),
  result: resultSchema,
});

/** A build read back from storage, its context without a collection. */
export const storedBuildSchema: z.ZodType<ReadyBuild> = storedBuildShape.transform(
  ({ fromCollection, request, context, upgrade, result }): ReadyBuild => {
    const { list } = request;
    return {
      fromCollection,
      // The schema checked what the screens read; the rest of each contract type rides along as stored.
      request: {
        ...request,
        ...(list ? { list: { entries: list.entries, cards: new Map(list.cards.map((card) => [card.id, card])) } } : {}),
      } as ReadyBuild['request'],
      context,
      ...(upgrade ? { upgrade: { budget: upgrade.budget ?? null } } : {}),
      result: result as unknown as ReadyBuild['result'],
    };
  },
);

/** A build as storage keeps it, for JSON. */
export function storableBuild({ request, context, result, fromCollection, upgrade }: ReadyBuild) {
  const { list } = request;
  return {
    fromCollection,
    request: { ...request, ...(list ? { list: { entries: list.entries, cards: [...list.cards.values()] } } : {}) },
    // Thousands of owned ids, and stale by the next visit.
    context: { ...context, ownership: null },
    ...(upgrade ? { upgrade } : {}),
    result,
  };
}
