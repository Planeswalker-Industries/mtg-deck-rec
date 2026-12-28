import type { Bracket, CardId, CardSummary, DeckBudget, DeckId, DeckInput, OwnershipInput, StatChoice, StatChoices } from '../contract';
import { appListed, NO_PLACEMENT, placementIn, type DeckPlacement } from './app-placed';
import { deckKey, type JourneyState } from './journey';
import type { ReadDeck } from './reading';
import { buildDecklist, builtDeckOf, builtPlacement, type ReadyBuild } from './ready-build';
import { resumedRound, type StoredRound } from './resume';

/*
 * The deck in progress. A browser keeps two, the last one built and the last one pasted, each with an id from its start,
 * so every save of it names the same deck. How they are stored is `draft-stored.ts`'s.
 */

/** What suggestions are made with besides the cards. */
export interface DraftSettings {
  /** Null keeps the estimated bracket. */
  bracket: Bracket | null;
  /** The Tournament (cEDH) switch, read only at bracket 5. */
  competitive: boolean;
  budget: DeckBudget | null;
  /** The player's choices for Deck stats lines: ignore, or allow buying. */
  statChoices: StatChoices;
}

/** The account deck a draft is, once saved there or opened from there. */
export interface DraftAccount {
  code: string;
  /** Its name in My decks; null in a draft kept before names were. */
  name: string | null;
  /**
   * `open`: every change is written to it. `saved`: it holds these cards. `behind`: the deck changed since it was saved, so
   * it is an unsaved deck again.
   */
  state: 'open' | 'saved' | 'behind';
}

export interface DeckDraft extends DraftSettings {
  /** Made with the draft; the account deck's own for one opened from there. */
  deckId: DeckId;
  /** Which deck this is: raised by whatever changes its cards, and never used twice in a tab, in either slot. */
  version: number;
  /** Raised by whatever makes the deck's lists out of date without changing its cards. */
  listings: number;
  /** The decklist, as it was read or as the build writes it. */
  text: string;
  importedFrom: ReadDeck['importedFrom'];
  /** Null while a line of the list matches no card, and in drafts kept before it was. */
  deck: DeckInput | null;
  /** Those of the last list that named any, so mending a line that matched nothing doesn't make it another deck. */
  commanders: readonly CardSummary[];
  /** The build it came from, which its page shows whatever its round went on to; null for a pasted deck. */
  build: ReadyBuild | null;
  /** The name the player gave it; null keeps the commanders' names. */
  name: string | null;
  /** The player chose Private: no save of it is public by default. */
  isPrivate: boolean;
  placement: DeckPlacement;
  /** The choices made on it, with what they were made for. */
  round: StoredRound | null;
  account: DraftAccount | null;
  /**
   * The cards the Save sheet kept, or sent through sign-in to be kept (`deckKey`): only these go into that deck again, so
   * nothing the player does next overwrites it. Null while it was only bought, or not saved.
   */
  keptFor: string | null;
  /** When it last changed: Home offers the newer draft, and a browser keeps one for so many days from here. */
  changedAt: number;
}

export type DraftSlot = 'built' | 'pasted';
export const DRAFT_SLOTS: readonly DraftSlot[] = ['built', 'pasted'];

/** The newest list or build the player asked for in a slot, whether or not it is in. */
interface DraftAsk {
  version: number;
  /** The id of the deck that comes of it, unless it turns out to be the draft that is there. */
  deckId: DeckId;
}

export interface Drafts {
  built: DeckDraft | null;
  pasted: DeckDraft | null;
  asks: Record<DraftSlot, DraftAsk | null>;
  /** The slot the player is on; null while they are on neither. */
  on: DraftSlot | null;
  /** The last version given out. */
  clock: number;
}

export const NO_DRAFTS: Drafts = { built: null, pasted: null, asks: { built: null, pasted: null }, on: null, clock: 0 };

/**
 * What a request was made for, sent along with it and asked about when it answers (`stillFor`).
 * `ask`: a list or a build, and whatever follows it and has to wait. `deck`: something about the cards that are there.
 * `lists`: something made with the settings too.
 */
