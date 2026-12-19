# supabase

SQL and migration rules, on top of the root `CLAUDE.md` (its Database rules bind the worker too). `yarn lint` checks new migrations for grants and `enable_nestloop` (`scripts/check-rules.mjs`).

- **Every migration grants explicitly** to the API roles (select for `anon`/`authenticated` on public data, execute only where needed), besides RLS. User writes go through security-definer functions keyed on `auth.uid()`.
- A table holding one source's data names that source, in its schema (`archidekt.decks`) or its name (`corpus.edhrec_commanders`), and has no `source` column; mixed sources get a generic name plus a `source` column (`corpus.decks`). Columns, functions, config keys and sync jobs follow suit. The Scryfall-built card catalog is exempt.
- Postgres functions take at most 100 arguments: build long lists with `ARRAY[...]`.
- Single-value jsonb or array returns (`my_collection_entries`, `my_owned_card_ids`, `serving_build_pool`) exist so PostgREST's row cap can't truncate them; clamp what anonymous callers may ask for (`app_config.serving_limits`).
- **A migration seeds an `app_config` key; hosted's row is the live value.** The owner changes live rows through the admin Settings screen and SQL files run on hosted, so a database built by the migrations can differ: `apps/web/scripts/config-parity-check.ts` lists the keys that do. A fitted row (`learned_ranker`, `learned_ranker_deck`, any other fitted weights) never goes in a migration. A stale seed is corrected by a migration that writes only the changed rows (`… where value -> 'key' is distinct from …`, as `20261119000100_substitutes_rebuild_days.sql` does).
- Release: merging a migration to `develop` publishes a Vercel preview that still runs against `main`'s schema. After a release to `main`, confirm hosted `supabase_migrations.schema_migrations` reached the newest version; `db-push.yml` is the fallback.
