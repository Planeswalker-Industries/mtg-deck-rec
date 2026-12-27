import type { ExportFormat, FavoriteRef, SyncStatusRow, TagAdminRow, TourPreferences } from './account';
import type { CardDetail, CardRules, CardSummary, TagRef, CardSearchInput, CardSearchPage, CardSearchPageInput } from './cards';
import type { CommanderCoverage, CommanderRequest } from './commander-requests';
import type { ClientErrorReport } from './client-errors';
import type { DiscoverResult } from './discover';
import type { AffiliatePreference, AffiliateStore, BuyPress, PricedStore, StorePrices } from './shop';
import type { StepCount } from './steps';

/** How a deck tool journey started (v42): a pasted or linked decklist, or a commander's build. */
export type JourneyStartKind = 'paste' | 'build';
import type {
  CollectionArt,
  CollectionCardsResult,
  DeckCoverageResult,
  CollectionEntry,
  CollectionRowInput,
  CollectionSharing,
  CollectionTokenEntry,
  CollectionTotals,
  ResolveCollectionResult,
  ResolvedCollectionRow,
  ResolvedTokenRow,
  PrintingChoice,
  SharedCollection,
  SourceApp,
} from './collection';
import type {
  CommanderKeyRef,
  DeckAnalysis,
  DeckInput,
  DeckPrinting,
  ImportDeckUrlResult,
  ParseDeckResult,
  SavedDeckContents,
  SavedDeckSummary,
  StatChoices,
  DeckBudget,
} from './decks';
import type { Result } from './errors';
import type { Bracket, CardId, CommanderKeyId, DeckId, IsoDateTime, PrintingId, TagId, TokenPrintingId } from './ids';
import type {
  AddResult,
  BuildFill,
  BuildResult,
  CutResult,
  FixResult,
  RecEvent,
  RaterDeal,
  RecContext,
  SwappedCard,
  SwapPairsPurpose,
  SwapPairsResult,
  SwapResult,
  UpgradesResult,
  VoteContext,
  VoteSummary,
} from './recs';
import type { OwnershipInput } from './recs';

/**
 * Recommendation reads. Transport: Route Handlers POST /api/recs/{swap,swaps,add,cut,build,fix,upgrades,discover}
 * (parallel requests, WAF rate-limited). Not Server Actions — those are dispatched serially.
 */
export interface RecsApi {
  swap(input: { context: RecContext; targetCardId: CardId; limit?: number }): Promise<Result<SwapResult>>;
  /**
   * The deck's weaker cards with their replacements, in one request (v63). 'swap': the Swap step's pairs, under the
   * context's budget and collection rules; a card whose every replacement is clearly less played is left out, and the
   * rest lead with one that isn't. `context.deck` is the deck as it stands and `swapped` the swaps already in it, so the
   * weaker cards are read without them. 'upgrades': for each weaker card, the unowned cards that do its job in more of
   * the commander's decks.
   */
  swaps(input: { context: RecContext; purpose: SwapPairsPurpose; swapped?: SwappedCard[] }): Promise<Result<SwapPairsResult>>;
  /** `excludeCardIds`: cards the player has already passed on, left out like the deck's own cards (v17). */
  add(input: { context: RecContext; limitPerCategory?: number; excludeCardIds?: CardId[] }): Promise<Result<AddResult>>;
  cut(input: { context: RecContext; limit?: number }): Promise<Result<CutResult>>;
  /**
   * Build a deck (v24): the context's commanders and bracket, its collection (owned cards only), and its main cards as
   * cards to keep (usually none). `fill` defaults to 'none'.
   */
  build(input: { context: RecContext; fill?: BuildFill }): Promise<Result<BuildResult>>;
  /**
   * Fix's pool (v35): the cards to bring in for each Deck stats line and every main-deck card to take out, scored as
   * adds and cuts are. Read when Fix opens and again after an auto-fix is applied.
   */
  fix(input: { context: RecContext }): Promise<Result<FixResult>>;
  /**
   * Upgrades worth buying (v40) for a deck the collection fully supplies: the unowned replacements for the deck's
   * weakest cards that beat what the collection has most, ranked by gain, never by price. Empty without a collection
   * or with no money left to spend. `limit` defaults to 5.
   */
  upgrades(input: { context: RecContext; limit?: number }): Promise<Result<UpgradesResult>>;
  /** Commanders the player owns that their collection suits (v59), from the collection alone: no deck, bracket or budget. */
  discover(input: { ownership: OwnershipInput }): Promise<Result<DiscoverResult>>;
}