export type Asked = { slot: DraftSlot; version: number } & ({ of: 'ask' } | { of: 'deck' } | { of: 'lists'; listings: number });

/** The list or build last asked for in a slot; null when it was given up. */
export function askedFor(drafts: Drafts, slot: DraftSlot): Asked | null {
  const ask = drafts.asks[slot];
  return ask && { of: 'ask', slot, version: ask.version };
}

/** The draft as it stands, for a request about its cards, or about its cards and settings. Null without a draft. */
export function askedAbout(drafts: Drafts, slot: DraftSlot, of: 'deck' | 'lists'): Asked | null {
  const draft = drafts[slot];
  if (!draft) return null;
  const { version, listings } = draft;
  return of === 'deck' ? { of, slot, version } : { of, slot, version, listings };
}

/**
 * Whether an answer may land: what it was asked for is still what the player wants. The id isn't compared: a version is
 * never used twice, and a save may change the id under a list on its way (`saved`).
 */
export function stillFor(drafts: Drafts, asked: Asked): boolean {
  if (asked.of === 'ask') return drafts.asks[asked.slot]?.version === asked.version;
  const draft = drafts[asked.slot];
  if (draft?.version !== asked.version) return false;
  return asked.of === 'deck' || draft.listings === asked.listings;
}

/** A decklist as it was read. */
export interface DraftList {
  text: string;
  importedFrom: ReadDeck['importedFrom'];
  deck: DeckInput | null;
  /** Empty while the list names no commander the app knows. */
  commanders: readonly CardSummary[];
}

interface MayLetGo {
  /**
   * The page doesn't have an account deck open. One the draft still has open, from another visit, is let go of: this is
   * another deck, and must not be written to that one.
   */
  letGo: boolean;
}

interface Edited {
  /**
   * The slot of the deck the list was edited from, when that is another one: a build's list with the player's own changes is a
   * pasted deck. The build stays as it was made, and both are one deck to the account while they share an id.
   */
  from?: DraftSlot;
}

/** What a list that was read is to the draft in its slot. */
export type ReadAs =
  /**
   * The player's own list. With the same commanders it is the same deck, edited; with others, a new one. `appListed`: a
   * featured deck, which the player took whole, so every card is the app's.
   */
  | ({ as: 'list'; settings: Omit<DraftSettings, 'statChoices'>; appListed?: boolean } & MayLetGo & Edited)
  /** The draft's own text once more, as after a reload: only what the cards read as can differ. */
  | ({ as: 'again' } & MayLetGo)
  /** The draft's list with the lines that matched nothing fixed or skipped: the same deck unless it names other commanders. */
  | ({ as: 'mended' } & Edited)
  /** A round's result: the same deck with other cards. */
  | { as: 'result'; placement: DeckPlacement }
  /** One of the player's saved decks. */
  | { as: 'opened'; deckId: DeckId; code: string; name: string; settings: DraftSettings };

