import { z } from 'zod';
import type { DeckBudget, DeckInput, StatChoices } from './decks';
import type { ApiError, Result } from './errors';
import type { CardId, CommanderKeyId, DeckId, PrintingId, TagId, TokenPrintingId } from './ids';
import type { OwnershipInput, RecBudget, RecContext, RecEvent, ScoreComponent, VoteContext } from './recs';
import type { ClientErrorReport } from './client-errors';
import type { JourneyStartKind } from './transport';
import { PLAYER_STEPS, type StepCount } from './steps';
import type { AffiliateStore, BuyPress, PricedStore } from './shop';
import { BUY_PLACEMENTS } from '../shop/tcgplayer';
import { CURVE_TOP_MANA_VALUE } from '../journey/deck-stats';
import { TYPE_FILTERS } from '../scoring/add';
import { MAX_CODE_SEARCH_CHARS, parseSearch } from '../search/query';
import { MAX_TOURS_SEEN, TOUR_ID_PATTERN } from '../tours/ids';
import {
  ERROR_AREA_PATTERN,
  MAX_ERROR_AREA_CHARS,
  MAX_ERROR_CODE_CHARS,
  MAX_ERROR_CONTEXT_KEYS,
  MAX_ERROR_CONTEXT_KEY_CHARS,
  MAX_ERROR_CONTEXT_VALUE_CHARS,
  MAX_ERROR_MESSAGE_CHARS,
  MAX_ERROR_NAME_CHARS,
  MAX_ERROR_PATH_CHARS,
  MAX_ERROR_STACK_CHARS,
} from '../errors';

/**
 * Runtime validation for contract inputs that arrive over the network (Route Handler bodies, Server Action arguments).
 * Schemas whose output is typed as a contract type fail typecheck when the contract drifts.
 */
export type InputSchema<T> = z.ZodType<T>;

export const MAX_DECKLIST_CHARS = 20_000;
/**
 * The most lines a deck can list, in every layer: the seeds of app_config.decks.maxCards (save_deck refuses more) and
 * app_config.serving_limits.deckCards (the serving functions read no more) hold the same number, and `yarn check:rules`
 * fails when the three differ (the deck-cap mirror in scripts/check-rules.mjs).
 */
export const MAX_DECK_ENTRIES = 250;
/** What a player reads when a list is over the cap, wherever it is refused. */
export const DECK_TOO_LONG_MESSAGE = `A deck can list at most ${MAX_DECK_ENTRIES} cards.`;
/**
 * The refusal for a resolved list over the cap, or null. A paste or an import answers with it at once, so the player
 * reads it where the list went in, not at the first request that sends the deck (owner, 2026-12-19).
 */
export const deckTooLong = (deck: DeckInput): ApiError | null =>
  deck.cards.length > MAX_DECK_ENTRIES ? { code: 'PAYLOAD_TOO_LARGE', message: DECK_TOO_LONG_MESSAGE } : null;
/**
 * Owned cards a session request may send: card ids, one per card. Not the same bound as
 * app_config.collections.maxEntries (100,000), which counts an account's collection rows, one per printing, finish,
 * condition and language, so the two are different units and stay separate numbers.
 */
export const MAX_OWNED_CARDS = 60_000;
/** Cards an add request may leave out. Its own bound, not the deck cap: a round may pass on more cards than a deck lists. */
export const MAX_ADD_EXCLUDE = 400;
const MAX_URL_CHARS = 2_000;
/**
 * Deck stats lines a deck can hold a choice for, or open to buying: about twice the lines Deck stats shows. save_deck's
 * fallback for app_config.decks.maxStatChoices holds the same number (the stat-choices mirror in scripts/check-rules.mjs).
 */
export const MAX_STAT_CHOICES = 32;
/**
 * A line key is a role's tag id (a UUID), a card type, 'curve', 'lands', 'basicLands' or 'sources:B'. save_deck's
 * fallback for app_config.decks.maxStatChoiceKeyChars holds the same number (the stat-key-chars mirror).
 */
const MAX_STAT_LINE_KEY_CHARS = 64;
/**
 * Most copies of one card a collection can hold: collection_items.quantity's check, and the caps in
 * commit_collection_import and set_collection_card_quantity (the card-copies mirror in scripts/check-rules.mjs).
 */
export const MAX_CARD_COPIES = 100_000;
const MAX_COPIES = 250;
/** A feedback report's length, matching feedback_reports.message's check. */
export const MAX_FEEDBACK_CHARS = 2_000;
/** The page a report was sent from, matching feedback_reports.page_path's check. */
export const MAX_FEEDBACK_PATH_CHARS = 500;

const cardId = (message: string) =>
  z
    .int({ error: message })
    .min(1, message)
    .transform((id) => id as CardId);

const deckId = (message: string) =>
  z
    .string({ error: message })
    .uuid(message)
    .transform((id) => id as DeckId);

/** A deck's id as a browser kept it. */
export const deckIdSchema = deckId('That deck is not valid.');