/**
 * Transport options for a call the caller may give up on before it answers. This is plumbing, not payload: nothing
 * here is sent to the server or validated by a schema, and an implementation is free to ignore it.
 *
 * It exists because a search-as-you-type field starts a call per keystroke and only ever uses the last one. Dropping
 * the stale *answers* (what a request counter does) is not the same as stopping the stale *requests*: measured on a
 * throttled connection, seventeen keystrokes left seventeen live requests competing for the connection and pushed the
 * last one's latency from 94 ms to over 800 ms.
 */
export interface CallOptions {
  signal?: AbortSignal;
}

/** Card lookups for pickers. Transport: GET Route Handlers under /api/cards (cacheable, parallel). */
export interface CatalogApi {
  /**
   * Cards whose name matches `q` (at least 2 characters), best match first; `commanderEligible` keeps only cards that
   * can lead a deck. An aborted call answers like a failed one, which the caller's request counter already discards.
   */
  searchCards(input: CardSearchInput, options?: CallOptions): Promise<Result<CardSummary[]>>;
  /** A search that may hold codes, a page at a time with its total (POST with `ownedOnly`, GET without). */
  searchPage(input: CardSearchPageInput, options?: CallOptions): Promise<Result<CardSearchPage>>;
  /**
   * Every card a code search finds, as ids: the same for everyone, so a collection is narrowed where it already is
   * and no owned card is sent. Fails for a text with no code in it. `store`: whose prices `usd:` reads (v64).
   */
  searchCardIds(q: string, options?: CallOptions & { store?: PricedStore }): Promise<Result<CardId[]>>;
  /** Functional tags per card, for grouping a deck by what its cards do. Cards with no tags are omitted. */
  cardTags(input: { cardIds: CardId[] }): Promise<Result<{ cardId: CardId; tags: TagRef[] }[]>>;
  /** Rules text and printed stats per card, for the cards on screen. Cards the catalog no longer has are left out. */
  cardRules(input: { cardIds: CardId[] }): Promise<Result<CardRules[]>>;
  /**
   * Cards with their own functional tag labels and rules text, plus the named sets and printings, for the collection
   * view. ≤ 1,000 cards, 1,000 set codes and 1,000 printings per call; a larger collection asks in chunks. Cards and
   * printings the catalog no longer has are left out.
   */
  collectionCards(input: { cardIds: CardId[]; setCodes: string[]; printingIds?: PrintingId[] }): Promise<Result<CollectionCardsResult>>;
  /**
   * v55. Mana Pool's and Card Kingdom's prices for a cart's cards (≤ 250, a deck's cap), so Buy can total the cart at
   * each store and see which cards one lacks. Every store is listed, with no prices before its first sync. Works
   * without an account; the same answer for everyone.
   */
  storePrices(input: { cardIds: CardId[] }): Promise<Result<StorePrices[]>>;
}

/**
 * Mutations and user-triggered operations. Transport: Server Actions, except swipe votes (`POST /api/votes`), rec
 * events (`POST /api/rec-events`), step counts (`POST /api/steps`) and deck coverage (`POST /api/deck-coverage`),
 * which must not hold up a Save.
 */
export interface ActionsApi {
  /** text ≤ 20 KB */
  parseDeck(input: { text: string }): Promise<Result<ParseDeckResult>>;
  importDeckFromUrl(input: { url: string }): Promise<Result<ImportDeckUrlResult>>;
  /** Re-run after the user resolves ambiguous lines or picks a commander. */
  analyzeDeck(input: { deck: DeckInput }): Promise<Result<DeckAnalysis>>;
  /** Private inventory read, independent of recommendations; ownership is required. */
  getDeckCoverage(input: { deck: DeckInput; ownership: OwnershipInput }): Promise<Result<DeckCoverageResult>>;