export type DraftAction =
  /** A list is to be read, or a deck built. The draft there stays until the answer is in. */
  | { type: 'asked'; slot: DraftSlot; deckId: DeckId }
  /** What was asked for failed, or the player went back to the deck there is. */
  | { type: 'givenUp'; slot: DraftSlot }
  | { type: 'read'; asked: Asked; list: DraftList; how: ReadAs }
  | { type: 'built'; asked: Asked; build: ReadyBuild }
  /** Fix Now put cards into the build. `deckId`: for when the deck they went into was kept. */
  | { type: 'improved'; build: ReadyBuild; deckId: DeckId }
  /** The player's answer for a line the build couldn't fill, given on its page. */
  | { type: 'answered'; line: string; choice: StatChoice }
  /** The collection a build brought back was made from: it isn't stored with one, and is read where it lives. */
  | { type: 'owned'; ownership: OwnershipInput | null }
  /** `listsStand`: the lists come out the same with it, as with the Tournament switch below bracket 5. */
  | { type: 'set'; slot: DraftSlot; settings: Partial<DraftSettings>; listsStand?: boolean }
  /** Something kept elsewhere changed what the lists are made with: the collection, the store, newer play rates. */
  | { type: 'relisted'; slot: DraftSlot }
  | { type: 'named'; slot: DraftSlot; name: string | null; isPrivate: boolean }
  /** `bracket`: the one the round's suggestions are asked for at. */
  | { type: 'round'; slot: DraftSlot; state: JourneyState; bracket: Bracket | undefined }
  /**
   * A save landed. `saves`: the id it was sent with. `versions`: those the drafts with that id had then, a build's and its
   * edited list's.
   */
  | { type: 'saved'; saves: DeckId; versions: readonly number[]; answer: { deckId: DeckId; code: string; name: string } }
  /** The Save sheet kept these cards, or sent them through sign-in to be kept there. */
  | { type: 'kept'; deckId: DeckId; deck: DeckInput }
  /** Every change is written to this account deck from here on: the round was just saved as it, or it got another name. */
  | { type: 'opened'; slot: DraftSlot; deckId: DeckId; code: string; name: string }
  /** The open account deck was closed: it stays as it is, and other cards are another deck. */
  | { type: 'closed'; slot: DraftSlot }
  /** Another tab changed the deck this one is working on. What it is called and where it is kept is news here; the rest isn't. */
  | { type: 'met'; slot: DraftSlot; theirs: DeckDraft }
  /** Its deck was kept and other cards are to be saved (`savesInto`): from here on it is another deck. */
  | { type: 'renewed'; slot: DraftSlot; deckId: DeckId }
  /** A draft from outside, such as another tab's, as it comes and with its own date; null when that has none. */
  | { type: 'put'; slot: DraftSlot; draft: DeckDraft | null }
  /** The player cleared it; both, from the deck tool's Clear. */
  | { type: 'cleared'; slots: readonly DraftSlot[] }
  | { type: 'went'; to: DraftSlot | null };

const idsOf = (cards: readonly CardSummary[]): CardId[] => cards.map((card) => card.id);

/** In any order: partners are the same pair either way round. */
export function sameCommanders(a: readonly CardId[], b: readonly CardId[]): boolean {
  const sorted = [...b].sort((x, y) => x - y);
  return a.length === b.length && [...a].sort((x, y) => x - y).every((id, i) => id === sorted[i]);
}

/** Whether these commanders may be the draft's. Unknown on either side, nothing says they aren't. */
export const mayBeOf = (draft: DeckDraft, commanders: readonly CardSummary[]): boolean =>
  draft.commanders.length === 0 || commanders.length === 0 || sameCommanders(idsOf(draft.commanders), idsOf(commanders));

export const sameDeck = (a: DeckInput | null, b: DeckInput | null): boolean => a !== null && b !== null && deckKey(a) === deckKey(b);

/** Whether a save of these cards goes into the draft's own deck. */
export const savesInto = (draft: DeckDraft, deck: DeckInput | null): boolean =>
  draft.keptFor === null || (deck !== null && draft.keptFor === deckKey(deck));

/** The draft's account deck once its cards are `deck`: an open one is written to, a saved one is behind other cards. */
const accountWith = ({ account, deck: before }: DeckDraft, deck: DeckInput | null): DraftAccount | null =>
  account?.state === 'saved' && !sameDeck(before, deck) ? { ...account, state: 'behind' } : account;

/**
 * What a draft that goes on as `deck` keeps of its deck, and what one that can't begins with. The cards it had are the same
 * deck even when the Save sheet kept them with a round's changes in.
 */
export const identityWith = (held: DeckDraft, deck: DeckInput | null, fresh: DeckId): Pick<DeckDraft, 'deckId' | 'account' | 'keptFor'> =>
  savesInto(held, deck) || sameDeck(held.deck, deck)
    ? { deckId: held.deckId, account: accountWith(held, deck), keptFor: held.keptFor }
    : { deckId: fresh, account: null, keptFor: null };