export const deckInputSchema: InputSchema<DeckInput> = z.object(
  {
    commanders: z.array(cardId('Invalid commander.')).max(2, 'A deck has at most two commanders.'),
    cards: z
      .array(
        z.object({
          cardId: cardId('Invalid card in the deck.'),
          quantity: z.int().min(1).max(MAX_COPIES),
          section: z.enum(['commander', 'main', 'sideboard', 'maybeboard', 'companion']),
        }),
      )
      .max(MAX_DECK_ENTRIES, DECK_TOO_LONG_MESSAGE),
  },
  { error: "That deck isn't valid." },
);

const ownershipSchema: InputSchema<OwnershipInput> = z.discriminatedUnion(
  'kind',
  [
    z
      .object({
        kind: z.literal('session'),
        catalogEpoch: z.string().max(100),
        ownedCardIds: z.array(cardId('Invalid card in the collection.')).max(MAX_OWNED_CARDS, 'That collection is too large.'),
        quantities: z.array(z.int().min(1).max(MAX_CARD_COPIES)).max(MAX_OWNED_CARDS, 'That collection is too large.').optional(),
      })
      .refine((o) => o.quantities === undefined || o.quantities.length === o.ownedCardIds.length, {
        error: 'Invalid collection.',
        path: ['quantities'],
      }),
    z.object({ kind: z.literal('account'), deckId: deckId('That deck is not valid.').optional() }),
  ],
  { error: 'Invalid collection.' },
);

const statLineKey = z
  .string({ error: 'Invalid Deck stats line.' })
  .min(1, 'Invalid Deck stats line.')
  .max(MAX_STAT_LINE_KEY_CHARS, 'Invalid Deck stats line.');

/** The player's choices per Deck stats line (v35). */
export const statChoicesSchema: InputSchema<StatChoices> = z
  .record(statLineKey, z.enum(['ignore', 'buy'], { error: 'A Deck stats choice is ignore or buy.' }), {
    error: 'Invalid Deck stats choices.',
  })
  .refine((choices) => Object.keys(choices).length <= MAX_STAT_CHOICES, { error: `At most ${MAX_STAT_CHOICES} Deck stats choices.` });

/**
 * Largest dollar amount a budget field takes. A budget only narrows results, so this is an input sanity bound, not an
 * anti-abuse threshold (which would live in app_config): far above any Commander deck's cost. save_deck's fallback for
 * app_config.decks.maxBudgetUsd holds the same number (the budget-bound mirror in scripts/check-rules.mjs).
 */
export const MAX_BUDGET_USD = 100_000;

const usd = (message: string) =>
  z
    .number({ error: message })
    .min(0, "A budget can't be negative.")
    .max(MAX_BUDGET_USD, `A budget is at most $${MAX_BUDGET_USD.toLocaleString('en-US')}.`);

/** The stores whose own price lists the worker reads (v55): a request names one to be priced at it (v64). */
export const PRICED_STORES = ['manapool', 'cardkingdom'] as const satisfies readonly PricedStore[];

const isEmpty = (budget: object) => Object.values(budget).every((value) => value === undefined);

/** A request's budget (v37). An empty one parses to none. */
export const budgetSchema: InputSchema<RecBudget | undefined> = z
  .object(
    { cardCapUsd: usd('Enter a price per card.').optional(), spendLeftUsd: usd('Enter an amount to spend.').optional() },
    { error: 'Invalid budget.' },
  )
  .transform((budget) => (isEmpty(budget) ? undefined : budget));

const deckBudgetFields: InputSchema<DeckBudget> = z.object(
  { cardCapUsd: usd('Enter a price per card.').optional(), spendUsd: usd('Enter an amount to spend.').optional() },
  { error: 'Invalid budget.' },
);

/** A budget as the player sets it and a saved deck keeps it (v37). An empty one parses to none. */
export const deckBudgetSchema: InputSchema<DeckBudget | undefined> = deckBudgetFields.transform((budget) =>
  isEmpty(budget) ? undefined : budget,
);

export const recContextSchema: InputSchema<RecContext> = z.object(
  {
    deck: deckInputSchema,
    bracket: z.literal([1, 2, 3, 4, 5], { error: 'Pick a bracket from 1 to 5.' }),
    bracketSource: z.enum(['inferred', 'user'], { error: 'Invalid bracket source.' }),
    competitive: z.boolean({ error: 'Invalid Tournament (cEDH) setting.' }).optional(),
    includeGameChangers: z.boolean({ error: 'Invalid Game Changer setting.' }),
    /** Omitted means collection-less. */
    ownership: ownershipSchema.nullable().default(null),
    ownershipMode: z.enum(['only', 'first'], { error: 'Invalid collection setting.' }).optional(),
    buyFor: z.array(statLineKey).max(MAX_STAT_CHOICES, 'Too many Deck stats lines.').optional(),
    budget: budgetSchema.optional(),
    /** Absent means TCGplayer (v64). */
    store: z.enum(PRICED_STORES, { error: 'Invalid store.' }).optional(),
  },
  { error: 'Missing deck.' },
);