  /** Deck data lookups for commanders with too few decks. Checking coverage never starts a lookup. */
  getCommanderCoverage(input: { commanderId: CardId }): Promise<Result<CommanderCoverage>>;
  /** Starts a lookup, or joins the one already running for the same commander. */
  requestCommanderDecks(input: { commanderId: CardId }): Promise<Result<CommanderRequest>>;
  getCommanderRequest(input: { requestId: string }): Promise<Result<CommanderRequest>>;

  /** ≤ 2,000 rows per call. Works anonymously. */
  resolveCollectionRows(input: { rows: CollectionRowInput[] }): Promise<Result<ResolveCollectionResult>>;
  /** Authenticated. Send chunks with the returned importId; `final: true` commits and returns totals. */
  saveCollectionBatch(input: {
    importId: string | null;
    sourceApp: SourceApp;
    mode: 'replace' | 'merge';
    rows: ResolvedCollectionRow[];
    /** v57: tokens and emblems, saved with the cards. With `rows`, at most 2,000 per call. */
    tokens?: ResolvedTokenRow[];
    final: boolean;
  }): Promise<Result<{ importId: string; totals: CollectionTotals | null }>>;
  deleteCollection(): Promise<Result<null>>;
  /** Authenticated. The signed-in user's collection, one entry per card. */
  getMyCollectionEntries(): Promise<Result<CollectionEntry[]>>;
  /** Authenticated (v57). The signed-in user's tokens and emblems, one entry per printing, by name. */
  getMyCollectionTokens(): Promise<Result<CollectionTokenEntry[]>>;
  /** Authenticated (v57). Takes every copy of a token's printing out of the signed-in user's collection. */
  removeCollectionToken(input: { tokenPrintingId: TokenPrintingId }): Promise<Result<null>>;
  /**
   * Authenticated. Sets how many copies of a card the signed-in user's collection holds, whatever the printing; 0
   * removes it. Added copies go into a generic entry and removed ones come out of it first, so imported printings are
   * the last to go. Returns the new total.
   */
  setCollectionCardQuantity(input: { cardId: CardId; quantity: number }): Promise<Result<{ cardId: CardId; quantity: number }>>;
  /** Authenticated. The signed-in user's sharing state; null until they first share. */
  getMyCollectionSharing(): Promise<Result<CollectionSharing | null>>;
  /** Authenticated. Turns the link to the signed-in user's collection on or off. The code never changes. */
  setCollectionSharing(input: { shared: boolean }): Promise<Result<CollectionSharing>>;
  /** Public. A shared collection by its code; NOT_FOUND when the code is unknown or its collection isn't shared. */
  getSharedCollection(input: { code: string }): Promise<Result<SharedCollection>>;
  /**
   * Authenticated (v45). Shows this printing and finish of a card on the signed-in user's collection page; null goes
   * back to the default (the most valuable printing owned). The printing must be one they own in that finish.
   */
  setCollectionPrintingChoice(input: { cardId: CardId; choice: PrintingChoice | null }): Promise<Result<null>>;
  /** Authenticated (v45). The signed-in user's collection header art, or null for the default. */
  getMyCollectionArt(): Promise<Result<CollectionArt | null>>;
  /** Authenticated (v45). Picks the header art: a card they own, optionally a printing of it; null for the default. */
  setCollectionArt(input: { art: CollectionArt | null }): Promise<Result<CollectionArt | null>>;

