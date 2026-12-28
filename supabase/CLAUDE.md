# supabase

- **Every migration grants explicitly** (lint). User writes go through security-definer functions keyed on `auth.uid()`; deleting a player's own deck or token goes through row-level security.
- **One source, one name**: a table holding one source's data names it in its schema or its own name, and has no `source` column. Mixed sources get a generic name and a `source` column. The Scryfall-built catalog is exempt.
- **A serving row stores only what its own source changes.** A value that moves on every row of a commander when one deck arrives (a rate, the decks a card could have been in) is worked out on read or kept once a commander: repeated, one deck rewrites thousands of rows.
- A function that returns a player's rows returns one jsonb or array, so PostgREST's row cap can't cut it. Clamp what anonymous callers may ask for.
- **Hosted's `app_config` row is the live value**; a migration only seeds it. Compare with `apps/web/scripts/config-parity-check.ts`. Correct a stale seed with an update of the changed rows only (`is distinct from`).
- A preview deployment of `develop` still runs against `main`'s schema. After a release, check that hosted reached the newest migration; `db-push.yml` is the fallback.
- **A check** in `supabase/tests` records its results in the temp table `t` and ends in `rollback;`: the runner reads that table. It finds its cards in `fixtures/catalog.sql`. A new table with a player's rows gets a case in `player-isolation.sql`.