const limit = z.int().min(1).optional();
const request = { error: 'Invalid request.' };

export const swapInputSchema = z.object({ context: recContextSchema, targetCardId: cardId('Pick a card to replace.'), limit }, request);
/** The pairs worth a decision (v63): the deck, what they are for and the round's swaps so far. */
export const swapPairsInputSchema = z.object(
  {
    context: recContextSchema,
    purpose: z.enum(['swap', 'upgrades'], { error: 'Invalid request.' }),
    swapped: z
      .array(z.object({ targetId: cardId('Invalid swap.'), replacementId: cardId('Invalid swap.') }, request))
      .max(MAX_DECK_ENTRIES, 'Too many cards in one request.')
      .optional(),
  },
  request,
);
export const addInputSchema = z.object(
  {
    context: recContextSchema,
    limitPerCategory: limit,
    excludeCardIds: z.array(cardId('Invalid card to leave out.')).max(MAX_ADD_EXCLUDE, 'Too many cards to leave out.').optional(),
  },
  request,
);
export const cutInputSchema = z.object({ context: recContextSchema, limit }, request);
/** A build (v24): the context's main cards are cards to keep; `fill` says what fills slots the collection can't. */
export const buildInputSchema = z.object({ context: recContextSchema, fill: z.enum(['none', 'value']).optional() }, request);
/** Commanders a collection suits (v59): the collection and nothing else. */
export const discoverInputSchema: InputSchema<{ ownership: OwnershipInput }> = z.object({ ownership: ownershipSchema }, request);
/** Fix's pool (v35): the deck, its bracket and its collection, as for adds and cuts. */
export const fixInputSchema = z.object({ context: recContextSchema }, request);
/** Most upgrades one request may ask for (v40): Finish shows five; the cap leaves room without scanning more. */
export const MAX_UPGRADES_LIMIT = 10;
/** Upgrades worth buying (v40): the deck as it stands and its collection; `limit` 1 to MAX_UPGRADES_LIMIT. */
export const upgradesInputSchema = z.object(
  {
    context: recContextSchema,
    limit: z.int().min(1).max(MAX_UPGRADES_LIMIT, `At most ${MAX_UPGRADES_LIMIT} upgrades.`).optional(),
  },
  request,
);

export const parseDeckInputSchema = z.object(
  {
    text: z
      .string({ error: 'Send the decklist as text.' })
      .max(MAX_DECKLIST_CHARS, `Decklists can be at most ${MAX_DECKLIST_CHARS.toLocaleString('en-US')} characters.`),
  },
  request,
);
export const importDeckInputSchema = z.object(
  { url: z.string({ error: 'Paste a link to a deck.' }).trim().max(MAX_URL_CHARS, 'That link is too long.') },
  request,
);
export const analyzeDeckInputSchema = z.object({ deck: deckInputSchema }, request);
/** Coverage requires a collection, unlike recommendations' nullable ownership. */
export const deckCoverageInputSchema = z.object({ deck: deckInputSchema, ownership: ownershipSchema }, request);
export const commanderInputSchema = z.object({ commanderId: cardId("That commander isn't valid.") }, request);
export const commanderRequestInputSchema = z.object(
  { requestId: z.string({ error: "That deck lookup isn't valid." }).regex(/^\d{1,15}$/, "That deck lookup isn't valid.") },
  request,
);

export const MAX_VOTE_CANDIDATES_SHOWN = 50;
const MAX_VOTE_MATCHED_TAGS = 50;

const voteContextSchema: InputSchema<VoteContext> = z.object(
  {
    source: z.enum(['deck', 'rater'], { error: 'Invalid vote source.' }),
    sessionId: z.guid('Invalid vote session.'),
    commanderIds: z.array(cardId('Invalid commander.')).max(2, 'A deck has at most two commanders.'),
    position: z
      .int()
      .min(0)
      .max(MAX_VOTE_CANDIDATES_SHOWN - 1),
    shownCardIds: z
      .array(cardId('Invalid card shown.'))
      .max(MAX_VOTE_CANDIDATES_SHOWN, `At most ${MAX_VOTE_CANDIDATES_SHOWN} candidates can be shown for a card.`),
    matchedTagIds: z
      .array(z.guid('Invalid tag.').transform((id) => id as TagId))
      .max(MAX_VOTE_MATCHED_TAGS, `At most ${MAX_VOTE_MATCHED_TAGS} matched tags.`),
  },
  { error: 'Invalid vote details.' },
);

/** The most cards one recorded list holds: a build's 99 and then some. */
export const MAX_REC_EVENT_CARDS = 120;
const SCORE_COMPONENTS = [
  'tag',
  'manaValue',
  'staple',
  'corpus',
  'votes',
  'role',
  'curve',
  'deck',
  'mana',
] as const satisfies readonly ScoreComponent[];

