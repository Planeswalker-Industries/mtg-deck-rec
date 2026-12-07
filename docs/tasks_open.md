# Open tasks

Open work, most important first: the order is the priority. A ticket holds only what is left to do. No checked boxes, state snapshots or history: git has those. A closed ticket becomes one sentence in [`tasks_closed.md`](tasks_closed.md). Ids are never reused; the next new id is T129. The admin panel's Tickets screen (`/admin/tickets`) reads both files, so keep the shapes below.

- **Now**: in progress or next up.
- **Next**: ready, after Now.
- **Waiting**: blocked on someone outside the project, or shelved by the owner; each says what unblocks it.
- **Later**: one line each (`- **Tnnn** …`); write a full ticket when one starts.

A ticket is a `### Tnnn: Title` heading, one line `Area · note`, then what is left as `- [ ]` items or a short paragraph.

## Now

### T126: Partners, Backgrounds and companions

Deck tool · Owner, 2026-12-06: the build start's partner field and headerless partner pastes are done (contract v44); these gaps remain

- [ ] **Lone Background:** a Background picked or pasted alone counts as a legal commander (`canBeCommander`); flag it until a Choose a Background commander joins it
- [ ] **Deckbuilder:** the Partner button shows on every legendary card while the deck has one commander; offer it only on cards that pair with the current commander
- [ ] **Deck lookup:** looking up decks for a commander with no play data works for one commander only (`use-commander-lookup.ts`); support pairs
- [ ] **Companions:** a pasted `Companion` section is kept apart from the 100, then dropped: validation, recommendations and saving ignore it, its deckbuilding condition is never checked, and Build and the Deckbuilder can't add one. Any commander can take a companion, so it is a deck slot, not a second commander

### T121: How we measure a better recommendation

Recommendations · Owner, 2026-12-05, after T119; comes before the next ranking sprint

