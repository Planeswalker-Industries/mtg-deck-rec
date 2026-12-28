# CLAUDE.md

SpellChasm (repo `mtg-deck-rec`): a public, Commander-only web app at https://www.spellchasm.com. Paste or import a decklist and get cards to add, cards to cut and substitutes, with estimated prices, with or without a collection.

This file holds only what the code can't tell you. The rest is where you will meet it: comments beside the code, and checks whose messages say what to do instead (`yarn lint`, types, tests). Read a file's comments before you change it. Put a new rule in a check or beside its code before you put it here: `scripts/check-docs.mjs` holds the `CLAUDE.md` files to a size.

- [`docs/architecture.md`](docs/architecture.md): what runs where and who writes what. Read it before work that crosses packages.
- [`docs/styleguide.md`](docs/styleguide.md): read it before a UI change.
- [`docs/tasks_open.md`](docs/tasks_open.md): open work.

## Branches and releases

- Start every branch from `develop`, and open pull requests with `--base develop`. The owner alone merges `develop` into `main`.
- `main` is what production runs: Vercel (the project is still named `mtg-app`), hosted's migrations and the VPS worker. `sync.yml`, `search-index.yml` and `db-push.yml` check out `main` whatever branch starts them.
- `cli:hosted` runs the checkout it is started from, so that must hold the released commit. A fix on `develop` changes nothing on hosted until it is released.

## Commands

```sh
yarn dev                                  # :3000 on local Supabase; NEXT_PUBLIC_USE_MOCKS=1 for mocks
yarn typecheck | yarn lint | yarn test    # all workspaces; CI runs these, the migrations, a mock build and e2e in three shards
yarn format <files>                       # only the files you add or rewrite
yarn workspace @mtg/core vitest run <file>
yarn workspace @mtg/web e2e [spec]        # build first; E2E_LOCAL_DATA=1 needs the real catalog
yarn test:audit [--write]                 # every test against testing/ledger: what is new, gone or unjudged
yarn workspace @mtg/worker cli            # lists every job; plain cli is always local, cli:hosted writes to hosted

supabase start | supabase migration up | supabase db reset
supabase gen types typescript --local     # → apps/web/src/lib/server/database.types.ts, UTF-8 without BOM, LF
yarn test:sql [name]                      # supabase/tests on the local database; each rolls back, and CI runs them on an empty one
```

- After a set release, `update public.substitute_targets set tags_hash = '';` makes the worker rebuild every substitute list.
- A new field in the search index needs `cli sync:typesense --rebuild`.
- TypeScript stays at 6.0.x: 7 doesn't ship the compiler API typescript-eslint needs.

## Rules

- **Contract** (`packages/core/src/contract/`): a change to an API shape bumps `CONTRACT_VERSION`, with a changelog comment in `contract/version.ts`, and needs frontend and backend approval.
- **Writes touch only the rows that change**: diff against the live rows (`is distinct from`, a content hash), never delete and reinsert. A catalog column the upsert fills goes into `content_hash`, or existing rows never get it.
- **Requests score nothing in SQL.** Recommendations read the serving tables through the `serving_*` functions in one round, then rank in TypeScript (`@mtg/core/scoring`). A later round is only for reads whose input comes from an earlier one (Build's parts need its pool, Swap's details its winners). A new input goes into those functions or the cached settings, never into a read ahead of them.
- **Scoring**: a new component ships at weight 0 until it passes `cli eval:holdout`. Weights and anti-abuse limits live in `app_config`, never in this public repo.
- **A deck is created only when the player presses Save**, because new decks are public.
- **A deck's address carries its random `decks.code` alone**, never anything from its name, not even beside the code.
- **Tokens and emblems are for the collection only**: decks, search and recommendations never show one.
- **`rec_events` log a player's own one-by-one choices**, never automated picks. A new kind needs a stated gain for recommendations at small storage cost.
- **Tests**: prove a rule at the lowest level that can hold it; the browser is for what only a browser shows. A test is removed only once a deliberate break shows another one catches it. A new e2e skip goes in `testing/authorized-skips.json` (a database check in `authorized-sql-skips.json`) with its reason and what unlocks it.
- **Named constants**, unit in the name (`SWIPE_COOLDOWN_MS`), one line on why that value. 0, 1, -1, indices and Tailwind classes need none.
- Code that lost or isn't shipping goes to the gitignored `experiments/<topic>/`, whole files at their repo paths, with a README of what was measured and why it stopped.

## Hard constraints

These are promises to other people. Breaking one isn't a bug we can fix afterwards.

- **Never get around a block.** Obey robots.txt, about one request a second for each host, an honest `User-Agent`. A 403 or a bot challenge switches the source off and is reported to the owner.
- **What we may read:**
  - **Archidekt**: the Go crawl only. Written permission (email, 2026-11-14) for the crawl and commercial use of its aggregates.
  - **TopDeck.gg**: its documented API only. Written permission (2026-12-02) for aggregates. Credit and link it wherever its data shows, keep no player names or ids, remove what it removes, never sell or hand on its data. Its decks never affect recommendations unless `app_config.corpus.countTopdeckDecks` is on (`uncountedSources`).
  - **EDHREC**: commander pages as JSON, never single decklists. **Commander Spellbook**: the daily export only.
  - **MTGGoldfish**: a crawl is allowed but not started; its deck downloads are not. **Moxfield**: never.
  - **A link a player pastes**: only the sites in `DECK_SITES` and an Archidekt collection, at an address built from the link's id, one request for each action (a large collection's paged export excepted).
  - **Store prices**: Card Kingdom's list at most once an hour (their terms), Mana Pool's public export. A visitor's request reads our table, never a store.
- **Third-party decklists are for aggregates and never shown to visitors**; `/admin/crawls` is the one exception. EDHREC's numbers and Spellbook's popularity are never displayed. Credit Archidekt, TopDeck.gg and Commander Spellbook with a link wherever their data shows.
- **Affiliate links never influence** which cards are suggested, how they rank or which show a price. How cards rank reads TCGplayer's numbers at any store, so a store changes only what a budget lets in. No ads. Codes come from `NEXT_PUBLIC_*`, never the repo. A new partner or tracking script means an edit to `/privacy`.
- An admin never sees a player's email. Hiding a deck doesn't take it out of the aggregates, and the control and `/privacy` say so.

## Local data

Large files (Scryfall bulk data, regression fixtures, screenshots) go under the folder `MTG_DATA_DIR` names, never in the repo. What is particular to one machine goes in the gitignored `CLAUDE.local.md`.

Rehearsal A. This paragraph only takes up room for the rehearsal of the merge queue and is never merged into the real branches. This paragraph only takes up room for the rehearsal of the merge queue and is never merged into the real branches. This paragraph only takes up room for the rehearsal of the merge queue and is never merged into the real branches. This paragraph only takes up room for the rehearsal of the merge queue and is never merged into the real branches. This paragraph only takes up room for the rehearsal of the merge queue and is never merged into the real branches. This paragraph only takes up room for the rehearsal of the merge queue and is never merged into the real branches. This paragraph only takes up room for the rehearsal of the merge queue and is never merged into the real branches. This paragraph only takes up room for the rehearsal of the merge queue and is never merged into the real branches. This paragraph only takes up room for the rehearsal of the merge queue and is never merged into the real branches. This paragraph only takes up room for the rehearsal of the merge queue and is never merged into the real branches. This paragraph only takes up room for the rehearsal of the merge queue and is never merged into the real branches. This paragraph only takes up room for the rehearsal of the merge queue and is never merged into the real branches. This paragraph only takes up room for the rehearsal of the merge queue and is never merged into the real branches.