export const recEventInputSchema: InputSchema<RecEvent> = z
  .object(
    {
      kind: z.enum(['shown', 'accepted', 'declined'], { error: 'Invalid event.' }),
      mode: z.enum(['add', 'cut', 'swap', 'build'], { error: 'Invalid event list.' }),
      batchId: z.guid('Invalid event batch.'),
      cardIds: z
        .array(cardId('Invalid card.'))
        .min(1, 'An event names at least one card.')
        .max(MAX_REC_EVENT_CARDS, `An event names at most ${MAX_REC_EVENT_CARDS} cards.`),
      position: z
        .int()
        .min(0)
        .max(MAX_REC_EVENT_CARDS - 1)
        .optional(),
      targetCardId: cardId('Invalid card being replaced.').optional(),
      commanderIds: z.array(cardId('Invalid commander.')).max(2, 'A deck has at most two commanders.'),
      bracket: z.literal([1, 2, 3, 4, 5], { error: 'Pick a bracket from 1 to 5.' }),
      collection: z.enum(['none', 'only', 'first'], { error: 'Invalid collection setting.' }),
      components: z.partialRecord(z.enum(SCORE_COMPONENTS), z.number().min(0).max(1).nullable()).optional(),
    },
    request,
  )
  .refine((e) => (e.kind === 'shown' ? e.position === undefined : e.position !== undefined && e.cardIds.length === 1), {
    message: 'A list shown has no position; a decision names one card and its position.',
    path: ['position'],
  });

/** The most events one recordRecEvents call carries, one per card: a full list's decisions (`MAX_REC_EVENT_CARDS`). */
export const MAX_REC_EVENTS_PER_CALL = 120;

/** Matching journey_starts_hourly.kind's check. */
export const JOURNEY_START_KINDS = ['paste', 'build'] as const satisfies readonly JourneyStartKind[];

export const recordJourneyStartInputSchema: InputSchema<{ kind: JourneyStartKind }> = z.object(
  { kind: z.enum(JOURNEY_START_KINDS) },
  request,
);

export const recordStepInputSchema: InputSchema<StepCount> = z.object(
  { step: z.enum(PLAYER_STEPS, { error: 'Invalid step.' }), fromDiscovery: z.boolean({ error: 'Invalid step.' }) },
  request,
);

export const recEventsInputSchema: InputSchema<{ events: RecEvent[] }> = z
  .object(
    {
      events: z
        .array(recEventInputSchema)
        .min(1, 'Send at least one event.')
        .max(MAX_REC_EVENTS_PER_CALL, `At most ${MAX_REC_EVENTS_PER_CALL} events per call.`),
    },
    request,
  )
  .refine(({ events }) => events.every((e) => e.batchId === events[0]?.batchId), {
    message: 'Every event in one call comes from the same list.',
    path: ['events'],
  });

export const castVoteInputSchema = z
  .object(
    {
      targetCardId: cardId('Pick the card being replaced.'),
      replacementCardId: cardId('Pick the replacement card.'),
      value: z.literal([-1, 0, 1], { error: 'A vote is -1, 0 or 1.' }),
      commanderKeyId: z
        .int()
        .min(1)
        .transform((id) => id as CommanderKeyId)
        .optional(),
      context: voteContextSchema.optional(),
    },
    request,
  )
  .refine((vote) => vote.targetCardId !== vote.replacementCardId, {
    message: "A card can't replace itself.",
    path: ['replacementCardId'],
  });

export const MAX_SEARCH_QUERY_CHARS = 100;
export const MAX_SEARCH_LIMIT = 20;
/** How deep the deckbuilder's "more" button can page a filtered search: thirty pages of the maximum. */
export const MAX_SEARCH_OFFSET = 600;

export const MAX_CARD_TAG_IDS = 400;

export const cardTagsInputSchema = z.object(
  {
    cardIds: z
      .array(cardId('That card is not valid.'))
      .min(1, 'Ask for at least one card.')
      .max(MAX_CARD_TAG_IDS, 'Too many cards in one request.'),
  },
  request,
);

/** A step's worth of cards on screen: a swap list's targets with their replacements, or an add list. */
export const MAX_CARD_RULES_IDS = 120;

export const cardRulesInputSchema = z.object(
  {
    cardIds: z
      .array(cardId('That card is not valid.'))
      .min(1, 'Ask for at least one card.')
      .max(MAX_CARD_RULES_IDS, 'Too many cards in one request.'),
  },
  request,
);

/** A cart's cards (v55): at most a deck's worth, the cap `serving_store_prices` also reads. */
export const storePricesInputSchema = z.object(
  {
    cardIds: z
      .array(cardId('That card is not valid.'))
      .min(1, 'Ask for at least one card.')
      .max(MAX_DECK_ENTRIES, 'Too many cards in one request.'),
  },
  request,
);

/** The stores a Buy can send a cart to (v55). */
export const AFFILIATE_STORES = ['tcgplayer', 'manapool', 'cardkingdom'] as const satisfies readonly AffiliateStore[];

export const setAffiliatePreferredInputSchema = z.object({ store: z.enum(AFFILIATE_STORES, { error: 'Pick a store.' }) }, request);

