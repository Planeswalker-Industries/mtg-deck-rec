# Open tasks

Open work, most important first: the order is the priority. Importance is what a ticket does for players' experience and for affiliate conversions. A ticket holds only what is left to do. No checked boxes, state snapshots or history: git has those. A closed ticket becomes one sentence in [`tasks_closed.md`](tasks_closed.md). Ids are never reused; the next new id is T154. The admin panel's Tickets screen (`/admin/tickets`) reads both files, so keep the shapes below.

- **Now**: in progress or next up.
- **Next**: ready, after Now.
- **Waiting**: blocked on someone outside the project, or shelved by the owner; each says what unblocks it.
- **Later**: one line each (`- **Tnnn** …`); write a full ticket when one starts.

A ticket is a `### Tnnn: Title` heading, one line `Area · note`, then what is left as `- [ ]` items or a short paragraph.

## Now

### T153: One source of truth

Codebase · Owner, 2026-12-18 · Each fact has one place that decides it; a copy that has to stay (Go, SQL, hex) is compared by `yarn lint`

- [ ] One deck cap: 250 in request validation as in the database, and a mirror check in `scripts/check-rules.mjs` for values written in two places
- [ ] A land is a land: `cardCategory`, Deck stats and the deck groups test Land first, in TypeScript and in `public.card_category`
- [ ] The deck ranker row is used only when every EASE setting it was fitted on matches `app_config.ease`
- [ ] Hosted's `app_config` is the live value: the rule in `supabase/CLAUDE.md` and a read-only script that lists the keys that differ
- [ ] The crawl hour's seed matches hosted (8 UTC)
- [ ] The scoring-gate rule in CLAUDE.md and the admin Scoring weights editor say the same thing
- [ ] The evaluations read the Tagger tag ids the site reads from `app_config`
- [ ] Typesense's memory default matches the runbook (4g)
- [ ] One `defaultIncludeGameChangers`, checked against the bracket rules row
- [ ] A card's release date: the unread `released` field goes if nothing reads it, and CLAUDE.md says what the code does
- [ ] Drop `decks.include_in_corpus` and its index, after a third check that nothing reads them
- [ ] Input limits: one TypeScript constant each, mirrored against the database's value
- [ ] One schema for `app_config.worker`, read by the worker, the admin screen and the substitutes job
- [ ] Pool sizes: one constant each, imported by the app and the evaluation
- [ ] Remove the unscheduled scrape cron routes and their check scripts; the worker starts every crawl
- [ ] The runbook says when the worker and the search API redeploy
- [ ] Drop the retired rec functions, `rec_timeouts` and the `app_config.recs` row, after a repeat check that nothing calls them
- [ ] Delete `apps/worker/src/lib/endpoints.env` and `formulas.env`
- [ ] One User-Agent constant in core, the Go copy mirrored
- [ ] Deck size, opening hand, basic land names and the default bracket: one constant each
- [ ] Search's shared facts (collection names, colour letters, the 7+ bar, the type list, the loose name key) are mirrored
- [ ] Colour tokens: mana fills become tokens, hex copies are mirrored against `globals.css`
- [ ] Delete the generic compose set; `deploy/dokploy/` and `docker-compose.search.yml` remain, and the runbook describes only those
- [ ] Derived copies (Game Changers, deck summary columns, the ticket list, retention periods in prose) each have a stated owner
- [ ] CLAUDE.md's worker job list can't fall behind the CLI
- [ ] The runbook's variable tables and opening line match the compose files

### T140: Buy the gap to the bracket

Build · Owner, 2026-12-12 (pinned) · Builds on T139's lift cards (`liftIds`) and the under-bracket alert, whose Fix Now shows the top lift cards today, which can still land under the bracket

- [ ] When a collection Build asked for a higher bracket can't reach it, offer the singles that would lift it (Game Changers, tutors, a combo's missing pieces the player lacks, e.g. Jeska's Will for Gwen Stacy) as a purchase list with prices
- [ ] The alert's Fix Now offers the lowest-cost verified set that reaches the asked bracket

### T130: Combos at 100 cards

Deck journey · Owner, 2026-12-09: Combos stays when the deck is full; adding a combo card then needs a card to come out

- [ ] **Add Combo at 100:** the buttons are disabled with "no room" (`combos-phase.tsx`). Owner picked an app suggestion: pressing it opens a pair like Fix's, the combo card in and the best card to take out (Fix's engine: the weakest card that keeps every Deck stats line in range, never a piece of a combo the deck holds), ‹ › to browse other cards to take out, ✕ to cancel. One Undo step, like a swap
- [ ] **Full decks never reach Combos:** a deck that starts at 100 has no Add step, so Combos (inside Add) is never shown. Give full decks a way in (e.g. from Fix or Swap)
- [ ] Add reaching 100 moves on to Combos by itself; check that hand-off once the above lands