Hiding cards from a real deck and checking the ranker puts them back grades whether it re-finds what the player already had, not whether it suggests something better. Against that answer key every ranking idea lands within a point of v2 (T119's needs model: +0.3 recall, 1.3 of 20 cards changed). Before the next ranking sprint, decide what "better" means and how to measure it: swipe accept rates in the app (needs traffic), a larger blind review of top-20 lists by experienced players (the `/rate` rater, T014), the cards players add to a deck later (if the corpus keeps older versions of a deck), or tournament results. Then set the bar a drastic improvement has to clear.

- [ ] Measure the two journeys players take, not the half-finished deck: a pasted complete deck to improve (cuts, swaps, adds after cuts) and a collection building a deck for a commander. Half-finished decks are rare, yet the hold-out test v1 and v2 were gated on grades that case; keep it as a guard against harm only
- [ ] Keep deck revisions: the corpus overwrites a deck when the crawl sees an update, so no earlier version survives to show what players changed. Storing a deck's previous list on change (a schema change, owner approval) starts the answer key for complete-deck improvement
- [ ] A revision test for complete decks: do our cuts and swaps predict what players took out and put in, with a blind review of the changes they didn't make
- [ ] Rebuild test: keep near-duplicates of a graded deck (an earlier version or a copy under the same commander) out of the base, since their commander pairs point at the graded deck's own cards
- [ ] Pair affinity as two learned features, on-plan and off-plan pairs (T122 plans), refit and gated, in place of the pair gate's dropping of off-plan pairs

### T027: Large collection imports fail

Collections / Performance · Feedback report 2 (2026-11-25): "my collection won't import"

Hosted `collection_imports` 52 and 53 each staged all 29,382 rows of a pasted text import (`replace`) and never committed; 54 committed in 7 s. Suspected: `commit_collection_import` running into the API roles' 8 s statement timeout on a cold cache. A failure here now opens a ticket at `/admin/errors` (`collection.saveBatch`, code `57014` for a timeout).

- [ ] Confirm the cause from the next `collection.saveBatch` ticket, or by timing a ~30,000-row replace import against a cold hosted cache
- [ ] If it is the timeout: raise the statement timeout for `commit_collection_import` alone (`set statement_timeout` on the function), or commit in slices; keep the import all-or-nothing
- [ ] Time a 10,000-row import end to end locally, extending `apps/web/scripts/collection-resolve-check.ts`: per-batch resolve and commit times, no statement timeout, a responsive browser; record the numbers beside `app_config.collections`
- [ ] Re-run a 1,000-row import on hosted

### T118: Card names that decklists use but the catalog misses

Data pipeline · Owner request 2026-12-03

The first hosted `sync:topdeck` (2026-12-03) left 2,508 entries unresolved, nearly all on cards the catalog holds under another name. The same names reach Archidekt collation and pasted decklists through the shared resolver (`packages/core/src/parse/name-resolver.ts`, `card_names`). Counts are TopDeck entries.

- [ ] **Spelling:** `________ Goblin` (2,003) is `_____ Goblin`; `With Great Power...` (26) is `With Great Power . . .`. Treat a run of underscores as one blank and `...` as `. . .` when normalising.
- [ ] **One name, two cards:** `Pick Your Poison` (325) names both the Karlov Manor sorcery and the Mystery Booster playtest card, so the resolver refuses it. Prefer the one card that is legal in Commander when exactly one is.
- [ ] **Alternate names:** `Rick, Steadfast Leader` (26) is Greymond, Avacyn's Stalwart; `Will the Wise` (12) is Wernog, Rider's Chaplain; `Lucas, the Sharpshooter` (12, Stranger Things SLD 344); the Through the Omenpaths (OM1) names `Bayo, Irritable Instructor` (34, Electro, Assaulting Battery), `Makdee and Itla, Skysnarers` (14, Spider-Woman, Stunning Savior), `The Terminus of Return` (8, The Soul Stone) and probably `Phenomena Recorder` (27, not found). `card_names` holds 606 flavor names from `sync:printings`, but none of these: find where Scryfall's bulk data keeps them (`flavor_name`, `printed_name`, or a printing the sync skips, such as digital OM1) and store them as `flavor` or `printed` names.
- [ ] After the next catalog sync, TopDeck's unresolved windows are read again (`topdeck.unresolved_entries`); check the count falls.

### T124: Hosted checks

Ops · Claude, with the read-only role and production · Absorbs the open checks of T032, T033 and the error-tickets build

- [ ] Error tickets: hosted `SUPABASE_SECRET_KEY` is set for Production (tickets are written with it; without it they reach the console only), then a triggered failure shows its ticket at `/admin/errors`
- [ ] Error tickets: after a week of volume, decide whether noisy warnings (`searchIndex.*`, `timeout.*`, `rateLimit.*`) need their own filter or a higher bar, and how long resolved tickets are kept (none are deleted yet)
- [ ] The share-link kill switch activates on 403/409 on hosted (`scripts/share-kill-switch-check.ts` covers it locally)
- [ ] `apps/web/scripts/search-parity-check.ts` passes against hosted data (`commanders` and `commander_cards` have never run with real rows), and the search index's RAM after a build (`/metrics.json`) is recorded in `deploy/README.md`

### T123: Owner chores

Ops · Owner only: dashboards, superuser and the owner's own files · Absorbs T049, T103 and the open steps of T033, T041 and T105

- [ ] Google's account chooser says "Spell Chasm": verify `spellchasm.com` in Google Search Console as a Domain property (DNS TXT at Namecheap), then Google Auth Platform → Branding (name, logo, home page and privacy URLs on `https://www.spellchasm.com`, authorized domain `spellchasm.com`) and submit it for verification
- [ ] Vercel usage since PR #245 (2026-11-24): `vercel usage --scope steve-briscoes-projects --from 2026-11-24 --to 2026-11-27 --breakdown daily` against 2026-11-23 (FDT $2.08, FOT $1.11; that baseline includes AhrefsBot, blocked since 2026-11-24); if FDT is still high, `vercel metrics vercel.request.fdt_total_bytes -a sum --group-by route`
- [ ] Reply to feedback report 2 ("my collection won't import") from `/admin/reports` once T027 is fixed
- [ ] `vacuum full` on hosted `printings` (166 MB against 56 MB locally) and `search_index_queue` (199 MB with no rows) at a quiet time, since it locks the table; note the sizes before and after (database 3,305 MB on 2026-10-20)
- [ ] Re-export the How it works MP4s in `apps/web/public/home` with `-movflags +faststart -an` (each has its index at the end and an empty audio track, so Safari reads the end of the file first); `-an` on the WebMs too
- [ ] `EMAIL_FROM` and `MAILPIT_URL=http://127.0.0.1:56324` in `apps/web/.env.local`, so the reply test in `e2e/feedback.spec.ts` runs instead of skipping

## Next

### T127: Plan-aware Build with the pair gate

Recommendations · Owner, 2026-12-07: T122's plan + gate ships for Build from a collection, served as reviewed (report `collection-builds-decision.md` under `$MTG_DATA_DIR/reports`, "What serving needs")

- [ ] **Plan fit in serving:** the K 100 fit's plan × card lifts, each commander's plan mix and the package flags (20 of 100 plans are packages, never a theme) in tables a precompute step fills. A schema change: present it to the owner before building
- [ ] **Refit job:** the worker refits plans from the corpus and the v3 row with them; a row that doesn't match the served fit is refused
- [ ] **v3 row:** v2's features plus plan lift and plan probability in `app_config.learned_ranker`, fitted by `eval:ranker`, never hand-set
- [ ] **Strongest-deck rule:** Build runs once per candidate theme (the commander's top 3, 75% theme share) and keeps the build with the highest mean score; three builds per request, so measure the latency first
- [ ] **Pair gate:** an all-deck pair counts only when both cards are played with the commander (0.005 smoothed commander rate) or on its top theme (lift 2); the commander's own pairs always count. These thresholds and the 75% theme share (worker constants `PAIR_PLAYED_MIN`, `REFERENCE_ON_PLAN_LIFT`, `PLAN_SHARE` in `eval-rebuild.ts`) move to `app_config`
- [ ] **Build only:** adds and swaps for a complete deck keep v2 until recall or EASE (T125) measures plans there
- [ ] **Before release:** `regress`, a collection walk, and a commander without a plan mix still builds (falls back to its colours' mix)
- [ ] **Follow-up:** plans drop 6.5 well-played cards per rebuild-test build (0.9 on real collections); find which and whether the build should keep them

### T128: "Why this card" on learned scores

Recommendations · Found 2026-12-07 reviewing zero-weight score inputs; display only, totals and ranking unchanged

`learnedAddBreakdown` (`learned-adds.ts`) shows a component when its features pushed the card above the fit's average candidate, and stores the card's total in that component rather than the component's own value.

- [ ] **Staple row reads backwards:** the fitted staple weight is negative (v2 −0.018, v3 −0.013), so "Widely printed: turns up in a lot of precons and reprints" shows on cards printed *less* than average (staple score under 0.243); checked with hosted's v2 row. Put the raw staple score in `components.staple` at weight 0 and give staple no row (`FEATURE_COMPONENT['staple score']` null)
- [ ] **Staple tie-break reversed:** `byStaple` (`rank.ts`) reads `components.staple`, which on learned scores is the total or null, so exact ties put the less-printed card first in adds, builds and the journey (`use-deck-journey.ts`); the fix above fixes it
- [ ] **v3 plan features as "Goes with your cards":** `plan lift (log)` and `plan probability (log)` map to `deck`, whose label means pair affinity, and plan probability is mostly the colours' rate. Give them their own component (a contract change: owner first) or no row, before T127 serves v3
- [ ] Unit tests on the breakdown with a negative-weight feature: no row for it, the raw staple score kept, `byStaple` puts the wider staple first

### T125: EASE item-item model in the ranker

Recommendations · Proof of concept 2026-12-07 (unmerged branch `ease-poc`; report `ranker-2026-12-07T03-16-47-378Z.md` under `$MTG_DATA_DIR/reports`); after T121 sets the bar

The 2026-12-02 ranking research ruled EASE (Steck 2019) out as global and needing tooling we lack. Fitted per commander instead (its training decks, its 1,000 most-played cards, ridge 0.25 × its deck count, near copies of a graded deck taken back out by a rank-1 downdate), it is a 60-line TypeScript inverse, about 0.4 s per commander. On `eval:ranker`'s development half (2,957 graded decks, 1,023 fit decks) it is the strongest single signal measured so far: alone 32.4% recall@20 against neighbour vote's 29.8% and app v2's 29.7%; added to the full learned model 34.7% against 32.7% (deep recall 31.9% against 29.9%, Sol Ring rate 13.6% against 14.3%). With EASE in, neighbour vote adds nothing. This is still the re-find measure on about 90 visible cards, so it speaks for complete-deck improvements (adds), not for collection builds.

- [ ] Full-size run (2,000 fit decks, 10,000 graded), with a paired interval against `learned: + bracket`; sweep the ridge and the card cap; commanders under 20 decks get no model today, so try a colour-identity model for them
- [ ] Complete-deck cuts: score each deck card from the rest of the deck (leave-one-out) through `eval:holdout`'s planted-cut test, against today's cuts
- [ ] Collection builds: refit the exported learned row with an EASE column and run it through the T122 rebuild test (recovery, distinctive recovery, pairing-only, staple intrusion). EASE scores nothing on the first pick and then follows the build's own picks, so it can drift the way pair affinity does
- [ ] Serving: 2,172 commanders × about 620² weights is too much to store whole. Measure what pruning the weights (top weights per card, or positive weights above a floor) costs in recall, and the storage left against the pair tables; precompute writes only changed rows
- [ ] Schema and contract changes go to the owner first; the new score ships at weight 0 until `eval:holdout`'s gate passes

### T116: TopDeck evaluation and the switch

Recommendations · Decides `countTopdeckDecks`, off today

Measured 2026-12-03 on hosted snapshot `hosted-2026-12-03.v8` (reports in `X:\mtg_proj\reports`): counting TopDeck decks failed the gate both with v2's weights and with v2 refit on them (adds recall −1.75 and −1.48 points, the bracket-4/5 band losing most), while cuts precision rose 2.4 points. Mixing tournament decks into the same per-commander play rates pulls a commander toward its tournament shell; the next step is TopDeck as its own learned-ranker input (a tournament rate kept apart from player rates), refit and gated. The source itself shipped as T113.

- [ ] Re-measure (refit and the gate) after a few weeks of TopDeck syncs, or with TopDeck as its own input
- [ ] The owner turns on **Count in recommendations** (admin home) only if a measurement passes it

### T120: v2's penalty on new cards

Recommendations · Found in T119's release slices (2026-12-05)

The learned ranker fits about −0.30 (per standard deviation) on "new card" (printed in the last 6 months) in every arm, so a card's first months count against it whatever its play rate says. Without the age inputs, the release-slice arm a month after release found 5.4% of a set's new cards against 1.1% with them. Try v2 without the "new card" input, or with it softened, through `cli eval:holdout` and its gate; a new score component ships at weight 0 until it passes. The release-slice mode (`eval:ranker --release-slices`) is on the unmerged `plan-value` branch if it's needed.

### T117: Fix on learned scores

Recommendations

Fix keeps `weights.add` while `app_config.learned_ranker` is set, because its balance of add scores against deck cards' play scores hasn't been checked with learned scores. With them, Fix proposed cutting Sol Ring for Charcoal Diamond.

- [ ] Check Fix with learned scores through `eval:holdout`'s repair section and the regression fixtures, and recalibrate the balance if needed
- [ ] Then let Fix read `scoring.learned` (`apps/web/src/lib/server/recs.ts`, `getFix`)

### T075: Evaluation gate fixes

Scoring · Absorbs T081's evaluation items

- [ ] The gate judges each bucket against the baseline's own interval, so a real drop in a small bucket can pass; judge it on the paired difference
- [ ] Cuts rank by the hand-weighted cut score, not m(c | D − c): move them and gate it (cut precision@10), or record that cuts keep `scoreCuts`
- [ ] The holdout hash (FNV-1a over sequential ids) clusters the split; every deck is ranked as bracket 3; cut precision counts only planted cards; collection recall and the buy list aren't gated; nothing checks the TypeScript copy of the precompute arithmetic against the stored tables
- [ ] The global pair lift barely shrinks rare cards (a third of kept pairs have under 10 decks) and isn't release-aware: fix it or record why
- [ ] Owned twins: copies a built deck holds are matched per card, not pooled across the twin group (`availability.ts`)
- [ ] The per-key pair pass picks keys by `commander_stats.computed_at`; drive it from the keys the commander pass merged
- [ ] The evaluation builds decks from card rows without mana data (`produced_mana`, `fetchable_mana`), so the builder never sees a colour short of sources and its land picks go ungraded. Loading them moves the build numbers: do it as its own baseline change
- [ ] The evaluation on the time split with `--snapshot-month` set to hosted EDHREC's month
- [ ] Estimator agreement with declared brackets in `eval:holdout`'s report

### T068: Recommendation latency

Backend / Performance · Absorbs T039

2026-10-07: adds 212/243 → 306/400 ms at p50/p95; card pairs cost most, `serving_deck_affinity` 174 ms and 253 KB for an add.

- [ ] Skip the card-pairs read for cuts while `affinity.lowAffinityCuts` is off, and for swaps while their `deck` weight is 0
- [ ] Compare Fix's hosted p95 with Add's (locally Fix runs within about 10% of Add and sends about 30 KB gzipped)
- [ ] The deck tool still asks for cuts on every analysis; only a deck over 100 has a Cut step, so a deck at or under 100 can skip that read
- [ ] Skip `serving_commander_profile` while `skeleton.edhrecPrior` is off
- [ ] The swap ladder's slot rung reads every legal card when there is no collection: about 300 ms locally for a card with no tags (Doc Ock, Sinister Scientist), cached for hours; an index or a stored card category would bring it down
- [ ] Send an add only the pairs that point at its pool and neighbours, each card's row once; or cache each card's corpus pairs for days
- [ ] Votes off the Server Action queue: every swipe's `castVote` and the 2 s `getCommanderRequest` poll delay Finish's Save. `POST /api/votes` with the `vote` rate-limit bucket and `castVoteInputSchema`, after `recs-route.ts` (the contract doesn't change); decide whether the poll moves too; measure Finish's Save after a fast Swap sitting, before and after

### T081: Database storage and hygiene

Database · 8 GB disk · Absorbs T030 and T067

- [ ] `card_substitutes` is 1.15 GB (15.7M rows): one row per card with id and similarity arrays is about a tenth, and the depth (220) no longer binds
- [ ] `rec_events` retention: the owner picks a period, `/privacy` says it, a worker job purges
- [ ] The global pair count peaks at about 1.1 GB locally and grows with the corpus: count in row blocks with a bounded top list per card, or raise `globalMinDecks`
- [ ] Drop the retired rec functions: a migration drops `rec_add_candidates` (both overloads), `rec_swap_candidates`, `rec_card_roles`, `log_rec_timeout`, `rec_timeouts` and the `app_config.recs` row, and `supabase/tests/serving.sql` checks they're gone (no rollback to before PR #140 is wanted)
- [ ] Invalid commander-pair keys: `commander_keys` rows that aren't a legal pair and have no `commander_stats` row render empty commander pages; delete them or mark them missing for pages and `proxy.ts`, writing only those rows, and stop `aggregate:corpus` creating them

### T051: Test gaps

Testing · Absorbs T015

- [ ] `analyzeDeck` in `deck-journey.spec.ts` waits for the recommendations or the lookup sheet before dismissing (Chulane has no local corpus, so the sheet opens late and blocks the page); the specs pass with `E2E_LOCAL_DATA=1` and in CI
- [ ] SQL tests for collection imports, after `supabase/tests/saved-decks.sql`: an owner reads and deletes only their own rows; `start_collection_import`, `save_collection_rows`, `commit_collection_import` (merge and replace); the limits `maxImportRows`, `maxEntries`, `maxOpenImports`

### T043: A crawl database role that is not `service_role`

Security

The search API on the VPS holds `SUPABASE_SERVICE_ROLE_KEY`, which bypasses RLS everywhere (`auth` included), in the process that serves public endpoints.

- [ ] A Postgres role with execute on the `crawl_*` functions only (`20260922000300_deck_crawl_corpus.sql`), and a JWT minted for it (Supabase's secret keys all map to `service_role`) replacing the key (`services/search-api/internal/config/config.go`)
- [ ] `TestLiveStoreRoundTrip` passes with the role, and a direct table read with it is refused
- [ ] The secrets table in `deploy/README.md` updated

### T028: Index public deck pages

Product / SEO · Decided (owner, 2026-10-20): public decks are indexed, behind a name filter

Deck pages are `noindex` today (`robots` in `apps/web/src/app/decks/[commander]/[code]/page.tsx`) because deck names are user-written. Only public decks can be indexed: `loadDeckPage` returns null for missing and not-permitted decks alike, and `proxy.ts` 404s both.

- [ ] A name filter: a deck whose name fails it stays `noindex` and out of the sitemap
- [ ] Other public decks drop `noindex` and join `apps/web/src/app/sitemap.ts`, at today's `/decks/[commander]/[code]` URLs
- [ ] The sitemap's deck list stays off build-time queries that grow with the catalog

### T115: Worker settings editable from the admin panel

Admin · Owner request 2026-12-02

Every worker's settings (`app_config.worker`, `app_config.topdeck`, `app_config.edhrec`, the crawl's pace) editable from the admin home instead of SQL, validated by the same zod schemas the worker reads, audited, platform admins only.

## Waiting

### T044: Moxfield crawl access

Data · Waiting on Moxfield to grant a path

The adapter (`services/search-api/internal/moxfield/`) is built and seeded disabled after Cloudflare's 403 from the VPS (2026-09-22). A block is obeyed, not worked around.

- [ ] Moxfield grants a path, a VPS probe returns 2xx, the parsers are pinned to live fixtures, and `disabled` is cleared

### T034: Lazy rendering for large collections

Frontend / Performance · Tabled (owner, 2026-09-21) until real collections grow

`/collection` renders every card in every open group (`collection-view.tsx`, `pocket-grid.tsx`): 729 cards load in about 0.6 s.

- [ ] Measure a synthetic 10,000-card collection: load, a search keystroke, a colour toggle
- [ ] `content-visibility: auto` per group first; "Show N more" past about 100 cards a group if needed; virtualise only if that fails

### T003: Deck report link destination

Product · Shelved until the public release (owner, 2026-10-19); don't raise it before then

The Report link on deck pages opens the signed-in `/feedback` form. Decide whether signed-out visitors need another way to report a deck for the public release.

## Later

- **T014** Swap votes into scoring: run the `/rate` blind eval (2 raters, 50 cases × 5 commanders, precision@5 and MRR), then read vote counts into `rankSwaps` and pass `eval:holdout`; one candidate measure for T121.
- **T078** Steer Add with the mana shortfall (T046): favour sources of the short colours, at weight 0 until `eval:holdout` passes (owner, 2026-10-23).
- **T079** Zero-deck label (owner, 2026-10-20): when every deck behind the targets is borrowed (own count 0), `stat-targets.ts` reads "First Tymna & Thrasios deck we've seen", with a (?) saying "Targets come from each partner's other decks. Be the first to build it!" "Estimated" stays on the bracket row.
- **T013** k6 load tests for swap, add and cut: p95 uncached swap under 800 ms, add and cut under 1 s at 50 rps.
- **T017** Favorite cards or decks for quick access.
- **T018** Precon import, after checking that MTGJSON's license allows it.
- **T021** Retune `app_config.corpus.partnerPoolWeight` (0.25, set on 4 pairs) when more pair data exists, through `eval:holdout`.
- **T022** Play rate lifts weak tag matches (Reliquary Tower tops Sea Gate Restoration's swaps at a 0.65 tag score): try a tag floor or play-rate dampening against the regression fixtures.