export const recordBuyPressInputSchema: InputSchema<BuyPress> = z.object(
  { placement: z.enum(BUY_PLACEMENTS, { error: 'Invalid link.' }), store: z.enum(AFFILIATE_STORES, { error: 'Invalid link.' }) },
  request,
);

export const addToursSeenInputSchema = z.object(
  {
    ids: z.array(z.string().regex(TOUR_ID_PATTERN, 'That tutorial is not valid.')).min(1).max(MAX_TOURS_SEEN, 'Too many tutorials.'),
  },
  request,
);

export const setToursOnInputSchema = z.object({ on: z.boolean({ error: 'Turn tutorials on or off.' }) }, request);

export const MAX_COLLECTION_CARD_IDS = 1000;
export const MAX_COLLECTION_SET_CODES = 1000;
/** Printings per call, like the cards: a collection's printings come in chunks alongside them (v45). */
export const MAX_COLLECTION_PRINTING_IDS = 1000;

const printingId = (message: string) => z.guid(message).transform((id) => id as PrintingId);
const finish = z.enum(['nonfoil', 'foil', 'etched'], { error: 'That finish is not valid.' });
/** Scryfall set codes are 3–6 letters and digits; a little room either way. */
const MAX_SET_CODE_CHARS = 8;

export const collectionCardsInputSchema = z.object(
  {
    cardIds: z.array(cardId('That card is not valid.')).max(MAX_COLLECTION_CARD_IDS, 'Too many cards in one request.'),
    setCodes: z.array(z.string().trim().min(1).max(MAX_SET_CODE_CHARS)).max(MAX_COLLECTION_SET_CODES, 'Too many sets in one request.'),
    printingIds: z
      .array(printingId('That printing is not valid.'))
      .max(MAX_COLLECTION_PRINTING_IDS, 'Too many printings in one request.')
      .optional(),
  },
  request,
);

export const searchCardsInputSchema = z
  .object(
    {
      q: z
        .string({ error: 'Type part of a card name.' })
        .trim()
        .max(MAX_SEARCH_QUERY_CHARS, `Searches can be at most ${MAX_SEARCH_QUERY_CHARS} characters.`),
      commanderEligible: z.boolean().optional(),
      limit: z.int().min(1).max(MAX_SEARCH_LIMIT).optional(),
      colorIdentity: z
        .string()
        .regex(/^[WUBRG]{0,5}$/, 'Invalid colors.')
        .optional(),
      // One entry per type or cost at most, so the lists are bounded by the closed sets they draw from.
      cardTypes: z
        .array(z.enum(TYPE_FILTERS, { error: 'Invalid card type.' }))
        .max(TYPE_FILTERS.length, 'Too many card types.')
        .optional(),
      manaValues: z
        .array(z.int().min(0).max(CURVE_TOP_MANA_VALUE, 'Invalid mana value.'))
        .max(CURVE_TOP_MANA_VALUE + 1, 'Too many mana values.')
        .optional(),
      offset: z.int().min(0).max(MAX_SEARCH_OFFSET).optional(),
      sort: z.enum(['name_asc', 'name_desc'], { error: 'Invalid sort.' }).optional(),
      ownedOnly: ownershipSchema.optional(),
      partnerFor: cardId("That commander isn't valid.").optional(),
    },
    request,
  )
  // A name of 2+ letters, or a filter to browse by: an empty search with nothing to narrow it would be the whole catalog.
  // A partner search is narrow by itself (a few dozen cards at most).
  .refine(
    (v) =>
      v.q.length >= 2 ||
      v.partnerFor !== undefined ||
      (v.cardTypes?.length ?? 0) > 0 ||
      (v.manaValues?.length ?? 0) > 0 ||
      (v.q.length === 0 && v.colorIdentity !== undefined),
    {
      message: 'Type at least 2 letters.',
      path: ['q'],
    },
  );

/** Cards in one page of results: a whole number of rows at three, four, six and eight across. */
export const SEARCH_PAGE_SIZE = 24;
/** The most a page may ask for: the search API refuses more (maxSearchLimit). */
export const MAX_SEARCH_PAGE_LIMIT = 50;

const codeSearchText = z
  .string({ error: 'Type a card name or a search code.' })
  .trim()
  .max(MAX_CODE_SEARCH_CHARS, `Searches can be at most ${MAX_CODE_SEARCH_CHARS} characters.`);