/** Whether the draft still is its build, card for card: its round's result may have taken its place. */
export const isAsBuilt = (draft: DeckDraft): draft is DeckDraft & { build: ReadyBuild } =>
  draft.build !== null && sameDeck(draft.deck, builtDeckOf(draft.build.result));

/** Whether the player goes on with the draft in its round. A build no round was opened on is gone on with on its own page. */
export const playsRound = (draft: DeckDraft): boolean => draft.round !== null || !isAsBuilt(draft);

/** The round to go on with on the deck as it now reads; null when there is none for it. */
export function roundOn(
  round: StoredRound | null,
  base: DeckInput | null,
  bracket: Bracket | null,
  accountCode?: string,
): StoredRound | null {
  if (!round || !base) return null;
  const state = resumedRound(round, { base, accountCode, bracket: bracket ?? undefined });
  return state && { ...round, state };
}

const openCode = ({ account }: DeckDraft): string | undefined => (account?.state === 'open' ? account.code : undefined);

/** The draft after a list was read into its slot; null when the list belongs to a draft that isn't there. */
function afterRead(drafts: Drafts, slot: DraftSlot, ask: DraftAsk, list: DraftList, how: ReadAs, at: number): DeckDraft | null {
  const there = drafts[((how.as === 'list' || how.as === 'mended') && how.from) || slot];
  const letsGo = (how.as === 'list' || how.as === 'again') && how.letGo && there?.account?.state === 'open';
  const held = there && letsGo ? { ...there, deckId: ask.deckId, account: null, keptFor: null } : there;
  const { text, importedFrom, deck } = list;
  const read = { text, importedFrom, deck, version: ask.version, listings: 0, changedAt: at };
  switch (how.as) {
    case 'list': {
      const { settings } = how;
      const open = held?.account?.state === 'open';
      const same = held !== null && mayBeOf(held, list.commanders);
      const commanders = list.commanders.length === 0 && held && (same || open) ? held.commanders : list.commanders;
      const kept = !held || !same ? NO_PLACEMENT : deck ? placementIn(held.placement, deck) : held.placement;
      const placement = how.appListed ? appListed(deck) : kept;
      const next = { ...read, ...settings, commanders, placement, build: null, name: null, round: null };
      // An open account deck takes whatever list the player puts in the box.
      if (held && open) {
        const { deckId, account, keptFor, statChoices, isPrivate } = held;
        return { ...next, deckId, account, keptFor, statChoices, isPrivate };
      }
      if (!held || !same) return { ...next, deckId: ask.deckId, account: null, keptFor: null, statChoices: {}, isPrivate: false };
      return { ...next, ...identityWith(held, deck, ask.deckId), statChoices: {}, isPrivate: held.isPrivate };
    }
    case 'again': {
      if (!held) return null;
      const commanders = list.commanders.length > 0 ? list.commanders : held.commanders;
      // A line that matches nothing for now says nothing about the round, nor does a deck not known before.
      const round = deck ? roundOn(held.round, deck, held.bracket, openCode(held)) : held.round;
      const account = held.deck && deck ? accountWith(held, deck) : held.account;
      // The same cards are the same deck: what was asked about it still holds.
      const version = sameDeck(held.deck, deck) ? held.version : ask.version;
      return { ...held, text, importedFrom: importedFrom ?? held.importedFrom, deck, commanders, round, account, version, changedAt: at };
    }
    case 'mended': {
      if (!held) return null;
      const { bracket, competitive, budget, account } = held;
      const asList: ReadAs = { ...how, as: 'list', settings: { bracket, competitive, budget }, letGo: false };
      const next = afterRead(drafts, slot, ask, list, asList, at);
      if (!next || (account?.state !== 'open' && !mayBeOf(held, list.commanders))) return next;
      const round = deck ? roundOn(held.round, deck, bracket, openCode(held)) : held.round;
      return { ...next, name: held.name, statChoices: held.statChoices, round };
    }
    case 'result': {
      if (!held) return null;
      const placement = deck ? placementIn(how.placement, deck) : how.placement;
      return { ...held, ...read, commanders: list.commanders, placement, round: null, ...identityWith(held, deck, ask.deckId) };
    }
    case 'opened': {
      const { deckId, code, name, settings } = how;
      return {
        ...read,
        ...settings,
        deckId,
        commanders: list.commanders,
        build: null,
        name: null,
        isPrivate: false,
        placement: NO_PLACEMENT,
        // Not read yet, its list can't tell whether the round is this deck's: the reading that follows does.
        round: deck ? roundOn(held?.round ?? null, deck, settings.bracket, code) : (held?.round ?? null),
        account: { code, name, state: 'open' },
        keptFor: null,
      };
    }
  }
}