### T128: "Why this card" on learned scores

Recommendations · Found 2026-12-07 reviewing zero-weight score inputs; display only, totals and ranking unchanged

`learnedAddBreakdown` (`learned-adds.ts`) shows a component when its features pushed the card above the fit's average candidate, and stores the card's total in that component rather than the component's own value.

- [ ] **Staple row reads backwards:** the fitted staple weight is negative on both live rows (v2 and v4), so "Widely printed: turns up in a lot of precons and reprints" shows on cards printed *less* than average (under the average staple score). Put the raw staple score in `components.staple` at weight 0 and give staple no row (`FEATURE_COMPONENT['staple score']` null)
- [ ] **Staple tie-break reversed:** `byStaple` (`rank.ts`) reads `components.staple`, which on learned scores is the total or null, so exact ties put the less-printed card first in adds, builds and the journey (`use-deck-journey.ts`); the fix above fixes it
- [ ] Unit tests on the breakdown with a negative-weight feature: no row for it, the raw staple score kept, `byStaple` puts the wider staple first

### T068: Recommendation latency

Backend / Performance · Absorbs T039

Card pairs cost most: `serving_deck_affinity` is the slowest and largest read of an add.

- [ ] Skip the card pairs for swaps while their `deck` weight is 0 (Swap still needs the EASE rows that read carries, so `serving_deck_affinity` needs a way to return them alone); the same argument lets Cuts skip `deck_ease_payload` if `affinity.lowAffinityCuts` is ever switched on
- [ ] Compare Fix's hosted p95 with Add's (locally Fix runs within about 10% of Add and sends about 30 KB gzipped)
- [ ] Skip `serving_commander_profile` while `skeleton.edhrecPrior` is off
- [ ] The swap ladder's slot rung reads every legal card when there is no collection: about 300 ms locally for a card with no tags (Doc Ock, Sinister Scientist), cached for hours; an index or a stored card category would bring it down
- [ ] Send an add only the pairs that point at its pool and neighbours, each card's row once; or cache each card's corpus pairs for days
- [ ] Votes off the Server Action queue: every swipe's `castVote` and the 2 s `getCommanderRequest` poll delay Finish's Save. `POST /api/votes` with the `vote` rate-limit bucket and `castVoteInputSchema`, after `recs-route.ts` (the contract doesn't change); decide whether the poll moves too; measure Finish's Save after a fast Swap sitting, before and after

### T028: Index public deck pages

Product / SEO · Decided (owner, 2026-10-20): public decks are indexed, behind a name filter

Deck pages are `noindex` today (`robots` in `apps/web/src/app/decks/[commander]/[code]/page.tsx`) because deck names are user-written. Only public decks can be indexed: `loadDeckPage` returns null for missing and not-permitted decks alike, and `proxy.ts` 404s both.

- [ ] A name filter: a deck whose name fails it stays `noindex` and out of the sitemap
- [ ] Other public decks drop `noindex` and join `apps/web/src/app/sitemap.ts`, at today's `/decks/[commander]/[code]` URLs
- [ ] The sitemap's deck list stays off build-time queries that grow with the catalog

### T152: Re-export the How it works videos

Home · The recordings in `apps/web/public/home`

- [ ] The MP4s with `-movflags +faststart -an`: each has its index at the end and an empty audio track, so Safari reads the end of the file first
- [ ] `-an` on the WebMs

### T149: Pair gate on a confidence bound

Scoring · Owner, 2026-12-16 · Gwen's bracket 4 build from a collection brings back Doc Ock's Henchmen: only 1 of her roughly 65 bracket 4+ decks plays it, which is 1.53% against `pairGatePlayedMin` 0.01; at bracket 3 the same deck is 0.98% and blocked

- [ ] Gate on a confidence bound of the share (one deck in 65 fails, 3 or 4 pass) rather than the raw share, behind a switch, judged by the rebuild test and a blind review as T145 was. Apply the same rule to Add's gate

### T135: Rec events log Build's picks as accepted

Recommendations · Owner, 2026-12-09: the app logs every card of a prebuilt deck as accepted, so add, swap and Fix accept rates can't be read; automated picks are never to be logged, only a player's own choices

- [ ] Find where a built or prebuilt deck's cards are recorded as accepted (`record_rec_event` callers) and stop it; check that swipes, swaps and Fix moves still log the player's choices
- [ ] Mark or clear the wrongly logged rows so accept rates read true (a schema or data change, owner approval)

### T147: Colour sources per bracket group

Scoring · Found by T143 (2026-12-16) · With band targets on, bracket 5 cEDH aims at fewer lands and basics but keeps every group's colour-source minimums, so 26 of the 31 checklist lines worse by 2+ builds were colour sources at 5 cEDH (worst: ManaBox, White sources 18 → 12 of 25)

- [ ] Colour-source minimums read the asked group's land count (or the group's own sources), behind the band-targets switch, judged by the Build checklist

