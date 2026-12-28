import { z } from 'zod';
import type { DeckId, DeckInput } from '../contract';
import {
  deckBudgetSchema,
  deckIdSchema,
  deckInputSchema,
  MAX_DECK_NAME_CHARS,
  MAX_DECKLIST_CHARS,
  statChoicesSchema,
} from '../contract/schemas';
import { isDeckLinkSource } from '../parse/deck-links';
import { isDeckPlacement, NO_PLACEMENT, type DeckPlacement } from './app-placed';
import { builtDraft, DRAFT_SLOTS, NO_DRAFTS, roundOn, sameDeck, type DeckDraft, type Drafts } from './draft';
import { deckKey, JOURNEY_PHASES, type JourneyState } from './journey';
import type { ReadDeck } from './reading';
import type { StoredRound } from './resume';
import { storableBuild, storedBracketSchema, storedBuildSchema, storedCommandersSchema } from './stored-build';

/*
 * The drafts as a browser keeps them, and the three values it kept before there were drafts: the pasted deck, the built
 * one and the last round. Storage is untrusted, so whatever is read is checked: a part that fails goes alone, and the deck
 * stays as long as its list can be read. Apart from the journey's index, so a page that only draws a deck doesn't load
 * the validators.
 */

/** Raise it only for a change that leaves older stored drafts misread: it retires every unsaved deck players have. */
const STORED_DRAFTS_VERSION = 1;

/**
 * The most one stored draft may take. A build is about 150 KB and a round tens; the two drafts at their most stay under
 * half of the 5 million characters a browser gives a site.
 */
export const MAX_DRAFT_CHARS = 1_000_000;

/** Deck codes are 8 to 32 letters and digits (`openSavedDeckInputSchema`); anything longer isn't one. */
const MAX_DECK_CODE_CHARS = 32;

const deckCode = z.string().max(MAX_DECK_CODE_CHARS);
const deckName = z.string().max(MAX_DECK_NAME_CHARS);
const listText = z.string().max(MAX_DECKLIST_CHARS);
const importedFrom: z.ZodType<ReadDeck['importedFrom']> = z
  .object({ source: z.custom<NonNullable<ReadDeck['importedFrom']>['source']>(isDeckLinkSource), url: z.string() })
  .nullable();
const placement = z.custom<DeckPlacement>(isDeckPlacement);

const list = z.array(z.unknown());
const roundSchema = z.object({
  state: z.looseObject({
    phase: z.enum(JOURNEY_PHASES),
    reached: z.enum(JOURNEY_PHASES),
    base: deckInputSchema,
    cuts: list,
    kept: list,
    adds: list,
    declinedAdds: list,
    swaps: list,
    keptInReplace: list,
    declinedSwaps: list,
    fixes: list,
    declinedFixes: list,
    // Rounds stored before a built deck's cards were counted have none.
    bought: list.catch([]),
  }) as unknown as z.ZodType<JourneyState>,
  accountCode: deckCode.optional(),
  bracket: storedBracketSchema.optional(),
}) satisfies z.ZodType<StoredRound>;

const draftSchema = z.object({
  deckId: deckIdSchema,
  text: listText,
  changedAt: z.number(),
  importedFrom: importedFrom.catch(null),
  deck: deckInputSchema.nullable().catch(null),
  commanders: storedCommandersSchema.catch([]),
  build: storedBuildSchema.nullable().catch(null),
  bracket: storedBracketSchema.nullable().catch(null),
  competitive: z.boolean().catch(false),
  budget: deckBudgetSchema
    .nullable()
    .transform((budget) => budget ?? null)
    .catch(null),
  statChoices: statChoicesSchema.catch({}),
  name: deckName.nullable().catch(null),
  // Anything but a plain no stays private.
  isPrivate: z.boolean().catch(true),
  placement: placement.catch(NO_PLACEMENT),
  round: roundSchema.nullable().catch(null),
  account: z
    .object({ code: deckCode, name: z.string().nullable().catch(null), state: z.enum(['open', 'saved', 'behind']) })
    .nullable()
    .catch(null),
  keptFor: z.string().nullable().catch(null),
});

/** What a reader needs to know: the time, and how long a deck is kept after its last change. */
export interface ReadingAt {
  now: number;
  maxAgeMs: number;
}

const isFresh = (at: number, { now, maxAgeMs }: ReadingAt) => now - at <= maxAgeMs;

/** Null for what isn't JSON, as for what isn't there. */
function parsedJson(json: string | null): unknown {
  try {
    return JSON.parse(json ?? 'null');
  } catch {
    return null;
  }
}