/** What a build says of its draft. */
function ofBuild(build: ReadyBuild) {
  const { request, result, upgrade } = build;
  return {
    build,
    text: buildDecklist(result),
    importedFrom: null,
    deck: builtDeckOf(result),
    commanders: result.commanderKey.commanders,
    bracket: request.bracket,
    competitive: request.competitive ?? false,
    budget: upgrade?.budget ?? request.budget ?? null,
    statChoices: request.choices ?? {},
    placement: builtPlacement(result),
  };
}

/** The draft a build makes on its own. */
export const builtDraft = (build: ReadyBuild, { deckId, version }: DraftAsk, at: number): DeckDraft => ({
  ...ofBuild(build),
  deckId,
  version,
  listings: 0,
  name: build.request.savedAs?.name ?? null,
  isPrivate: build.request.savedAs?.isPublic === false,
  round: null,
  account: null,
  keptFor: null,
  changedAt: at,
});

/**
 * The same in place of the draft that was there. Building again for the same commanders makes the same deck, unless the
 * Save sheet kept that one; until it is saved, it also keeps the name and the choice of Private the player gave it.
 */
function afterBuild(held: DeckDraft | null, ask: DraftAsk, build: ReadyBuild, at: number): DeckDraft {
  const made = builtDraft(build, ask, at);
  if (!held || !sameCommanders(idsOf(held.commanders), idsOf(made.commanders))) return made;
  // Kept by the Save sheet and in the account: this one is a new deck, with nothing of that one's.
  if (held.account && !savesInto(held, made.deck)) return made;
  return {
    ...made,
    ...identityWith(held, made.deck, ask.deckId),
    // The same cards again go on with the choices made on them.
    round: roundOn(held.round, made.deck, made.bracket),
    name: held.name ?? made.name,
    isPrivate: made.isPrivate || held.isPrivate,
  };
}

/** Settings are small plain values, so their JSON tells whether one changed. */
const sameValue = (a: unknown, b: unknown): boolean => a === b || JSON.stringify(a) === JSON.stringify(b);

/** The draft in `slot` changed at `at`; the same drafts when it didn't. */
function withDraft(drafts: Drafts, slot: DraftSlot, change: (draft: DeckDraft) => DeckDraft, at: number): Drafts {
  const draft = drafts[slot];
  if (!draft) return drafts;
  const next = change(draft);
  return next === draft ? drafts : { ...drafts, [slot]: { ...next, changedAt: at } };
}