export const searchPageInputSchema = z
  .object(
    {
      q: codeSearchText,
      sort: z.enum(['name_asc', 'name_desc', 'mv_asc', 'mv_desc', 'price_asc', 'price_desc'], { error: 'Invalid sort.' }).optional(),
      offset: z.int().min(0).max(MAX_SEARCH_OFFSET).optional(),
      limit: z.int().min(1).max(MAX_SEARCH_PAGE_LIMIT).optional(),
      commanderEligible: z.boolean().optional(),
      colorIdentity: z
        .string()
        .regex(/^[WUBRG]{0,5}$/, 'Invalid colors.')
        .optional(),
      cardTypes: z
        .array(z.enum(TYPE_FILTERS, { error: 'Invalid card type.' }))
        .max(TYPE_FILTERS.length, 'Too many card types.')
        .optional(),
      manaValues: z
        .array(z.int().min(0).max(CURVE_TOP_MANA_VALUE, 'Invalid mana value.'))
        .max(CURVE_TOP_MANA_VALUE + 1, 'Too many mana values.')
        .optional(),
      ownedOnly: ownershipSchema.optional(),
      partnerFor: cardId("That commander isn't valid.").optional(),
      store: z.enum(PRICED_STORES, { error: 'Invalid store.' }).optional(),
    },
    request,
  )
  // The same floor as searchCards: an empty search with nothing to narrow it would be the whole catalog.
  .refine(
    (v) =>
      v.q.length >= 2 ||
      v.partnerFor !== undefined ||
      (v.cardTypes?.length ?? 0) > 0 ||
      (v.manaValues?.length ?? 0) > 0 ||
      (v.q.length === 0 && v.colorIdentity !== undefined),
    { message: 'Type at least 2 letters.', path: ['q'] },
  );

export const searchCardIdsInputSchema = z.object(
  {
    q: codeSearchText.refine((q) => parseSearch(q).kind === 'query', 'That search has no codes.'),
    store: z.enum(PRICED_STORES, { error: 'Invalid store.' }).optional(),
  },
  request,
);

export const dealRaterCardsInputSchema = z
  .object(
    {
      commanderIds: z.array(cardId("That commander isn't valid.")).min(1).max(2, 'A deck has at most two commanders.').optional(),
      commanderSlug: z
        .string()
        .trim()
        .max(200)
        .regex(/^[a-z0-9-]+$/, "That commander isn't valid.")
        .optional(),
    },
    request,
  )
  .refine((input) => (input.commanderIds === undefined) !== (input.commanderSlug === undefined), { message: 'Pick a commander.' });

/**
 * Collection rows one call matches or saves (the server chunks matching under PostgREST's row cap). save_collection_rows
 * refuses a larger batch (the collection-rows-per-call mirror in scripts/check-rules.mjs).
 */
export const MAX_COLLECTION_ROWS_PER_CALL = 2_000;
/** A card name in a collection row: the longest printed name is under 150, so 200 leaves room for odd spellings. */
export const MAX_COLLECTION_NAME_CHARS = 200;
/** A set code: Scryfall's longest are 6 characters; 10 leaves room for app-specific prefixes. */
export const MAX_COLLECTION_SET_CODE_CHARS = 10;
/** A collector number: Scryfall's longest run about 10 characters with their star and variant suffixes. */
export const MAX_COLLECTOR_NUMBER_CHARS = 16;
/** A language code ('en', 'zhs', 'ph'), or an app's own short label for it. */
export const MAX_LANG_CHARS = 8;
/** A condition label ('near_mint', 'Lightly Played'), as each app spells it. */
export const MAX_CONDITION_CHARS = 32;
/** A Scryfall id is a 36-character UUID; 64 tolerates braces or stray whitespace an app may add. */
export const MAX_SCRYFALL_ID_CHARS = 64;

const collectionRow = z.object({
  rowNo: z.int().min(0),
  name: z.string().max(MAX_COLLECTION_NAME_CHARS).optional(),
  scryfallId: z.string().max(MAX_SCRYFALL_ID_CHARS).optional(),
  tcgplayerId: z.int().min(1).optional(),
  setCode: z.string().max(MAX_COLLECTION_SET_CODE_CHARS).optional(),
  collectorNumber: z.string().max(MAX_COLLECTOR_NUMBER_CHARS).optional(),
  lang: z.string().max(MAX_LANG_CHARS).optional(),
  finish: z.enum(['nonfoil', 'foil', 'etched']).optional(),
  condition: z.string().max(MAX_CONDITION_CHARS).optional(),
  quantity: z.int().min(1, 'Quantities must be at least 1.').max(MAX_CARD_COPIES),
});

const rowsPerCall = `Send at most ${MAX_COLLECTION_ROWS_PER_CALL.toLocaleString('en-US')} rows per call.`;

export const resolveCollectionRowsInputSchema = z.object(
  { rows: z.array(collectionRow).max(MAX_COLLECTION_ROWS_PER_CALL, rowsPerCall) },
  request,
);

const resolvedCollectionRow = z.object({
  rowNo: z.int().min(0),
  printingId: z
    .guid('Invalid printing in the collection.')
    .nullable()
    .transform((id) => id as PrintingId | null),
  cardId: cardId('Invalid card in the collection.'),
  finish: z.enum(['nonfoil', 'foil', 'etched']),
  condition: z.string().min(1).max(MAX_CONDITION_CHARS),
  lang: z.string().min(1).max(MAX_LANG_CHARS),
  quantity: z.int().min(1, 'Quantities must be at least 1.').max(MAX_CARD_COPIES),
  via: z.enum(['scryfall_id', 'tcgplayer_id', 'set_cn_lang', 'set_cn', 'name_only']),
  setCode: z.string().max(MAX_COLLECTION_SET_CODE_CHARS).nullable().optional(),
});