  /**
   * Returns the deck's code as well as its id, so a deck just saved can be linked to and gone on editing. Go on with the
   * id in the answer: it is the one sent, except from a database that can't make a deck with a given id yet.
   */
  saveDeck(input: {
    deckId?: DeckId;
    /**
     * v65: `deckId` is an id the browser made for a new deck. The first save makes that deck and any other saves over it,
     * so sending one twice can't make two decks. A new deck asked for as private is never public, and a repeat can hide
     * the deck but not publish it. Without it, a `deckId` that isn't one of the caller's decks is NOT_FOUND.
     */
    isNew?: true;
    name: string;
    deck: DeckInput;
    isPublic: boolean;
    bracket?: Bracket;
    /** The Tournament (cEDH) switch (v49), read only at bracket 5. Leave it out to keep the stored one. */
    competitive?: boolean;
    /**
     * The deck the player brought before the tool changed it. Kept once, as the deck's original: a deck that already
     * has one keeps it. Leave it out when nothing changed.
     */
    original?: DeckInput;
    /** The player's choices for Deck stats lines (v35), replacing the stored ones. Leave it out to keep those. */
    statChoices?: StatChoices;
    /** The owner's budget (v37), replacing the stored one; an empty one clears it. Leave it out to keep the stored one. */
    budget?: DeckBudget;
    /**
     * v51: the printings the decklist names (`Resolution.printingId`), whose art the deck shows. Sent, it is the whole
     * list's: a card it leaves out shows the saver's collection printing. Leave it out from a save that doesn't know
     * the list (the structured editor) to keep the stored ones. Every other card shows the saver's collection
     * printing, chosen by the server.
     */
    printings?: DeckPrinting[];
    /**
     * v54: the cards of this deck the app placed and the player never chose one by one (Build's picks, Fix Now's
     * rebuild, Fix's batch Apply). Play rates leave them out. With `playerChosen`, the cards the player chose one by
     * one, it is what the save knows: a card in neither keeps its stored mark (a new card is the player's). Leave both
     * out from a save that knows nothing of them (the saved-deck editor).
     */
    appPlaced?: CardId[];
    /** v54: cards of this deck the player chose one by one, which lose any mark; never one of `appPlaced`. */
    playerChosen?: CardId[];
  }): Promise<Result<{ deckId: DeckId; code: string }>>;
  /** The caller's own saved deck, as decklist text to go on editing. NOT_FOUND for anyone else's. */
  openSavedDeck(input: { code: string }): Promise<Result<SavedDeckContents>>;
  /** Name only, without sending the card list. */
  renameDeck(input: { deckId: DeckId; name: string }): Promise<Result<null>>;
  /** Copies a deck the caller owns, subject to the same per-account cap as a new one. */
  duplicateDeck(input: { deckId: DeckId; name?: string }): Promise<Result<{ deckId: DeckId }>>;
  /** Shows or hides the deck page. Never changes whether the deck feeds play rates. */
  setDeckVisibility(input: { deckId: DeckId; isPublic: boolean }): Promise<Result<null>>;
  /** Marks the deck put together (its cards are taken) or not. Changes nothing about the deck itself. */
  setDeckBuilt(input: { deckId: DeckId; isBuilt: boolean }): Promise<Result<null>>;
  /**
   * Copies another player's public deck into the caller's decks (v43), linked to it, public like every new deck, with
   * the source's cards as its original. `built` marks the copy built (Assemble's BUILT!); Edit makes a plain copy.
   * Signed in only; the same per-account cap as a new deck. Owners use duplicateDeck.
   */
  copyDeck(input: { deckId: DeckId; built?: boolean }): Promise<Result<{ deckId: DeckId; code: string; commanderSlug: string }>>;
  deleteDeck(input: { deckId: DeckId }): Promise<Result<null>>;
  exportDeck(input: { deckId: DeckId; format: ExportFormat }): Promise<Result<{ filename: string; content: string }>>;

  /** Whether replacementCardId is a good replacement for targetCardId. value 0 clears the vote. Works without an account. */
  castVote(input: {
    targetCardId: CardId;
    replacementCardId: CardId;
    value: -1 | 0 | 1;
    commanderKeyId?: CommanderKeyId;
    /** What the voter saw; send it from the swipe view and the rater. */
    context?: VoteContext;
  }): Promise<Result<VoteSummary>>;
  setFavorite(input: FavoriteRef & { on: boolean }): Promise<Result<null>>;
  /** Records a suggestion list shown, or a card from it taken or passed on (v25, the live accept rate). Works without an account. */
  recordRecEvent(input: RecEvent): Promise<Result<null>>;
  /** Records many events of one list (one batchId) in one call (v40), so a build's acceptance isn't one call per card. */
  recordRecEvents(input: { events: RecEvent[] }): Promise<Result<null>>;

