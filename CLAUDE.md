# CLAUDE.md

SpellChasm (repo `mtg-deck-rec`): a public, Commander-only web app. Paste or import a decklist and get cards to add, cards to cut and functional substitutes, with estimated prices. It works without a collection (ranked by corpus play rate and Scryfall Tagger tags) and with one (the player's collection filters or reorders the candidates).

Live at https://www.spellchasm.com (the apex redirects to it; the Vercel project is still `mtg-app`). Open work: [`docs/tasks_open.md`](docs/tasks_open.md). Architecture map: [`docs/architecture.md`](docs/architecture.md). UI style guide: [`docs/styleguide.md`](docs/styleguide.md). When code and this file disagree, the code wins and this file is fixed.

- **Repo:** `Planeswalker-Industries/mtg-deck-rec`, public. In-app links and the search API's Go module path use that address; User-Agent strings are `SpellChasm/0.1` with the domain, that address and `contact@spellchasm.com`, so a site's maintainers can reach the owner.
- **Branches:** start every branch from `develop` and open PRs with `--base develop`. `main` is merged from `develop` by the owner; it is what Vercel production, the Supabase GitHub integration and `worker-deploy.yml` (the VPS worker, once hosted has its migrations) deploy.
- **Code that writes to hosted:** `main`'s. The daily and dispatched workflows (`sync.yml`, `search-index.yml`, `db-push.yml`) check out `main` whatever branch starts them, and the VPS worker deploys from it; `cli:hosted` runs the checkout it is started from, which must hold the released commit.

## Commands

Yarn 4 workspaces (`nodeLinker: node-modules`), Node ≥ 24. TypeScript is pinned to 6.0.x: TS 7 doesn't ship the JS compiler API that typescript-eslint needs.

```sh
yarn install
yarn dev                                         # apps/web on :3000 against local Supabase (NEXT_PUBLIC_USE_MOCKS=1 for mocks)
yarn typecheck | yarn lint | yarn test | yarn build   # all workspaces
yarn format <files>                              # Prettier (.prettierrc.json): format the files you add or rewrite; the repo is not formatted wholesale yet
yarn workspace @mtg/web typecheck                # next typegen + tsc
yarn workspace @mtg/core vitest run <file> | -t "<name>"

supabase start                                   # API 56321, Postgres 56322, Studio 56323, Mailpit 56324
supabase db reset                                # re-apply migrations from scratch (seeds anon@test.local and admin@test.local)
supabase migration up                            # apply new migrations locally
supabase gen types typescript --local            # → apps/web/src/lib/server/database.types.ts (UTF-8 without BOM, LF)
docker exec -i supabase_db_mtg_deck_rec psql -X -U postgres -d postgres -v ON_ERROR_STOP=1 -q < supabase/tests/<file>.sql   # SQL checks; each rolls back

yarn workspace @mtg/web e2e [spec]               # Playwright on a production build at :3300: build first. E2E_LOCAL_DATA=1 with the real catalog, E2E_MAILPIT_URL=http://127.0.0.1:56324 for sign-in tests
yarn workspace @mtg/web smoke                    # read-only Playwright check of production (E2E_BASE_URL for another deploy); no sign-in, fails on writes
yarn workspace @mtg/web regress [dir]            # recommendation fixtures (default $MTG_DATA_DIR/regression; never in the repo)
yarn workspace @mtg/web tsx --env-file=.env.local scripts/dev-sign-in.ts anon   # from apps/web: sign-in link for a local account
yarn workspace @mtg/web tsx --env-file=../worker/.env.hosted.readonly scripts/config-parity-check.ts   # from apps/web: app_config keys, local against hosted (read-only role): same, differs or missing; private rows show no values

yarn workspace @mtg/worker cli <job>             # no job: prints every command (the list in apps/worker/src/cli.ts decides). Most used: bulk:download, sync:catalog, sync:printings, sync:tags, sync:spellbook, sync:edhrec, sync:topdeck, sync:typesense [--rebuild], collate, aggregate:corpus, precompute, eval:holdout, eval:ranker [--rebuild --live --health <row>], eval:precons, eval:health, serve
yarn workspace @mtg/worker cli:hosted <job>      # the same against hosted (apps/worker/.env.hosted); plain `cli` is always local
update public.substitute_targets set tags_hash = '';   # SQL, after a set release: the worker rebuilds every substitute list (otherwise every 60 days)

docker compose -f docker-compose.search.yml up -d --build   # local Typesense (56325) and search API (56326)
cd services/search-api && go test ./...
```

psql isn't installed locally; use the `docker exec` form above. CI (`.github/workflows/ci.yml`) runs typecheck, lint, unit tests, migrations on an empty database, a mock build and e2e. Anything needing the real catalog, corpus or third-party decklists stays local.

## Architecture

[`docs/architecture.md`](docs/architecture.md) maps the system: what runs where, the data layers and the jobs that write them, the path of each recommendation request, and the module map. Read it before work that crosses packages; update it in the same change as anything it names. The rules it rests on:

- `packages/core/src/contract/` is the frontend/backend contract and the source of truth for API shapes. The web app reaches it only through `getApis()` (`apps/web/src/lib/api/client.ts`). A contract change bumps `CONTRACT_VERSION` (`contract/version.ts`, changelog comment per version) and needs frontend and backend approval.
- `packages/core` holds the pure, tested logic shared by the app, the worker and the evaluation: no database access, and one network client (`search/client.ts`).
- **Data layers:** raw private schema per source → `corpus` (written only by `cli collate`) → `public` serving tables (written only by the precompute worker or `aggregate:corpus`). Each layer reads only the one before it; none of the private schemas is exposed to PostgREST.
- **Requests score nothing in SQL.** Recommendations read the serving tables through the `serving_*` functions in one round, then rank in TypeScript (`@mtg/core/scoring`). A later round is only for reads whose input comes from an earlier one (Build's parts need its pool, Swap's details its winners). A new input goes into those functions or the cached settings, never into a read ahead of them.
- **The search index is an optimisation, never a dependency.** `fromIndex` falls back to Postgres when the index is unset, slow or broken. A new index field needs `sync:typesense --rebuild`. Recommendations, collection matching and anything a user owns stay in Postgres.

## Rules

Web rules are in [`apps/web/CLAUDE.md`](apps/web/CLAUDE.md), UI rules in [`docs/styleguide.md`](docs/styleguide.md), SQL and migration rules in [`supabase/CLAUDE.md`](supabase/CLAUDE.md). Mechanical bans are checks, not prose: `yarn lint` runs ESLint in `apps/web` and `scripts/check-rules.mjs` across the repo, and each message says what to do instead.

### Database

- **Writes touch only the rows that change.** Diff against the live rows (`is distinct from`, content hashes) and write only the differences; never delete-and-reinsert or rewrite a table for a small change. Merge with `update … from` the changed staged rows, then `insert` the new ones. No materialized views.
- A new catalog column the upsert fills goes into `content_hash`, or existing rows never get it.
- Jobs reserve their connection through `reserve` (`apps/worker/src/lib/db.ts`), which raises the statement timeout for that session; hosted stops statements after 2 minutes. Hosted jobs use the Supabase session pooler, never the transaction pooler (they need temp tables).

### Accounts and data

- **Never test account deletion**, locally or hosted: no script or test calls `delete_my_account`.
- New decks are public, so a deck is only created when the player explicitly saves. `listMyDecks` must filter by `user_id` explicitly (RLS alone would list every public deck). Saving a deck never changes the collection.
- Hiding a deck does not remove it from the aggregates; the visibility control and `/privacy` must say so.
- **Player input only.** `rec_events` log a player's own one-by-one card choices; automated picks (Build, Fix Now, Auto-Fix) log none, and a new event kind needs a stated gain for recommendations at small storage cost. A saved deck counts toward play rates only through the cards its owner chose: cards the app placed and the cards of copied and featured decks are `deck_cards.app_placed`, and every reader that counts cards from `corpus.decks` goes through `corpus.counted_card_ids` (`countedCardIds` in the worker).
- A reply to a feedback report is emailed by the server, which reads the sender's address with the service role (`feedback_report_recipient`); an admin never sees a player's email.
- Deck URLs carry `decks.code` (random), never anything derived from the name.
- Every network input is validated by the zod schemas in `@mtg/core/schemas`. Rate limits live in `app_config.rate_limits`; the visitor key is a salted hash of the first `x-forwarded-for` address.
- A planned scoring change goes through `cli eval:holdout` and its gate; a new score component ships at weight 0 until it passes. The admin Scoring weights editor is an audited lever for an urgent correction: a change made there skips the gate and is put through it afterwards.

## Domain conventions

- `CardId` is an int surrogate 1:1 with Scryfall `oracle_id`. Decks and recommendations are oracle-level; collections are printing-level (`PrintingId` = Scryfall card id). Printings are English only.
- Tokens and emblems are never `cards` or `printings` rows: they live in `token_printings` and `collection_tokens`, for the collection only, and match by id or set and number, never by name (`yarn lint` lists the files that may read the tables).
- Rules-identical cards with different names stay separate cards (singleton is by name), linked through `cards.equivalence_base_id`.
- Tagger tags are keyed by UUID, never slug or label. Bulk data holds only direct taggings; parents come through the hierarchy.
- A card's release month is its first printing's (`card_stats.first_printed_at`). `cards.released_at` dates a card by its representative printing, often the latest: read it only as the fallback for a card with no printing row yet (`coalesce(first_printed_at, released_at)`).

## Coding policy

**No magic numbers.** A value used in one file is a named const at the top of that file; a value shared across files goes in `apps/web/src/lib/constants.ts` (web) or `packages/core/src` (shared with the worker).

- Name the constant for what it means, unit in the name (`SWIPE_COOLDOWN_MS`), with a one-line comment on why it has that value.
- Not magic numbers: 0, 1 and -1 as identities or directions, array indices, Tailwind classes and design tokens.
- Scoring weights and anti-abuse thresholds belong in `app_config`, not in code: the repo is public.

## Hard constraints

- **No bot-detection circumvention:** no cloudscraper-class libraries, fingerprint spoofing, UA rotation, proxies or challenge solvers. Every outbound request sends an accurate, descriptive `User-Agent` (and `Accept` for Scryfall).
- **Fetching public data:** obey robots.txt, one limiter per host at about one request a second (slower if the host pushes back), an honest User-Agent. A 403 or bot challenge switches that source off and is reported to the owner, never worked around.
  - **Archidekt:** active, through the Go crawl's adapter only. Archidekt gave written permission by email (2026-11-14) for the crawl and for commercial use of its aggregates.
  - **EDHREC:** commander pages as JSON (`sync:edhrec`). Individual decklists (`/deckpreview/`) are never fetched.
  - **Commander Spellbook:** only the daily export on `json.commanderspellbook.com`. Never call `backend.commanderspellbook.com`.
  - **TopDeck.gg:** active, through its documented API only (`sync:topdeck`, tournament search, the owner's key in `TOPDECK_API_KEY`, never in a browser or the repo). The owner has TopDeck's written permission (confirmed 2026-12-02) for aggregate use in SpellChasm. Its Developer Terms still apply: a visible "TopDeck.gg" credit and link wherever its data shows, no player names or ids kept, entries TopDeck removes are removed here (`resyncDays`), and its data is never sold or handed on. TopDeck decks never affect recommendations unless `app_config.corpus.countTopdeckDecks` is on: every `corpus.decks` stats reader filters through `uncountedSources`.
  - **Moxfield:** never crawled (Cloudflare block; the crawler was removed 2026-12-25). **MTGGoldfish:** allowed, not started; its deck downloads are disallowed.
- **Share-link imports:** a deck or collection link a user pastes may be fetched, one request per user action (a large Archidekt collection's paged export excepted: up to 20 requests a second apart, four per server call), at an address built from the link's id. Decks: the sites in `DECK_SITES` (`packages/core/src/parse/deck-links.ts`: Archidekt, MTGTop8, Deckbox, EDHREC average decks, Scryfall). Never fetched: Moxfield, MTGGoldfish and TappedOut (they block apps), Deckstats and AetherHub (they block our servers), TCGplayer decks and EDHREC `/deckpreview/` (robots.txt), ManaBox (no known link format). On a block, show the paste-text fallback.
- **Third-party decklists are used for aggregates only and never shown to visitors.** The one exception is `/admin/crawls`, for platform admins, `noindex` and `no-store`, read through `admin_*` security-definer functions. EDHREC's numbers and Spellbook's popularity are never displayed. Credit Archidekt, TopDeck.gg and Commander Spellbook with a link wherever their data shows.
- **Affiliate links pay for the servers, nothing more.** TCGplayer approved the app for its affiliate program (through Impact) on 2026-11-14; Mana Pool (Tapfiliate `ref`) and Card Kingdom (`partner` plus its `utm_*` tags) are partners since 2026-12-20. Tracking links and referral codes come only from `NEXT_PUBLIC_*` env vars (`apps/web/src/lib/affiliate.ts`), never the repo; a store without its code shows no link. Store prices: `sync:store-prices` reads Card Kingdom's list (`api.cardkingdom.com/api/pricelist`, at most once an hour by their terms; `storePricesEveryMinutes` can't go lower) and Mana Pool's public export (`manapool.com/api/v1/prices/singles`, ETag) into `public.store_prices`; requests read only that table, never the stores. A 401 or 403 switches that store off (`app_config.store_prices.<store>.disabledReason`, cleared only by a person) and is reported, never worked around. Buy opens on the player's pick (`profiles.affiliate_preferred`, or the browser's when signed out), else TCGplayer. Every price the app shows, sums, sorts by, filters by or counts against a budget is the player's store's (owner, 2026-12-26): TCGplayer's until they pick one, and for a card their store doesn't list, TCGplayer's, then another store's. One rule prices a card (`priceAt`, `@mtg/core/shop`), on the server and in the browser. A collection's value alone stays TCGplayer's, per printing. How cards rank reads TCGplayer's numbers at any store, so a store changes only what a budget lets in. Affiliate links never influence which cards are suggested, how they rank or which show a price, and `/privacy` says so. No ads. A new affiliate partner or tracking script means an edit to `/privacy`.

## Local data

Large local data (Scryfall bulk files, regression fixtures, screenshots) goes under the folder `MTG_DATA_DIR` names; unset, the worker uses the system temp directory. Anything particular to one machine goes in `CLAUDE.local.md` (gitignored).

The repo holds production code. Experiment code that lost or isn't shipping (arms, flags, models) goes in the gitignored `experiments/<topic>/`: whole files at their repo paths and a README saying what was measured and why it stopped. Keep in the repo only what serves the app or gates a change (the eval harnesses a ticket requires).