const tokenPrintingId = z.guid('Invalid token in the collection.').transform((id) => id as TokenPrintingId);

/** A token's or an emblem's row (v57): the card row's copy fields, for a printing that is always known. */
const resolvedTokenRow = resolvedCollectionRow
  .pick({ rowNo: true, finish: true, condition: true, lang: true, quantity: true })
  .extend({ tokenPrintingId });

export const saveCollectionBatchInputSchema = z
  .object(
    {
      importId: z
        .string()
        .regex(/^\d{1,15}$/, "That import isn't valid.")
        .nullable(),
      sourceApp: z.enum(['manabox', 'moxfield', 'tcgplayer', 'generic_csv', 'generic_json', 'text']),
      mode: z.enum(['replace', 'merge']),
      rows: z.array(resolvedCollectionRow).max(MAX_COLLECTION_ROWS_PER_CALL, rowsPerCall),
      tokens: z.array(resolvedTokenRow).max(MAX_COLLECTION_ROWS_PER_CALL, rowsPerCall).optional(),
      final: z.boolean(),
    },
    request,
  )
  // Cards and tokens are staged in one database call, which has the one cap.
  .refine((input) => input.rows.length + (input.tokens?.length ?? 0) <= MAX_COLLECTION_ROWS_PER_CALL, { error: rowsPerCall });

/** The token printing a player takes out of their collection (v57). */
export const removeCollectionTokenInputSchema = z.object({ tokenPrintingId }, request);

/**
 * Validates untrusted input against a schema. Text or lists over their size limit are PAYLOAD_TOO_LARGE; anything else
 * invalid is VALIDATION. The first problem becomes the message, and every problem is listed by field.
 */
/**
 * Mirrors app_config.decks.maxNameChars. The database is the authority; this is the friendly refusal. The seed, the
 * fallbacks in save_deck, copy_deck, duplicate_deck and admin_rename_deck, and decks.name's check hold the same number
 * (the deck-name mirror in scripts/check-rules.mjs).
 */
export const MAX_DECK_NAME_CHARS = 80;

const deckName = z
  .string({ error: 'Give the deck a name.' })
  .trim()
  .min(1, 'Give the deck a name.')
  .max(MAX_DECK_NAME_CHARS, `A deck name is at most ${MAX_DECK_NAME_CHARS} characters.`);

export const saveDeckInputSchema = z
  .object(
    {
      deckId: deckId('That deck is not valid.').optional(),
      /** v65: `deckId` is a new deck's, made by the browser. */
      isNew: z.literal(true, { error: 'That deck is not valid.' }).optional(),
      name: deckName,
      deck: deckInputSchema,
      isPublic: z.boolean({ error: 'Choose whether the deck is public.' }),
      bracket: z.literal([1, 2, 3, 4, 5], { error: 'Pick a bracket from 1 to 5.' }).optional(),
      competitive: z.boolean({ error: 'Invalid Tournament (cEDH) setting.' }).optional(),
      original: deckInputSchema.optional(),
      statChoices: statChoicesSchema.optional(),
      /** Kept as sent: an empty budget clears the stored one, an absent one keeps it. */
      budget: deckBudgetFields.optional(),
      /** v51: the printings the list names; at most one per deck entry. */
      printings: z
        .array(z.object({ cardId: cardId('Invalid card in the deck.'), printingId: printingId('That printing is not valid.') }))
        .max(MAX_DECK_ENTRIES, DECK_TOO_LONG_MESSAGE)
        .optional(),
      /** v54: the cards the app placed, and those the player chose; each one is a card of the deck, in one list. */
      appPlaced: z.array(cardId('Invalid card in the deck.')).max(MAX_DECK_ENTRIES, DECK_TOO_LONG_MESSAGE).optional(),
      playerChosen: z.array(cardId('Invalid card in the deck.')).max(MAX_DECK_ENTRIES, DECK_TOO_LONG_MESSAGE).optional(),
    },
    request,
  )
  .refine(
    (input) =>
      [...(input.appPlaced ?? []), ...(input.playerChosen ?? [])].every((id) => input.deck.cards.some((c) => c.cardId === id)) &&
      !(input.appPlaced ?? []).some((id) => input.playerChosen?.includes(id)),
    { error: 'Invalid card in the deck.' },
  )
  .refine((input) => !input.isNew || input.deckId !== undefined, { error: 'That deck is not valid.', path: ['deckId'] });

export const setCollectionCardQuantityInputSchema = z.object(
  {
    cardId: cardId('Pick a card.'),
    quantity: z
      .int({ error: 'Enter a number of copies.' })
      .min(0, "Copies can't be negative.")
      .max(MAX_CARD_COPIES, 'That is more copies than a collection can hold.'),
  },
  request,
);

export const setCollectionSharingInputSchema = z.object(
  { shared: z.boolean({ error: 'Choose whether to share your collection.' }) },
  request,
);