### T081: Database storage and hygiene

Database · Absorbs T030 and T067

- [ ] `card_substitutes` holds one row per pair and is among the three largest tables: one row per card with id and similarity arrays is about a tenth of the size, and the depth (220) no longer binds
- [ ] `rec_events` retention: the owner picks a period, `/privacy` says it, a worker job purges
- [ ] The global pair count peaks at about 1.1 GB locally and grows with the corpus: count in row blocks with a bounded top list per card, or raise `globalMinDecks`
- [ ] Drop the retired rec functions: a migration drops `rec_add_candidates` (both overloads), `rec_swap_candidates`, `rec_card_roles`, `log_rec_timeout`, `rec_timeouts` and the `app_config.recs` row, and `supabase/tests/serving.sql` checks they're gone (no rollback to before PR #140 is wanted)
- [ ] `search_index_queue` keeps its indexes at full size after the queue drains (480 MB on hosted with no rows, 2026-12-18): reindex it on hosted (an owner step) and keep it from growing back
- [ ] Invalid commander-pair keys: `commander_keys` rows that aren't a legal pair and have no `commander_stats` row render empty commander pages; delete them or mark them missing for pages and `proxy.ts`, writing only those rows, and stop `aggregate:corpus` creating them

### T043: A crawl database role that is not `service_role`

Security

The search API on the VPS holds `SUPABASE_SERVICE_ROLE_KEY`, which bypasses RLS everywhere (`auth` included), in the process that serves public endpoints.