  /** Cards to rate replacements for with a commander or partner pair, given by card ids or by commander page slug (exactly one). */
  dealRaterCards(input: { commanderIds?: CardId[]; commanderSlug?: string }): Promise<Result<RaterDeal>>;

  /**
   * Authenticated (v38). Sends the site's admins a feedback report: the message and the path of the page it came from
   * (a site path, no query string). UNAUTHENTICATED when signed out.
   */
  submitFeedback(input: { message: string; pagePath: string }): Promise<Result<{ id: number }>>;

  /**
   * v41. Reports a failure in the visitor's browser, which opens or joins an error ticket for the site's admins. Works
   * without an account; rate-limited per visitor. Always answers ok unless the input or the rate limit refuses it, so
   * a page never shows an error about reporting an error.
   */
  reportClientError(input: ClientErrorReport): Promise<Result<null>>;

  /**
   * v55. The store the visitor last picked in the Buy dropdown. Signed out, `{ signedIn: false, store: null }` at no
   * database cost: the browser remembers their pick instead.
   */
  getMyAffiliatePreferred(): Promise<Result<AffiliatePreference>>;
  /** v55. Authenticated. Remembers the store the signed-in visitor picked in the Buy dropdown. */
  setMyAffiliatePreferred(input: { store: AffiliateStore }): Promise<Result<null>>;

  /**
   * v58. The tutorials the visitor has seen and their Tutorials switch. Signed out, `{ account: null, seen: [], on: null }`
   * at no database cost: the browser remembers them instead.
   */
  getMyTours(): Promise<Result<TourPreferences>>;
  /** v58. Authenticated. Adds finished or skipped tutorials to the account's list; ones already there are left alone. */
  addMyToursSeen(input: { ids: string[] }): Promise<Result<null>>;
  /** v58. Authenticated. Sets the Tutorials switch. On also empties the list, so every tutorial shows again. */
  setMyToursOn(input: { on: boolean }): Promise<Result<null>>;

  /**
   * v42. Counts one deck tool journey started, from a pasted (or linked) decklist or a commander's build, for the site's
   * usage numbers on the admin home and the account's count on its admin page. A counter, never an event log. Works
   * without an account; rate-limited per visitor.
   */
  recordJourneyStart(input: { kind: JourneyStartKind }): Promise<Result<null>>;

  /**
   * v59. Counts one browser session reaching a step from a collection to a saved deck. Only the day, the step, whether
   * someone is signed in (the server decides) and whether the build started from Discover are kept: a counter, with no
   * player, commander or card. Works without an account; rate-limited per visitor.
   */
  recordStep(input: StepCount): Promise<Result<null>>;

  /**
   * v61. Counts one browser session following a store link. Only the day, the part of the site, the store and whether
   * someone is signed in (the server decides) are kept: a counter, with no player, deck, commander or card. Works without
   * an account; rate-limited per visitor.
   */
  recordBuyPress(input: BuyPress): Promise<Result<null>>;

  adminSetTagDisabled(input: {
    tagId: TagId;
    disabled: boolean;
    reason: string;
    includeDescendants: boolean;
  }): Promise<Result<{ affected: TagId[] }>>;
}

export interface CommanderPageData {
  key: CommanderKeyRef;
  top: AddResult;
  roleProfile: { tag: TagRef; avgPerDeck: number }[];
  computedAt: IsoDateTime;
}

/** Server Component reads. Public reads are cached ('use cache' + cacheTag). */
export interface DataApi {
  getCardBySlug(slug: string): Promise<CardDetail | null>;
  getCardAlternatives(slug: string, opts?: { commanderSlug?: string }): Promise<SwapResult | null>;
  getCommanderBySlug(slug: string): Promise<CommanderPageData | null>;
  searchCards(q: string, opts?: { commanderEligible?: boolean; limit?: number }): Promise<CardSummary[]>;

  getMySavedDecks(): Promise<SavedDeckSummary[]>;
  getMyCollectionTotals(): Promise<CollectionTotals | null>;
  getMyFavorites(): Promise<FavoriteRef[]>;

  adminListTags(q?: string): Promise<TagAdminRow[]>;
  adminSyncStatus(): Promise<SyncStatusRow[]>;
}
