# Architecture

A map of how SpellChasm fits together: where data comes from, which code writes each layer, and what a request runs.
The rules live in the root `CLAUDE.md` (and `apps/web/CLAUDE.md`, `supabase/CLAUDE.md`); this file only says where
things are. When it and the code disagree, the code wins and this file is fixed in the same change.

## Pieces and where they run

| Piece | Where | Deploys from |
| --- | --- | --- |
| `apps/web` (Next.js) | Vercel, functions in `cle1` | `main` (production), any branch (preview) |
| Postgres + auth (Supabase) | Supabase hosted, `us-east-2` | `main`'s migrations, through the Supabase GitHub integration; `db-push.yml` as the fallback |
| `apps/worker` (`cli serve`) | VPS, Docker under Dokploy | `main`, through `worker-deploy.yml` |
| `services/search-api` (Go) + Typesense | VPS, Docker under Dokploy | `main`, through `search-api-deploy.yml` |
| Daily syncs (`sync.yml`); the dispatched index rebuild (`search-index.yml`) | GitHub Actions | check out `main` whatever branch starts them |

`packages/core` is shared by the web app and the worker. It holds no database access; its one network client is
`search/client.ts`.

## Data layers

```text
 Scryfall bulk ─ sync:catalog / sync:printings / sync:tags ─────────────────────────────┐
                                                                                        ▼
 Archidekt ── Go crawl (search-api) ──▶ archidekt.*  ─┐                          public catalog
 TopDeck.gg ─ sync:topdeck ───────────▶ topdeck.*    ─┤                       (cards, printings,
 EDHREC ───── sync:edhrec ────────────▶ edhrec.*     ─┼─ cli collate ─▶ corpus.* ─┐   card_tags …)
 Spellbook ── sync:spellbook ─────────▶ spellbook.*  ─┘                           │        │
                                                                                  ▼        ▼
                                               aggregate:corpus + precompute ─▶ public serving tables
                                                                                  │
                                                     sync:typesense ─▶ Typesense (search index)
```

- **Raw schemas** (`archidekt`, `topdeck`, `edhrec`, `spellbook`; `moxfield`, empty and written by nothing) hold one source each, written only by that source's
  sync or crawl. `crawl` holds the Go crawl's runs, queue and state. A running crawl marks its run every minute, and
  `crawl.claim_state(source)` alone says whether a source's claim is free, held or stale (no mark for
  `app_config.<source>.staleClaimSeconds`, 10 minutes): the claim, the sweep of dead runs, the worker and the admin read it.
  `crawl.commander_state(source)` does the same for each commander's place in the queue (partial, never visited, under
  target, resting, not found, given up); `crawl_next_commanders` serves the first four in that order, after the
  commanders a deck lookup asked for. `archidekt.ineligible_decks` holds the decks the crawl fetched and turned down, so
  it steps over them for `app_config.archidekt.ineligibleRetryDays` (90) unless they were edited since.
- **`corpus`** is the merged, deduplicated view of the decklists and combos, written only by `cli collate`. It marks
  the commanders whose numbers changed in `corpus.dirty_commanders`.
  A commander stays in that queue until its scores are written, so a pass that is cut off is done again by the next one.
  A scores pass, and the holdout evaluation, read all their inputs from one moment (`fromOneMoment`). EDHREC's collation
  records in `corpus.collate_state` how many pages and listings it wrote, in the same transaction; when the tables don't
  hold that, or there is no record, nothing is scored, forced or not (`edhrecGap`), and the next collation writes the
  pages again. It reads raw in one snapshot, and only when raw is what the last whole fetch wrote (`rawEdhrecGap`): a
  trial, a failed or abandoned fetch or one under way leaves it waiting, and force doesn't change that. Decks gone from a raw table are looked for once a day (`removalsDue`), and at every TopDeck collation.
- **`public` serving tables** are what requests read, written only by `aggregate:corpus` and the precompute jobs:

| Job (`apps/worker/src/jobs/`) | Writes |
| --- | --- |
| `aggregate-corpus.ts` | The full rebuild: `commander_keys`, `commander_stats`, `commander_band_stats`, `commander_card_stats`, `commander_card_lists`, `card_global_stats`, `corpus_identity_stats`, then every score |
| `precompute-commanders.ts` | The same per-commander rows for dirty commanders, then their scores; nightly, the baseline (`card_global_stats`, `corpus_identity_stats`) |
| `precompute-scores.ts` | `commander_card_scores`, `commander_card_priors`, `commander_pair_pool`, `commander_sets`, `partner_card_totals` |
| `precompute-pairs.ts` | `card_pairs`, `commander_card_pairs` |
| `precompute-ease.ts` | `ease_models`, `ease_weights` |
| `precompute-substitutes.ts` | `card_substitutes`, `substitute_targets` |
| `precompute-tables.ts` | `card_roles`, `spellbook_combo_details`, `spellbook_combo_pieces` |

  `commander_card_lists` is `commander_card_stats` with one row a commander, for the reads that take a commander's cards
  together (Discover so far). `mergeCardLists` copies it in the transaction that changes the rows, and nightly for all.
  Each writes only the rows that changed; the scores, pairs, substitutes and tables jobs record their progress in
  `precompute_state`.
- **The catalog** (`cards`, `card_names`, `printings`, `sets`, `card_stats`, `tags`, `tag_edges`, `card_tags`) comes
  straight from Scryfall's bulk files and the Tagger export (`card_stats` from `sync:printings`). `sync:tags` leaves out
  the ramp and land-tutor taggings of removal that gives the opponent a land (`lib/opponent-ramp.ts`).
- **Tokens and emblems** are not in the catalog tables. `token_printings` (from `sync:printings`) holds them, one row a
  printing with its own images, and `collection_tokens` the copies a player owns. Only collection matching, the import
  commit, `collection_tokens_of` (the page and a shared collection), the export and a player's own removals touch the
  two, so decks, search and recommendations never see a token. A collection kept in the browser holds its tokens apart
  from its cards too (`tokens` in `lib/collection-store.ts`).
- **Player data** (decks, collections, votes, `rec_events`, feedback) is written through security-definer functions
  keyed on `auth.uid()`; deleting a deck or a token goes through row-level security.
