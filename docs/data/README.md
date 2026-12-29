# Data standards

What the site stores, what it costs to keep true, and the rules that hold that cost down. Start with demand: a table exists because something reads it.

| File | Holds |
| --- | --- |
| [`inventory.json`](inventory.json) | Every table: who writes it, who reads it, how it is rebuilt, how long rows are kept |
| [`budgets.json`](budgets.json) | The limits hosted is held to |
| [`findings.json`](findings.json) | What the audit measured and proposed, each with its status and its rollback; ideas the measurements refuted stay too. Costs and traffic are kept out of this public repo |

## Standards

| # | Rule | Held by |
| --- | --- | --- |
| S1 | A table has a reader, a way to rebuild it and a retention line before it ships | `scripts/check-inventory.mjs`: the migrations' text in `yarn lint`, the migrated database in CI |
| S2 | Work follows the change: a pass over a few commanders never reads a table that grows with the corpus | Budgets `stats-batch-seconds`, `rows-per-deck` |
| S3 | A merge's scope is whole SQL, never a flag or an `exists` | The rule against it in `scripts/check-rules.mjs` |
| S4 | A value a commander's rows share is stored once a commander (`supabase/CLAUDE.md`) | Budget `rows-per-deck` |
| S5 | An answer that is the same for everyone and changes daily is stored, not worked out per request | Budget `power-ms` |
| S6 | A pass loads what it needs of a source, from one moment, and refuses a source that isn't whole | Budgets `edhrec-resend` and `edhrec-unverified`, the worker's tests |
| S7 | Work leaves a queue once its result is written, never before | Review |
| S8 | A source has a freshness limit that matches what the site says | Budgets ending in `-age-h`, the full rescore's and the queue's among them |

## Checking hosted

The daily admin email judges the limits one look can tell, by the same rules (`verdict.mjs`), and names the broken ones: ages, the queue's wait, the time a stats pass takes and the size (`admin_alerts_digest`, whose keys are the limits' ids). The rates need two snapshots, taken by hand:

Take a snapshot after a release has run for a day, and once a week. It only reads, and fails on any database without these tables.

```sh
docker exec -i supabase_db_mtg_deck_rec psql "$DATABASE_URL" -X -q -At -v ON_ERROR_STOP=1 \
  -c "begin transaction read only" -f - -c "rollback" < scripts/data/metrics.sql > later.json
node scripts/data/check-budgets.mjs later.json earlier.json
```

Rates, among them the rows one deck rewrites, are what two snapshots gained: at least 23 hours apart, so that each holds a crawl and a nightly rebuild. When a counter started over in between, the statistics dropped a statement a figure rests on, or there is no earlier snapshot, the limit reads `not judged` with the reason, never a number. Ages, among them the full rescore's and the longest wait in the queue, need one snapshot.

A breach reads `known` while the finding it names is open. Any other breach becomes a finding before it becomes a fix, and a finding is `done` only when its limit holds on hosted.