/** Applies one action, made at `at`. The same object comes back when it changed nothing. */
export function draftsReducer(drafts: Drafts, action: DraftAction, at: number): Drafts {
  switch (action.type) {
    case 'asked': {
      const version = drafts.clock + 1;
      return { ...drafts, clock: version, asks: { ...drafts.asks, [action.slot]: { version, deckId: action.deckId } } };
    }
    case 'givenUp':
      return drafts.asks[action.slot] ? { ...drafts, asks: { ...drafts.asks, [action.slot]: null } } : drafts;
    case 'read':
    case 'built': {
      const { slot } = action.asked;
      const ask = drafts.asks[slot];
      if (!ask || action.asked.of !== 'ask' || !stillFor(drafts, action.asked)) return drafts;
      const draft =
        action.type === 'built'
          ? afterBuild(drafts[slot], ask, action.build, at)
          : afterRead(drafts, slot, ask, action.list, action.how, at);
      return draft ? { ...drafts, [slot]: draft } : drafts;
    }
    case 'improved': {
      const version = drafts.clock + 1;
      const next = withDraft(
        drafts,
        'built',
        (draft) => ({
          ...draft,
          ...ofBuild(action.build),
          // The player's answers since the build was asked for.
          statChoices: draft.statChoices,
          version,
          round: null,
          ...identityWith(draft, builtDeckOf(action.build.result), action.deckId),
        }),
        at,
      );
      return next === drafts ? drafts : { ...next, clock: version };
    }
    case 'answered': {
      const { line, choice } = action;
      return withDraft(
        drafts,
        'built',
        (draft) => {
          const { build, statChoices } = draft;
          if (!build || build.request.choices?.[line] === choice) return draft;
          const request = { ...build.request, choices: { ...build.request.choices, [line]: choice } };
          return { ...draft, build: { ...build, request }, statChoices: { ...statChoices, [line]: choice } };
        },
        at,
      );
    }
    case 'owned': {
      // Nothing of the draft's own changed, so its date stays.
      const { built } = drafts;
      if (!built?.build) return drafts;
      const context = { ...built.build.context, ownership: action.ownership };
      return { ...drafts, built: { ...built, build: { ...built.build, context } } };
    }
    case 'set':
      return withDraft(
        drafts,
        action.slot,
        (draft) => {
          const next = { ...draft, ...action.settings };
          const changed = (Object.keys(action.settings) as (keyof DraftSettings)[]).some((key) => !sameValue(next[key], draft[key]));
          return changed ? { ...next, listings: action.listsStand ? draft.listings : draft.listings + 1 } : draft;
        },
        at,
      );
    case 'relisted': {
      // Nothing of the draft's own changed, so its date stays.
      const draft = drafts[action.slot];
      return draft ? { ...drafts, [action.slot]: { ...draft, listings: draft.listings + 1 } } : drafts;
    }
    case 'named': {
      const { name, isPrivate } = action;
      return withDraft(
        drafts,
        action.slot,
        (draft) => (draft.name === name && draft.isPrivate === isPrivate ? draft : { ...draft, name, isPrivate }),
        at,
      );
    }
    case 'round': {
      const { state, bracket } = action;
      return withDraft(
        drafts,
        action.slot,
        (draft) => {
          const { round } = draft;
          const accountCode = openCode(draft);
          if (round?.state === state && round.bracket === bracket && round.accountCode === accountCode) return draft;
          return { ...draft, round: { state, bracket, accountCode } };
        },
        at,
      );
    }
    case 'saved': {
      const { saves, versions, answer } = action;
      const { deckId, code, name } = answer;
      return DRAFT_SLOTS.reduce(
        (now, slot) =>
          withDraft(
            now,
            slot,
            (draft) => {
              if (draft.deckId !== saves) return draft;
              const state = draft.account?.state === 'open' ? 'open' : versions.includes(draft.version) ? 'saved' : 'behind';
              return { ...draft, deckId, account: { code, name, state } };
            },
            at,
          ),
        drafts,
      );
    }
    case 'kept': {
      const keptFor = deckKey(action.deck);
      return DRAFT_SLOTS.reduce(
        (now, slot) =>
          withDraft(
            now,
            slot,
            (draft) => (draft.deckId === action.deckId && draft.keptFor !== keptFor ? { ...draft, keptFor } : draft),
            at,
          ),
        drafts,
      );
    }
    case 'opened': {
      const { deckId, code, name } = action;
      return withDraft(drafts, action.slot, (draft) => ({ ...draft, deckId, account: { code, name, state: 'open' }, keptFor: null }), at);
    }
    case 'closed':
      return withDraft(
        drafts,
        action.slot,
        (draft) =>
          draft.account?.state === 'open'
            ? // '' is no deck's key: with its cards unknown, nothing goes into it.
              { ...draft, account: { ...draft.account, state: 'saved' }, keptFor: draft.deck ? deckKey(draft.deck) : '' }
            : draft,
        at,
      );
    case 'met': {
      const { name, isPrivate, account, keptFor, changedAt } = action.theirs;
      return withDraft(
        drafts,
        action.slot,
        (draft) => {
          if (draft.account?.state === 'open') return draft;
          // Open there, it is written to from there alone.
          return {
            ...draft,
            name,
            isPrivate,
            keptFor,
            account: account?.state === 'open' ? { ...account, state: 'saved' } : (account ?? draft.account),
          };
        },
        changedAt,
      );
    }
    case 'renewed':
      return withDraft(drafts, action.slot, (draft) => ({ ...draft, deckId: action.deckId, account: null, keptFor: null }), at);
    case 'put': {
      const { slot, draft } = action;
      if (!draft) return drafts[slot] ? { ...drafts, [slot]: null } : drafts;
      const version = drafts.clock + 1;
      return { ...drafts, clock: version, [slot]: { ...draft, version, listings: 0 } };
    }
    case 'cleared': {
      if (action.slots.every((slot) => !drafts[slot] && !drafts.asks[slot])) return drafts;
      const gone = Object.fromEntries(action.slots.map((slot) => [slot, null]));
      return {
        ...drafts,
        ...gone,
        asks: { ...drafts.asks, ...gone },
        on: drafts.on !== null && action.slots.includes(drafts.on) ? null : drafts.on,
      };
    }
    case 'went':
      return drafts.on === action.to ? drafts : { ...drafts, on: action.to };
  }
}