/** Collection codes are generated like deck codes, so anything else is a bad request rather than a missing collection. */
export const sharedCollectionInputSchema = z.object(
  { code: z.string({ error: 'That link is not valid.' }).regex(/^[A-Za-z0-9]{8,32}$/, 'That link is not valid.') },
  request,
);

/** The printing a player shows for a card in their collection (v45); a null choice goes back to the default. */
export const setCollectionPrintingChoiceInputSchema = z.object(
  {
    cardId: cardId('Pick a card.'),
    choice: z.object({ printingId: printingId('That printing is not valid.'), finish }, request).nullable(),
  },
  request,
);

/** The collection's header art (v45); null goes back to the default. */
export const setCollectionArtInputSchema = z.object(
  {
    art: z.object({ cardId: cardId('Pick a card.'), printingId: printingId('That printing is not valid.').nullable() }, request).nullable(),
  },
  request,
);

/** Deck codes are generated, so anything that isn't one of ours is a bad request rather than a missing deck. */
export const openSavedDeckInputSchema = z.object(
  { code: z.string({ error: 'That deck is not valid.' }).regex(/^[A-Za-z0-9]{8,32}$/, 'That deck is not valid.') },
  request,
);

export const renameDeckInputSchema = z.object({ deckId: deckId('That deck is not valid.'), name: deckName }, request);

export const duplicateDeckInputSchema = z.object({ deckId: deckId('That deck is not valid.'), name: deckName.optional() }, request);

export const copyDeckInputSchema = z.object(
  { deckId: deckId('That deck is not valid.'), built: z.boolean({ error: 'Choose whether the copy is built.' }).optional() },
  request,
);

export const deckVisibilityInputSchema = z.object(
  { deckId: deckId('That deck is not valid.'), isPublic: z.boolean({ error: 'Choose whether the deck is public.' }) },
  request,
);

export const deckBuiltInputSchema = z.object(
  { deckId: deckId('That deck is not valid.'), isBuilt: z.boolean({ error: 'Choose whether the deck is built.' }) },
  request,
);

export const deleteDeckInputSchema = z.object({ deckId: deckId('That deck is not valid.') }, request);

/** A report and the path of the page it was sent from: a site path, never a full URL or a query string. */
export const submitFeedbackInputSchema = z.object(
  {
    message: z
      .string({ error: 'Write what you want to tell us.' })
      .trim()
      .min(1, 'Write what you want to tell us.')
      .max(MAX_FEEDBACK_CHARS, `Keep it to ${MAX_FEEDBACK_CHARS.toLocaleString('en-US')} characters.`),
    pagePath: z
      .string({ error: 'That page is not valid.' })
      .max(MAX_FEEDBACK_PATH_CHARS, 'That page is not valid.')
      .regex(/^\/[^?#\s]*$/, 'That page is not valid.'),
  },
  request,
);

/**
 * A browser's failure report (v41). Bounded to what an error ticket stores; the message and stack are cut short rather
 * than refused, since a report that fails to send is a failure nobody hears about.
 */
export const reportClientErrorInputSchema: InputSchema<ClientErrorReport> = z.object(
  {
    area: z.string().min(1).max(MAX_ERROR_AREA_CHARS).regex(ERROR_AREA_PATTERN),
    message: z
      .string()
      .trim()
      .min(1)
      .transform((m) => m.slice(0, MAX_ERROR_MESSAGE_CHARS)),
    pagePath: z
      .string()
      .max(MAX_ERROR_PATH_CHARS)
      .regex(/^\/[^?#\s]*$/),
    name: z.string().max(MAX_ERROR_NAME_CHARS).optional(),
    stack: z
      .string()
      .transform((s) => s.slice(0, MAX_ERROR_STACK_CHARS))
      .optional(),
    code: z.string().min(1).max(MAX_ERROR_CODE_CHARS).optional(),
    context: z
      .record(
        z.string().max(MAX_ERROR_CONTEXT_KEY_CHARS),
        z.union([z.string().max(MAX_ERROR_CONTEXT_VALUE_CHARS), z.number(), z.boolean(), z.null()]),
      )
      .refine((c) => Object.keys(c).length <= MAX_ERROR_CONTEXT_KEYS, 'Too much context.')
      .optional(),
  },
  request,
);

export function parseInput<T>(schema: InputSchema<T>, value: unknown): Result<T> {
  const parsed = schema.safeParse(value);
  if (parsed.success) return { ok: true, data: parsed.data };

  const { issues } = parsed.error;
  const fieldErrors: Record<string, string[]> = {};
  for (const issue of issues) {
    const field = issue.path.map(String).join('.') || 'input';
    (fieldErrors[field] ??= []).push(issue.message);
  }
  const tooLarge = issues.some((i) => i.code === 'too_big' && (i.origin === 'string' || i.origin === 'array'));
  const error: ApiError = {
    code: tooLarge ? 'PAYLOAD_TOO_LARGE' : 'VALIDATION',
    message: issues[0]?.message ?? 'Invalid request.',
    fieldErrors,
  };
  return { ok: false, error };
}