/** Drafts just read, each with a version of its own. */
function numbered(built: DeckDraft | null, pasted: DeckDraft | null): Drafts {
  const drafts = { ...NO_DRAFTS, built, pasted };
  for (const slot of DRAFT_SLOTS) {
    const draft = drafts[slot];
    if (draft) drafts[slot] = { ...draft, version: ++drafts.clock };
  }
  return drafts;
}

function storableDraft(draft: DeckDraft): string {
  // Both count within one visit.
  const { version: _version, listings: _listings, build, ...kept } = draft;
  return JSON.stringify({ ...kept, build: build && storableBuild(build) });
}

/** What can be left out of a stored draft, in turn: nothing, its round, its build too. The deck always stays. */
export const DRAFT_TRIMS = ['nothing', 'round', 'build'] as const;
export type DraftTrim = (typeof DRAFT_TRIMS)[number];
const TRIMMED = { nothing: {}, round: { round: null }, build: { round: null, build: null } } satisfies Record<
  DraftTrim,
  Partial<DeckDraft>
>;

/** A draft within `maxChars`, with `trim` left out at least. */
function fittedDraft(draft: DeckDraft, trim: DraftTrim, maxChars: number): string {
  const tries = DRAFT_TRIMS.slice(DRAFT_TRIMS.indexOf(trim));
  for (const next of tries) {
    const json = storableDraft({ ...draft, ...TRIMMED[next] });
    if (json.length <= maxChars) return json;
  }
  return storableDraft({ ...draft, ...TRIMMED.build });
}

/** The drafts as one stored value; null when there is nothing to keep. `trim`: what the browser has no room for. */
export function storableDrafts(drafts: Drafts, trim: DraftTrim = 'nothing', maxChars = MAX_DRAFT_CHARS): string | null {
  const parts = DRAFT_SLOTS.flatMap((slot) => {
    const draft = drafts[slot];
    return draft ? [`"${slot}":${fittedDraft(draft, trim, maxChars)}`] : [];
  });
  return parts.length > 0 ? `{"version":${STORED_DRAFTS_VERSION},${parts.join(',')}}` : null;
}

/** The drafts a browser kept, those past their days or unreadable left out. */
export function readDrafts(json: string | null, at: ReadingAt): Drafts {
  const stored = z.looseObject({ version: z.literal(STORED_DRAFTS_VERSION) }).safeParse(parsedJson(json));
  if (!stored.success) return NO_DRAFTS;
  const read = (value: unknown): DeckDraft | null => {
    const draft = draftSchema.safeParse(value);
    return draft.success && isFresh(draft.data.changedAt, at) ? { ...draft.data, version: 0, listings: 0 } : null;
  };
  return numbered(read(stored.data.built), read(stored.data.pasted));
}

/** The three values as they were stored, each null when it isn't there. */
export interface OldStored {
  deck: string | null;
  build: string | null;
  round: string | null;
}

const oldDeckSchema = z.object({
  text: listText,
  savedAt: z.number(),
  bracketOverride: storedBracketSchema.nullable(),
  importedFrom,
  deckName: deckName.nullish(),
  isPublic: z.unknown().optional(),
  statChoices: statChoicesSchema.optional(),
  budget: deckBudgetSchema.optional(),
  competitive: z.boolean().optional(),
  placement: placement.optional(),
  accountCode: deckCode.optional(),
  deck: deckInputSchema.nullable().catch(null),
  commanders: storedCommandersSchema.catch([]),
});

const OLD_BUILD_VERSION = '1';
const oldBuildSchema = z.looseObject({ version: z.literal(OLD_BUILD_VERSION), savedAt: z.number() });
const oldRoundSchema = z.looseObject({ savedAt: z.number() });

function oldPasted(json: string | null, at: ReadingAt, makeId: () => DeckId): DeckDraft | null {
  const stored = oldDeckSchema.safeParse(parsedJson(json));
  if (!stored.success || !isFresh(stored.data.savedAt, at)) return null;
  const old = stored.data;
  return {
    deckId: makeId(),
    version: 0,
    listings: 0,
    text: old.text,
    importedFrom: old.importedFrom,
    deck: old.deck,
    commanders: old.commanders,
    build: null,
    bracket: old.bracketOverride,
    competitive: old.competitive ?? false,
    budget: old.budget ?? null,
    statChoices: old.statChoices ?? {},
    name: old.deckName ?? null,
    isPrivate: old.isPublic !== undefined && old.isPublic !== true,
    placement: old.placement ?? NO_PLACEMENT,
    round: null,
    account: old.accountCode === undefined ? null : { code: old.accountCode, name: null, state: 'saved' },
    // Only its code was kept, not its id, so nothing else may be saved as this draft: '' is no deck's key.
    keptFor: old.accountCode === undefined ? null : old.deck ? deckKey(old.deck) : '',
    changedAt: old.savedAt,
  };
}