- [ ] A Postgres role with execute on the `crawl_*` functions only (`20260922000300_deck_crawl_corpus.sql`), and a JWT minted for it (Supabase's secret keys all map to `service_role`) replacing the key (`services/search-api/internal/config/config.go`)
- [ ] `TestLiveStoreRoundTrip` passes with the role, and a direct table read with it is refused
- [ ] The secrets table in `deploy/README.md` updated

### T051: Test gaps

Testing · Absorbs T015

- [ ] `analyzeDeck` in `deck-journey.spec.ts` waits for the recommendations or the lookup sheet before dismissing (Chulane has no local corpus, so the sheet opens late and blocks the page); the specs pass with `E2E_LOCAL_DATA=1` and in CI
- [ ] `supabase/tests/collection-import.sql` checks the two limits it leaves out: `maxImportRows` (`save_collection_rows`) and `maxOpenImports` (`start_collection_import`)

### T115: Worker settings editable from the admin panel

Admin · Owner request 2026-12-02

The admin Settings screen (`apps/web/src/lib/admin/settings.ts`) edits `app_config.worker`, validated and audited. Left: `app_config.topdeck`, `app_config.edhrec` and the crawl's pace (`app_config.archidekt`) on the same screen, each with a schema that matches what the worker or the crawl reads.

## Next

## Waiting

## Later

- **T018** Precon import, after checking that MTGJSON's license allows it.
- **T121** How we measure a better recommendation (owner 2026-12-05): decide what "better" means before any ranking sprint (swipe accept rates once traffic allows, a blind review through `/rate`, deck revisions, tournament results). Measure the two journeys players take (a complete pasted deck to improve; a collection building a deck) with the half-finished-deck hold-out kept as a harm guard only; keep deck revisions in the corpus (schema change, owner approval) for a revision test of cuts and swaps; keep near-duplicates of a graded deck out of the rebuild test; pair affinity as on-plan and off-plan learned features.
- **T131** Card grade (owner 2026-12-09): one grade per card for a commander from popularity, efficiency against Tagger role peers, salt (Game Changers, bracket rules), price per improvement and plan fit; every legal card graded in tiers (own data, then colour identity, similar commanders and tags); weights fitted and gated, a new input at weight 0. From T132 (2026-12-18): what players' upgraded precons have over the stock list is earlier plays (a play by turn 2 in 70% of pairs, mana spent by turn 3 in 63%), more shared theme (57%) and more instant-speed answers (58%), which speaks for the efficiency and plan-fit inputs; judge a grade by whether builds made with it read better on `eval:ranker --rebuild --live --health`, recovery as a guard.
- **T133** Deck score and a second Build pass, after T131 and T132: card grades plus pairs, EASE and the plan and role bands; after the greedy build, swap passes that raise the deck score, reported card by card and graded on T132's checks and the rebuild test (`eval:ranker --rebuild --live --health <row>`, the row from `eval:health --fit`). The score Build aims for is fitted here; T132's score only judges and Build never reads it (owner 2026-12-17). What T132 leaves (2026-12-18): its score tells a damaged deck from an intact one in 98% of pairs but an upgraded precon from stock in only 67%, so between two intact builds read a share near 50% as no difference; the baseline to beat is today's builds, which already score above the player's own deck in 59% to 72% of pairs and differ between the two live scorers by a small lean at most (the learned row's read better on the early turns and instant-speed answers, the blend's on shared theme from a binder); and T132's final half of precon commanders is spent, so a score fitted here needs its own commanders kept aside. Owner, 2026-12-15 (from T144): also try build-then-repair, filling by score with the power package (win route, Game Changers) locked and no card-type or curve quotas, then Fix's engine swapping the weakest cards until types and curve are in range; compare with T144's power-first order on the checklist and bracket reach.
- **T134** Build intent under advanced filters (owner 2026-12-09): Build guesses the plan from the commander (T122's plan model, in the gitignored `experiments/plans-t122/`) and says which; advanced filters let the player pick plan, bracket and budget, read by T131's fit and price inputs.
- **T137** Board wipes in Build (owner, 2026-12-09): at least one board wipe is standard in a Commander deck, but Build's roles are Ramp, Card advantage, Removal and Protection, and wipes count as Removal. First measure how often builds from the rebuild test hold no wipe (the owner expects play rate fills it anyway); only if many do, add a wipe role or band (target from the commander's decks) and grade it on the rebuild test.
- **T017** Favorite cards or decks for quick access.
- **T079** Zero-deck label (owner, 2026-10-20): when every deck behind the targets is borrowed (own count 0), `stat-targets.ts` reads "First Tymna & Thrasios deck we've seen", with a (?) saying "Targets come from each partner's other decks. Be the first to build it!" "Estimated" stays on the bracket row.
- **T022** Play rate lifts weak tag matches (Reliquary Tower tops Sea Gate Restoration's swaps at a 0.65 tag score): try a tag floor or play-rate dampening against the regression fixtures.
- **T078** Steer Add with the mana shortfall (T046; owner, 2026-10-23): favour sources of the short colours. The blend's `mana` component exists at weight 0, but Add ranks on the learned row, which has no mana input: add the shortfall as an input to that row, at weight 0 until `eval:holdout` passes.
- **T014** Swap votes into scoring: run the `/rate` blind eval (2 raters, 50 cases × 5 commanders, precision@5 and MRR), then read vote counts into `rankSwaps` and pass `eval:holdout`; one candidate measure for T121.
- **T116** TopDeck evaluation and the switch: counting TopDeck decks failed the gate on 2026-12-03 (adds recall −1.75 points, cuts precision +2.4); re-measure after a few weeks of syncs or with TopDeck as its own learned input, and the owner turns on **Count in recommendations** only if a measurement passes. Turning it on first makes Build's band pair gate (T145, `pairGateRate`) skip the cedh band, which would otherwise count TopDeck decks twice.
- **T013** k6 load tests for swap, add and cut: p95 uncached swap under 800 ms, add and cut under 1 s at 50 rps.
- **T075** Evaluation gate fixes: judge buckets on the paired difference; move cuts to m(c | D − c) or record that they keep `scoreCuts`; the clustering holdout hash, bracket-3-only ranking, planted-only cut precision, ungated collection recall and buy list, no check of the TypeScript precompute copy; rare-card pair lift; owned twins pooled per group; the per-key pair pass keyed on what the commander pass merged; mana data in the evaluation (its own baseline); the time split at hosted EDHREC's month; estimator agreement with declared brackets.
- **T151** The bracket check's fallback curve (found by T132, 2026-12-17): when a commander's bracket group is too small for its own targets, `--bracket-builds` aims and grades at the commander's own curve, unblended, where the site blends it toward typical decks (`targetsOf` against `servedTargetsOf` in `eval-bracket-builds.ts`). Read the site's lines there too and take a new Build checklist baseline; the 50 most-decked commanders barely move, the smaller-commander strata do.
- **T150** A strength proxy from a rules engine run as an outside tool (Forge; check the licence first), beside T132's deck-health checks.
- **T021** Retune `app_config.corpus.partnerPoolWeight` (0.25, set on 4 pairs) when more pair data exists, through `eval:holdout`.