/** Whether the account has the draft as it is, so it waits in My decks. */
const inAccount = ({ account }: DeckDraft): boolean => account !== null && account.state !== 'behind';

/** Whether a draft can be offered back as an unsaved deck: its cards are known, and no account deck holds them. */
export const isUnsaved = (draft: DeckDraft): boolean => draft.deck !== null && draft.commanders.length > 0 && !inAccount(draft);

/** The unsaved deck to go on with: the newer of the two, the built one when they are as new. */
export function newestUnsaved({ built, pasted }: Drafts): { slot: DraftSlot; draft: DeckDraft } | null {
  const mine = built && isUnsaved(built) ? built : null;
  const theirs = pasted && isUnsaved(pasted) ? pasted : null;
  if (mine && (!theirs || mine.changedAt >= theirs.changedAt)) return { slot: 'built', draft: mine };
  return theirs && { slot: 'pasted', draft: theirs };
}

/** The deck the round's page goes on with, after a reload say: the one changed last. A build no round was opened on isn't it. */
export function lastInRound(drafts: Drafts, unsavedOnly: boolean): DraftSlot | null {
  const { built, pasted } = drafts;
  const goesOn = (draft: DeckDraft | null) => draft !== null && !(unsavedOnly && inAccount(draft));
  const build = built !== null && playsRound(built) && goesOn(built) ? built : null;
  if (goesOn(pasted) && (!build || pasted!.changedAt > build.changedAt)) return 'pasted';
  return build && 'built';
}

/** What Home's Continue opens in its round: the unsaved deck Home shows, or else the one changed last. */
export function offeredInRound(drafts: Drafts): DraftSlot | null {
  const newest = newestUnsaved(drafts);
  return newest && playsRound(newest.draft) ? newest.slot : lastInRound(drafts, true);
}

/** The name the player gave a deck, and whether it is private: a build and its edited list are one deck, and Private in either stands. */
export function saveChoiceOf(drafts: Drafts, slot: DraftSlot): { name: string | null; isPrivate: boolean } {
  const draft = drafts[slot];
  if (!draft) return { name: null, isPrivate: false };
  return { name: draft.name, isPrivate: DRAFT_SLOTS.some((s) => drafts[s]?.deckId === draft.deckId && drafts[s].isPrivate) };
}