function oldBuilt(json: string | null, at: ReadingAt, makeId: () => DeckId): DeckDraft | null {
  const value = parsedJson(json);
  const stored = oldBuildSchema.safeParse(value);
  const build = storedBuildSchema.safeParse(value);
  if (!stored.success || !build.success || !isFresh(stored.data.savedAt, at)) return null;
  return builtDraft(build.data, { deckId: makeId(), version: 0 }, stored.data.savedAt);
}

function oldRound(json: string | null, at: ReadingAt): (StoredRound & { savedAt: number }) | null {
  const value = parsedJson(json);
  const stored = oldRoundSchema.safeParse(value);
  const round = roundSchema.safeParse(value);
  return stored.success && round.success && isFresh(stored.data.savedAt, at) ? { ...round.data, savedAt: stored.data.savedAt } : null;
}

/** Cards beside the main deck, which `deckKey` leaves out: a build has none. */
const hasSideCards = (deck: DeckInput) => deck.cards.some((c) => c.section !== 'main' && c.section !== 'commander');

/** Whether the pasted deck is the copy of the build that Tune deck and a save sent through sign-in wrote beside it. */
const isCopyOf = (pasted: DeckDraft, built: DeckDraft): boolean =>
  pasted.importedFrom === null && pasted.deck !== null && !hasSideCards(pasted.deck) && sameDeck(pasted.deck, built.deck);

/** The build and its copy as the one deck they were. The newer has the player's last word, and Private in either stands. */
function joined(built: DeckDraft, copy: DeckDraft): DeckDraft {
  const [newer, older] = copy.changedAt > built.changedAt ? [copy, built] : [built, copy];
  const { bracket, competitive, budget, statChoices, placement: placed, changedAt } = newer;
  return {
    ...built,
    bracket,
    competitive,
    budget,
    statChoices,
    placement: placed,
    changedAt,
    name: newer.name ?? older.name,
    isPrivate: newer.isPrivate || older.isPrivate,
    account: copy.account,
    keptFor: copy.keptFor,
  };
}

/** The draft with the round when it was made on this deck, by the rule a reload went by; null when it wasn't. */
function withRound(draft: DeckDraft | null, stored: StoredRound): DeckDraft | null {
  const round = draft && roundOn(stored, draft.deck, draft.bracket);
  return round && { ...draft, round };
}

/**
 * The drafts in what a browser kept before there were any. Dates stay, so each deck's days run on. The round joins the deck
 * it was made on; one made on neither has nothing to go with.
 */
export function readOldDrafts(old: OldStored, at: ReadingAt, makeId: () => DeckId): Drafts {
  let pasted = oldPasted(old.deck, at, makeId);
  let built = oldBuilt(old.build, at, makeId);
  if (built && pasted && isCopyOf(pasted, built)) {
    built = joined(built, pasted);
    pasted = null;
  }
  const kept = oldRound(old.round, at);
  if (kept) {
    const { savedAt: _savedAt, ...round } = kept;
    const onPasted = withRound(pasted, round);
    const onBuilt = onPasted ? null : withRound(built, round);
    if (onPasted) pasted = onPasted;
    else if (onBuilt) built = onBuilt;
    // Kept before its cards were: whether the round is this deck's shows once the list is read again.
    else if (pasted && pasted.deck === null) pasted = { ...pasted, round };
  }
  return numbered(built, pasted);
}

/**
 * The drafts with a round kept the old way since they were made: a tab still running the code from before drafts goes on
 * writing its round after another took its deck over.
 */
export function withOldRound(drafts: Drafts, json: string | null, at: ReadingAt): Drafts {
  const kept = oldRound(json, at);
  if (!kept) return drafts;
  const { savedAt, ...round } = kept;
  for (const slot of ['pasted', 'built'] as const) {
    const draft = drafts[slot];
    const joined = draft && savedAt > draft.changedAt ? withRound(draft, round) : null;
    if (joined) return { ...drafts, [slot]: { ...joined, changedAt: savedAt } };
  }
  return drafts;
}
