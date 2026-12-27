/**
 * Version of the frontend/backend contract in this folder. Any change to these types needs a PR that both frontend and
 * backend approve, and bumps this number.
 *
 * v1 (2026-09-14): frozen at the end of Phase 0, after the deck tool ran on real catalog and deck-corpus data. Changes
 * made during Phase 0 testing, before the freeze: ScoreComponent 'role', CorpusEvidence.scope and CorpusEvidence.limited.
 *
 * v2 (2026-09-14): commander deck lookups. CommanderRequest and CommanderCoverage types, and ActionsApi
 * getCommanderCoverage, requestCommanderDecks and getCommanderRequest.
 *
 * v3 (2026-09-15): partner decks borrowed across pairings. Optional CommanderKeyRef.borrowedDeckCount and
 * CorpusEvidence.pooled. CommanderKeyRef.deckCount now counts only decks with exactly these commanders (a pair used to
 * include each partner's solo decks when it had too few of its own).
 *
 * v4 (2026-09-15): swap votes for the swipe rater. ActionsApi.castVote takes an optional VoteContext (source, sitting,
 * position, candidates shown, matched tags); VoteSummary.myVote also covers signed-out voters.
 *
 * v5 (2026-09-15): the card rater. CatalogApi.searchCards (GET /api/cards/search), ActionsApi.dealRaterCards and
 * RaterDeal.
 *
 * v6 (2026-09-16): saved decks. ActionsApi renameDeck, duplicateDeck and setDeckVisibility, plus optional
 * SavedDeckSummary.bracket. saveDeck, deleteDeck and getMySavedDecks were already in v1 and are unchanged.
 *
 * v7 (2026-09-17): SavedDeckSummary.code, the short random code a deck URL uses. The name is user-written and
 * can change, so it must never appear in the path; `id` stays the key the write actions take.
 *
 * v8 (2026-09-17): the deck workspace groups a deck by card type, keyword and tag. CardSummary.keywords carries
 * Scryfall's rules keywords, and CatalogApi.cardTags returns functional tags per card. Keywords ride on the card
 * because the tool already holds one for every card; tags are fetched separately because most views never need them.
 *
 * v9 (2026-09-17): reopening a saved deck. ActionsApi.openSavedDeck returns SavedDeckContents (the deck as decklist
 * text), and saveDeck takes an optional bracket, so a deck comes back with the bracket it was saved at. saveDeck also
 * returns the deck's code beside its id, so the deck just saved can be linked to and gone on editing; it already
 * accepted a deckId, which is what makes the tool's auto-save an update rather than a new deck.
 *
 * v10 (2026-09-21): the collection view. ActionsApi.getMyCollectionEntries reads the signed-in user's collection back
 * (one CollectionEntry per card), CatalogApi.collectionCards returns those cards with their tag labels and the sets
 * they were printed in (CardSet), and ResolvedCollectionRow carries an optional setCode so a browser collection can be
 * filtered by set too.
 *
 * v11 (2026-09-21): the deck journey (cut, add, replace, review). CutSuggestion.severity splits cards that work against
 * the deck (mandatory: rule problems and severe misfits, dealt in the Cut phase) from weaker fits (suggested, dealt in
 * the Replace phase with a replacement). Mandatory cuts come first in CutResult.suggestions.
 *
 * v12 (2026-09-22): ActionsApi.saveDeck takes an optional `original`, the deck the player brought before the journey
 * changed it. It is kept once per deck, so the deck page can compare the two and put the original back.
 *
 * v13 (2026-09-22): RecContext.ownershipMode. 'first' ranks owned cards ahead of comparable ones without hiding the
 * rest; 'only' (the default when omitted, and what earlier clients meant) keeps suggestions to owned cards.
 *
 * v14 (2026-09-22): the deckbuilder's card search. CatalogApi.searchCards takes CardSearchInput: optional colour
 * identity, card type, mana value and offset, and an empty name when a filter is set (browse by play rate).
 *
 * v15 (2026-09-22): editing a collection by hand. ActionsApi.setCollectionCardQuantity sets a card's total copies in
 * the signed-in user's collection (0 removes it).
 *
 * v16 (2026-09-22): CatalogApi.searchCards takes optional CallOptions, so a search-as-you-type field can abort the
 * calls it has already superseded. Additive and transport-only: it carries no payload, an implementation that ignores
 * it still satisfies the interface, and every existing caller type-checks unchanged.
 *
 * v17 (2026-09-27): RecsApi.add takes optional excludeCardIds, the cards the player has passed on this round, so a
 * reloaded list offers cards they have not seen instead of filling its per-category window with ones they declined.
 * Additive: an omitted list means nothing extra is left out, which is what earlier clients got. Signed off 2026-09-27.
 *
 * v18 (2026-09-29): the deckbuilder's filters take several values. CardSearchInput.cardType and manaValue become
 * cardTypes (every type picked must be on the card's front face, so creature and artifact finds artifact creatures)
 * and manaValues (any one of them). Types now match the type line rather than the deck-grouping category, so artifact
 * alone includes artifact creatures. Not additive: the web app is the only caller and moves in the same change.
 *
 * v19 (2026-09-29): the deckbuilder's decklist rows and search panel. CardSummary.manaCost carries the printed cost
 * ({2}{W}{W}) so rows can show its symbols. CardSearchInput gains the legendary type filter (CardTypeFilter), `sort`
 * (name_asc / name_desc) and `ownedOnly` (only cards in a collection; a session collection makes the search a POST).
 * manaCost is a new required field, so every CardSummary producer fills it ('' for no cost); the rest is additive.
 *
 * v20 (2026-10-06): collection mode (T059). OwnershipInput 'session' carries optional `quantities` (one copy each when
 * omitted) and 'account' an optional `deckId`, the deck being improved. A saved deck can be marked built
 * (SavedDeckSummary.isBuilt, ActionsApi.setDeckBuilt): its cards are taken, so suggestions for the player's other decks
 * tag a card held there with `conflicts`. An owned rules-identical twin stands in for a card (OwnedInfo.standsInFor).
 * 'only' mode adds AddResult.buyList and SwapResult.buyList: unowned cards worth buying, with their gain over the best
 * available card and gain per dollar. isBuilt is a new required field; the rest is additive.
 *
 * v21 (2026-10-06): bracket rules and combos (T060). DeckAnalysis gains `bracketSignals` (Game Changers, mass land
 * denial, extra turns, the deck's highest combo bracket, an extra-turn loop) and `combos` (DeckCombo: the Commander
 * Spellbook combos it holds), both required. CutReason gains OVER_BRACKET_MLD (a hard limit, mandatory),
 * OVER_BRACKET_COMBO and OVER_BRACKET_EXTRA_TURNS (flags, with a cut offered). AddResult gains `combos`
 * (ComboSuggestion: "complete a combo", the combos one card short that the bracket allows) and AddSuggestion
 * `completesOverBracket`. Every combo carries its Spellbook link, which the UI credits.
 *
 * v22 (2026-10-06): the learned skeleton (T062). ScoreComponent gains 'curve': how short the deck is at the card's mana
 * value against the commander's curve. Every ScoreBreakdown carries it (null where it doesn't apply); its weight is 0
 * until the evaluation passes it.
 *
 * v23 (2026-10-06): deck affinity (T064). ScoreComponent gains 'deck' (how strongly a card connects to the deck's other
 * cards, from card pairs), AddSuggestion and SwapSuggestion gain optional `pairedWith` (the deck cards it connects to
 * most) and CutReason gains LOW_AFFINITY. The component's weight is 0 and the cut reason off until the evaluation
 * passes them.
 *
 * v24 (2026-10-06): building a deck (T063). RecsApi.build takes a RecContext (its commanders, bracket and collection;
 * its main cards are kept) and `fill` ('none' or 'value'), and returns BuildResult: the cards grouped like adds
 * (BuildCard: an AddSuggestion with its origin, kept, pick or fill), the basic lands, the land target, "complete a
 * combo" entries, the build's bracket estimate and signals, the feasibility report (slots filled from the collection,
 * by the value fill, still open, roles still short) and, with the value fill, its cost. It sits on
 * RecsApi because it shares the recommendation routes' transport. Additive.
 *
 * v25 (2026-10-06): the live accept rate (T065). ActionsApi.recordRecEvent records a suggestion list shown (RecEvent
 * kind 'shown', its cards in order, under a client-generated batch id) and each card from it taken or passed on
 * ('accepted', 'declined', with its position and score components), for adds, cuts, swaps and builds. Keyed per
 * visitor like swap votes, never read back. Additive.
 *
 * v26 (2026-10-08): deck stats (T045). DeckAnalysis gains `statTargets` (StatTargets: lands, basic lands, role and
 * curve targets blended toward typical decks, who they describe, and the bracket limits) and `cardRoles` (the tracked
 * roles of the deck's cards); CardSummary gains optional `roles`, set on suggestion cards. Additive for readers.
 *
 * v27 (2026-10-09): ActionsApi.getDeckCoverage is a private, uncached inventory read with required ownership,
 * returning quantity allocation and metadata for target and allocated source cards. Additive; release needs both teams' approval.
 *
 * v28 (2026-10-14): the deck journey's card panel. CatalogApi.cardRules (POST /api/cards/rules) returns CardRules (rules
 * text, power and toughness, loyalty, defense, faces) for the cards on screen; CardFace gains optional power,
 * toughness, loyalty and defense. Additive.
 *
 * v29 (2026-10-22): shared collections. ActionsApi getMyCollectionSharing, setCollectionSharing and getSharedCollection,
 * with CollectionSharing and SharedCollection. Sharing is off until the owner turns it on. Additive.
 *
 * v30 (2026-11-02): deck stats card types (T071). StatTargets gains `types`, the nonland cards per card type blended
 * toward typical decks like the curve; empty until typical decks have a type profile. Additive for readers.
 *
 * v31 (2026-11-02): combos (T069). ComboRef.results put the standalone result that matters most first, by
 * app_config.scoring.combos' result classes (ties in Spellbook's order), so a client shows results[0]. AddResult.combos
 * carries combos whose missing card isn't owned in every collection mode, 'only' included, capped apart from the owned
 * ones. Same shapes.
 *
 * v32 (2026-11-02): mana base (T046). CardSummary gains optional `producedMana` (the colours it adds), `findsMana` (the
 * colours of lands it can put onto the battlefield) and `findsBasicOnly`, absent when empty, and optional `layout`
 * (Scryfall's), which tells a spell/land MDFC from a card that transforms into a land. Deck stats reads them for colour
 * sources and on-curve odds. Additive.
 *
 * v33 (2026-11-04): BuildFeasibility.roleShortfalls removed; the build page grades the built deck with Deck stats (T084).
 *
 * v34 (2026-11-09): builds meet Deck stats. StatTargets.colourSourceCap caps the colour rows for decks in three or more
 * colours. BuildFeasibility.collectionGaps names the Deck stats lines a collection build couldn't bring in line from
 * owned cards, so the build page can say so instead of warning. ScoreComponent gains 'mana': how much a land fixes the
 * deck's short colours (null for nonlands), shipped at weight 0.
 *
 * v35 (2026-11-11): the Fix step (T086; owner approved 2026-11-11). RecsApi.fix (POST /api/recs/fix) returns FixResult:
 * the pool Fix pairs its moves from (FixPool of FixCard: the in cards per Deck stats line, every main-deck card to
 * take out) and the main-deck cards that aren't legal. RecContext gains optional `buyFor`, the lines the player opened
 * to unowned cards in 'only' mode: such a card is listed for the line while it is short, cuts don't flag it NOT_OWNED,
 * and a build fills the line from unowned cards once the owned ones run out (BuildOrigin 'fill', counted in
 * `filledByValue` and `fillCost`). BuildFeasibility.collectionGaps no longer names a line over its band, 'basicLands'
 * apart. Saved decks carry the player's choices per line: StatChoices on SavedDeckContents and on saveDeck's input
 * (`decks.stat_choices`). Additive for readers; a v34 client never sends `buyFor` or `statChoices`.
 *
 * v36 (2026-11-13): the swap ladder (T088; owner approved 2026-11-11). SwapSuggestion gains `match` (SwapMatch), the
 * rung that found it: similar tags, a shared tracked role ('role': matchedTags names the roles), or the same card type
 * at a close mana value ('slot': matchedTags empty). SwapResult.emptyReason no longer takes 'NO_TAGS_ON_TARGET'.
 * A v35 reader ignores `match` and shows a lower rung without its label.
 *
 * v37 (2026-11-16): budgets (T091; owner approved 2026-11-14). RecContext gains optional `budget` (RecBudget: a per-card
 * cap and the spend left), which every ranker obeys: an unowned card over the lower of the two, or unpriced, is left
 * out; owned cards and basic lands pass. AddResult gains `unpricedSkipped`. SavedDeckContents gains `budget`
 * (DeckBudget), present only for the deck's owner. Additive: a v36 client sends no budget and gets today's results.
 *
 * v38 (2026-11-16): feedback reports (T077; owner approved 2026-11-16). ActionsApi gains `submitFeedback`, signed in
 * only: a message and the page path it was sent from, stored for the site's admins. Additive.
 *
 * v39 (2026-11-21): CardSummary gains optional `artist` (owner approved 2026-11-21), so a card added on the client
 * (the deck editor's new commander) can show its art with the credit it owes. Additive.
 *
 * v40 (2026-11-22): conversion sprint (T102; owner approved 2026-11-22). ActionsApi.recordRecEvents records many events
 * of one list in one call, so a build's acceptance no longer queues one Server Action per card. RecsApi.upgrades
 * (POST /api/recs/upgrades): for a deck the collection fully supplies, the unowned replacements that improve it most,
 * ranked by gain, never by price (UpgradesResult, UpgradeSuggestion). Additive.
 *
 * v41 (2026-11-25): error tickets (owner asked 2026-11-25). ActionsApi gains `reportClientError` (ClientErrorReport):
 * a failure in the browser, with where it happened and what was running, opens or joins a ticket at /admin/errors.
 * Works signed out, rate-limited per visitor. Additive.
 *
 * v42 (2026-11-25): usage numbers (owner asked 2026-11-25). ActionsApi gains `recordJourneyStart` (JourneyStartKind):
 * the deck tool counts each journey it starts, from a pasted deck or a commander's build, for the admin home. Works
 * signed out, rate-limited per visitor. Additive.
 *
 * v43 (2026-11-30, revised 2026-12-01): deck assemble (T110; owner approved). ActionsApi gains `copyDeck({ deckId,
 * built? })` → { deckId, code, commanderSlug }: signed in only, another player's public deck; `built` makes a built
 * copy. setDeckBuilt stays owner-only and deleteDeck still removes the deck, as in v42. Additive.
 *
 * v44 (2026-12-06): partner pairs on the build start (T126; owner asked 2026-12-06). CardSummary gains optional
 * `partner` (PartnerKind): how the card can share the command zone. CardSearchInput gains optional `partnerFor`: only
 * commanders that pair legally with that card, `q` optional. Additive.
 *
 * v45 (2026-12-07): owned printings on the collection page (owner approved 2026-12-07). CollectionEntry gains
 * `printings` (copies per printing and finish) and optional `preferred` (the PrintingChoice made in the card zoom);
 * SharedCollection gains `art` (CollectionArt). CatalogApi.collectionCards takes optional `printingIds` and returns
 * `printings` (CollectionPrintingDetail: set, collector number, artist, price per finish); CollectionCardDetail gains
 * `oracleText`, and its `tags` are now the card's own tags only, not those it inherits. ActionsApi gains
 * setCollectionPrintingChoice, getMyCollectionArt and setCollectionArt. Additive apart from the narrower tags.
 *
 * v46 (2026-12-09): copy limits on Fix (owner approved 2026-12-09). DeckIssue gains optional `limit`, set on
 * SINGLETON_VIOLATION: the copies the card allows, so Fix takes out the extra ones. Additive.
 *
 * v47 (2026-12-10): companions (T126; owner approved 2026-12-10). CardSummary gains optional `companion` (the card has
 * the Companion keyword). DeckIssueCode gains INVALID_COMPANION (not a companion, more than one, Yorion, or a
 * commander that breaks the condition) and COMPANION_CONDITION (a card in the 99 that breaks it, with `cardId`).
 * CutReason gains COMPANION_CONDITION, a mandatory cut. The companion still travels as one `section: 'companion'`
 * entry in Deck.cards, outside the 100. SavedDeckSummary gains optional `companion`, so a deck tile names it. Additive.
 *
 * v48 (2026-12-13): power-aware bracket estimates and lift candidates (T139).
 * Fix carries the rates and limits needed to check cumulative changes.
 *
 * v49 (2026-12-14): Wizards' Brackets update of 2026-12-14 (T141; owner approved 2026-12-14). BracketSignals gains
 * `gameChangerCategoryIds`, the deck's Game Changers by official category. BracketLimits gains `gameChangerLimits`,
 * `categoryLimits` and `twoCardComboFromBracket`, the limits `app_config.brackets` now holds, and
 * `gameChangerCategories`, every category with its name and cards.
 * The estimate can be 5 by the rules alone. The Tournament (cEDH) switch: `RecContext.competitive`, read only at bracket 5
 * (on, the request reads tournament play rates and aims at tournament play; off or absent, bracket 5 reads the high
 * group's), and `competitive` on `saveDeck` and `SavedDeckContents`, kept with the deck. Absent reads as off.
 *
 * v50 (2026-12-16): Deck stats targets per bracket group (T143; owner approved 2026-12-15). StatTargets gains optional
 * `groups` (StatTargetsGroup per bracket group: low, mid, high, cedh), sent with `app_config.scoring.corpus.bandTargets`
 * on, so Deck stats and Fix follow a bracket change with no new request. Additive.
 *
 * v51 (2026-12-16): the printing a saved deck shows (owner approved 2026-12-16). A resolved decklist line gains optional
 * `printingId` (the printing its set code and collector number name); `saveDeck` takes optional `printings`
 * (DeckPrinting: the printings the list names; absent keeps the stored ones), and the server gives every other card
 * the saver's collection printing. `SavedDeckContents.text` writes a listed printing back onto its line. Additive.
 *
 * v52 (2026-12-18): one deck cap (T153; owner approved 2026-12-18). A deck lists at most 250 cards in every request
 * (`MAX_DECK_ENTRIES`, was 400), the number `save_deck` and the serving functions already held: a list of 251 to 400
 * lines used to pass validation, be read short and fail to save. A longer list is refused with the same message.
 * `MAX_ADD_EXCLUDE` keeps its 400 as its own bound. Narrowing.
 *
 * v53 (2026-12-18): `CardSummary.released` is gone (T153; owner approved 2026-12-18). Nothing read it: the app, the
 * mocks, the e2e specs, the scripts and the search mappers only ever wrote it, and it was dated by
 * `cards.released_at` (a card's representative printing, often its latest), not by the first printing. Removal.
 *
 * v54 (2026-12-19): the cards the app placed (T135; owner approved 2026-12-19). `saveDeck` takes optional `appPlaced`
 * (the deck's cards Build, Fix Now or Fix's batch Apply placed and the player never chose one by one) and
 * `playerChosen` (cards the player chose one by one); a card in neither keeps its stored mark. Play rates count a
 * saved deck only through its unmarked cards. Build logs the list it showed and no decision on its cards: the app no
 * longer sends `recordRecEvents` for a build's acceptance (no shape changes). Additive.
 *
 * v55 (2026-12-20): the Buy dropdown's stores (owner approved 2026-12-20). `catalog.storePrices` gives Mana Pool's and
 * Card Kingdom's prices for a cart's cards (StorePrices, from `store_prices`, synced hourly), and
 * `getMyAffiliatePreferred` / `setMyAffiliatePreferred` read and keep the store a signed-in visitor picked
 * (`profiles.affiliate_preferred`). New types AffiliateStore, PricedStore, StorePrices, AffiliatePreference. Additive.
 * Before release (T156, owner approved 2026-12-20): each StorePrices price carries `url`, the cheapest printing's product
 * page at that store, so a single card's Buy opens it.
 *
 * v56 (2026-12-23): decks and collections from other sites (T160; owner approved 2026-12-23). `LineFlag` gains
 * `heading`: a line of pasted text that is probably a category heading or a token. The server drops it when it is no
 * card's name, and returns a doubtful one (nearly a card's name, or a card's name where a heading would be) as an
 * unresolved line with its suggestions, so the flag never reaches the app. `ParseDeckResult.leftOut` holds the dropped
 * lines that may have been meant as cards, as pasted, to be named to the player. `ImportDeckUrlResult.source` is
 * `DeckLinkSource`: it gains `mtgtop8`, `deckbox`, `edhrec` and `scryfall`, and loses
 * `moxfield`, whose links were never fetched. A deck whose site marks no commander comes back without one, so
 * MISSING_COMMANDER asks for it. Additive, but for the removed source.
 *
 * v57 (2026-12-23): tokens and emblems in a collection (owner approved 2026-12-23). They are not cards: they have their
 * own id (TokenPrintingId) and types (TokenPrinting, ResolvedTokenRow, CollectionTokenEntry), and no count, total or
 * recommendation reads them. `ResolveCollectionResult` gains `tokens` and `tokenPrintings`, `SharedCollection` gains
 * `tokens`, `saveCollectionBatch` takes optional `tokens` (rows and tokens together within the per-call cap), and
 * ActionsApi gains `getMyCollectionTokens` and `removeCollectionToken`. Additive.
 *
 * v58 (2026-12-23): tutorials kept with the account (owner approved 2026-12-23; v57 is the collection tokens').
 * `getMyTours` reads the tours a signed-in visitor has seen and their Tutorials switch (`profiles.tours_seen`,
 * `tours_on`), `addMyToursSeen` adds to the list and `setMyToursOn` sets the switch, emptying the list when it goes on.
 * New type TourPreferences. Additive.
 *
 * v59 (2026-12-23): commanders from a collection (approved by the owner's delegate, 2026-12-23). `RecsApi.discover`
 * (POST /api/recs/discover) takes the collection alone and returns DiscoverResult: the owned commanders its cards suit
 * (CommanderMatch), those the player has decks for apart, and how many were considered. Additive.
 * Before release (owner's delegate, 2026-12-23): `ActionsApi.recordStep` (POST /api/steps) counts a browser session
 * reaching a step from a collection to a saved deck (PlayerStep, StepCount), with no player, commander or card.
 * Additive.
 *
 * v60 (2026-12-23): cards every deck runs. `BracketLimits` gains optional `everyDeckIds` (Sol Ring, Command Tower, Arcane Signet), so the
 * client never offers one to come out when it trims a deck over 100, pairs Fix's moves or prepares Fix Now's swaps. Additive.
 *
 * v61 (2026-12-26): store links followed (owner approved). `ActionsApi.recordBuyPress` (POST /api/buy-presses) counts a
 * browser session following a store link from a part of the site (BuyPress), with no player, deck, commander or card.
 * Additive.
 *
 * v62 (2026-12-26): card search codes (owner approved 2026-12-26). `CatalogApi.searchPage` (GET and POST
 * /api/cards/search/page) reads a search that may hold codes (`parseSearch` in @mtg/core/search) and returns
 * CardSearchPage: a page of CardSearchHit, the total where known and notes. `CatalogApi.searchCardIds`
 * (GET /api/cards/search/ids) returns every match of a code search as ids. New types CardPageSort,
 * CardSearchPageInput. `searchCards` is unchanged and reads no codes. Additive.
 *
 * v63 (2026-12-26): pairs in one request (owner approved 2026-12-26). `RecsApi.swaps` (POST /api/recs/swaps) takes the
 * deck, the settings and a purpose, and returns SwapPairsResult: each weaker card with its replacements. 'swap' is the
 * Swap step's (the lead first, a card with nothing better left out), 'upgrades' the cards Upgrades may offer. New types
 * SwapPairsPurpose, SwappedCard, SwapPairing. No database change. Additive.
 *
 * v64 (2026-12-26): every price is the player's store's (owner approved 2026-12-26). `RecContext.store` (a PricedStore;
 * absent is TCGplayer) prices a request's cards at that store, so budgets, spend and costs follow it; ranking does not.
 * `PriceEstimate.source` gains 'manapool' and 'cardkingdom', and a price from one carries TCGplayer's beside it in
 * `tcgplayer`. `CardSearchPageInput.store` and `searchCardIds`' `store` option give `usd:` and the price sorts the
 * store's prices. A Buy with no store picked now opens on TCGplayer rather than the lowest total. Additive.
 *
 * v65 (2026-12-27): a new deck's id comes from the browser (owner approved 2026-12-27). `saveDeck` gains optional `isNew`,
 * sent with `deckId`: the deck is made with that id, or saved over when an earlier try already made it, and is private
 * from its first moment when asked. Without it a `deckId` that isn't there is still NOT_FOUND. New function create_deck
 * beside an unchanged save_deck; a database without it makes the id itself, and the answer names it. Additive.
 */
export const CONTRACT_VERSION = 65;