- **Step counts** (`step_counts`) are daily session counts of the way from a collection to a saved deck, with no player
  in them: written by `record_step` from `/api/steps` (the browser's side is `lib/steps.ts`, once per session), read by
  `admin_step_counts` for the admin Overview. Its weekly returning deck builders are worked out from `rec_events` and
  `decks` when read (`admin_weekly_builders`): nothing is stored for them.
- **Buy counts** (`buy_counts`) are daily session counts of followed store links by part of the site (`BUY_PLACEMENTS`),
  store and signed in or not, with no player, deck or card in them: written by `record_buy_press` from
  `/api/buy-presses` (the browser's side is `lib/buy-presses.ts`, once per session, sent by `BuyButtons`, which every
  store link renders through), read by `admin_buy_counts` for the admin Overview.
- **The backup** (`jobs/backup.ts`, tables in `lib/backup/tables.ts`) is an encrypted copy, every night, of what no sync could
  bring back, stored at Backblaze by the worker once `app_config.backup` is on. `account_deletions`, written by the trigger on
  `auth.users`, is stored there within minutes, so a restore (`jobs/restore.ts`, `deploy/RECOVERY.md`) deletes those accounts again.
- **`app_config`** holds every tunable: scoring weights, the fitted ranker rows, rate limits, the worker's schedule.
- **Typesense** mirrors the catalog for search. `sync:typesense` fills it from `search_index_queue`; only
  `services/search-api` talks to it.

## The worker

`cli serve` is one loop on the VPS, on the schedule in `app_config.worker` (defaults in `packages/core/src/worker`):
deck lookups every pass, the daily crawl trigger, `collate` and the per-commander precompute every
`collateEveryMinutes`, the nightly baseline, substitute rebuilds in slices, and in the background the EDHREC, TopDeck,
global card-pair and EASE passes. Each job also runs alone as `yarn workspace @mtg/worker cli <job>`. The `eval:*` jobs
are offline harnesses that gate scoring changes; they write reports (and `eval:ranker` the fitted row as SQL), never
serving rows.

## A recommendation request

The browser calls `getApis()` (`apps/web/src/lib/api/client.ts`), which posts to a route handler. Every recs route but
`discover` (below) goes through `handleRecsRequest` (`lib/server/recs-route.ts`): zod validation (`@mtg/core/schemas`), the rate limit, the
visitor's collection, then the step's function in `lib/server/recs.ts` (swap through `recs-cache.ts`, upgrades in
`upgrades.ts`, swaps in `swap-pairs.ts`). That function sends every read at once (`lib/server/serving.ts`, one round of `serving_*` calls; a
second only for what the first names), then ranks in TypeScript with `@mtg/core/scoring`.

| Step (`POST /api/recs/…`) | Reads | Ranks with | Scoring rows |
| --- | --- | --- | --- |
| `add` | `serving_add_pool`, `serving_deck_affinity` (pairs and the deck's EASE rows), `serving_deck_combos`, `serving_cards` | `rankAdds` | `scoring` + `learned_ranker`; with `ease.enabled`, `learned_ranker_deck` + EASE |
| `cut` | `serving_cards`, `serving_deck_combos`, and `serving_deck_affinity` while `scoring.affinity.lowAffinityCuts` is on | `rankCuts` | `scoring` |
| `swap` | `serving_swap_candidates`, `serving_deck_affinity`, `serving_cards` | `rankSwaps`, with `swapGuard` (which reads `serving_deck_combos`) as its bracket check | `scoring` alone; with `ease.enabled`, `learned_ranker_deck` + EASE, scored without the outgoing card |
| `swaps` | the `cut` step and what every `swap` shares (affinity, settings, stand-ins, the deck's combos) once, then every weak card's pool as ranking reads it, `serving_swap_ranks` (the cached shared pools, with the collection's beside them in 'only' mode), then `serving_cards` and `serving_swap_matches` for the replacements that won: three rounds. On a database without them, `serving_swap_pools` reads it all in the second | `pairTargets` and `pairUp` (`@mtg/core/journey`) over `rankCuts` and `rankSwapPool` (what `rankSwaps` ranks with); `swapDeal` leads for `purpose: swap`, `couldUpgrade` keeps for `upgrades` | as `cut` and `swap` |
| `fix` | as `add` | `rankCuts`, `rankAdds`, `fixPool` | `scoring` alone; with `ease.enabled`, `learned_ranker_deck` + EASE |
| `build` | the pools (`serving_build_part` `pool`, the collection's and everyone's side by side) and `serving_cards`, then at the same moment the parts about the pools' cards (`pairs`, `combos`, `cards`) and `serving_grade_inputs`, with the combos' missing pieces graded once the combos name them. On a database without `serving_build_part`, `serving_build_pool` reads it all in one | `buildDeck` (`scoring/build.ts`), and `reachBracket` (`scoring/reach.ts`) when the spells land under the bracket asked | per mode (collection, all cards), `buildScorerOf`: `learned_ranker_build` (the card grade) while `scoring.build.grade` is on and its inputs came; else `scoring.build.scorer`, `learned_ranker` or the blend in `scoring` |
| `discover` | `serving_collection_commanders` (in parts at once), `serving_commander_matches`, the cards' rows | `rankCommanderFits` (`scoring/discover.ts`) | `scoring.discover` |
| `upgrades` | the `cut` step, then each weak card's cached `swap` (two rounds) | `pickUpgrades` (`@mtg/core/shop`) | as `cut` and `swap` |

A build with money to spend is for a whole deck: no card may take the money the open slots need, and when it runs short the deck is
built once per limit on a card's price (`FAIR_SHARE_TRIES`, fair shares of the money left) and the best whole deck is kept. A budget too small for a deck leaves slots open, and the page says so.

The cards every deck runs (`app_config.brackets.everyDeck`: Sol Ring, Command Tower, Arcane Signet) are never offered to come out:
Build takes them first when it may, Add, Swap and Fix offer a missing one like any other card, and the power score counts them as 0.

The Swap step and both Upgrades ask `swaps` once for every weak card's replacements. Swap's answer (`purpose: swap`) holds only cards with a replacement the commander's decks don't play clearly less (`swapDeal`); Review asks for it on arriving, so "Explore swaps" knows whether there is anything to explore, and a swap or a changed budget asks again (`use-deck-journey.ts`).

Finish's Upgrades and the built page's (`components/deck/journey/upgrades.tsx`, one component) don't use `upgrades`: once open (on the built page, ahead of opening), for a deck of 100 with a collection, they ask `swaps` (`purpose: upgrades`) about its 20 weakest nonland cards, and pair them in the browser (`straightUpgrades`, `@mtg/core/shop`): an unowned card comes in only for a card whose job it does (two specific tags in common, a mana value within 1, mass removal for mass removal), when the commander's decks play it at least `PLAY_MARK_MIN_SHARE` more often and it fills every role the outgoing card filled (unless the deck has that role to spare). Combo pieces are never taken out. The set is then analyzed with all its swaps made (`analyzeDeck`, one request a check) and pairs are dropped, lowest score first, until it stays in the bracket and leaves no role newly short (`upgradesThatHold`). On Finish no pair or mix of them may lower the score shown there either (`everyPickHolds` over `finishedReport`, graded in the browser). A pick is a swap of the round marked `upgrade`, and the offer is found for the deck without those (`deckBeforeUpgrades`), so picking one changes nothing else on offer; the cart counts it at once (`expectedMissing`), before deck coverage confirms it.

The collection import's check of a saved deck (`components/collection/new-card-decks.tsx`, `lib/new-card-check.ts`,
after cards are added to an account collection) pairs by play rate and roles alone (`playedUpgrades`: combo pieces and any removal stay, `keptCards`), one deck at a time when asked: `add` over a session
collection holding only the added cards and `cut` without a collection, sent together, then deck coverage with the
account's collection, which drops a card whose copies other built decks hold. No total is set, and one Game Changer may
come in where the bracket has room.

`discover` takes a collection and no deck, so it runs under `handleOwnedRequest`, the flow `handleRecsRequest` is built on,
and it reads in three rounds, not one: which commanders to show is known only once every owned one is ranked. Its page
(`components/discover/`, "Discover Decks" on screen) links each match to Build with `collection=on&start=build`, which
builds that commander at once, and shows a visitor with no collection a preview of the example under it. `cli
eval:discover` measures the ranking and derives `scoring.discover`'s numbers.

`/discover/example` shows the same ranking, and a `build` for its best match, over a fixed collection
(`lib/discover-example.ts` names the set). It reads a file in the repo (`lib/server/discover-example.json`), no database and
nothing of the visitor's, so it can't be slow or fail. `scripts/build-discover-example.ts` writes the file from the real
ranking and build; run it by hand when either changes what the page should say.

**Prices** (v64). A request names the player's store when it isn't TCGplayer (`RecContext.store`). `loadPricing`
(`lib/server/pricing.ts`) reads that store's whole list in one row (`serving_store_price_map`), kept per instance for
10 minutes, beside the step's other reads, and `recs.ts` prices the rows with it on their way to the rankers: a cached
swap pool after the cache, so it stays the same for every store. Ranking never reads `card.price` as a sign of
strength (the card grade and the learned rows read `card_stats`), so scores are the same at any store and only what a
budget lets in, and what things cost, moves. The browser applies the same rule (`priceAt`, `@mtg/core/shop`) to the
cards it already holds, through `usePricedCards`. A store picked while suggestions are on screen asks for them again
only under a budget. A list that can't be read prices the request at TCGplayer, with a warning ticket.

`selectDeckScoring` (`lib/server/scoring-config.ts`) picks the row for Add, Swap and Fix and falls back to the base
learned row, with an error ticket, when the EASE settings don't match. The settings are cached per server instance for
a minute (`config-cache.ts`).

Swipe votes, rec events, step counts, buy presses and deck coverage post to `/api/votes`, `/api/rec-events`, `/api/steps`,
`/api/buy-presses` and `/api/deck-coverage`, so that a Save never waits behind them (Server Actions run one at a time). These routes refuse a body not sent as JSON. Everything
else the app does (saving decks, collections, feedback) is a Server Action under `app/`, calling `lib/server/*`; the admin console has its
own routes (below).

## What the browser remembers about a deck

The deck in progress is up to two drafts (`DeckDraft`, `packages/core/src/journey/draft.ts`): the last deck built and the last one
pasted, each with an id from its start, its settings, name and visibility, and its round. `lib/draft-store.ts` keeps them in
memory and under one `localStorage` key, `spellchasm:drafts`; a page writes through its `DraftPage`, and news from
the account (a deck saved or kept) comes in by `changeDrafts`.

- **Reading:** `currentDrafts` for a handler, with the change made a line before in it. With storage blocked
  or full the page goes on in memory; short of room, the round is left out of storage first, then the build, never the list.
- **Two tabs:** a tab takes up what another wrote, except into a slot it is working on: of its own deck it takes only the name,
  Private and the account's part. Changed last is what a reload finds.
- **Two sessions of one tab** (Next keeps a left page for Back): each has its own drafts (`openDraftPage`), and the browser has in each
  slot the one changed last.
- **Late answers:** a request says which list, deck or settings it is for (`Asked`), and `stillFor` alone decides whether its answer lands.
- **Before drafts:** the keys `last-deck`, `last-build` and `last-journey` are taken over at the first read and then removed (`readOldDrafts`); a round that a tab on
  the older code wrote after that joins its deck at the next load (`withOldRound`).
- **The deck tool** (`components/deck/use-deck-tool.ts`) works on the draft its box was read as (`DeckReading.slot`): its settings, name,
  visibility, marks, round and open account deck are read from there. Before there is a deck, the start forms keep their own settings.
  My decks' import reads lists the same way with drafts of its own, which nothing keeps.
- **The built draft** is what Build makes (`useDeckBuild`), and its round is its own: Tune deck goes over to it (`takeBuild`) and copies
  nothing, so a pasted deck stays as it was. A build's list the player edits becomes the pasted draft, under the same id while its
  commanders are the same. A reload on the round's page goes on with the draft changed last (`lastInRound`).
- **Home** offers the newer unsaved draft (`newestUnsaved`): a build on its own page until it has a round (`playsRound`).

A new deck is saved under its draft's id (`draftIdFor`), and `saveDeck` in `lib/api/real.ts` marks the draft with that id as the
account's (`savingDraft`): neither Home nor the built page's address offers it again. Clear drops both drafts. A player sent from the Save sheet to
sign in keeps the name they typed and their choice of Private with the draft: the sheet opens on them again, and Buy's save
honours Private.

The deck tool's pages are under one layout (`app/(deck-tool)/layout.tsx`), which holds what they share: the deck as it was read,
its round, the build, the collection and the saves (`components/deck/deck-session.tsx`). Going between the pages keeps it, so
nothing is read again; a link from anywhere else starts a new session.

| Page | Address | Component |
| --- | --- | --- |
| The build form | `/build` | `build/build-form.tsx`, with its own settings; it leaves them in its address as it builds, for Back after a reload |
| The deck being built, or built | `/build/deck` (`noindex`) | `build/built-deck-page.tsx`; a reload brings back the build the browser kept, and without one it goes to `/build` |
| The paste form, with the lines that matched no card and the two warnings | `/upgrade` | `paste-form.tsx` (`round-warnings.tsx`); `use-round-start.ts` is the way from a list that was read to its round |
| The round's steps, or first the commander pick | `/upgrade/deck?step=<name>` (`noindex`) | `round-page.tsx`, `round-screen.tsx`; a reload goes on with the round the browser kept last (`resumeRound`), `?deck=<code>` opens a saved deck, and without a deck it goes to `/upgrade` |

Next keeps a left page mounted but hidden, so a handler that waited asks `useOnScreen` before it takes the player anywhere, and
the form lets go of what it waited for as it is left (`useRoundStart`). Edit decklist opens the form over the round, and Cancel
and Back return to it; a link to the form puts the round's deck down and offers it back (`use-form-visits.ts`, `putDown`).

The step is in the round's address by its name on screen (`stepName`, `journey/step-address.ts`), and `journey/use-step-address.ts`
keeps the two together. A step the player opens is a history entry, so Back goes to the step before. A step the round goes to by
itself (Undo, Start over, a bracket the deck no longer fits, a Swap with nothing on it) takes the place of the entry there. An address
that names a step the round may not open shows the round's own (`addressedPhase`). While an enlarged card or a sheet is open its
entry lies over the step's (`lib/close-on-back.ts`), and the address waits until it closes. All the steps are one page to Next:
`proxy.ts` drops the query before the page is rendered, or Back after a reload would wait for good on data Next takes for another page's.

The deck tool's old addresses, in bookmarks, search results and sent emails, are one table (`lib/old-addresses.ts`), which `proxy.ts`
redirects by. A signed-out player's save comes back to the page it was asked on (`?resume=save`), and the session finishes it there;
one that fails is said over the deck, to save again.

The built page's Upgrades are picks in that same round. They start closed, and are read at once from the build alone (`useUpgradeRound`); the first pick opens the
deck's round behind the page, and the page reads the picks back (`use-built-upgrades.ts`, `withUpgrades`), so
Review, Swap, Finish, Save and Buy share one list. Links may ask the tool for more on arrival:
`resume=deck` on `/upgrade/deck` (open the unsaved deck Home shows; the form takes its place if there is a warning or an unmatched
line to ask about first), `start=build` (build the linked commander at once) and `start=save` (open saving).

The build start sends the `build` request ahead of the press too, when a commander to be bought may not leave enough of
Max to spend (`use-commander-cost.ts`): a result with open slots, filled once the commander's price is added to the
limit, is what the warning under the amounts says, and the sum it offers is one a build has filled. Nothing is recorded
from these.

Home is prerendered and the same for everyone. For a signed-in player with a deck (a session cookie, and saved decks or
an unsaved one in this browser) its second sheet, How it works, is replaced by "Pick up where you left off". An inline
script decides that before the first paint (`lib/home-returning.ts`) and shows places in that sheet's stead;
`components/home/pick-up-view.tsx`, loaded only then, reads the recent decks (`getHomeDecksAction`) and states each as
its deck page would (`SavedDeckOwnershipProvider`, `useShoppingCart`). No part of the page is rendered per request. It
never waits for good (`HOME_GIVE_UP_MS`): scripts that don't arrive leave How it works, and reads that don't answer give
way to a line and a link to My decks.

Self-hosted `next start` (local and CI, not Vercel) has a Next 16.3 fault on `/`: a Server Action posted while the
prerendered page is stale also starts its background revalidation with the same request, the two read one body, and the
action can answer 500 ("Unexpected end of JSON input").

## Search

`fromIndex` (`lib/server/search-index.ts`) asks the search API and returns null when the index is unset, slow or
broken; every caller then reads Postgres instead. Card search, card and commander pages, tag lookups and
`proxy.ts`'s 404 check use it; ranking and what a player owns never do, though a
card already chosen may be read by id through it (`fetchCardsById`).

A search holding a code (`t:dragon id:gruul`) is answered by Postgres alone: the index matches whole words and can't
read codes the same way. `parseSearch` (`@mtg/core/search`) turns the text into a tree, or says it is a name, and
`lib/server/card-query.ts` sends a tree to `search_cards_query` (a page with its total) or `search_card_ids` (every
match, which My Collection intersects in the browser). Both take the player's store for `usd:` and the price sorts (`p_store`), joining its list from
`serving_store_price_map`; the index reads no prices. Both functions run as the caller and are stable, and the SQL
they build never holds a byte of input (`search_filter_sql`). `printings.rarity` and a double-faced card's
`cards.colors` are filled by the syncs for it. Routes: `/api/cards/search/page` and `/api/cards/search/ids`.
`apps/worker/src/checks/search-query-check.ts` runs the searches in `@mtg/core/search-cases` against a real catalog.

On screen: the header's suggestions (`components/search/site-search.tsx`) take names from `searchCards` and codes from
`searchPage`, `enterTarget` (`@mtg/core/search`) says where Enter goes, and `/search` (`components/search/search-results.tsx`)
lists the results. It is not indexed, and the page-view counts drop `q` from addresses (`page-view-counts.tsx`).
The Deckbuilder's add box and the commander picker send codes to `searchPage` and names to `searchCards`; My Collection
asks `searchCardIds` and narrows the cards it already holds (`use-code-search.ts`).

## `packages/core`

| Folder | Holds |
| --- | --- |
| `contract/` | The API types between the web app and its server, `CONTRACT_VERSION`, the mocks |
| `schemas` (`contract/schemas.ts`) | The zod schemas for every network input |
| `formats/commander/` | Commander rules: colour identity, eligibility, partners and companions, brackets, deck validation |
| `parse/` | Decklist and collection parsers and exporters for each site and file format. `deck-links.ts` says what a pasted link is (`shareLink`) and holds the sites decks are fetched from (`DECK_SITES`), each with its reader; the web app's `lib/server/share-import.ts` makes the request. `pending-save.ts` is a new deck's save, sent at once or kept in the browser through sign-in, with the deck's id |
| `scoring/` | Ranking for every step (`rank.ts`), Build (`build.ts`), the commanders a collection suits (`discover.ts`), learned and EASE scores, budgets, stat targets, the evaluation metrics |
| `journey/` | The deck journey's state (Fix, room, mana base, deck stats, Assemble, the builder), the states of reading a decklist (`reading.ts`; the draft says which reads still land) and of saving from the deck tool (`saves.ts`: the writes to the open deck and its Save menu; `new-deck.ts`: a new deck's id, made before its first save, which deck a later save goes into, and saves taking turns), of the built deck's page (`built-deck.ts`; its request, cards and decklist, `ready-build.ts`), of the deck in progress as one draft (`draft.ts`: the built slot and the pasted one, their ids and versions, and `stillFor`, which says whether an answer may still land; `draft-stored.ts`, imported as `@mtg/core/stored-drafts`: how a browser keeps them, and reading the three older keys), of what comes between a read and its round (`round-gate.ts`: the warnings and the waits) and of a save or copy finished after sign-in (`sign-in-return.ts`), and the words for a change: what it means, Review's verdict and issues, removal coverage (mass removal told apart by kind from rules text, `sweepers.ts`), Deck impact, comparison sentences, why a correction's card is part of its problem (`correction-reason.ts`). Phase `fix` is Review on screen, phase `review` is Finish |
| `account/` | Where a page stands with the account behind a preference the browser also keeps (`handshake.ts`), shared by the store and the tours |
| `collection/` | Ownership, availability, coverage and shortfall against a collection; where each card being edited stands (`card-edits.ts`) |
| `search/` | The search API client, documents and aliases, and the code-search parser (`query.ts`) |
| `shop/` | Shopping lists, TCGplayer links, upgrade picks |
| `crawl/`, `worker/` | The crawl and worker schedules; what a crawl run's row says, as one state (`crawl/run-state.ts`) |
| `errors/`, `tickets/` | Error codes; the parser behind `/admin/tickets` for the two task files |

## The admin console

`/admin` is a client-side app of its own (`components/admin/admin-app.tsx`: react-router under `/admin`, TanStack Query),
held by the area's layout (so a refresh keeps its state) over one catch-all route, and drawn with the site's primitives plus the console's (`components/admin/console/`). It
talks only to `/api/admin/*` (`components/admin/api.ts`), whose handlers call `lib/server/admin.ts` and through it the
`admin_*` security-definer functions, each of which refuses anybody but a platform admin. A read of a player's private
decks or collection writes an audit row in the same function, so the console reads it once per look (`one-look.ts`).
`pipeline.ts` holds the worker's and the crawls' queries, shared by the Overview, Jobs and Deck sources.

**Our own traffic** is labelled, so it can't pass for an outage. `isOwnTraffic` (`@mtg/core/errors`) decides, and the app
asks it through `isOwnRequest` (`lib/server/own-traffic.ts`): any request on a preview deployment, or one whose user
agent starts with `SpellChasm/` and that has no `Authorization` header (the worker and the crawl always send one, so their
failures stay real). `yarn smoke` puts that name ahead of its browser's. Whatever can't be read is a visitor's. An own
failure has its own fingerprint and opens a ticket with `error_tickets.origin` `own`, marked Ours: it never alerts and is
left out of the badge and the digest. Own requests are answered as usual and not written to `rec_latency_hourly`,
`step_counts`, `buy_counts`, `rec_events` or the journey counts; a new count of what players do skips them the same way, at its route.

**What alerts.** `admin_alerts_collect` decides, from `app_config.admin_alerts`, and `lib/server/admin-alerts.ts` emails.
A player's error alerts when its ticket opens, and again as `error_surge` (at most once in 24 hours) when an open, unmuted
ticket past its first hour has `surgePerHour` events in the last one. `error_tickets` keeps 25 events each, so no count goes
higher.
Every try of a recommendation request is timed into `rec_latency_hourly`: `failures` counts each that failed and `gave_up`
only last tries (`x-recs-attempt`), where the player got an error. The panel shows the rest as Retried.

**What stopped.** Three rules in `@mtg/core/worker` judge what `admin_worker_schedule` returns, and the Overview and Jobs
show it. `admin_alerts_collect` decides the emails by the same rules in SQL; `check-rules.mjs` holds their numbers equal.

| What | Late when | Email |
| --- | --- | --- |
| The worker | No check-in (`worker_status`) for `admin_alerts.workerSilentMinutes`. The duties it holds up are named in its row | `worker_silent`, once per silence |
| A daily crawl | An hour past `worker.crawlHourUtc` with no run that UTC day. A missed day stays late until a run starts. Off, unscheduled, never run or crawling now: never late, and a slot from before a switch-on wasn't missed | `crawl_late`, once per missed day |
| The daily card sync (GitHub Actions) | None of its jobs started for 42 hours, or its last run left out a job that hasn't. A job that never ran is ignored | `sync_late`, once per missed day, for the whole sync and for a part of it apart |

The worker's own passes send these emails, so a dead worker, and what goes late with it, is emailed by the daily check
(`/api/cron/admin-alerts`); the Overview shows it at once.

**A source that refused us** is switched off by its own job and only a person switches it back on: Switch on, on the
Overview and Deck sources, over the reason and when it stopped (`admin_enable_source`; `SWITCHABLE_SOURCES` in
`@mtg/core/worker` is the list, and Moxfield isn't on it). It clears that source's reason (`crawl.state` for the crawl,
`app_config.<source>.disabledReason`, or a store's inside `store_prices`) and starts nothing: the worker's schedule does.
Its `admin.source_enable` audit row is also when the source came back: what fell due before it is due since then, not late.

**Since when.** A figure whose recording began inside its window says so ("since Dec 21"): `recsSince` from
`admin_daily_trends` and `since` from `admin_step_counts`, the first day either holds.

## `apps/web`

| Folder | Holds |
| --- | --- |
| `app/` | Routes: pages, Server Actions (`actions.ts`), route handlers (`api/`), the admin area |
| `components/ui/` | Primitives (`docs/styleguide.md`) |
| `components/<feature>/` | Feature components: `cards`, `deck` (the journey: `journey/`, Review's overview `review/`, the compared pair and Deck impact of Swap and corrections `swap/`), `deckbuilder`, `decks`, `collection`, `search`, `tour`, `admin` … |
| `lib/server/` | Everything that touches the database; server only |
| `lib/api/` | `getApis()`: real actions and routes, or mocks with `NEXT_PUBLIC_USE_MOCKS=1` |
| `lib/read-decklist.ts`, `components/deck/decklist-input.tsx` | The one way a decklist comes in, shared by Upgrade (`/upgrade`) and My decks' import (`/decks/import`), which saves without the journey. Both read it through `components/deck/use-deck-reading.ts` |
| `lib/card-rules.ts`, `lib/card-tags.ts` | Cards' rules text and Tagger tags, read once per card and shared by what asks |
| `lib/constants.ts` | Shared constants and class recipes |
| `proxy.ts` | Real 404s and redirects, ahead of rendering |
